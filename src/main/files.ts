import { randomUUID } from 'node:crypto'
import { copyFile, open, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { clipboard, desktopCapturer, nativeImage, screen, type NativeImage } from 'electron'
import { numbered, pictureType } from '../shared/names'
import { LONGEST_TEXT, plain, textName } from '../shared/words'
import type { Held } from './link'

const THUMB = { width: 360, height: 360 }

/**
 * A small version of a picture, as File Explorer would show it. Empty for all
 * other files, and for pictures Windows cannot read: those are shown as a sheet
 * of paper with their kind on it.
 */
export async function thumbOf(path: string): Promise<string> {
  const type = pictureType(path)
  if (!type) return ''
  try {
    const picture = await nativeImage.createThumbnailFromPath(path, THUMB)
    return type === 'image/jpeg' ? `data:image/jpeg;base64,${picture.toJPEG(82).toString('base64')}` : picture.toDataURL()
  } catch {
    return ''
  }
}

/** Folders are left out: a phone has nowhere to put one. */
export async function holdFiles(paths: string[]): Promise<Held[]> {
  const all = await Promise.all(
    paths.map(async (path): Promise<Held | null> => {
      try {
        const about = await stat(path)
        if (!about.isFile()) return null
        const name = basename(path)
        return { id: randomUUID(), name, size: about.size, picture: pictureType(name) !== null, thumb: await thumbOf(path), path }
      } catch {
        return null
      }
    })
  )
  return all.filter((one) => one !== null)
}

/** The whole screen the mouse is on, kept in the app's own temporary folder. */
export async function holdScreen(folder: string): Promise<Held | null> {
  const { id, size, scaleFactor } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  const thumbnailSize = { width: Math.round(size.width * scaleFactor), height: Math.round(size.height * scaleFactor) }
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize })
  const picture = (sources.find((one) => one.display_id === String(id)) ?? sources[0])?.thumbnail
  return picture && !picture.isEmpty() ? holdPicture(folder, picture, 'Screen') : null
}

/** The picture on the clipboard, as a .png. */
export async function copiedPicture(): Promise<Buffer | null> {
  if (!(await clipboard.has('image/png'))) return null
  for (const one of await clipboard.read()) {
    if (!one.types.includes('image/png')) continue
    const bytes = Buffer.from(await ((await one.getType('image/png')) as Blob).arrayBuffer())
    if (bytes.length > 0) return bytes
  }
  return null
}

/** What was copied last: a text or a picture. Null if it is something else. */
export async function holdCopied(folder: string): Promise<Held | null> {
  const text = plain(await clipboard.readText())
  if (!text.trim()) {
    const bytes = await copiedPicture()
    const picture = bytes && nativeImage.createFromBuffer(bytes)
    return picture && !picture.isEmpty() ? holdPicture(folder, picture, 'Copied') : null
  }
  const id = randomUUID()
  if (text.length <= LONGEST_TEXT) return { id, name: textName(text), size: text.length, picture: false, thumb: '', text, path: '' }
  const path = join(folder, `${id}.txt`)
  await writeFile(path, text)
  return { id, name: 'Copied text.txt', size: Buffer.byteLength(text), picture: false, thumb: '', path }
}

async function holdPicture(folder: string, picture: NativeImage, what: string): Promise<Held> {
  const two = (n: number): string => String(n).padStart(2, '0')
  const now = new Date()
  const day = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`
  const name = `${what} ${day} ${two(now.getHours())}.${two(now.getMinutes())}.${two(now.getSeconds())}.png`
  const path = join(folder, `${randomUUID()}.png`)
  const bytes = picture.toPNG()
  await writeFile(path, bytes)
  const small = picture.resize({ width: THUMB.width * 2, quality: 'good' })
  const thumb = `data:image/jpeg;base64,${small.toJPEG(82).toString('base64')}`
  return { id: randomUUID(), name, size: bytes.length, picture: true, thumb, path }
}

/** Never on top of something that is already there. Answers where it ended up. */
export async function putDown(item: Held, folder: string): Promise<string> {
  for (let time = 1; time < 1000; time++) {
    const path = join(folder, numbered(item.name, time))
    try {
      // An empty one, so that nobody else takes the name.
      await (await open(path, 'wx')).close()
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      continue
    }
    try {
      // On the same disk this takes no time and no room, however large it is.
      await rename(item.path, path)
    } catch {
      await copyFile(item.path, path).catch(async (error: unknown) => {
        await rm(path, { force: true })
        throw error
      })
      // It is saved. A virus scanner still reading the old one does not change that.
      await rm(item.path, { force: true }).catch((error: unknown) => console.error('Left behind', error))
    }
    return path
  }
  throw new Error(`Too many files called ${item.name}`)
}
