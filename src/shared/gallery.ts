/** One photo or video on a linked phone, as far as this PC knows it. */
export interface Photo {
  /** What the phone's gallery calls it. Only digits. */
  id: string
  name: string
  size: number
  /** When it was taken, in milliseconds. */
  when: number
  /** Changes when somebody edits it, so an old small picture is not shown for it. */
  version: number
  video: boolean
  /** Of a video, in milliseconds. */
  length: number
}

export type Kind = 'all' | 'videos' | 'screenshots'

export interface Photos {
  photos: Photo[]
  /** There are older ones. */
  more: boolean
}

/** What the window with the photos shows around them. */
export interface GalleryState {
  /** The phone it shows, or null if none is linked. */
  phone: { id: string; name: string } | null
  others: { id: string; name: string }[]
  /** Null: it is not on the line. */
  photos: 'all' | 'some' | 'none' | null
  pc: string
}

export interface Saving {
  done: number
  of: number
  /** Of the one on its way, from 0 to 1. */
  part: number
}

export type Saved = { saved: number; of: number; paste: boolean; name: string } | { why: 'away' | 'full' | 'stopped' }

const number = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0)

/** What the phone said. It is another device, so nothing in it is taken for granted. */
export function photosFrom(text: string | null): Photos {
  let said: { photos?: unknown; more?: unknown } | null = {}
  try {
    said = JSON.parse(text ?? '') as { photos?: unknown; more?: unknown } | null
  } catch {
    // Then it is as good as nothing.
  }
  const all = Array.isArray(said?.photos) ? said.photos : []
  const photos = all.slice(0, 500).flatMap((one: unknown): Photo[] => {
    const { id, name, size, when, version, video, length } = (one ?? {}) as Record<string, unknown>
    if (typeof id !== 'string' || !isPhoto(id)) return []
    return [{ id, name: typeof name === 'string' ? name.slice(0, 300) : '', size: number(size), when: number(when), version: number(version), video: video === true, length: number(length) }]
  })
  return { photos, more: said?.more === true && photos.length > 0 }
}

export const isPhoto = (id: string): boolean => /^\d{1,19}$/.test(id)

/** "0:07", "12:30", "1:02:03". */
export function lengthText(ms: number): string {
  const all = Math.max(0, Math.round(ms / 1000))
  const [hours, minutes, seconds] = [Math.floor(all / 3600), Math.floor(all / 60) % 60, all % 60]
  const two = (n: number): string => String(n).padStart(2, '0')
  return hours ? `${hours}:${two(minutes)}:${two(seconds)}` : `${minutes}:${two(seconds)}`
}

/** What stands above the photos of one day. */
export function dayText(when: number, now: number): string {
  const [day, today] = [new Date(when), new Date(now)]
  const midnight = (date: Date): number => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate())
  const ago = Math.round((midnight(today) - midnight(day)) / 86_400_000)
  if (ago === 0) return 'Today'
  if (ago === 1) return 'Yesterday'
  const date = day.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', ...(day.getFullYear() === today.getFullYear() ? {} : { year: 'numeric' }) })
  // Some versions put a comma after the weekday.
  return date.replace(',', '')
}
