import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'

/** What a phone says about itself while it is on the line. */
export interface About {
  /** Somebody is using it. If not, it is left in peace unless this PC really wants something. */
  awake: boolean
  /** Which of its photos it lets this PC see. */
  photos: 'all' | 'some' | 'none'
  /** It wants to have what is copied here. */
  clip: boolean
}

/** Something copied on this PC, for the clipboard of a phone. */
export interface Clip {
  id: string
  text?: string
  picture?: Buffer
  at: number
}

/** The phone is not there, or would not say. */
export class NoAnswer extends Error {}

interface On {
  line: ServerResponse
  about: About
  /** The last thing copied here while it was asleep. */
  missed: Clip | null
  /** How many small things it is busy with, and who is next. */
  busy: number
  next: (() => void)[]
}

/** As many small pictures at once as a phone has hands for. */
const AT_ONCE = 6
const PATIENCE_MS = 10_000
/** Copied longer ago than this, it is not why somebody picks up the phone. */
const STALE_MS = 10 * 60_000

export function aboutFrom(said: Record<string, unknown>, was: About = { awake: false, photos: 'none', clip: false }): About {
  const { awake, photos, clip } = said
  return {
    awake: typeof awake === 'boolean' ? awake : was.awake,
    photos: photos === 'all' || photos === 'some' || photos === 'none' ? photos : was.photos,
    clip: typeof clip === 'boolean' ? clip : was.clip
  }
}

/**
 * The linked phones that are on the line now.
 *
 * A phone calls this PC and stays on the line, because nobody can call a phone.
 * What this PC wants from it is written down that line, and the phone sends the
 * answer as a request of its own. In between there is silence: every word wakes
 * a sleeping phone, and that is its battery.
 */
export class Phones {
  private on = new Map<string, On>()
  private asked = new Map<string, { phone: string; hear: (reply: IncomingMessage) => void }>()
  private clip: Clip | null = null

  /** [changed]: one came, went, or has something new to say about itself. [photos]: there are new ones, or some are gone. */
  constructor(private readonly changed: () => void, private readonly photos: (phone: string) => void) {}

  about(phone: string): About | null {
    return this.on.get(phone)?.about ?? null
  }

  count(): number {
    return this.on.size
  }

  joined(phone: string, line: ServerResponse, about: About): void {
    // It has lost the old line, and this PC has not noticed yet.
    this.on.get(phone)?.line.destroy()
    const one: On = { line, about, missed: this.clip, busy: 0, next: [] }
    this.on.set(phone, one)
    line.once('close', () => {
      if (this.on.get(phone) !== one) return
      this.on.delete(phone)
      for (const go of one.next.splice(0)) go()
      this.changed()
    })
    this.catchUp(one)
    this.changed()
  }

  /** It says something about itself. */
  heard(phone: string, said: Record<string, unknown>): void {
    const one = this.on.get(phone)
    if (!one) return
    const before = JSON.stringify(one.about)
    one.about = aboutFrom(said, one.about)
    this.catchUp(one)
    if (JSON.stringify(one.about) !== before) this.changed()
    if (said['changed'] === true) this.photos(phone)
  }

  hangUp(phone?: string): void {
    for (const [id, { line }] of [...this.on]) if (!phone || id === phone) line.end()
  }

  private tell(one: On, what: unknown): void {
    if (!one.line.writableEnded && !one.line.destroyed) one.line.write(`${JSON.stringify(what)}\n`)
  }

  // ---- Asking ------------------------------------------------------------------

  /**
   * The answer comes as a request that has only just begun: reading it to the end
   * is up to whoever asked. Small things wait for each other, a long video does
   * not hold them up.
   */
  async ask(phone: string, what: string, more: Record<string, unknown> = {}, options: { left?: AbortSignal; large?: boolean } = {}): Promise<IncomingMessage> {
    const { left, large = false } = options
    const one = this.on.get(phone)
    if (!one) throw new NoAnswer('Not on the line')
    if (!large) await this.turn(one, left)
    try {
      if (left?.aborted) throw new NoAnswer('Nobody wants it any more')
      if (this.on.get(phone) !== one) throw new NoAnswer('It hung up')
      const id = randomUUID()
      return await new Promise<IncomingMessage>((resolve, reject) => {
        const done = (then: () => void): void => {
          clearTimeout(late)
          left?.removeEventListener('abort', gone)
          one.line.off('close', gone)
          this.asked.delete(id)
          then()
        }
        const gone = (): void => done(() => reject(new NoAnswer('It hung up')))
        const late = setTimeout(() => {
          // Out of reach without saying goodbye. It calls again when it is back.
          done(() => reject(new NoAnswer('It did not answer')))
          one.line.destroy()
        }, PATIENCE_MS * (large ? 2 : 1))
        left?.addEventListener('abort', gone)
        one.line.once('close', gone)
        this.asked.set(id, { phone, hear: (reply) => done(() => resolve(reply)) })
        this.tell(one, { ...more, ask: what, id })
      }).then((reply) => {
        if (large) return reply
        // Its turn is over when the answer has been read, or nobody reads on.
        reply.once('close', () => this.over(one))
        return reply
      })
    } catch (error) {
      if (!large) this.over(one)
      throw error
    }
  }

  private async turn(one: On, left?: AbortSignal): Promise<void> {
    if (one.busy >= AT_ONCE) {
      await new Promise<void>((resolve) => {
        const go = (): void => {
          left?.removeEventListener('abort', skip)
          resolve()
        }
        // Scrolled past. The others need not wait for it.
        const skip = (): void => {
          const at = one.next.indexOf(go)
          if (at < 0) return
          one.next.splice(at, 1)
          // It never had its turn, and gives back the one it takes now.
          one.busy++
          go()
        }
        left?.addEventListener('abort', skip)
        one.next.push(go)
      })
      return
    }
    one.busy++
  }

  private over(one: On): void {
    const go = one.next.shift()
    // The turn goes straight on to the next one.
    if (go) go()
    else one.busy--
  }

  /** What a phone has sent, and whom it is for. False: nobody is waiting for it. */
  replied(phone: string, id: string, reply: IncomingMessage): boolean {
    const asked = this.asked.get(id)
    if (asked?.phone !== phone) return false
    asked.hear(reply)
    return true
  }

  // ---- Copied here, pasted there ------------------------------------------------

  /** Somebody would have it, now or when they next look at their phone. */
  wantsCopies(): boolean {
    return [...this.on.values()].some(({ about }) => about.clip)
  }

  copied(clip: Clip | null): void {
    this.clip = clip
    for (const one of this.on.values()) {
      one.missed = clip
      this.catchUp(one)
    }
  }

  private catchUp(one: On): void {
    const { missed, about } = one
    if (!missed || !about.awake || !about.clip) return
    one.missed = null
    if (Date.now() - missed.at > STALE_MS) return
    this.tell(one, { clip: missed.id, ...(missed.text === undefined ? {} : { text: missed.text }) })
  }

  /** A picture is too large for the line itself, and is fetched. */
  picture(id: string): Buffer | null {
    return this.clip?.id === id ? (this.clip.picture ?? null) : null
  }
}
