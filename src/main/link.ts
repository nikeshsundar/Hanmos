import { randomUUID, timingSafeEqual } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { readFile, rm, stat } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { extname, join } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { LARGEST, type Item } from '../shared/carry'
import { pictureType, safeName, splitName } from '../shared/names'
import { LONGEST_TEXT, plain, textName } from '../shared/words'
import type { Knock, Reply } from './knock'

/** A file together with where it is. The place never leaves this PC. A text has none. */
export interface Held extends Item {
  path: string
}

export interface LinkOptions {
  /** The folder with phone.html and assets/ in it. */
  pages: string
  /** Where files from the phone wait until they are dropped. */
  inbox: string
  /** The secret in the QR code. Asked for each time: it can be changed. */
  key(): string
  /** The addresses this PC answers to. Anything else is another site pretending. */
  hosts(): string[]
  /** What the phone's page should be showing. */
  state(): unknown
  /** A hand touched the phone. What was it holding? */
  caught(): Held[] | null
  /** A hand picked these up from the phone. False if it was already full. */
  lifted(items: Held[]): boolean
  /** The phone changed its mind. */
  letGo(): void
  /** Swiped off the phone's screen: no hand comes into it. Null if they could not all be saved. */
  swiped(items: Held[]): Promise<{ paste: boolean } | null>
  /** What the phone may call this PC. */
  name(): string
  /** A phone without the key asks to be let in. Null: not now. */
  knock(name: unknown, from: string): Knock | null
  /** What the person at this PC said to that. */
  waitFor(id: string, left: AbortSignal): Promise<Reply>
  /** The Android app has scanned the code. It does not listen, so nothing else would say so. */
  appJoined(): void
  /** How many phones are listening. */
  phones(count: number): void
}

const COOKIE = 'hanmos'
/** A slow phone still gets its file, and nothing stays up for grabs all day. */
const GIVEN_MS = 10 * 60_000
/** A file sent up and never picked up. After this the phone is told it has gone cold. */
const SENT_MS = 60 * 60_000
const MOST_ITEMS = 20
const BEAT_MS = 15_000

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.bin': 'application/octet-stream',
  '.woff2': 'font/woff2'
}

const POLICY =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"

function same(a: string, b: string): boolean {
  const [x, y] = [Buffer.from(a), Buffer.from(b)]
  return x.length === y.length && timingSafeEqual(x, y)
}

const isAbout = (error: unknown, ...codes: string[]): boolean =>
  codes.includes((error as NodeJS.ErrnoException | null)?.code ?? '')

/**
 * The small web server the phone talks to, over the Wi-Fi both are on.
 *
 * The page itself is for anyone, and so is knocking. Everything after that needs
 * the key, from the QR code or from a yes at this PC, and only what a hand has dropped on the phone can be fetched: there is
 * no address here that lists or opens anything else on the PC.
 */
export class Link {
  private server: Server | null = null
  private listeners = new Set<ServerResponse>()
  private given = new Map<string, { item: Held; until: number }>()
  private sent = new Map<string, { item: Held; until: number }>()
  /** Saved on this PC, by id and until when that is remembered. A phone that missed the answer asks again. */
  private landed = new Map<string, number>()
  /** The swipe that is being saved now. */
  private saving: Promise<unknown> = Promise.resolve()
  /** Whether the last one swiped can be pasted on this PC. */
  private pasted = false
  private beat: NodeJS.Timeout | null = null
  port = 0

  constructor(private readonly options: LinkOptions) {}

  /** Tries the port it had last time first, so a phone's open page still works. */
  async open(preferred: number): Promise<number> {
    for (const port of [preferred, 0]) {
      try {
        this.port = await this.listen(port)
        this.beat = setInterval(() => this.keepAlive(), BEAT_MS)
        return this.port
      } catch (error) {
        if (port === 0 || !isAbout(error, 'EADDRINUSE', 'EACCES')) throw error
      }
    }
    return this.port
  }

