import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Knocks } from '../src/main/knock'
import { Link, type Held } from '../src/main/link'

const KEY = 'the-key-in-the-qr-code-1'
let folder: string
let link: Link
let key: string
let holding: Held[] | null
let lifted: Held[] | null
let full: boolean
let counts: number[]
let swiped: string[]
let diskFull: boolean
let apps: number
let moving: number
let knocks: Knocks

interface Answer {
  status: number
  headers: Record<string, string | string[] | undefined>
  body: string
}

function ask(method: string, path: string, options: { body?: string | Buffer; headers?: Record<string, string>; stranger?: boolean } = {}): Promise<Answer> {
  const headers: Record<string, string> = { ...(options.stranger ? {} : { cookie: `hanmos=${KEY}` }), ...options.headers }
  return new Promise((resolve, reject) => {
    const one = request({ host: '127.0.0.1', port: link.port, method, path, headers }, (answer) => {
      const parts: Buffer[] = []
      answer.on('data', (part: Buffer) => parts.push(part))
      answer.on('end', () => resolve({ status: answer.statusCode!, headers: answer.headers, body: Buffer.concat(parts).toString() }))
    })
    one.on('error', reject)
    one.end(options.body)
  })
}

/** Opens the line a phone listens on, and collects what comes down it. */
function phone(): Promise<{ heard: () => string; hangUp: () => void }> {
  return new Promise((resolve) => {
    let text = ''
    const one = request({ host: '127.0.0.1', port: link.port, path: '/events', headers: { cookie: `hanmos=${KEY}` } }, (answer) => {
      answer.on('error', () => {})
      answer.on('data', (part: Buffer) => {
        text += part
        resolve({ heard: () => text, hangUp: () => one.destroy() })
      })
    })
    one.on('error', () => {})
    one.end()
  })
}

const until = async (true_: () => boolean): Promise<void> => {
  for (let i = 0; i < 100 && !true_(); i++) await new Promise((done) => setTimeout(done, 10))
}

beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), 'hanmos-test-'))
  for (const name of ['pages/assets', 'inbox']) mkdirSync(join(folder, name), { recursive: true })
  writeFileSync(join(folder, 'pages/phone.html'), '<title>Hanmos</title>')
  writeFileSync(join(folder, 'pages/assets/phone-a1.js'), 'let a')
  writeFileSync(join(folder, 'pages/secret.txt'), 'secret')
  writeFileSync(join(folder, 'cat.jpg'), 'meow')
  key = KEY
  holding = lifted = null
  full = false
  counts = []
  swiped = []
  diskFull = false
  apps = 0
  moving = 0
  knocks = new Knocks(() => {})
  link = new Link({
    pages: join(folder, 'pages'),
    inbox: () => join(folder, 'inbox'),
    busy: (by) => (moving += by),
    key: () => key,
    hosts: () => [`127.0.0.1:${link.port}`],
    state: () => ({ holding: holding?.length ?? 0 }),
    caught: () => {
      const was = holding
      holding = null
      return was
    },
    lifted: (items) => {
      if (full) return false
      lifted = items
      return true
    },
    letGo: () => (lifted = null),
    // Like keep() in index.ts: one after the other, and it may fail on the way.
    swiped: async (items) => {
      for (const item of items) {
        if (diskFull && swiped.length > 0) return null
        await new Promise((done) => setTimeout(done, 20))
        swiped.push(item.name)
        link.forget([item])
      }
      return { paste: true }
    },
    name: () => 'MY-PC',
    line: () => 4748,
    knock: (name, from) => knocks.knock(name, from),
    waitFor: (id, left) => knocks.wait(id, left),
    appJoined: () => apps++,
    phones: (count) => counts.push(count)
  })
  await link.open(0)
})

afterEach(() => {
  link.close()
  rmSync(folder, { recursive: true, force: true })
})

const held = (name = 'cat.jpg', path = join(folder, 'cat.jpg')): Held => ({ id: 'one', name, size: 4, picture: true, thumb: '', path })

