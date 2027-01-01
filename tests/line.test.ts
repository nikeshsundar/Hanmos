import { createHash, randomBytes } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import { Agent, request } from 'node:https'
import type { TLSSocket } from 'node:tls'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { newIdentity, pinOf } from '../src/main/cert'
import { textOf } from '../src/main/http'
import { Knocks, numberOf, promiseOf } from '../src/main/knock'
import { Line, type Linked } from '../src/main/line'
import { NoAnswer, Phones } from '../src/main/phones'
import { dayText, lengthText, photosFrom } from '../src/shared/gallery'

const me = newIdentity()
const pin = pinOf(me.cert)
const PHONE = { id: 'phone-1', key: 'k'.repeat(43) }
const until = async (is: () => unknown): Promise<void> => {
  for (let i = 0; i < 300 && !is(); i++) await new Promise((done) => setTimeout(done, 5))
  expect(is()).toBeTruthy()
}

let line: Line
let knocks: Knocks
let phones: Phones
let linked: Linked[]
let changed: number
let fresh: string[]
let inside: string[]
let agent: Agent

beforeEach(async () => {
  ;[changed, fresh, inside] = [0, [], []]
  linked = [{ id: PHONE.id, name: 'Pixel 8', hash: createHash('sha256').update(PHONE.key).digest('base64url') }]
  knocks = new Knocks(() => {})
  phones = new Phones(() => changed++, (id) => fresh.push(id))
  agent = new Agent({ keepAlive: true, maxCachedSessions: 0 })
  line = new Line({
    identity: me,
    pin,
    knocks,
    phones,
    name: () => 'MY-PC',
    linked: () => linked,
    add: (one) => (linked = [...linked.filter(({ id }) => id !== one.id), one]),
    remove: (id) => (linked = linked.filter((one) => one.id !== id)),
    inside: async (asked, answer) => {
      inside.push(`${asked.method} ${asked.url}`)
      answer.end('{}')
    }
  })
  await line.open(0)
})
afterEach(() => {
  agent.destroy()
  line.close()
})

type Said = { status: number; text: string; pin: string }
interface How { body?: string | Buffer; as?: { id: string; key: string } | null; headers?: Record<string, string> }
const open = (method: string, path: string, { body, as = PHONE, headers = {} }: How, heard: (answer: IncomingMessage) => void): ReturnType<typeof request> => {
  const asked = request({ host: '127.0.0.1', port: line.port, method, path, agent, rejectUnauthorized: false, headers: { ...(as ? { authorization: `Hanmos ${as.id}.${as.key}` } : {}), ...headers } }, heard)
  asked.end(body)
  return asked
}
const ask = (method: string, path: string, how: How = {}): Promise<Said> =>
  new Promise((resolve, reject) => {
    open(method, path, how, (answer) => {
      const seen = createHash('sha256').update((answer.socket as TLSSocket).getPeerCertificate().raw).digest('base64url')
      void textOf(answer, 1e7).then((text) => resolve({ status: answer.statusCode!, text: text!, pin: seen }))
    }).on('error', reject)
  })

/** A phone on the line, which writes down what it is told. */
async function onTheLine(about: object = { awake: true, photos: 'all', clip: true }, as = PHONE): Promise<{ told: Record<string, unknown>[]; asked(what: string): Promise<string>; leave(): void; over(): boolean }> {
  const told: Record<string, unknown>[] = []
  let over = false
  const asked = open('POST', '/line', { body: JSON.stringify(about), as }, (answer) => {
    let rest = ''
    answer.setEncoding('utf8').on('data', (chunk: string) => {
      const lines = (rest + chunk).split('\n')
      rest = lines.pop()!
      told.push(...lines.map((one) => JSON.parse(one) as Record<string, unknown>))
    })
    answer.on('close', () => (over = true))
  })
  asked.on('error', () => (over = true))
  await until(() => told.length > 0)
  return {
    told,
    over: () => over,
    leave: () => asked.destroy(),
    asked: async (what) => {
      await until(() => told.some((one) => one['ask'] === what))
      return told.find((one) => one['ask'] === what)!['id'] as string
    }
  }
}

describe('the certificate', () => {
  it('is a real one, and is what the phone sees', async () => {
    expect(pin).toMatch(/^[\w-]{43}$/)
    expect((await ask('GET', '/hello')).pin).toBe(pin)
  })
  it('is another one on every PC', () => {
    for (let i = 0; i < 20; i++) expect(pinOf(newIdentity().cert)).not.toBe(pin)
  })
})

