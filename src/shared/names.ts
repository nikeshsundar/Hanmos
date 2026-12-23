const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i
const LONGEST = 120

/**
 * A file name that came from a phone, made safe to write to a Windows disk.
 * No folders, no names Windows keeps for itself, never empty.
 */
export function safeName(name: string): string {
  const last = name.split(/[\\/]/).pop() ?? ''
  // eslint-disable-next-line no-control-regex
  let safe = last.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069<>:"|?*]/g, '').trim()
  safe = safe.replace(/^\.+/, '').replace(/[. ]+$/, '')
  if (!safe) return 'file'
  if (RESERVED.test(safe)) safe = `_${safe}`
  if (safe.length <= LONGEST) return safe
  const { stem, ending } = splitName(safe)
  return stem.slice(0, LONGEST - ending.length) + ending
}

export function splitName(name: string): { stem: string; ending: string } {
  const dot = name.lastIndexOf('.')
  if (dot <= 0 || name.length - dot > 12) return { stem: name, ending: '' }
  return { stem: name.slice(0, dot), ending: name.slice(dot) }
}

/** "photo.jpg", then "photo (2).jpg", then "photo (3).jpg". */
export function numbered(name: string, time: number): string {
  if (time <= 1) return name
  const { stem, ending } = splitName(name)
  return `${stem} (${time})${ending}`
}

export function sizeText(bytes: number): string {
  if (bytes < 1000) return `${bytes} bytes`
  const units = ['KB', 'MB', 'GB']
  let size = bytes
  let unit = -1
  while (size >= 999.5 && unit < units.length - 1) {
    size /= 1000
    unit++
  }
  return `${size < 9.95 ? size.toFixed(1) : Math.round(size)} ${units[unit]}`
}

const PICTURES: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp'
}

/** Only kinds a browser draws and never runs. An .svg can carry a script. */
export const pictureType = (name: string): string | null => PICTURES[splitName(name).ending.toLowerCase()] ?? null

/** "photo.jpg", or "photo.jpg and 3 more". */
export function describe(items: { name: string }[]): string {
  const [first, ...rest] = items
  if (!first) return 'nothing'
  const name = first.name.length > 40 ? `${first.name.slice(0, 26)}…${first.name.slice(-12)}` : first.name
  return rest.length === 0 ? name : `${name} and ${rest.length} more`
}
