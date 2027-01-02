import { randomUUID } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { isPhoto, photosFrom, type Kind, type Photos, type Saved, type Saving } from '../shared/gallery'
import { pictureType, safeName, splitName } from '../shared/names'
import { AGAIN, Arrival, roomIn } from './arrival'
import { thumbOf } from './files'
import { textOf } from './http'
import type { Held } from './link'
import type { Phones } from './phones'

const KINDS: readonly string[] = ['all', 'videos', 'screenshots'] satisfies Kind[]
const PAGE = 120
const MOST = 200
/** So often in a row without a single new byte, and it will not come. With [back] that is about two minutes. */
const MOST_LOST = 12

const status = (reply: IncomingMessage): string => String(reply.headers['x-hanmos'] ?? '')

/**
 * The photos on a linked phone. They are only looked at: nothing is written to
 * this PC's disk before somebody saves it, and there is no way to change or
 * delete anything on the phone.
 */
export class Gallery {
  private stopping: AbortController | null = null

  constructor(private readonly phones: Phones, private readonly inbox: () => string) {}

  /** Null: the phone did not say. */
  async list(phone: string, kind: unknown, before: unknown): Promise<Photos | null> {
    const { when, id } = (before ?? {}) as { when?: unknown; id?: unknown }
    const from = typeof when === 'number' && typeof id === 'string' && isPhoto(id) ? { when, before: id } : {}
    try {
      const reply = await this.phones.ask(phone, 'list', { kind: KINDS.includes(kind as string) ? kind : 'all', most: PAGE, ...from })
      return photosFrom(await textOf(reply, 2_000_000))
    } catch {
      return null
    }
  }

  /** For <img>: a small one for the overview, or one that fills the window. */
  async picture(path: string, left: AbortSignal): Promise<Response> {
    const [, phone, what, photo] = /^\/~phone\/([\w-]{1,64})\/(thumb|view)\/(\d{1,19})$/.exec(path) ?? []
    if (!phone || !what || !photo) return new Response('Nothing here', { status: 404 })
    try {
      const reply = await this.phones.ask(phone, what, { photo }, { left })
      if (status(reply) !== 'ok') {
        reply.resume()
        return new Response('The phone cannot show this one', { status: 404 })
      }
      // Whatever the phone calls it, this is all it may be here.
      return new Response(Readable.toWeb(reply) as unknown as BodyInit, { headers: { 'Content-Type': 'image/jpeg', 'X-Content-Type-Options': 'nosniff' } })
    } catch {
      return new Response('The phone did not answer', { status: 504 })
    }
  }

  stop(): void {
    this.stopping?.abort()
  }

  /** Fetches them one after the other, as they are on the phone. [keep] puts them where they belong. */
  async save(phone: string, wanted: unknown, moved: (now: Saving) => void, keep: (items: Held[]) => Promise<boolean>): Promise<Saved> {
    const ids = (Array.isArray(wanted) ? wanted : []).filter((one): one is string => typeof one === 'string' && isPhoto(one)).slice(0, MOST)
    this.stop()
    const stopping = new AbortController()
    this.stopping = stopping
    const items: Held[] = []
    try {
      for (const photo of ids) {
        moved({ done: items.length, of: ids.length, part: 0 })
        const item = await this.fetch(phone, photo, stopping.signal, (part) => moved({ done: items.length, of: ids.length, part }))
        if (item) items.push(item)
        else if (stopping.signal.aborted || !this.phones.about(phone)) break
      }
      if (items.length === 0) return { why: stopping.signal.aborted ? 'stopped' : 'away' }
      const { name } = items[0]!
      return { saved: items.length, of: ids.length, paste: await keep(items), name }
    } catch (error) {
      console.error('Could not save', error)
      return { why: 'full' }
    } finally {
      if (this.stopping === stopping) this.stopping = null
    }
  }

  private async fetch(phone: string, photo: string, left: AbortSignal, moved: (part: number) => void): Promise<Held | null> {
    const id = randomUUID()
    let arrival: Arrival | null = null
    let name = ''
    // A long video may need several goes, and a phone that has lost the Wi-Fi a moment to come back.
    for (let [lost, had] = [0, 0]; lost < MOST_LOST && !left.aborted; lost++) {
      try {
        const from = Math.max((arrival?.have ?? 0) - AGAIN, 0)
        const reply = await this.phones.ask(phone, 'file', { photo, from }, { left, large: true })
        if (status(reply) !== 'ok') {
          reply.resume()
          break
        }
        name = safeName(decodeURIComponent(String(reply.headers['x-name'] ?? '')))
        const whole = Number(reply.headers['x-size'] ?? 0)
        if (!arrival) {
          if (whole > (await roomIn(this.inbox()))) throw Object.assign(new Error('There is no room for it'), { code: 'ENOSPC' })
          arrival = new Arrival(join(this.inbox(), id + splitName(name).ending))
        }
        let said = 0
        // An app from before says nothing of where it begins, and begins at the beginning.
        const all = await arrival.add(reply, Number(reply.headers['x-from'] ?? 0), (have) => {
          const now = Date.now()
          if (whole <= 0 || now - said < 200) return
          said = now
          moved(Math.min(have / whole, 1))
        }, left)
        if (all) return { id, name, size: arrival.have, picture: pictureType(name) !== null, thumb: await thumbOf(arrival.path), path: arrival.path }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOSPC') {
          await arrival?.remove()
          throw error
        }
        // Never begun: everything else is the phone's doing, and it may have more luck with the next one.
        if (!arrival) break
      }
      if (arrival.have > had) [lost, had] = [0, arrival.have]
      await this.back(phone, left)
    }
    await arrival?.remove()
    return null
  }

  /** Waits for a phone that has hung up. */
  private async back(phone: string, left: AbortSignal): Promise<void> {
    for (let i = 0; i < 20 && !left.aborted; i++) {
      await new Promise((done) => setTimeout(done, 500))
      if (this.phones.about(phone)) return
    }
  }
}