describe('linking a phone', () => {
  const nonce = 'n'.repeat(43)
  const begin = async (): Promise<{ id: string; promise: string }> => JSON.parse((await ask('POST', '/link', { as: null, body: JSON.stringify({ name: 'Pixel 8' }) })).text) as { id: string; promise: string }
  const meet = (id: string, half = nonce): Promise<Said> => ask('POST', `/link/${id}`, { as: null, body: JSON.stringify({ nonce: half }) })

  it('shows the same number on both, and gives a key that works', async () => {
    const { id, promise } = await begin()
    // Nobody is bothered before the phone has said its half.
    expect(knocks.asking()).toBeNull()
    const { nonce: theirs } = JSON.parse((await meet(id)).text) as { nonce: string }
    expect(promiseOf(theirs)).toBe(promise)
    expect(knocks.asking()).toMatchObject({ name: 'Pixel 8', link: true, number: numberOf(pin, nonce, theirs) })
    const waiting = ask('GET', `/link/${id}`, { as: null })
    setTimeout(() => knocks.answer(true), 40)
    const got = JSON.parse((await waiting).text) as { phone: string; key: string; pc: string }
    expect(got.pc).toBe('MY-PC')
    expect(linked).toHaveLength(2)
    expect(JSON.stringify(linked)).not.toContain(got.key)
    expect((await ask('GET', '/hello', { as: { id: got.phone, key: got.key } })).status).toBe(200)
    // It missed the answer and asks again: still one phone.
    const twice = JSON.parse((await ask('GET', `/link/${id}`, { as: null })).text) as { phone: string; key: string }
    expect(linked).toHaveLength(2)
    expect((await ask('GET', '/hello', { as: { id: twice.phone, key: twice.key } })).status).toBe(200)
  })
  it('lets nobody back in with an old yes', async () => {
    const { id } = await begin()
    await meet(id)
    knocks.answer(true)
    expect((await ask('GET', `/link/${id}`, { as: null })).status).toBe(200)
    linked = []
    knocks.forget(id)
    expect((await ask('GET', `/link/${id}`, { as: null })).status).toBe(410)
    expect(linked).toHaveLength(0)
  })
  it('gives nothing without a yes', async () => {
    const { id } = await begin()
    await meet(id)
    setTimeout(() => knocks.answer(false), 20)
    expect(await ask('GET', `/link/${id}`, { as: null })).toMatchObject({ status: 403, text: 'No' })
    expect((await ask('POST', '/link', { as: null, body: '{}' })).status).toBe(429)
    expect(linked).toHaveLength(1)
  })
  it('cannot be said yes to before there is a number', async () => {
    const { id } = await begin()
    knocks.answer(true)
    void ask('GET', `/link/${id}`, { as: null }).catch(() => {})
    await new Promise((done) => setTimeout(done, 40))
    expect(linked).toHaveLength(1)
  })
  it('takes the half of the phone once, and only if it is one', async () => {
    const { id } = await begin()
    for (const bad of ['', 'short', 'x'.repeat(44), '!'.repeat(43)]) expect((await meet(id, bad)).status).toBe(410)
    expect((await meet(id)).status).toBe(200)
    expect((await meet(id, 'm'.repeat(43))).status).toBe(410)
    expect((await meet('00000000-0000-4000-8000-000000000000')).status).toBe(410)
  })
  it('shows a stranger in between by the number', () => {
    // He shows the phone a certificate of his own. What he says to either side does not help him.
    const other = pinOf(newIdentity().cert)
    let same = 0
    for (let i = 0; i < 400; i++) {
      const [a, b] = [randomBytes(32).toString('base64url'), randomBytes(32).toString('base64url')]
      if (numberOf(pin, a, b) === numberOf(other, a, b)) same++
      expect(numberOf(pin, a, b)).toBeGreaterThanOrEqual(1000)
      expect(numberOf(pin, a, b)).toBeLessThan(10_000)
    }
    expect(same).toBeLessThan(4)
  })
  it('counts as the app does', () => {
    // The same as in LineTest.kt.
    expect([numberOf('p'.repeat(43), 'a'.repeat(43), 'b'.repeat(43)), promiseOf('b'.repeat(43))]).toEqual([1292, 'uGW-GrPAtYxYbV4980dnoL9ChDB31OOG8XOENbLgKEg'])
  })
})

