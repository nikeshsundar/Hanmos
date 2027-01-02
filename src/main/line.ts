import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createServer, type Server } from 'node:https'
import type { Identity } from './cert'
import { bodyOf, failed, isAbout, json, refuse, say } from './http'
import type { Knocks } from './knock'
import { aboutFrom, type Phones } from './phones'

/** A phone that somebody at this PC has said yes to. */
export interface Linked {
  id: string
  name: string
  /** Of its key, and not the key itself: reading the settings does not make anybody this phone. */
  hash: string
}

export interface LineOptions {
  identity: Identity
  pin: string
  knocks: Knocks
  phones: Phones
  name(): string
  linked(): Linked[]
  /** Somebody has said yes to this one. */
  add(phone: Linked): void
  /** It does not want to be linked any more. */
  remove(id: string): void
  /** Sending a file or a text, as the page does it. */
  inside(request: IncomingMessage, answer: ServerResponse): Promise<void>
}

const hashOf = (key: string): string => createHash('sha256').update(key).digest('base64url')

/** What a linked phone may use of the page's own web server. */
const SENDING = /^(PUT \/send|(GET|PUT) \/send\/[\w-]{36}|POST \/(sending|unsend|swipe)|GET \/hello)$/

/**
 * The line to the Android app. Encrypted, unlike the page for browsers: a
 * browser would show a warning that scares people off, and the app can know this
 * PC by its certificate instead.
 *
 * Without a key a phone can do one thing here: ask to be linked, see knock.ts.
 */
export class Line {
  private server: Server | null = null
  port = 0

  constructor(private readonly options: LineOptions) {}

  async open(preferred: number): Promise<number> {
    for (const port of [preferred, 0]) {
      try {
        this.port = await this.listen(port)
        return this.port
      } catch (error) {
        if (port === 0 || !isAbout(error, 'EADDRINUSE', 'EACCES')) throw error
      }
    }
    return this.port
  }

  private listen(port: number): Promise<number> {
    return new Promise((resolve, reject) => {
      const { cert, key } = this.options.identity
      const server = createServer({ cert, key, minVersion: 'TLSv1.2' }, (request, answer) => {
        this.answer(request, answer).catch((error: unknown) => failed('Line', error, answer))
      })
      server.requestTimeout = 0
      // A phone that scrolls through its photos should not have to shake hands for each of them.
      server.keepAliveTimeout = 60_000
      server.once('error', reject)
      server.listen(port, '0.0.0.0', () => {
        server.off('error', reject)
        server.on('error', (error) => console.error('Line:', error))
        this.server = server
        const address = server.address()
        resolve(typeof address === 'object' && address ? address.port : port)
      })
    })
  }

  close(): void {
    this.options.phones.hangUp()
    this.server?.closeAllConnections()
    this.server?.close()
    this.server = null
  }

  private who(request: IncomingMessage): Linked | null {
    const [, id, key] = /^Hanmos ([\w-]{1,64})\.([\w-]{43})$/.exec(request.headers.authorization ?? '') ?? []
    const phone = this.options.linked().find((one) => one.id === id)
    if (!phone || !key) return null
    const [a, b] = [Buffer.from(phone.hash), Buffer.from(hashOf(key))]
    return a.length === b.length && timingSafeEqual(a, b) ? phone : null
  }

  private async answer(request: IncomingMessage, answer: ServerResponse): Promise<void> {
    answer.setHeader('Cache-Control', 'no-store')
    // The app never says where it comes from. Only a web page does, and none has any business here.
    if (request.headers.origin !== undefined) return say(answer, 403, 'Not from there')
    const { knocks, phones, pin } = this.options
    const what = `${request.method} ${(request.url ?? '/').split('?')[0]}`

    if (what === 'POST /link') {
      const { name } = await bodyOf(request)
      const first = knocks.begin(name, request.socket.remoteAddress ?? '')
      return first ? json(answer, 200, first) : say(answer, 429, 'Not now')
    }
    const knock = /^(GET|POST) \/link\/([\w-]{36})$/.exec(what)
    if (knock?.[1] === 'POST') {
      const { nonce } = await bodyOf(request)
      const mine = knocks.meet(knock[2]!, nonce, pin)
      return mine ? json(answer, 200, { nonce: mine }) : say(answer, 410, 'Too late')
    }
    if (knock) return this.waitFor(knock[2]!, answer)

    const phone = this.who(request)
    if (!phone) return say(answer, 401, 'Connect again')

    if (what === 'POST /line') {
      const about = aboutFrom(await bodyOf(request))
      answer.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8' })
      answer.write(`${JSON.stringify({ pc: this.options.name() })}\n`)
      // Windows asks now and then whether the phone is still there. Often enough to notice, and too seldom to wear it out.
      request.socket.setKeepAlive(true, 5 * 60_000)
      return phones.joined(phone.id, answer, about)
    }
    if (what === 'POST /say') {
      // It is not on the line: then it should know, and call again.
      if (!phones.about(phone.id)) return say(answer, 409, 'You are not on the line')
      phones.heard(phone.id, await bodyOf(request))
      return json(answer, 200, {})
    }
    const reply = /^POST \/reply\/([\w-]{36})$/.exec(what)
    if (reply) {
      // Nothing for half a minute, and it has gone.
      request.setTimeout(30_000, () => request.destroy())
      const read = new Promise<void>((resolve) => request.once('close', resolve))
      if (!phones.replied(phone.id, reply[1]!, request)) return refuse(request, answer, 410, 'Nobody wants it any more')
      await read
      if (request.complete) json(answer, 200, {})
      return
    }
    const clip = /^GET \/clip\/([\w-]{36})$/.exec(what)
    if (clip) {
      const picture = phones.picture(clip[1]!)
      if (!picture) return say(answer, 404, 'Something else has been copied since')
      answer.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': picture.length }).end(picture)
      return
    }
    if (what === 'POST /bye') {
      this.options.remove(phone.id)
      return json(answer, 200, {})
    }
    if (SENDING.test(what)) return this.options.inside(request, answer)
    say(answer, 404, 'Nothing here')
  }

  /** The only place that gives a key away: a new one for each phone, and only after a yes at this PC. */
  private async waitFor(id: string, answer: ServerResponse): Promise<void> {
    const left = new AbortController()
    answer.once('close', () => left.abort())
    const reply = await this.options.knocks.wait(id, left.signal)
    if (reply === 'wait') return json(answer, 200, {})
    if (reply !== 'yes') return say(answer, reply === 'no' ? 403 : 410, reply === 'no' ? 'No' : 'Nobody answered')
    const key = randomBytes(32).toString('base64url')
    // Under the same name if it missed the answer and asks again, so there is never one phone too many.
    const phone = { id, name: this.options.knocks.named(id), hash: hashOf(key) }
    this.options.add(phone)
    json(answer, 200, { phone: phone.id, key, pc: this.options.name() })
  }
}