describe('the door', () => {
  it('shows the page to anyone, and nothing else', async () => {
    expect((await ask('GET', '/', { stranger: true })).body).toContain('Hanmos')
    expect((await ask('GET', '/assets/phone-a1.js', { stranger: true })).status).toBe(200)
    for (const [name, type] of [['hand-a1.bin', 'application/octet-stream'], ['skin-a1.jpg', 'image/jpeg'], ['font-latin-a1.woff2', 'font/woff2']] as const) {
      writeFileSync(join(folder, 'pages/assets', name), 'x')
      const answer = await ask('GET', `/assets/${name}`, { stranger: true })
      expect([answer.status, answer.headers['content-type']]).toEqual([200, type])
    }
    expect((await ask('GET', '/assets/notes.txt', { stranger: true })).status).toBe(401)
    for (const [method, path] of [['GET', '/events'], ['POST', '/catch'], ['PUT', '/send?name=a'], ['POST', '/lift'], ['POST', '/letgo'], ['POST', '/swipe'], ['GET', '/hello'], ['GET', '/file/one'], ['GET', '/see/one']]) {
      expect((await ask(method!, path!, { stranger: true })).status, path).toBe(401)
    }
  })
  it('does not open other files', async () => {
    for (const path of ['/secret.txt', '/assets/../secret.txt', '/assets/..%2fsecret.txt', '/assets/%2e%2e/secret.txt', '/assets/..\\secret.txt', '/file/..%2f..%2fcat.jpg']) {
      const answer = await ask('GET', path)
      expect(answer.status, path).toBe(404)
      expect(answer.body).not.toContain('secret')
    }
  })
  it('lets a phone in with the key only', async () => {
    expect((await ask('POST', '/pair', { body: '{"key":"wrong"}', stranger: true })).status).toBe(401)
    expect((await ask('POST', '/pair', { body: 'nonsense', stranger: true })).status).toBe(401)
    const answer = await ask('POST', '/pair', { body: JSON.stringify({ key: KEY }), stranger: true })
    expect(answer.status).toBe(200)
    expect(String(answer.headers['set-cookie'])).toMatch(/HttpOnly; SameSite=Strict/)
  })
  it('shuts out phones that were forgotten', async () => {
    key = 'a-new-key-altogether-123'
    expect((await ask('POST', '/catch')).status).toBe(401)
  })
  it('does not answer to another name, or to another site', async () => {
    expect((await ask('GET', '/', { headers: { host: 'evil.example' } })).status).toBe(421)
    expect((await ask('POST', '/catch', { headers: { origin: 'http://evil.example' } })).status).toBe(403)
    holding = [held()]
    expect((await ask('POST', '/catch', { headers: { origin: `http://127.0.0.1:${link.port}` } })).status).toBe(200)
  })
})

describe('catching', () => {
  it('gives the file to the first hand only, and never says where it was', async () => {
    holding = [held()]
    const [a, b] = await Promise.all([ask('POST', '/catch'), ask('POST', '/catch')])
    expect([a.status, b.status].sort()).toEqual([200, 409])
    expect(a.body + b.body).not.toContain(JSON.stringify(folder).slice(1, -1))
  })
  it('sends the file under its own name', async () => {
    holding = [held('Pongal "2026" பொங்கல்.jpg')]
    expect((await ask('GET', '/file/one')).status).toBe(404)
    await ask('POST', '/catch')
    const file = await ask('GET', '/file/one')
    expect(file.body).toBe('meow')
    expect(file.headers['content-type']).toBe('application/octet-stream')
    expect(file.headers['content-disposition']).toContain(`filename*=UTF-8''Pongal%20%222026%22%20%E0%AE%AA`)
    expect((await ask('GET', '/see/one')).headers['content-type']).toBe('image/jpeg')
  })
  it('does not show a page as if it were a picture', async () => {
    holding = [held('cat.html')]
    await ask('POST', '/catch')
    expect((await ask('GET', '/see/one')).status).toBe(404)
    expect((await ask('GET', '/file/one')).headers['content-type']).toBe('application/octet-stream')
  })
  it('says so when the file has gone', async () => {
    holding = [held('cat.jpg', join(folder, 'nothing.jpg'))]
    await ask('POST', '/catch')
    expect((await ask('GET', '/file/one')).status).toBe(404)
  })
})

