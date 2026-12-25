import { randomInt, randomUUID } from 'node:crypto'

/** A phone without the key, whose person has pressed Connect. */
export interface Knock {
  /** Only this phone knows it, and asks with it how it went. */
  id: string
  name: string
  /** Shown on both, so nobody lets in somebody else's phone. */
  number: number
}

export type Reply = 'yes' | 'no' | 'wait' | 'gone'

/** How long the question stays. */
const ASKED_MS = 60_000
/** A phone that has not asked how it went for this long has gone away. */
const QUIET_MS = 4_000
/** One request waits this long at most, and the phone asks again. */
const HELD_MS = 15_000

/** What a phone calls itself. It can be anything, and will stand on this PC's screen. */
export function phoneName(said: unknown): string {
  const name = typeof said === 'string' ? said.slice(0, 500).replace(/[\p{C}\p{Z}]+/gu, ' ').trim() : ''
  return [...name].slice(0, 32).join('').trim() || 'A phone'
}

/**
 * Phones that ask to be let in, one at a time. Somebody at this PC has to say
 * yes: everybody on the Wi-Fi can knock.
 */
export class Knocks {
  private now: { knock: Knock; from: string; reply: 'yes' | 'no' | 'gone' | null } | null = null
  private waiting = new Set<() => void>()
  private refused = new Map<string, number>()
  private late: NodeJS.Timeout | undefined
  private quiet: NodeJS.Timeout | undefined

  constructor(private readonly changed: () => void) {}

  /** What to ask the person at this PC, if anything. */
  asking(): Knock | null {
    return this.now && !this.now.reply ? this.now.knock : null
  }

  /** Null: another phone is being asked about, or this one was just told no. */
  knock(name: unknown, from: string): Knock | null {
    if ((this.refused.get(from) ?? 0) > Date.now()) return null
    if (this.asking() && this.now!.from !== from) return null
    this.settle('gone')
    const knock = { id: randomUUID(), name: phoneName(name), number: randomInt(10, 100) }
    this.now = { knock, from, reply: null }
    this.late = setTimeout(() => this.settle('gone'), ASKED_MS)
    this.listenFor()
    this.changed()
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
    return mine.reply ?? 'wait'
  }

  answer(yes: boolean): void {
    if (!this.asking()) return
    // Pressing it again and again must not bring the question back again and again.
    if (!yes) this.refused.set(this.now!.from, Date.now() + ASKED_MS)
    this.settle(yes ? 'yes' : 'no')
  }

  private listenFor(): void {
    clearTimeout(this.quiet)
    this.quiet = setTimeout(() => this.settle('gone'), QUIET_MS)
  }

  private settle(reply: 'yes' | 'no' | 'gone'): void {
    if (!this.asking()) return
    clearTimeout(this.late)
    clearTimeout(this.quiet)
    this.now!.reply = reply
    for (const done of [...this.waiting]) done()
    this.changed()
  }
}