  private listen(port: number): Promise<number> {
    return new Promise((resolve, reject) => {
      const server = createServer((request, answer) => {
        this.answer(request, answer).catch((error: unknown) => {
          if (!isAbout(error, 'ERR_STREAM_PREMATURE_CLOSE', 'ECONNRESET', 'ERR_STREAM_DESTROYED')) console.error('Link:', error)
          if (!answer.headersSent) this.say(answer, 500, 'Something went wrong')
          else answer.destroy()
        })
      })
      // A long video over slow Wi-Fi takes as long as it takes.
      server.requestTimeout = 0
      server.once('error', reject)
      server.listen(port, '0.0.0.0', () => {
        server.off('error', reject)
        server.on('error', (error) => console.error('Link:', error))
        this.server = server
        const address = server.address()
        resolve(typeof address === 'object' && address ? address.port : port)
      })
    })
  }

  close(): void {
    if (this.beat) clearInterval(this.beat)
    for (const one of this.listeners) one.destroy()
    this.listeners.clear()
    this.server?.closeAllConnections()
    this.server?.close()
    this.server = null
  }

  phones(): number {
    return this.listeners.size
  }

  /** Tells every phone what to show now. */
  push(): void {
    this.tell(`data: ${JSON.stringify(this.options.state())}\n\n`)
  }

  private tell(text: string): void {
    // Writing to a line that is closing is an error nobody catches, and stops the app.
    for (const one of this.listeners) if (!one.writableEnded && !one.destroyed) one.write(text)
  }

  /** Every phone has to scan again. */
  forgetPhones(): void {
    const all = [...this.listeners]
    // Gone from here at once. The line to a phone that is asleep can take minutes to close.
    this.listeners.clear()
    this.given.clear()
    for (const one of all) one.end('event: forgotten\ndata: {}\n\n')
    if (all.length > 0) this.options.phones(0)
  }

  private keepAlive(): void {
    this.tell(': still here\n\n')
    const now = Date.now()
    for (const [id, { until }] of this.given) if (until < now) this.given.delete(id)
    for (const [id, until] of this.landed) if (until < now) this.landed.delete(id)
    for (const [id, { item, until }] of this.sent) {
      if (until >= now) continue
      this.sent.delete(id)
      if (item.path) rm(item.path, { force: true }).catch((error: unknown) => console.error('Link:', error))
    }
  }

  // ---- Answering ------------------------------------------------------------

  private async answer(request: IncomingMessage, answer: ServerResponse): Promise<void> {
    answer.setHeader('X-Content-Type-Options', 'nosniff')
    answer.setHeader('Referrer-Policy', 'no-referrer')
    answer.setHeader('Cache-Control', 'no-store')

    // A web page elsewhere can point its own name at this address and have the
    // browser ask on its behalf. The name it used gives it away.
    if (!this.options.hosts().includes(request.headers.host ?? '')) return this.say(answer, 421, 'Not here')
    const origin = request.headers.origin
    if (origin !== undefined && origin !== `http://${request.headers.host}`) return this.say(answer, 403, 'Not from there')

    const url = new URL(request.url ?? '/', 'http://hanmos')
    const what = `${request.method} ${url.pathname}`

    if (what === 'GET /') return this.page(answer, 'phone.html')
    const asset = /^GET \/assets\/([\w-]+(?:\.[\w-]+)*\.(?:js|css|jpg|bin|woff2))$/.exec(what)
    if (asset) {
      // Their names change whenever they do, so a phone needs each one once.
      answer.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
      return this.page(answer, join('assets', asset[1]!))
    }
    if (what === 'POST /pair') return this.pair(request, answer)
    if (what === 'POST /knock') return this.knock(request, answer)
    const knock = /^GET \/knock\/([\w-]{36})$/.exec(what)
    if (knock) return this.waitFor(knock[1]!, answer)

    if (!this.knows(request)) return this.say(answer, 401, 'Scan the code on your PC')

    if (what === 'GET /events') return this.listenIn(request, answer)
    if (what === 'POST /catch') {
      const items = this.options.caught()
      if (!items) return this.json(answer, 409, { items: [] })
      const until = Date.now() + GIVEN_MS
      for (const item of items) this.given.set(item.id, { item, until })
      return this.json(answer, 200, { items: items.map(({ path: _path, ...item }) => item) })
    }
    if (what === 'PUT /send') {
      if (url.searchParams.has('text')) return this.read(request, answer)
      return this.receive(request, answer, url.searchParams.get('name') ?? '')
    }
    if (what === 'POST /lift') return this.lift(request, answer)
    if (what === 'POST /swipe') return this.swipe(request, answer)
    if (what === 'GET /hello') return this.json(answer, 200, { pc: this.options.name() })
    if (what === 'POST /letgo') {
      this.options.letGo()
      return this.json(answer, 200, {})
    }
    const wanted = /^GET \/(file|see)\/([\w-]+)$/.exec(what)
    if (wanted) return this.hand(answer, wanted[2]!, wanted[1] === 'see')
    this.say(answer, 404, 'Nothing here')
  }