describe('the line', () => {
  it('is for linked phones only', async () => {
    for (const as of [null, { id: PHONE.id, key: 'x'.repeat(43) }, { id: 'phone-2', key: PHONE.key }]) {
      for (const [method, path] of [['POST', '/line'], ['POST', '/say'], ['GET', '/hello'], ['PUT', '/send?name=a'], ['POST', '/swipe'], ['POST', '/bye'], ['GET', '/clip/00000000-0000-4000-8000-000000000000'], ['POST', '/reply/00000000-0000-4000-8000-000000000000']] as const) {
        expect((await ask(method, path, { as, body: '{}' })).status, `${method} ${path}`).toBe(401)
      }
    }
    expect(phones.count()).toBe(0)
  })
  it('is not for web pages, even with a key', async () => {
    expect((await ask('GET', '/hello', { headers: { origin: 'https://evil.example' } })).status).toBe(403)
  })
  it('sends files as before, and opens nothing else of the page', async () => {
    for (const [method, path] of [['GET', '/hello'], ['PUT', '/send?name=a.jpg'], ['POST', '/swipe']] as const) expect((await ask(method, path, { body: '{}' })).status).toBe(200)
    for (const [method, path] of [['GET', '/events'], ['POST', '/catch'], ['GET', '/file/1'], ['POST', '/pair'], ['GET', '/']] as const) expect((await ask(method, path, { body: '{}' })).status).toBe(404)
    expect(inside).toHaveLength(3)
  })
  it('asks the phone and hears its answer', async () => {
    const phone = await onTheLine()
    expect(phone.told[0]).toEqual({ pc: 'MY-PC' })
    const reply = phones.ask(PHONE.id, 'list', { kind: 'all' })
    const id = await phone.asked('list')
    const sent = ask('POST', `/reply/${id}`, { body: '{"photos":[]}', headers: { 'x-hanmos': 'ok' } })
    const heard = await reply
    expect([await textOf(heard, 1000), heard.headers['x-hanmos']]).toEqual(['{"photos":[]}', 'ok'])
    expect((await sent).status).toBe(200)
    // An answer that nobody has asked for, or a second one.
    expect((await ask('POST', `/reply/${id}`, { body: 'x' })).status).toBe(410)
  })
  it('lets no phone answer for another', async () => {
    const other = { id: 'phone-2', key: 'z'.repeat(43) }
    linked.push({ id: other.id, name: 'Other', hash: createHash('sha256').update(other.key).digest('base64url') })
    const phone = await onTheLine()
    const reply = phones.ask(PHONE.id, 'list')
    const id = await phone.asked('list')
    expect((await ask('POST', `/reply/${id}`, { as: other, body: 'not mine' })).status).toBe(410)
    const sent = ask('POST', `/reply/${id}`, { body: 'mine' })
    expect(await textOf(await reply, 100)).toBe('mine')
    await sent
  })
  it('asks for a few small things at a time, and does not wait for those scrolled past', async () => {
    const phone = await onTheLine()
    const lefts = Array.from({ length: 20 }, () => new AbortController())
    const replies = lefts.map(({ signal }, i) => phones.ask(PHONE.id, 'thumb', { photo: String(i) }, { left: signal }).then((reply) => textOf(reply, 100), () => 'gone'))
    const asked = (): Record<string, unknown>[] => phone.told.filter((one) => one['ask'] === 'thumb')
    await until(() => asked().length === 6)
    for (let i = 6; i < 15; i++) lefts[i]!.abort()
    // A video may go in between.
    void phones.ask(PHONE.id, 'file', {}, { large: true }).catch(() => {})
    await phone.asked('file')
    const answered = new Set<unknown>()
    while (answered.size < 11) {
      await until(() => asked().some((one) => !answered.has(one['id'])))
      for (const one of asked().filter((each) => !answered.has(each['id']))) {
        answered.add(one['id'])
        await ask('POST', `/reply/${one['id'] as string}`, { body: one['photo'] as string })
      }
    }
    expect(await Promise.all(replies)).toEqual(lefts.map((_, i) => (i >= 6 && i < 15 ? 'gone' : String(i))))
    expect(asked()).toHaveLength(11)
  })
  it('notices when the phone is gone, or has a better line', async () => {
    const first = await onTheLine()
    const waiting = expect(phones.ask(PHONE.id, 'list')).rejects.toThrow(NoAnswer)
    const second = await onTheLine()
    await until(() => first.over())
    await waiting
    expect(phones.count()).toBe(1)
    second.leave()
    await until(() => phones.count() === 0)
    await expect(phones.ask(PHONE.id, 'list')).rejects.toThrow(NoAnswer)
  })
  it('hangs up on a phone that is forgotten', async () => {
    const phone = await onTheLine()
    linked = []
    phones.hangUp()
    await until(() => phone.over())
    expect((await ask('POST', '/line', { body: '{}' })).status).toBe(401)
  })
  it('can be left by the phone itself', async () => {
    expect((await ask('POST', '/bye')).status).toBe(200)
    expect(linked).toHaveLength(0)
  })
  it('hears when there are new photos', async () => {
    expect((await ask('POST', '/say', { body: '{"changed":true}' })).status).toBe(409)
    await onTheLine()
    expect((await ask('POST', '/say', { body: '{"changed":true,"photos":"some"}' })).status).toBe(200)
    expect([fresh, phones.about(PHONE.id)]).toEqual([[PHONE.id], { awake: true, photos: 'some', clip: true }])
  })
})

