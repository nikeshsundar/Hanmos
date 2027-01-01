import { randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { rm } from 'node:fs/promises'
import type { IncomingMessage } from 'node:http'
import { join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { LARGEST } from '../shared/carry'
import { isPhoto, photosFrom, type Kind, type Photos, type Saved, type Saving } from '../shared/gallery'
import { pictureType, safeName, splitName } from '../shared/names'
import { thumbOf } from './files'
import { textOf } from './http'
import type { Held } from './link'
import type { Phones } from './phones'

const KINDS: readonly string[] = ['all', 'videos', 'screenshots'] satisfies Kind[]
const PAGE = 120
const MOST = 200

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
    let path = ''
    try {
      const reply = await this.phones.ask(phone, 'file', { photo }, { left, large: true })
      if (status(reply) !== 'ok') {
        reply.resume()
        return null
      }
      const name = safeName(decodeURIComponent(String(reply.headers['x-name'] ?? '')))
      const whole = Number(reply.headers['x-size'] ?? 0)
      const id = randomUUID()
      path = join(this.inbox(), id + splitName(name).ending)
      let [size, said] = [0, 0]
      const count = new Transform({
        transform(chunk: Buffer, _encoding, done) {
          size += chunk.length
          const now = Date.now()
          if (whole > 0 && now - said > 200) {
            said = now
            moved(Math.min(size / whole, 1))
          }
          done(size > LARGEST ? new Error('Too big') : null, chunk)
        }
      })
      await pipeline(reply, count, createWriteStream(path, { flags: 'wx' }), { signal: left })
      return { id, name, size, picture: pictureType(name) !== null, thumb: await thumbOf(path), path }
    } catch (error) {
      if (path) await rm(path, { force: true })
      // Everything else is the phone's doing, and it may have more luck with the next one.
      if ((error as NodeJS.ErrnoException).code === 'ENOSPC') throw error
      return null
    }
  }
}
