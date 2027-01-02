import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Phones } from '../src/main/phones'

vi.mock('electron', () => ({ nativeImage: { createThumbnailFromPath: () => Promise.reject(new Error('Not here')) } }))
const { AGAIN, Arrival, roomIn } = await import('../src/main/arrival')
const { Gallery } = await import('../src/main/gallery')
const { putDown } = await import('../src/main/files')

let folder: string
beforeEach(() => void (folder = mkdtempSync(join(tmpdir(), 'hanmos-arrival-'))))
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(folder, { recursive: true, force: true })
})

const film = randomBytes(1_500_000)
const sum = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')
/** In pieces, as they come over a Wi-Fi. [breaks]: the line is cut after that many bytes. */
function coming(from: Buffer, breaks = Infinity): Readable {
  return Readable.from(
    (async function* () {
      for (let at = 0; at < Math.min(from.length, breaks); at += 50_000) yield from.subarray(at, Math.min(at + 50_000, breaks))
      if (breaks === Infinity) return
      // What has just come needs a moment to get to the disk. Without it, it is sent again.
      await new Promise((done) => setTimeout(done, 60))
      throw Object.assign(new Error('Cut'), { code: 'ECONNRESET' })
    })()
  )
}

describe('a file that needs several goes', () => {
  it('goes on where it was cut, and is the same in the end', async () => {
    const one = new Arrival(join(folder, 'film'))
    await expect(one.add(coming(film, 400_000), 0)).rejects.toThrow('Cut')
    expect(one.have).toBe(400_000)
    await expect(one.add(coming(film.subarray(one.have - AGAIN), 700_000), one.have - AGAIN)).rejects.toThrow('Cut')
    expect(one.have).toBe(400_000 - AGAIN + 700_000)
    const moved: number[] = []
    expect(await one.add(coming(film.subarray(one.have - AGAIN)), one.have - AGAIN, (have) => moved.push(have))).toBe(true)
    expect(one.have).toBe(film.length)
    expect(moved.at(-1)).toBe(film.length)
    expect(sum(readFileSync(one.path))).toBe(sum(film))
  })
  it('starts from the beginning when it is another file by now', async () => {
    const one = new Arrival(join(folder, 'film'))
    await expect(one.add(coming(film, 400_000), 0)).rejects.toThrow('Cut')
    const other = randomBytes(1_500_000)
    expect(await one.add(coming(other.subarray(400_000 - AGAIN)), 400_000 - AGAIN)).toBe(false)
    expect(one.have).toBe(0)
    expect(await one.add(coming(other), 0)).toBe(true)
    expect(sum(readFileSync(one.path))).toBe(sum(other))
  })
  it('is not fooled by one that has become shorter, or by a gap', async () => {
    const one = new Arrival(join(folder, 'film'))
    await expect(one.add(coming(film, 400_000), 0)).rejects.toThrow('Cut')
    expect(await one.add(coming(film.subarray(0, 0)), 400_000 - AGAIN)).toBe(false)
    expect(one.have).toBe(0)
    await expect(one.add(coming(film, 400_000), 0)).rejects.toThrow('Cut')
    expect(await one.add(coming(film.subarray(500_000)), 500_000)).toBe(false)
  })
  it('belongs to the newest line, even if the old one still looks alive', async () => {
    const one = new Arrival(join(folder, 'film'))
    const old = new Readable({ read() {} })
    old.push(film.subarray(0, 300_000))
    const first = one.add(old, 0).then(() => 'whole', () => 'cut')
    await vi.waitFor(() => expect(existsSync(one.path) && readFileSync(one.path).length).toBe(300_000))
    await one.stop()
    expect(one.have).toBe(300_000)
    expect(await one.add(coming(film.subarray(300_000 - AGAIN)), 300_000 - AGAIN)).toBe(true)
    expect(await first).toBe('cut')
    expect(sum(readFileSync(one.path))).toBe(sum(film))
  })
  it('leaves nothing behind when nobody wants it', async () => {
    const one = new Arrival(join(folder, 'film'))
    await expect(one.add(coming(film, 400_000), 0)).rejects.toThrow('Cut')
    await one.remove()
    expect(existsSync(one.path)).toBe(false)
    expect(await one.add(coming(film), 0)).toBe(true)
  })
  it('knows how much room there is', async () => {
    expect(await roomIn(folder)).toBeGreaterThan(0)
    expect(await roomIn(join(folder, 'not there'))).toBe(Infinity)
  })
})

describe('saving', () => {
  it('moves it to Downloads, and never on top of another one', async () => {
    writeFileSync(join(folder, 'film.mp4'), 'old')
    writeFileSync(join(folder, 'waiting'), 'new')
    const item = { id: '1', name: 'film.mp4', size: 3, picture: false, thumb: '', path: join(folder, 'waiting') }
    expect(await putDown(item, folder)).toBe(join(folder, 'film (2).mp4'))
    expect([readFileSync(join(folder, 'film.mp4'), 'utf8'), readFileSync(join(folder, 'film (2).mp4'), 'utf8')]).toEqual(['old', 'new'])
    expect(existsSync(item.path)).toBe(false)
    // It was there, and now it is gone: no empty file with its name either.
    await expect(putDown(item, folder)).rejects.toThrow()
    expect(existsSync(join(folder, 'film (3).mp4'))).toBe(false)
  })
})

describe('a long video from the phone', () => {
  /** A phone that says what it has from [from] on, and hangs up after so many bytes. */
  const phone = (cuts: number[], knowsFrom = true): { phones: Phones; asked: number[] } => {
    const asked: number[] = []
    const phones = {
      about: () => ({}),
      ask: (_phone: string, _what: string, { from }: { from: number }) => {
        asked.push(from)
        const begins = knowsFrom ? from : 0
        const reply = coming(film.subarray(begins), cuts.shift())
        return Promise.resolve(Object.assign(reply, { headers: { 'x-hanmos': 'ok', 'x-name': 'film.mp4', 'x-size': String(film.length), ...(knowsFrom ? { 'x-from': String(from) } : {}) } }))
      }
    }
    return { phones: phones as unknown as Phones, asked }
  }

  for (const [what, knows] of [['goes on after a break', true], ['also comes from an app that always begins at the beginning', false]] as const) {
    it(what, async () => {
      const { phones, asked } = phone([600_000, ...(knows ? [500_000] : [])], knows)
      let kept = Buffer.alloc(0)
      const saved = await new Gallery(phones, () => folder).save('one', ['7'], () => {}, (items) => {
        kept = readFileSync(items[0]!.path)
        return Promise.resolve(true)
      })
      expect(saved).toEqual({ saved: 1, of: 1, paste: true, name: 'film.mp4' })
      expect(sum(kept)).toBe(sum(film))
      expect(asked).toEqual(knows ? [0, 600_000 - AGAIN, 1_100_000 - 2 * AGAIN] : [0, 600_000 - AGAIN])
    })
  }
})
