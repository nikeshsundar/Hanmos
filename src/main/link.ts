import { randomUUID, timingSafeEqual } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile, rm, stat } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { extname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import type { Item } from '../shared/carry'
import { pictureType, safeName, splitName } from '../shared/names'
import { LONGEST_TEXT, plain, textName } from '../shared/words'
import { Arrival, roomIn } from './arrival'
import { bodyOf, failed, isAbout, json, refuse, say } from './http'
import type { Knock, Reply } from './knock'

/** A file together with where it is. The place never leaves this PC. A text has none. */
export interface Held extends Item {
  path: string
}

export interface LinkOptions {
  /** The folder with phone.html and assets/ in it. */
  pages: string
  /** Where files from the phone wait until they are dropped. */
  inbox(): string
  /** Something begins to move (1), or has ended (-1). Not the time for the PC to fall asleep. */
  busy(by: 1 | -1): void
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
  /** The port of the encrypted line, or 0 if there is none. */
  line(): number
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
/** Not a byte for this long, and the phone has gone. It can go on later. */
const SILENT_MS = 30_000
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

/** A file the phone is still sending, or will go on with. */
interface Coming {
  name: string
  /** What the phone thinks. -1 if it does not know. */
  size: number
  arrival: Arrival
  until: number
  /** There was no room for the rest of it. */
  full: boolean
}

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
  /** [open]: how many times it is being fetched right now. */
  private given = new Map<string, { item: Held; until: number; open: number }>()
  private coming = new Map<string, Coming>()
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
        this.answer(request, answer).catch((error: unknown) => failed('Link', error, answer))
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
    for (const [id, { until, open }] of this.given) if (until < now && open === 0) this.given.delete(id)
    // The first of several long films waits for the last one.
    if ([...this.coming.values()].some(({ arrival }) => arrival.going)) for (const one of [...this.coming.values(), ...this.sent.values()]) one.until = now + SENT_MS
    for (const [id, { until }] of this.coming) if (until < now) this.drop(id).catch((error: unknown) => console.error('Link:', error))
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
    if (!this.options.hosts().includes(request.headers.host ?? '')) return say(answer, 421, 'Not here')
    const origin = request.headers.origin
    if (origin !== undefined && origin !== `http://${request.headers.host}`) return say(answer, 403, 'Not from there')

    const url = new URL(request.url ?? '/', 'http://hanmos')
    const what = `${request.method} ${url.pathname}`

    if (what === 'GET /') return this.page(answer, 'phone.html')
    const asset = /^GET \/assets\/([\w-]+(?:\.[\w-]+)*\.(?:js|css|jpg|bin|woff2))$/.exec(what)
    if (asset) {
      // Their names change whenever they do, so a phone needs each one once.
      answer.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
      return this.page(answer, join('assets', asset[1]!))
    }
    // Where the app finds its own, encrypted way in, after scanning the code. See line.ts.
    if (what === 'GET /line') return json(answer, 200, { line: this.options.line() })
    if (what === 'POST /pair') return this.pair(request, answer)
    if (what === 'POST /knock') return this.knock(request, answer)
    const knock = /^GET \/knock\/([\w-]{36})$/.exec(what)
    if (knock) return this.waitFor(knock[1]!, answer)

    if (!this.knows(request)) return say(answer, 401, 'Scan the code on your PC')
    return this.inside(request, answer)
  }

  /** For those who may come in. Whoever calls this has made sure of that. */
  async inside(request: IncomingMessage, answer: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? '/', 'http://hanmos')
    const what = `${request.method} ${url.pathname}`
    if (what === 'GET /events') return this.listenIn(request, answer)
    if (what === 'POST /catch') {
      const items = this.options.caught()
      if (!items) return json(answer, 409, { items: [] })
      const until = Date.now() + GIVEN_MS
      for (const item of items) this.given.set(item.id, { item, until, open: 0 })
      return json(answer, 200, { items: items.map(({ path: _path, ...item }) => item) })
    }
    if (what === 'PUT /send') {
      if (url.searchParams.has('text')) return this.read(request, answer)
      return this.receive(request, answer, url.searchParams.get('name') ?? '')
    }
    if (what === 'POST /sending') return this.expect(request, answer)
    const coming = /^(GET|PUT) \/send\/([\w-]{36})$/.exec(what)
    if (coming?.[1] === 'GET') return this.soFar(answer, coming[2]!)
    if (coming) return this.goOn(request, answer, coming[2]!, Number(url.searchParams.get('from') ?? 0))
    if (what === 'POST /unsend') {
      for (const id of await this.ids(request)) await this.drop(id as string)
      return json(answer, 200, {})
    }
    if (what === 'POST /lift') return this.lift(request, answer)
    if (what === 'POST /swipe') return this.swipe(request, answer)
    if (what === 'GET /hello') return json(answer, 200, { pc: this.options.name() })
    if (what === 'POST /letgo') {
      this.options.letGo()
      return json(answer, 200, {})
    }
    const wanted = /^GET \/(file|see)\/([\w-]+)$/.exec(what)
    if (wanted) return this.hand(request, answer, wanted[2]!, wanted[1] === 'see')
    say(answer, 404, 'Nothing here')
  }

  private async page(answer: ServerResponse, name: string): Promise<void> {
    try {
      const body = await readFile(join(this.options.pages, name))
      answer.writeHead(200, { 'Content-Type': TYPES[extname(name)] ?? 'text/plain', 'Content-Security-Policy': POLICY }).end(body)
    } catch (error) {
      if (!isAbout(error, 'ENOENT')) throw error
      answer.setHeader('Cache-Control', 'no-store')
      say(answer, 404, 'Nothing here')
    }
  }

  private async pair(request: IncomingMessage, answer: ServerResponse): Promise<void> {
    const { key, app } = await bodyOf(request)
    if (typeof key !== 'string' || !same(key, this.options.key())) return say(answer, 401, 'Scan the code on your PC')
    // Not Secure: there is no https on a home network without a scary warning.
    answer.setHeader('Set-Cookie', `${COOKIE}=${key}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000`)
    if (app === true) this.options.appJoined()
    json(answer, 200, { pc: this.options.name() })
  }

  private async knock(request: IncomingMessage, answer: ServerResponse): Promise<void> {
    const { name } = await bodyOf(request)
    const one = this.options.knock(name, request.socket.remoteAddress ?? '')
    if (!one) return say(answer, 429, 'Not now')
    json(answer, 200, { id: one.id, number: one.number })
  }

  /** The only place that gives the key away, and only after a yes at this PC. */
  private async waitFor(id: string, answer: ServerResponse): Promise<void> {
    const left = new AbortController()
    answer.once('close', () => left.abort())
    const reply = await this.options.waitFor(id, left.signal)
    if (reply === 'yes') return json(answer, 200, { key: this.options.key(), pc: this.options.name() })
    if (reply === 'wait') return json(answer, 200, {})
    say(answer, reply === 'no' ? 403 : 410, reply === 'no' ? 'No' : 'Nobody answered')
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

  private async hand(request: IncomingMessage, answer: ServerResponse, id: string, toLookAt: boolean): Promise<void> {
    const one = this.given.get(id)
    const item = one?.item
    const type = item && pictureType(item.name)
    if (!item?.path || (toLookAt && !type)) return say(answer, 404, 'That one is gone')
    let [size, changed] = [0, 0]
    try {
      ;({ size, mtimeMs: changed } = await stat(item.path))
    } catch {
      return say(answer, 404, 'That file has been moved or deleted')
    }
    // With these a browser can go on where the Wi-Fi dropped, as long as it is still the same file.
    const mark = `"${size}-${Math.round(changed)}"`
    const { range, 'if-range': same = mark } = request.headers
    const [, from, to] = (same === mark && /^bytes=(\d{1,15})-(\d{0,15})$/.exec(range ?? '')) || []
    const [first, last] = [Number(from ?? 0), Math.min(to ? Number(to) : Infinity, size - 1)]
    answer.setHeader('Accept-Ranges', 'bytes')
    answer.setHeader('ETag', mark)
    if (from !== undefined && first > last) {
      answer.setHeader('Content-Range', `bytes */${size}`)
      return say(answer, 416, 'There is no more of it')
    }
    const plain = item.name.replace(/[^\x20-\x7e]|["\\%]/g, '_')
    answer.writeHead(from === undefined ? 200 : 206, {
      'Content-Type': toLookAt ? type! : 'application/octet-stream',
      'Content-Length': last - first + 1,
      ...(from === undefined ? {} : { 'Content-Range': `bytes ${first}-${last}/${size}` }),
      'Content-Disposition': toLookAt
        ? 'inline'
        : `attachment; filename="${plain}"; filename*=UTF-8''${encodeURIComponent(item.name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`
    })
    // Exactly as many bytes as promised, even if the file is still growing.
    if (size === 0) return void answer.end()
    one!.open++
    this.options.busy(1)
    try {
      await pipeline(createReadStream(item.path, { start: first, end: last, highWaterMark: 1 << 18 }), answer)
    } finally {
      this.options.busy(-1)
      one!.open--
      // Long enough to go on with it, if that was not all.
      one!.until = Math.max(one!.until, Date.now() + GIVEN_MS)
    }
  }

  // ---- Files coming in --------------------------------------------------------

  /** What is free, without what is being filled right now. */
  private async room(): Promise<number> {
    const promised = [...this.coming.values()].reduce((sum, { size, arrival }) => sum + (arrival.going ? Math.max(size - arrival.have, 0) : 0), 0)
    return Math.max((await roomIn(this.options.inbox())) - promised, 0)
  }

  private begin(name: string, size: number): string {
    const id = randomUUID()
    const safe = safeName(name)
    // Keeps its ending, or Windows would not know how to draw a small picture of it.
    const arrival = new Arrival(join(this.options.inbox(), id + splitName(safe).ending))
    this.coming.set(id, { name: safe, size, arrival, until: Date.now() + SENT_MS, full: false })
    return id
  }

  /** What the phone is about to send. Better to hear now that there is no room than after an hour. */
  private async expect(request: IncomingMessage, answer: ServerResponse): Promise<void> {
    const { files } = await bodyOf(request, 50_000)
    const all = (Array.isArray(files) ? files : []).slice(0, MOST_ITEMS).map((one: unknown) => {
      const { name, size } = (one ?? {}) as { name?: unknown; size?: unknown }
      return { name: typeof name === 'string' ? name : '', size: typeof size === 'number' && size >= 0 ? size : -1 }
    })
    if (all.length === 0) return say(answer, 400, 'Nothing in it')
    for (const [id, { full }] of this.coming) if (full) this.coming.delete(id)
    // Half of it may be here from before the phone was restarted. If it only looks the same, [Arrival] will notice.
    const known = new Set<string>()
    for (const { name, size } of all) {
      const [id] = [...this.coming].find(([one, was]) => size > 0 && was.size === size && was.name === safeName(name) && !was.arrival.going && !known.has(one)) ?? []
      known.add(id ?? randomUUID())
    }
    const ids = [...known]
    const needs = all.reduce((sum, { size }, i) => sum + Math.max(size - (this.coming.get(ids[i]!)?.arrival.have ?? 0), 0), 0)
    const free = await this.room()
    if (needs > free) return json(answer, 507, { free, needs })
    json(answer, 200, { ids: all.map(({ name, size }, i) => (this.coming.has(ids[i]!) ? ids[i]! : this.begin(name, size))) })
  }

  /** How much of it is here. Whoever asks is not sending it just now. */
  private async soFar(answer: ServerResponse, id: string): Promise<void> {
    const there = this.sent.get(id)
    if (there || this.landed.has(id)) return json(answer, 200, { have: there?.item.size ?? 0, done: true })
    const one = this.coming.get(id)
    if (!one) return say(answer, 404, 'That one is gone')
    if (one.full) return json(answer, 507, { free: await this.room() })
    await one.arrival.stop()
    json(answer, 200, { have: one.arrival.have, done: this.sent.has(id) })
  }

  private async goOn(request: IncomingMessage, answer: ServerResponse, id: string, from: number): Promise<void> {
    // The last byte came in while the phone was asking how much there is.
    if (this.sent.has(id) || this.landed.has(id)) return json(answer, 200, { id })
    const one = this.coming.get(id)
    if (!one || !Number.isSafeInteger(from) || from < 0) return refuse(request, answer, 404, 'That one is gone')
    if (one.full) return refuse(request, answer, 507, 'There is no room for it')
    request.setTimeout(SILENT_MS, () => request.destroy())
    this.options.busy(1)
    try {
      const whole = await one.arrival.add(request, from, () => (one.until = Date.now() + SENT_MS))
      if (!whole) return refuse(request, answer, 409, 'That does not belong to what is here')
    } catch (error) {
      if (isAbout(error, 'ENOSPC', 'EFBIG', 'EDQUOT')) {
        // Half a film is of no use, and somebody needs the room.
        one.full = true
        await one.arrival.remove()
        return refuse(request, answer, 507, 'There is no room for it')
      }
      throw error
    } finally {
      this.options.busy(-1)
    }
    // Nobody wants it any more.
    if (this.coming.get(id) !== one) return say(answer, 404, 'That one is gone')
    this.coming.delete(id)
    const { name, arrival } = one
    this.sent.set(id, { item: { id, name, size: arrival.have, picture: pictureType(name) !== null, thumb: '', path: arrival.path }, until: Date.now() + SENT_MS })
    json(answer, 200, { id })
  }

  /** All of it at once, or not at all. */
  private async receive(request: IncomingMessage, answer: ServerResponse, name: string): Promise<void> {
    const size = Number(request.headers['content-length'] ?? -1)
    if (size > (await this.room())) return refuse(request, answer, 507, 'There is no room for it')
    const id = this.begin(name, size)
    try {
      await this.goOn(request, answer, id, 0)
    } finally {
      if (this.coming.has(id)) await this.drop(id)
    }
  }

  /** The phone does not want it on this PC any more, or has forgotten about it. */
  private async drop(id: string): Promise<void> {
    const [one, there] = [this.coming.get(id), this.sent.get(id)]
    this.coming.delete(id)
    this.sent.delete(id)
    await one?.arrival.remove()
    if (there?.item.path) await rm(there.item.path, { force: true })
  }

  /** Something copied on the phone. It never touches the disk. */
  private async read(request: IncomingMessage, answer: ServerResponse): Promise<void> {
    let text = ''
    // Read to the end even if it is too long. Hanging up halfway would look like bad Wi-Fi.
    for await (const chunk of request.setEncoding('utf8')) if (text.length <= LONGEST_TEXT) text += chunk as string
    if (text.length > LONGEST_TEXT) return say(answer, 413, 'Too long')
    text = plain(text)
    if (!text.trim()) return say(answer, 400, 'Nothing in it')
    const id = randomUUID()
    this.sent.set(id, { item: { id, name: textName(text), size: text.length, picture: false, thumb: '', text, path: '' }, until: Date.now() + SENT_MS })
    json(answer, 200, { id })
  }

  private async ids(request: IncomingMessage): Promise<unknown[]> {
    const { ids } = await bodyOf(request)
    return Array.isArray(ids) ? ids.slice(0, MOST_ITEMS) : []
  }

  private async lift(request: IncomingMessage, answer: ServerResponse): Promise<void> {
    const wanted = await this.ids(request)
    const found = wanted.flatMap((id) => this.sent.get(id as string) ?? [])
    if (found.length === 0) return json(answer, 404, {})
    if (!this.options.lifted(found.map(({ item }) => item))) return json(answer, 409, {})
    // Not to be thrown away while it is in the hand.
    for (const one of found) one.until = Date.now() + SENT_MS
    json(answer, 200, {})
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
    if (wanted.length === 0 || !wanted.every((id) => this.sent.has(id) || this.landed.has(id))) return json(answer, 404, {})
    const items = wanted.flatMap((id) => this.sent.get(id)?.item ?? [])
    // Nothing left to do: it asks because it missed the answer.
    const done = items.length > 0 ? await this.options.swiped(items) : { paste: this.pasted }
    if (!done) return json(answer, 507, {})
    this.pasted = done.paste
    json(answer, 200, done)
  }

  /** Landed on the PC, so there is nothing left here to pick up again. */
  forget(items: Held[]): void {
    for (const { id } of items) {
      this.sent.delete(id)
      this.landed.set(id, Date.now() + SENT_MS)
    }
  }
}