describe('sending from the phone', () => {
  it('keeps the file until it is lifted', async () => {
    const bytes = Buffer.alloc(300_000, 7)
    const sent = await ask('PUT', `/send?name=${encodeURIComponent('../../me.jpg')}`, { body: bytes })
    const { id } = JSON.parse(sent.body) as { id: string }
    expect(lifted).toBeNull()
    expect((await ask('POST', '/lift', { body: JSON.stringify({ ids: [id] }) })).status).toBe(200)
    expect(lifted).toMatchObject([{ name: 'me.jpg', size: 300_000, picture: true }])
    expect(readdirSync(join(folder, 'inbox'))).toEqual([`${id}.jpg`])
    expect(readFileSync(lifted![0]!.path).equals(bytes)).toBe(true)
    expect((await ask('GET', `/file/${id}`)).status).toBe(404)
  })
  it('says no to things it was not sent, and to a full hand', async () => {
    expect((await ask('POST', '/lift', { body: '{"ids":["../cat.jpg"]}' })).status).toBe(404)
    expect((await ask('POST', '/lift', { body: '{"ids":"x"}' })).status).toBe(404)
    const { id } = JSON.parse((await ask('PUT', '/send?name=a.txt', { body: 'a' })).body) as { id: string }
    full = true
    expect((await ask('POST', '/lift', { body: JSON.stringify({ ids: [id] }) })).status).toBe(409)
  })
  it('leaves nothing behind when the phone stops halfway', async () => {
    const one = request({ host: '127.0.0.1', port: link.port, method: 'PUT', path: '/send?name=big.mp4', headers: { cookie: `hanmos=${KEY}`, 'content-length': '900000' } })
    one.on('error', () => {})
    one.write(Buffer.alloc(100_000))
    await until(() => readdirSync(join(folder, 'inbox')).length === 1)
    expect(readdirSync(join(folder, 'inbox'))).toHaveLength(1)
    one.destroy()
    await until(() => readdirSync(join(folder, 'inbox')).length === 0)
    expect(readdirSync(join(folder, 'inbox'))).toEqual([])
  })
})

