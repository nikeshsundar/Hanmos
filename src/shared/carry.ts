export type Side = 'pc' | 'phone'

/** One file, as both screens may know it. Where it is on the disk stays on the PC. */
export interface Item {
  id: string
  name: string
  size: number
  /** Can be shown as a picture, not only saved. */
  picture: boolean
  /** A small picture of it as a data: address, or nothing. */
  thumb: string
  /** Something copied, and not a file: this is all of it. Empty where it is only announced. */
  text?: string
}

export interface Load<T extends Item = Item> {
  from: Side
  items: T[]
}

/** The largest file a phone may send, in bytes. */
export const LARGEST = 2_000_000_000

/** Nobody carries a file for longer than this. They have walked off. */
export const TIRED_MS = 60_000

/**
 * What the hand is holding between the two screens. One thing at a time, and
 * it can only come down once: two phones touching together get one file.
 */
export class Carrying<T extends Item = Item> {
  private load: Load<T> | null = null
  private since = 0

  now(): Load<T> | null {
    return this.load
  }

  /** False if the hand is already full, or there is nothing to take. */
  lift(from: Side, items: T[], at: number): boolean {
    if (this.load || items.length === 0) return false
    this.load = { from, items }
    this.since = at
    return true
  }

  /** Comes down on the other side from where it was picked up. */
  land(on: Side): T[] | null {
    if (!this.load || this.load.from === on) return null
    const { items } = this.load
    this.load = null
    return items
  }

  /** Back where it came from. */
  letGo(): Load<T> | null {
    const was = this.load
    this.load = null
    return was
  }

  tired(at: number): boolean {
    return this.load !== null && at - this.since >= TIRED_MS
  }
}
