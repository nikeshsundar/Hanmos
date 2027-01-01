import { createHmac } from 'node:crypto'
import { createSocket } from 'node:dgram'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Beacon, answerTo, type About } from '../src/main/beacon'
import { Knocks, phoneName } from '../src/main/knock'

describe('knocking', () => {
  let changes = 0
  let knocks: Knocks
  beforeEach(() => {
    vi.useFakeTimers()
    changes = 0
    knocks = new Knocks(() => changes++)
  })
  afterEach(() => vi.useRealTimers())

  it('is one phone at a time', () => {
    const first = knocks.knock('Pixel 8', '10.0.0.5')!
    expect(first.number).toBeGreaterThanOrEqual(10)
    expect(first.number).toBeLessThan(100)
    expect(knocks.knock('Another', '10.0.0.6')).toBeNull()
    expect(knocks.asking()).toEqual(first)
    knocks.answer(true)
    expect(knocks.asking()).toBeNull()
    expect(knocks.knock('Another', '10.0.0.6')).not.toBeNull()
  })
  it('goes away with the phone', async () => {
    const { id } = knocks.knock('Pixel 8', '10.0.0.5')!
    await vi.advanceTimersByTimeAsync(3500)
    const reply = knocks.wait(id)
    // It is on the line, so it is still there.
    await vi.advanceTimersByTimeAsync(14_000)
    expect(knocks.asking()).not.toBeNull()
    await vi.advanceTimersByTimeAsync(1500)
    expect(await reply).toBe('wait')
    await vi.advanceTimersByTimeAsync(5000)
    expect(knocks.asking()).toBeNull()
    expect(await knocks.wait(id)).toBe('gone')
    // A yes that comes too late lets nobody in.
    knocks.answer(true)
    expect(await knocks.wait(id)).toBe('gone')
    expect(changes).toBe(2)
  })
  it('lets a phone in that missed the answer, but not much later, and not after it was forgotten', async () => {
    const { id } = knocks.knock('Pixel 8', '10.0.0.5')!
    knocks.answer(true)
    expect(await knocks.wait(id)).toBe('yes')
    await vi.advanceTimersByTimeAsync(20_000)
    expect(await knocks.wait(id)).toBe('yes')
    await vi.advanceTimersByTimeAsync(11_000)
    expect(await knocks.wait(id)).toBe('gone')
    const next = knocks.knock('Pixel 8', '10.0.0.5')!
    knocks.answer(true)
    knocks.forget()
    expect(await knocks.wait(next.id)).toBe('gone')
  })
  it('does not stay for ever', async () => {
    const { id } = knocks.knock('Pixel 8', '10.0.0.5')!
    for (let i = 0; i < 5; i++) {
      void knocks.wait(id)
      await vi.advanceTimersByTimeAsync(13_000)
    }
    expect(knocks.asking()).toBeNull()
  })
  it('hears about a no, and may not go on asking', async () => {
    const { id } = knocks.knock('Pixel 8', '10.0.0.5')!
    knocks.answer(false)
    expect(await knocks.wait(id)).toBe('no')
    expect(knocks.knock('Pixel 8', '10.0.0.5')).toBeNull()
    expect(knocks.knock('Another', '10.0.0.6')).not.toBeNull()
    vi.advanceTimersByTime(61_000)
    expect(knocks.knock('Pixel 8', '10.0.0.5')).not.toBeNull()
  })
  it('again from the same phone is a new question', async () => {
    const first = knocks.knock('Pixel 8', '10.0.0.5')!
    const waiting = knocks.wait(first.id)
    const second = knocks.knock('Pixel 8', '10.0.0.5')!
    expect(await waiting).toBe('gone')
    expect(knocks.asking()).toEqual(second)
    knocks.answer(true)
    expect([await knocks.wait(first.id), await knocks.wait(second.id)]).toEqual(['gone', 'yes'])
  })
  it('shows a name that cannot do any harm', () => {
    expect(phoneName('Pixel 8')).toBe('Pixel 8')
    expect(phoneName('  a\n\tb\u202Ec\0 ')).toBe('a b c')
    expect(phoneName('x'.repeat(9999))).toBe('x'.repeat(32))
    for (const no of ['', ' \n', null, 7, {}]) expect(phoneName(no)).toBe('A phone')
  })
})

describe('calling out on the Wi-Fi', () => {
  const about: About = { name: 'MY-PC', port: 4747, key: 'the-key-in-the-qr-code-1', address: '192.168.1.20', line: 4748, pin: 'p'.repeat(43) }
  const ask = 'abcdefghijklmnopqrst'
  const say = (value: unknown): Buffer => Buffer.from(JSON.stringify(value))

  it('is answered with the name and the way, and never with the key', () => {
    const answer = answerTo(say({ hanmos: 1, ask }), about)!
    expect(JSON.parse(answer)).toMatchObject({ hanmos: 1, pc: 'MY-PC', port: 4747, ask })
    expect(answer).not.toContain(about.key)
  })
  it('proves to a phone with the key that it is the same PC, here and now', () => {
    const proof = (one: About, nonce = ask): string => (JSON.parse(answerTo(say({ hanmos: 1, ask: nonce }), one)!) as { proof: string }).proof
    expect(proof(about)).toBe(createHmac('sha256', about.key).update(`${ask} 192.168.1.20:4747`).digest('base64url'))
    // The app checks against the same one, see NearbyTest.kt.
    expect(proof(about)).toBe('RmISp_CtWHit5CMqwf1cgwUNfITeY-lnQ2rWKLOuyYI')
    for (const other of [{ ...about, address: '192.168.1.66' }, { ...about, port: 80 }, { ...about, key: 'x'.repeat(24) }]) expect(proof(other)).not.toBe(proof(about))
    expect(proof(about, ask + '1')).not.toBe(proof(about))
  })
  it('is not answered if it is anything else', () => {
    for (const other of ['', 'hello', '{', 'null', '[]', '{"hanmos":1}', JSON.stringify({ hanmos: 1, ask: 'short' }), JSON.stringify({ hanmos: 2, ask }), JSON.stringify({ hanmos: 1, ask, more: 'x'.repeat(600) })]) {
      expect(answerTo(Buffer.from(other), about), other.slice(0, 40)).toBeNull()
    }
  })
  it('works over a real line', async () => {
    const beacon = new Beacon((from) => ({ ...about, name: `for ${from}` }))
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await beacon.open(47470)).toBe(true)
    const taken = new Beacon(() => about)
    expect(await taken.open(47470)).toBe(false)
    const phone = createSocket('udp4')
    const heard = await new Promise<string>((resolve) => {
      phone.on('message', (said) => resolve(said.toString()))
      phone.send('rubbish', 47470, '127.0.0.1')
      phone.send(say({ hanmos: 1, ask }), 47470, '127.0.0.1')
    })
    expect(JSON.parse(heard)).toMatchObject({ pc: 'for 127.0.0.1' })
    phone.close()
    beacon.close()
    taken.close()
    errors.mockRestore()
  })
})