describe('a file of ten gigabytes', () => {
  const film = Buffer.from(Array.from({ length: 900_000 }, (_, i) => (i * 7919) >> 3))
  const expect_ = (...files: { name: string; size: number }[]): Promise<Answer> => ask('POST', '/sending', { body: JSON.stringify({ files }) })
  const idOf = (answer: Answer, at = 0): string => (JSON.parse(answer.body) as { ids: string[] }).ids[at]!
  const soFar = async (id: string): Promise<{ have: number; done: boolean }> => JSON.parse((await ask('GET', `/send/${id}`)).body) as { have: number; done: boolean }

  /** Sends so much of it, and then the Wi-Fi is gone. */
  const begin = async (id: string, bytes: number): Promise<void> => {
    const one = request({ host: '127.0.0.1', port: link.port, method: 'PUT', path: `/send/${id}?from=0`, headers: { cookie: `hanmos=${KEY}` } })
    one.on('error', () => {})
    one.write(film.subarray(0, bytes))
    const file = (): string | undefined => readdirSync(join(folder, 'inbox')).find((name) => name.startsWith(id))
    await until(() => file() !== undefined && readFileSync(join(folder, 'inbox', file()!)).length === bytes)
    one.destroy()
  }

  it('goes on after a break', async () => {
    const id = idOf(await expect_({ name: 'film.mp4', size: film.length }))
    await begin(id, 300_000)
    expect(await soFar(id)).toEqual({ have: 300_000, done: false })
    expect((await ask('PUT', `/send/${id}?from=250000`, { body: film.subarray(250_000) })).status).toBe(200)
    expect(await soFar(id)).toEqual({ have: film.length, done: true })
    // It has missed that, and sends the end of it once more.
    expect((await ask('PUT', `/send/${id}?from=850000`, { body: film.subarray(850_000) })).status).toBe(200)
    expect(await soFar(id)).toEqual({ have: film.length, done: true })
    expect((await ask('POST', '/lift', { body: JSON.stringify({ ids: [id] }) })).status).toBe(200)
    expect(lifted).toMatchObject([{ name: 'film.mp4', size: film.length }])
    expect(readFileSync(lifted![0]!.path).equals(film)).toBe(true)
    expect(moving).toBe(0)
  })
  it('even if the phone has forgotten that it had begun', async () => {
    const id = idOf(await expect_({ name: 'film.mp4', size: film.length }))
    await begin(id, 300_000)
    await until(() => moving === 0)
    // Two that look the same are still two.
    const again = await expect_({ name: 'film.mp4', size: film.length }, { name: 'film.mp4', size: film.length })
    expect(idOf(again)).toBe(id)
    expect(idOf(again, 1)).not.toBe(id)
  })
  it('hears before it begins that there is no room', async () => {
    const answer = await expect_({ name: 'film.mp4', size: 9e15 })
    expect(answer.status).toBe(507)
    const { free, needs } = JSON.parse(answer.body) as { free: number; needs: number }
    expect(needs).toBe(9e15)
    expect(free).toBeGreaterThan(0)
    expect(readdirSync(join(folder, 'inbox'))).toEqual([])
  })
  it('does not put two halves of different films together', async () => {
    const id = idOf(await expect_({ name: 'film.mp4', size: film.length }))
    await begin(id, 300_000)
    await until(() => moving === 0)
    const other = Buffer.from(film.map((one) => one ^ 255))
    expect((await ask('PUT', `/send/${id}?from=250000`, { body: other.subarray(250_000) })).status).toBe(409)
    expect(await soFar(id)).toEqual({ have: 0, done: false })
    expect((await ask('PUT', `/send/${id}?from=0`, { body: other })).status).toBe(200)
  })
  it('leaves nothing behind when the phone does not want it any more', async () => {
    const id = idOf(await expect_({ name: 'film.mp4', size: film.length }))
    await begin(id, 300_000)
    expect((await ask('POST', '/unsend', { body: JSON.stringify({ ids: [id] }) })).status).toBe(200)
    expect(readdirSync(join(folder, 'inbox'))).toEqual([])
    expect((await ask('GET', `/send/${id}`)).status).toBe(404)
    expect((await ask('PUT', `/send/${id}?from=0`, { body: 'x' })).status).toBe(404)
  })
  it('is fetched in parts, if the browser wants that', async () => {
    writeFileSync(join(folder, 'film.mp4'), film)
    holding = [held('film.mp4', join(folder, 'film.mp4'))]
    await ask('POST', '/catch')
    const whole = await ask('GET', '/file/one')
    expect([whole.status, whole.headers['accept-ranges'], whole.headers['content-length']]).toEqual([200, 'bytes', String(film.length)])
    const mark = String(whole.headers['etag'])
    const rest = await ask('GET', '/file/one', { headers: { range: 'bytes=899990-', 'if-range': mark } })
    expect([rest.status, rest.headers['content-range'], rest.headers['content-length']]).toEqual([206, 'bytes 899990-899999/900000', '10'])
    expect((await ask('GET', '/file/one', { headers: { range: 'bytes=5-9' } })).headers['content-length']).toBe('5')
    expect((await ask('GET', '/file/one', { headers: { range: 'bytes=900000-' } })).status).toBe(416)
    // It has been changed in between: all of it, and not two halves.
    expect((await ask('GET', '/file/one', { headers: { range: 'bytes=10-', 'if-range': '"old"' } })).status).toBe(200)
  })
})

