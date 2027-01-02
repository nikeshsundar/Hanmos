import { createWriteStream } from 'node:fs'
import { open, rm, stat, statfs, truncate } from 'node:fs/promises'
import { Transform, type Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

/** So much of what is here already may be said once more, to see that the rest belongs to it. */
const MOST_AGAIN = 1_000_000
/** How much is asked for again. The phones use the same, see AGAIN in Pc.kt and phone.ts. */
export const AGAIN = 65_536
/** Windows gets unhappy long before the last byte is taken. */
const SPARE = 200_000_000

/** How many bytes may still go into this folder. */
export async function roomIn(folder: string): Promise<number> {
  try {
    const { bavail, bsize } = await statfs(folder)
    return Math.max(bavail * bsize - SPARE, 0)
  } catch {
    // Some network drives do not say. Writing will show.
    return Infinity
  }
}

class Different extends Error {}

/**
 * A file on its way in. A long one rarely comes in one go: the Wi-Fi drops, or
 * the phone is carried out of the house. What has arrived stays, and the next go
 * starts a little before the end of it. If that little is not the same as what
 * is here, it is not the same file any more, and it starts from the beginning.
 */
export class Arrival {
  /** So many bytes are on the disk. Right whenever nothing is being written. */
  have = 0
  private made = false
  private now: { stop: AbortController; over: Promise<void> } | null = null

  constructor(readonly path: string) {}

  get going(): boolean {
    return this.now !== null
  }

  /** What is being written is cut off, and [have] is right again. */
  async stop(): Promise<void> {
    while (this.now) {
      this.now.stop.abort()
      await this.now.over
    }
  }

  async remove(): Promise<void> {
    await this.stop()
    this.made = false
    this.have = 0
    await rm(this.path, { force: true })
  }

  /** Goes on with what comes, which begins at this byte. True when that was the rest of it. False if it does not belong to what is here. */
  async add(from: Readable, at: number, moved: (have: number) => void = () => {}, left?: AbortSignal): Promise<boolean> {
    // The phone has a new line, and the old one only looks alive.
    await this.stop()
    const stop = new AbortController()
    let over = (): void => {}
    this.now = { stop, over: new Promise((done) => (over = done)) }
    try {
      if (at === 0) await this.empty()
      if (at > this.have || this.have - at > MOST_AGAIN) return false
      await this.write(from, at, moved, left ? AbortSignal.any([stop.signal, left]) : stop.signal)
      return true
    } catch (error) {
      if (!(error instanceof Different)) throw error
      await this.empty()
      return false
    } finally {
      this.now = null
      over()
    }
  }

  private async empty(): Promise<void> {
    if (this.made) await truncate(this.path, 0)
    this.have = 0
  }

  private async write(from: Readable, at: number, moved: (have: number) => void, signal: AbortSignal): Promise<void> {
    const known = await this.end(at)
    let seen = 0
    const check = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        const again = chunk.subarray(0, Math.max(known.length - seen, 0))
        if (!again.equals(known.subarray(seen, seen + again.length))) return done(new Different())
        seen += chunk.length
        moved(at + seen)
        if (again.length < chunk.length) this.push(chunk.subarray(again.length))
        done()
      },
      flush: (done) => done(seen < known.length ? new Different() : null)
    })
    const to = createWriteStream(this.path, { flags: this.made ? 'r+' : 'wx', start: this.have, highWaterMark: 1 << 20 })
    to.once('open', () => (this.made = true))
    const closed = new Promise<void>((done) => to.once('close', done))
    try {
      await pipeline(from, check, to, { signal })
    } finally {
      // The last piece may still be on its way to the disk.
      await closed
      if (this.made) this.have = (await stat(this.path)).size
    }
  }

  /** What is here from this byte on. */
  private async end(at: number): Promise<Buffer> {
    const known = Buffer.alloc(this.have - at)
    if (known.length === 0) return known
    const file = await open(this.path, 'r')
    try {
      await file.read(known, 0, known.length, at)
    } finally {
      await file.close()
    }
    return known
  }
}
