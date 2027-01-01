/** More than this is not something to read on a phone. It is carried as a file. */
export const LONGEST_TEXT = 100_000

/** The web address, if that is all the text is. Nothing else may be opened: "file:" and the like start things on a PC. */
export function linkIn(text: string): string | null {
  const one = text.trim()
  if (!/^https?:\/\/\S+$/i.test(one) || one.length > 4000) return null
  try {
    return new URL(one).href
  } catch {
    return null
  }
}

/** What a text is called wherever a file would have its name. Not what it says. */
export const textName = (text: string): string => (linkIn(text) ? 'Link' : 'Text')

export const letters = (count: number): string => (count === 1 ? '1 letter' : `${count.toLocaleString('en')} letters`)

/** As Windows writes them, or older programs show one long line. */
export const forWindows = (text: string): string => text.replace(/\r\n?|\n/g, '\r\n')
/** As everybody else does. A nothing in the middle would end the text for some programs. */
export const plain = (text: string): string => text.replace(/\r\n?/g, '\n').replaceAll('\0', '')

/** Long enough to copy something and reach for the hotkey, and too short to be surprised by what comes. */
export const FRESH_MS = 90_000

/**
 * Whether something has just been copied on this PC. Windows counts how often
 * the clipboard has changed, and that is all that is looked at: what is on it is
 * only read when a hand closes.
 */
export class Copied {
  private count: number | null = null
  private at = -Infinity

  /** Answers whether it is something new, and not from Hanmos itself. */
  saw(count: number, now: number): boolean {
    // The first count says nothing about when.
    const isNew = this.count !== null && count !== this.count
    if (isNew) this.at = now
    this.count = count
    return isNew
  }

  /** It is on the phone now, or Hanmos put it there itself. Not to be picked up again. */
  done(count = this.count): void {
    this.count = count
    this.at = -Infinity
  }

  isFresh(now: number): boolean {
    return now - this.at <= FRESH_MS
  }
}