describe('swiping from the Android app', () => {
  const send = async (name: string): Promise<string> => (JSON.parse((await ask('PUT', `/send?name=${name}`, { body: 'x' })).body) as { id: string }).id
  const swipe = (...ids: string[]): Promise<Answer> => ask('POST', '/swipe', { body: JSON.stringify({ ids }) })

  it('says who the PC is, and tells an app from a page', async () => {
    expect(JSON.parse((await ask('GET', '/hello')).body)).toEqual({ pc: 'MY-PC' })
    await ask('POST', '/pair', { body: JSON.stringify({ key: KEY }), stranger: true })
    expect(apps).toBe(0)
    await ask('POST', '/pair', { body: JSON.stringify({ key: 'wrong', app: true }), stranger: true })
    expect(apps).toBe(0)
    expect(JSON.parse((await ask('POST', '/pair', { body: JSON.stringify({ key: KEY, app: true }), stranger: true })).body)).toEqual({ pc: 'MY-PC' })
    expect(apps).toBe(1)
  })
  it('saves without a hand', async () => {
    const ids = [await send('a.jpg'), await send('b.jpg')]
    expect((await swipe(...ids)).status).toBe(200)
    expect(swiped).toEqual(['a.jpg', 'b.jpg'])
    expect(lifted).toBeNull()
  })
  it('saves once, even if the phone missed the answer and asks again', async () => {
    const id = await send('a.jpg')
    expect((await swipe(id, id)).status).toBe(200)
    expect((await swipe(id)).status).toBe(200)
    expect(swiped).toEqual(['a.jpg'])
  })
  it('saves once, even if the phone asks again while it is still being copied', async () => {
    const id = await send('a.jpg')
    const both = await Promise.all([swipe(id), swipe(id)])
    expect(both.map(({ status }) => status)).toEqual([200, 200])
    expect(swiped).toEqual(['a.jpg'])
  })
  it('saves only the rest after a full disk', async () => {
    const ids = [await send('a.jpg'), await send('b.jpg')]
    diskFull = true
    expect((await swipe(...ids)).status).toBe(507)
    diskFull = false
    expect((await swipe(...ids)).status).toBe(200)
    expect(swiped).toEqual(['a.jpg', 'b.jpg'])
  })
  it('never says that everything arrived when a part was not there', async () => {
    const id = await send('a.jpg')
    expect((await swipe(id, 'something-else')).status).toBe(404)
    expect((await swipe()).status).toBe(404)
    expect(swiped).toEqual([])
  })
})

describe('a phone that presses Connect', () => {
  const knock = (name: unknown = 'Pixel 8'): Promise<Answer> => ask('POST', '/knock', { body: JSON.stringify({ name }), stranger: true })
  const how = (id: string): Promise<Answer> => ask('GET', `/knock/${id}`, { stranger: true })

  it('gets the key after a yes at the PC, and at once', async () => {
    const { id, number } = JSON.parse((await knock()).body) as { id: string; number: number }
    expect(knocks.asking()).toMatchObject({ name: 'Pixel 8', number })
    const began = Date.now()
    const answer = how(id)
    setTimeout(() => knocks.answer(true), 60)
    expect(JSON.parse((await answer).body)).toEqual({ key: KEY, pc: 'MY-PC' })
    expect(Date.now() - began).toBeLessThan(1000)
  })
  it('gets nothing before, and nothing after a no', async () => {
    const first = await knock()
    expect(first.body).not.toContain(KEY)
    const { id } = JSON.parse(first.body) as { id: string }
    expect((await ask('GET', '/hello', { stranger: true })).status).toBe(401)
    const answer = how(id)
    setTimeout(() => knocks.answer(false), 30)
    expect(await answer).toMatchObject({ status: 403, body: 'No' })
    expect((await knock()).status).toBe(429)
  })
  it('cannot ask about somebody else', async () => {
    await knock()
    knocks.answer(true)
    const other = await how('00000000-0000-4000-8000-000000000000')
    expect([other.status, other.body.includes(KEY)]).toEqual([410, false])
    expect((await how('../hello')).status).toBe(401)
  })
  it('is noticed when it hangs up', async () => {
    const { id } = JSON.parse((await knock()).body) as { id: string }
    const wait = vi.spyOn(knocks, 'wait')
    const line = request({ host: '127.0.0.1', port: link.port, path: `/knock/${id}` })
    line.on('error', () => {})
    line.end()
    await until(() => wait.mock.calls.length > 0)
    line.destroy()
    expect(await wait.mock.results[0]!.value).toBe('wait')
  })
  it('is not a web page from somewhere else', async () => {
    const answer = await ask('POST', '/knock', { body: '{}', stranger: true, headers: { origin: 'http://evil.example' } })
    expect(answer.status).toBe(403)
    expect(knocks.asking()).toBeNull()
  })
})