  private say(answer: ServerResponse, status: number, text: string): void {
    answer.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' }).end(text)
  }

  private json(answer: ServerResponse, status: number, value: unknown): void {
    answer.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(value))
  }

  private async page(answer: ServerResponse, name: string): Promise<void> {
    try {
      const body = await readFile(join(this.options.pages, name))
      answer.writeHead(200, { 'Content-Type': TYPES[extname(name)] ?? 'text/plain', 'Content-Security-Policy': POLICY }).end(body)
    } catch (error) {
      if (!isAbout(error, 'ENOENT')) throw error
      answer.setHeader('Cache-Control', 'no-store')
      this.say(answer, 404, 'Nothing here')
    }
  }

  private async body(request: IncomingMessage): Promise<Record<string, unknown>> {
    let text = ''
    for await (const chunk of request.setEncoding('utf8')) {
      text += chunk as string
      if (text.length > 10_000) return {}
    }
    try {
      const value: unknown = JSON.parse(text)
      return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {}
    } catch {
      return {}
    }
  }

  private async pair(request: IncomingMessage, answer: ServerResponse): Promise<void> {
    const { key, app } = await this.body(request)
    if (typeof key !== 'string' || !same(key, this.options.key())) return this.say(answer, 401, 'Scan the code on your PC')
    // Not Secure: there is no https on a home network without a scary warning.
    answer.setHeader('Set-Cookie', `${COOKIE}=${key}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000`)
    if (app === true) this.options.appJoined()
    this.json(answer, 200, { pc: this.options.name() })
  }

  private async knock(request: IncomingMessage, answer: ServerResponse): Promise<void> {
    const { name } = await this.body(request)
    const one = this.options.knock(name, request.socket.remoteAddress ?? '')
    if (!one) return this.say(answer, 429, 'Not now')
    this.json(answer, 200, { id: one.id, number: one.number })
  }

  /** The only place that gives the key away, and only after a yes at this PC. */
  private async waitFor(id: string, answer: ServerResponse): Promise<void> {
    const left = new AbortController()
    answer.once('close', () => left.abort())
    const reply = await this.options.waitFor(id, left.signal)
    if (reply === 'yes') return this.json(answer, 200, { key: this.options.key(), pc: this.options.name() })
    if (reply === 'wait') return this.json(answer, 200, {})
    this.say(answer, reply === 'no' ? 403 : 410, reply === 'no' ? 'No' : 'Nobody answered')
  }

  private knows(request: IncomingMessage): boolean {
    const cookies = (request.headers.cookie ?? '').split(';').map((one) => one.trim())
    return cookies.some((one) => one.startsWith(`${COOKIE}=`) && same(one.slice(COOKIE.length + 1), this.options.key()))
  }

  private listenIn(request: IncomingMessage, answer: ServerResponse): void {
    answer.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', Connection: 'keep-alive' })
    answer.write(`retry: 1500\ndata: ${JSON.stringify(this.options.state())}\n\n`)
    this.listeners.add(answer)
    this.options.phones(this.listeners.size)
    request.on('close', () => {
      if (this.listeners.delete(answer)) this.options.phones(this.listeners.size)
    })
  }

  private async hand(answer: ServerResponse, id: string, toLookAt: boolean): Promise<void> {
    const item = this.given.get(id)?.item
    const type = item && pictureType(item.name)
    if (!item?.path || (toLookAt && !type)) return this.say(answer, 404, 'That one is gone')
    let size: number
    try {
      size = (await stat(item.path)).size
    } catch {
      return this.say(answer, 404, 'That file has been moved or deleted')
    }
    const plain = item.name.replace(/[^\x20-\x7e]|["\\%]/g, '_')
    answer.writeHead(200, {
      'Content-Type': toLookAt ? type! : 'application/octet-stream',
      'Content-Length': size,
      'Content-Disposition': toLookAt
        ? 'inline'
        : `attachment; filename="${plain}"; filename*=UTF-8''${encodeURIComponent(item.name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`
    })
    // Exactly as many bytes as promised, even if the file is still growing.
    if (size === 0) return void answer.end()
    await pipeline(createReadStream(item.path, { end: size - 1 }), answer)
  }

  private async receive(request: IncomingMessage, answer: ServerResponse, name: string): Promise<void> {
    if (Number(request.headers['content-length'] ?? 0) > LARGEST) return this.say(answer, 413, 'Too big')
    const id = randomUUID()
    const safe = safeName(name)
    // Keeps its ending, or Windows would not know how to draw a small picture of it.
    const path = join(this.options.inbox, id + splitName(safe).ending)
    let size = 0
    const count = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        size += chunk.length
        done(size > LARGEST ? new Error('Too big') : null, chunk)
      }
    })
    try {
      await pipeline(request, count, createWriteStream(path, { flags: 'wx' }))
    } catch (error) {
      await rm(path, { force: true })
      throw error
    }
    this.sent.set(id, { item: { id, name: safe, size, picture: pictureType(safe) !== null, thumb: '', path }, until: Date.now() + SENT_MS })
    this.json(answer, 200, { id })
  }

  /** Something copied on the phone. It never touches the disk. */
  private async read(request: IncomingMessage, answer: ServerResponse): Promise<void> {
    let text = ''
    // Read to the end even if it is too long. Hanging up halfway would look like bad Wi-Fi.
    for await (const chunk of request.setEncoding('utf8')) if (text.length <= LONGEST_TEXT) text += chunk as string
    if (text.length > LONGEST_TEXT) return this.say(answer, 413, 'Too long')
    text = plain(text)
    if (!text.trim()) return this.say(answer, 400, 'Nothing in it')
    const id = randomUUID()
    this.sent.set(id, { item: { id, name: textName(text), size: text.length, picture: false, thumb: '', text, path: '' }, until: Date.now() + SENT_MS })
    this.json(answer, 200, { id })
  }

  private async ids(request: IncomingMessage): Promise<unknown[]> {
    const { ids } = await this.body(request)
    return Array.isArray(ids) ? ids.slice(0, MOST_ITEMS) : []
  }

  private async lift(request: IncomingMessage, answer: ServerResponse): Promise<void> {
    const wanted = await this.ids(request)
    const found = wanted.flatMap((id) => this.sent.get(id as string) ?? [])
    if (found.length === 0) return this.json(answer, 404, {})
    if (!this.options.lifted(found.map(({ item }) => item))) return this.json(answer, 409, {})
    // Not to be thrown away while it is in the hand.
    for (const one of found) one.until = Date.now() + SENT_MS
    this.json(answer, 200, {})
  }

  private async swipe(request: IncomingMessage, answer: ServerResponse): Promise<void> {
    const wanted = [...new Set(await this.ids(request))] as string[]
    // One after the other: a phone that stopped waiting asks again while the first is still being copied.
    const before = this.saving
    const now = before.then(() => this.save(wanted, answer))
    this.saving = now.catch(() => {})
    return now
  }

  private async save(wanted: string[], answer: ServerResponse): Promise<void> {
    // Part of it gone cold is all of it gone cold, or the phone would say that everything arrived.
    if (wanted.length === 0 || !wanted.every((id) => this.sent.has(id) || this.landed.has(id))) return this.json(answer, 404, {})
    const items = wanted.flatMap((id) => this.sent.get(id)?.item ?? [])
    // Nothing left to do: it asks because it missed the answer.
    const done = items.length > 0 ? await this.options.swiped(items) : { paste: this.pasted }
    if (!done) return this.json(answer, 507, {})
    this.pasted = done.paste
    this.json(answer, 200, done)
  }

  /** Landed on the PC, so there is nothing left here to pick up again. */
  forget(items: Held[]): void {
    for (const { id } of items) {
      this.sent.delete(id)
      this.landed.set(id, Date.now() + SENT_MS)
    }
  }
}
