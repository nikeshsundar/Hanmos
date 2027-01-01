import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto'

/** A phone without the key, whose person has pressed Connect. */
export interface Knock {
  /** Only this phone knows it, and asks with it how it went. */
  id: string
  name: string
  /** Shown on both, so nobody lets in somebody else's phone. */
  number: number
  /** It wants to be linked, and not only to send something. */
  link: boolean
}

export type Reply = 'yes' | 'no' | 'wait' | 'gone'

/** How long the question stays. */
const ASKED_MS = 60_000
/** A phone that has not asked how it went for this long has gone away. */
const QUIET_MS = 4_000
/** A yes counts for this long. The phone asks again if it missed it, and after that it has to knock again. */
const YES_MS = 30_000
/** One request waits this long at most, and the phone asks again. */
const HELD_MS = 15_000

/** What a phone calls itself. It can be anything, and will stand on this PC's screen. */
export function phoneName(said: unknown): string {
  const name = typeof said === 'string' ? said.slice(0, 500).replace(/[\p{C}\p{Z}]+/gu, ' ').trim() : ''
  return [...name].slice(0, 32).join('').trim() || 'A phone'
}

const hash = (...parts: string[]): Buffer => createHash('sha256').update(parts.join(' ')).digest()
const NONCE = /^[\w-]{43}$/

/**
 * The number for linking a phone. It is worked out from the certificate each side
 * sees, so a stranger between the two, who would have to show one of his own,
 * makes the two screens differ. The same as numberOf in the app's Line.kt.
 */
export const numberOf = (pin: string, phone: string, pc: string): number => 1000 + (hash('number', pin, phone, pc).readUInt32BE(0) % 9000)

/** Given before the phone says its half, so that this PC cannot pick its own to suit. The same as in Line.kt. */
export const promiseOf = (nonce: string): string => hash('promise', nonce).toString('base64url')

/**
 * Phones that ask to be let in, one at a time. Somebody at this PC has to say
 * yes: everybody on the Wi-Fi can knock.
 */
export class Knocks {
  private now: { knock: Knock; from: string; reply: 'yes' | 'no' | 'gone' | null; /** Kept back until the phone has said its half. */ nonce?: string; answered?: number } | null = null
  private waiting = new Set<() => void>()
  private refused = new Map<string, number>()
  private late: NodeJS.Timeout | undefined
  private quiet: NodeJS.Timeout | undefined

  constructor(private readonly changed: () => void) {}

  /** What to ask the person at this PC, if anything. */
  asking(): Knock | null {
    return this.open() && !this.now!.nonce ? this.now!.knock : null
  }

  private open(): boolean {
    return this.now !== null && !this.now.reply
  }

  /** Null: another phone is being asked about, or this one was just told no. */
  knock(name: unknown, from: string): Knock | null {
    return this.start(name, from)
  }

  /**
   * The same over the encrypted line, in two steps. Nothing is shown before both
   * have said their half: whoever tries numbers until two of them match has to do
   * it in front of everybody.
   */
  begin(name: unknown, from: string): { id: string; promise: string } | null {
    const nonce = randomBytes(32).toString('base64url')
    const knock = this.start(name, from, nonce)
    return knock && { id: knock.id, promise: promiseOf(nonce) }
  }

  /** The phone's half, for this PC's. Null: too late, or said twice. */
  meet(id: string, phone: unknown, pin: string): string | null {
    const now = this.now
    if (!this.open() || now?.knock.id !== id || !now.nonce || typeof phone !== 'string' || !NONCE.test(phone)) return null
    const { nonce } = now
    now.knock.number = numberOf(pin, phone, nonce)
    delete now.nonce
    this.listenFor()
    this.changed()
    return nonce
  }

  /** What the phone with this id calls itself. */
  named(id: string): string {
    return this.now?.knock.id === id ? this.now.knock.name : phoneName('')
  }

  private start(name: unknown, from: string, nonce?: string): Knock | null {
    if ((this.refused.get(from) ?? 0) > Date.now()) return null
    if (this.open() && this.now!.from !== from) return null
    this.settle('gone')
    const knock = { id: randomUUID(), name: phoneName(name), number: randomInt(10, 100), link: nonce !== undefined }
    this.now = { knock, from, reply: null, ...(nonce ? { nonce } : {}) }
    this.late = setTimeout(() => this.settle('gone'), ASKED_MS)
    this.listenFor()
    if (!nonce) this.changed()
    return knock
  }

  /** Comes back as soon as somebody has answered. [left]: the phone has hung up. */
  async wait(id: string, left?: AbortSignal): Promise<Reply> {
    const mine = this.now
    if (mine?.knock.id !== id) return 'gone'
    if (!mine.reply) {
      clearTimeout(this.quiet)
      await new Promise<void>((resolve) => {
        const done = (): void => {
          clearTimeout(enough)
          this.waiting.delete(done)
          resolve()
        }
        const enough = setTimeout(done, HELD_MS)
        left?.addEventListener('abort', done)
        this.waiting.add(done)
      })
      if (this.now === mine && !mine.reply) this.listenFor()
    }
    // Forgotten or too old by now. It may have been let in once, but that does not last.
    if (this.now !== mine || (mine.reply === 'yes' && Date.now() - mine.answered! > YES_MS)) return 'gone'
    return mine.reply ?? 'wait'
  }

  answer(yes: boolean): void {
    if (!this.asking()) return
    // Pressing it again and again must not bring the question back again and again.
    if (!yes) this.refused.set(this.now!.from, Date.now() + ASKED_MS)
    this.settle(yes ? 'yes' : 'no')
  }

  /** It is not to get in with that yes again. Without an [id]: nobody is. */
  forget(id?: string): void {
    if (id && this.now?.knock.id !== id) return
    this.settle('gone')
    this.now = null
  }

  private listenFor(): void {
    clearTimeout(this.quiet)
    this.quiet = setTimeout(() => this.settle('gone'), QUIET_MS)
  }

  private settle(reply: 'yes' | 'no' | 'gone'): void {
    if (!this.open()) return
    clearTimeout(this.late)
    clearTimeout(this.quiet)
    this.now!.reply = reply
    this.now!.answered = Date.now()
    for (const done of [...this.waiting]) done()
    if (!this.now!.nonce) this.changed()
  }
}