describe('something copied', () => {
  const send = (body: string | Buffer): Promise<Answer> => ask('PUT', '/send?text', { body })
  const id = (answer: Answer): string => (JSON.parse(answer.body) as { id: string }).id

  it('goes up as a text, and never touches the disk', async () => {
    const one = id(await send('Grüße 👋\r\nhttps://example.com'))
    const two = id(await send('https://example.com'))
    expect((await ask('POST', '/lift', { body: JSON.stringify({ ids: [one, two] }) })).status).toBe(200)
    expect(lifted?.map(({ name, text, size, path }) => ({ name, text, size, path }))).toEqual([
      { name: 'Text', text: 'Grüße 👋\nhttps://example.com', size: 28, path: '' },
      { name: 'Link', text: 'https://example.com', size: 19, path: '' }
    ])
    expect(readdirSync(join(folder, 'inbox'))).toEqual([])
  })
  it('says whether it can be pasted, also to a phone that asks again', async () => {
    const one = id(await send('hello'))
    for (let time = 0; time < 2; time++) expect(JSON.parse((await ask('POST', '/swipe', { body: JSON.stringify({ ids: [one] }) })).body)).toEqual({ paste: true })
    expect(swiped).toEqual(['Text'])
  })
  it('is not empty and not a book', async () => {
    expect((await send('')).status).toBe(400)
    expect((await send(' \n\0 ')).status).toBe(400)
    expect((await send('a'.repeat(100_000))).status).toBe(200)
    expect((await send('a'.repeat(100_001))).status).toBe(413)
    expect((await send('a'.repeat(3_000_000))).status).toBe(413)
    expect((await ask('PUT', '/send?text', { body: 'hello', stranger: true })).status).toBe(401)
  })
  it('comes down to the phone that touched it, and is not a file to fetch', async () => {
    holding = [{ ...held('Text', ''), picture: false, text: 'hello' }]
    const { items } = JSON.parse((await ask('POST', '/catch')).body) as { items: object[] }
    expect(items).toEqual([{ id: 'one', name: 'Text', size: 4, picture: false, thumb: '', text: 'hello' }])
    expect((await ask('GET', '/file/one')).status).toBe(404)
    expect((await ask('GET', '/see/one')).status).toBe(404)
  })
})

describe('files nobody picks up', () => {
  // Before the door opens, so that its clock is the one that can be turned.
  const openAgain = async (): Promise<void> => {
    link.close()
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    await link.open(0)
  }
  afterEach(() => vi.useRealTimers())
  const send = async (): Promise<string> => (JSON.parse((await ask('PUT', '/send?name=film.mp4', { body: 'film' })).body) as { id: string }).id
  const lift = (id: string): Promise<Answer> => ask('POST', '/lift', { body: JSON.stringify({ ids: [id] }) })

  it('are thrown away after an hour, and the phone is told', async () => {
    await openAgain()
    const id = await send()
    vi.advanceTimersByTime(59 * 60_000)
    expect(readdirSync(join(folder, 'inbox'))).toEqual([`${id}.mp4`])
    vi.advanceTimersByTime(2 * 60_000)
    await until(() => readdirSync(join(folder, 'inbox')).length === 0)
    expect(readdirSync(join(folder, 'inbox'))).toEqual([])
    expect((await lift(id)).status).toBe(404)
  })
  it('are kept while a hand has them', async () => {
    await openAgain()
    const id = await send()
    vi.advanceTimersByTime(59 * 60_000)
    expect((await lift(id)).status).toBe(200)
    vi.advanceTimersByTime(5 * 60_000)
    await new Promise((done) => setTimeout(done, 50))
    expect(readdirSync(join(folder, 'inbox'))).toEqual([`${id}.mp4`])
  })
})

describe('listening', () => {
  it('hears at once, and again when something changes', async () => {
    const one = await phone()
    expect(one.heard()).toContain('data: {"holding":0}')
    expect(counts).toEqual([1])
    holding = [held()]
    link.push()
    await until(() => one.heard().includes('"holding":1'))
    expect(one.heard()).toContain('data: {"holding":1}')
    one.hangUp()
    await until(() => counts.length === 2)
    expect(counts).toEqual([1, 0])
  })
  it('is told when it is forgotten', async () => {
    const one = await phone()
    link.forgetPhones()
    await until(() => one.heard().includes('forgotten'))
    expect(one.heard()).toContain('event: forgotten')
  })
  it('says nothing more to a phone that was forgotten, even if its line is slow to close', async () => {
    await phone()
    await phone()
    const errors: unknown[] = []
    const caught = (error: unknown): void => void errors.push(error)
    process.prependListener('uncaughtException', caught)
    link.forgetPhones()
    expect(link.phones()).toBe(0)
    expect(counts.at(-1)).toBe(0)
    link.push()
    await new Promise((done) => setTimeout(done, 50))
    process.off('uncaughtException', caught)
    expect(errors).toEqual([])
  })
})