describe('copied on the PC', () => {
  const clips = (phone: { told: Record<string, unknown>[] }): unknown[] => phone.told.filter((one) => 'clip' in one).map((one) => one['text'] ?? 'picture')
  const text = (said: string, at = Date.now()): { id: string; text: string; at: number } => ({ id: randomBytes(18).toString('base64url').replace(/_/g, 'a'), text: said, at })

  it('goes to a phone in use at once, and to a sleeping one when it wakes', async () => {
    const phone = await onTheLine()
    phones.copied(text('one'))
    await until(() => clips(phone).length === 1)
    await ask('POST', '/say', { body: '{"awake":false}' })
    for (const said of ['two', 'three']) phones.copied(text(said))
    await new Promise((done) => setTimeout(done, 40))
    expect(clips(phone)).toEqual(['one'])
    await ask('POST', '/say', { body: '{"awake":true}' })
    // Only the last one. That is what somebody wants to paste.
    await until(() => clips(phone).length === 2)
    expect(clips(phone)).toEqual(['one', 'three'])
  })
  it('does not go to a phone that does not want it, nor after a password', async () => {
    const phone = await onTheLine({ awake: false, photos: 'all', clip: true })
    phones.copied(text('before the password'))
    phones.copied(null)
    await ask('POST', '/say', { body: '{"awake":true,"clip":false}' })
    phones.copied(text('not wanted'))
    await ask('POST', '/say', { body: '{"awake":true}' })
    expect(clips(phone)).toEqual([])
  })
  it('does not surprise anybody with something old', async () => {
    phones.copied(text('this morning', Date.now() - 11 * 60_000))
    const phone = await onTheLine()
    await ask('GET', '/hello')
    expect(clips(phone)).toEqual([])
  })
  it('is fetched if it is a picture, and only the last one', async () => {
    const phone = await onTheLine()
    const id = '00000000-0000-4000-8000-000000000001'
    phones.copied({ id, picture: Buffer.from('PNG'), at: Date.now() })
    await until(() => clips(phone).length === 1)
    expect((await ask('GET', `/clip/${id}`)).text).toBe('PNG')
    phones.copied(text('something else'))
    expect((await ask('GET', `/clip/${id}`)).status).toBe(404)
  })
})

describe('the list of photos', () => {
  it('takes nothing for granted', () => {
    expect(photosFrom(null)).toEqual({ photos: [], more: false })
    for (const bad of ['', 'null', '[]', '7', '{"photos":7,"more":true}', '{"photos":[null,7,{"id":"../../x"},{"id":5}]}']) expect(photosFrom(bad)).toEqual({ photos: [], more: false })
    expect(photosFrom('{"photos":[{"id":"12","name":"a.jpg","video":"yes","size":"big"}],"more":true}')).toEqual({ photos: [{ id: '12', name: 'a.jpg', size: 0, when: 0, version: 0, video: false, length: 0 }], more: true })
  })
  it('says days and lengths as people do', () => {
    const now = new Date(2027, 0, 1, 0, 30).getTime()
    expect([dayText(now, now), dayText(now - 3_600_000, now), dayText(new Date(2026, 11, 20, 12).getTime(), now)]).toEqual(['Today', 'Yesterday', 'Sunday 20 December 2026'])
    expect([7000, 750_000, 3_723_000].map(lengthText)).toEqual(['0:07', '12:30', '1:02:03'])
  })
})
