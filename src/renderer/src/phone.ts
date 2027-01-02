import type { PhoneState } from '../../shared/bridge'
import type { Item } from '../../shared/carry'
import { Pace, describe, farText, pictureType, sizeText } from '../../shared/names'
import { LONGEST_TEXT, letters, linkIn, plain, textName } from '../../shared/words'
import type { Resting, Table } from './table'

/**
 * The page on the phone. It runs in whatever browser the phone has, over plain
 * http, so it cannot use the phone's camera or keep the screen on: browsers
 * only allow that over https. A touch works everywhere.
 *
 * The words and buttons come first and work alone. The hand is loaded after
 * them, and a phone that cannot draw it still sends and catches.
 */
type Is = 'joining' | 'scan' | 'lost' | 'idle' | 'air' | 'landed' | 'pasting' | 'sending' | 'holding' | 'carried' | 'sent'

const element = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T
const [title, lead, pc, print] = [element('title'), element('lead'), element('pc'), element('print')]
const [first, second] = [element<HTMLButtonElement>('first'), element<HTMLButtonElement>('second')]
const files = element<HTMLInputElement>('files')
const progress = element<HTMLProgressElement>('progress')

/** Saves a file only after asking, every time. Better to let the person start it. */
const APPLE = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)

let is: Is = 'joining'
let state: PhoneState | null = null
let events: EventSource | null = null
/** What this phone has sent up and can be picked up from its screen. */
let mine: { ids: string[]; names: { name: string }[] } | null = null
let catching = false

interface Button {
  text: string
  press(): void
}

function show(next: Is, heading: string, text: string, ...buttons: Button[]): void {
  is = next
  document.body.dataset['is'] = next
  progress.hidden = next !== 'sending'
  if (next !== 'landed' && next !== 'holding' && next !== 'pasting') print.hidden = true
  title.textContent = heading
  lead.ariaLive = null
  lead.textContent = text
  for (const [i, button] of [first, second].entries()) {
    const wanted = buttons[i]
    button.hidden = !wanted
    button.textContent = wanted?.text ?? ''
    button.onclick = wanted ? () => wanted.press() : null
  }
}

const choose: Button = { text: 'Photo or file', press: () => files.click() }
const pasted: Button = { text: 'Paste', press: paste }

function idle(): void {
  mine = null
  show('idle', 'Grab something on your PC', 'Close your hand on it there, then touch here. Or send something from this phone.', choose, pasted)
  onTable((table) => table.open())
}

// ---- The table -------------------------------------------------------------------------

type Prints = typeof import('./print')
let table: Table | null = null
let prints: Prints | null = null
/** The last thing asked of the table before it was there. */
let waiting: ((table: Table) => void) | null = null

function onTable(act: (table: Table) => void): void {
  if (table) act(table)
  else waiting = act
}

async function load(): Promise<void> {
  const [{ Table }, made] = await Promise.all([import('./table'), import('./print'), document.fonts.load("700 20px 'Familjen Grotesk Variable'").catch(() => {})])
  prints = made
  table = await Table.make(element<HTMLCanvasElement>('table'))
  if (state?.looks) table.look(state.looks)
  waiting?.(table)
  waiting = null
}

const loading = load().catch((error: unknown) => console.warn('This phone cannot show the hand', error))

async function picture(source: string): Promise<HTMLImageElement | null> {
  if (!source) return null
  const image = new Image()
  image.src = source
  return image.decode().then(() => image, () => null)
}

/** A print of every file, the first with the picture it was given. */
async function printsOf(items: Pick<Item, 'name' | 'picture' | 'text'>[], sources: string[]): Promise<HTMLCanvasElement[]> {
  await loading
  if (!prints) return []
  return Promise.all(
    items.slice(0, 3).map(async (item, i) => {
      const image = item.picture ? await picture(sources[i] ?? '') : null
      return prints!.printOf(item, image, image ? image.naturalWidth / image.naturalHeight : 1)
    })
  )
}

/** Lays the real thing exactly over the drawn one. */
function overlay(canvas: HTMLElement | undefined, place: Resting | null): void {
  if (!canvas) return
  print.replaceChildren(canvas)
  const { left, top, width, height, turn } = place ?? { left: innerWidth * 0.14, top: innerHeight * 0.1, width: innerWidth * 0.72, height: innerHeight * 0.4, turn: 0 }
  Object.assign(print.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px`, rotate: `${turn}rad` })
  print.hidden = false
}

// ---- Hearing from the PC ------------------------------------------------------------

function heard(next: PhoneState): void {
  const was = state?.load?.items[0]?.id
  state = next
  pc.textContent = next.pc
  table?.look(next.looks)
  const load = next.load
  if (load?.from === 'pc') {
    if (is === 'sending') return
    mine = null
    const same = is === 'air' && was === load.items[0]?.id
    show('air', 'Touch to take it', about(load.items))
    if (!same) void offer(load.items)
    return
  }
  if (mine && !load && next.landed && mine.ids.includes(next.landed) && (is === 'carried' || is === 'holding' || is === 'lost')) {
    show('sent', 'It is on your PC', arrived(mine.names, next.paste), { text: 'Send another', press: () => files.click() }, { text: 'Done', press: idle })
    onTable((one) => one.open())
    mine = null
    return
  }
  if (is === 'carried' && !load) return hold()
  // The line was cut and is back. What was sent up from here is still there.
  if (is === 'lost' && mine) return load?.items.some(({ id }) => mine!.ids.includes(id)) ? carried() : hold()
  // Another phone has it, or it went back.
  if (is === 'air' && !catching) idle()
  if (is === 'joining' || is === 'lost' || is === 'scan') idle()
}

async function offer(items: Item[]): Promise<void> {
  const canvases = await printsOf(items, items.map(({ thumb }) => thumb))
  if (is === 'air' && !catching) onTable((one) => one.offer(canvases))
}

function join(): void {
  events?.close()
  events = new EventSource('/events')
  events.onmessage = (event) => heard(JSON.parse(event.data as string) as PhoneState)
  events.addEventListener('forgotten', () => {
    events?.close()
    scan()
  })
  events.onerror = () => {
    // Refused is final; the browser keeps trying by itself after anything else.
    if (events?.readyState === EventSource.CLOSED) return scan()
    if (is === 'landed' || is === 'sending') return
    show('lost', 'Your PC went quiet', 'Trying again. Check that Hanmos is running and both are on the same Wi-Fi.')
    onTable((one) => one.away())
  }
}

function scan(): void {
  show('scan', 'Scan the code', 'On your PC, right-click the Hanmos icon by the clock and choose "Connect a phone".')
  onTable((one) => one.away())
}

async function start(): Promise<void> {
  const key = location.hash.slice(1)
  if (key) {
    // Out of the address bar, so it does not end up in a screenshot.
    history.replaceState(null, '', '/')
    try {
      const answer = await fetch('/pair', { method: 'POST', body: JSON.stringify({ key }) })
      if (!answer.ok) return scan()
    } catch {
      return show('lost', 'Your PC did not answer', 'Check that both are on the same Wi-Fi, then scan again.')
    }
  }
  join()
}

// A phone cuts the line when its screen goes dark. Pick it up again at once.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && is !== 'scan' && events?.readyState !== EventSource.OPEN) join()
})

// ---- Catching -------------------------------------------------------------------------

document.addEventListener('pointerdown', (event) => {
  if (is === 'air' && !catching) void grab()
  else if (is === 'holding' && event.target instanceof Element && !event.target.closest('footer')) void lift()
})

async function grab(): Promise<void> {
  catching = true
  try {
    const answer = await fetch('/catch', { method: 'POST' })
    const { items } = (await answer.json()) as { items: Item[] }
    if (items.length === 0) return idle()
    navigator.vibrate?.([18, 40, 30])
    void landed(items)
  } catch {
    show('lost', 'It slipped', 'The Wi-Fi dropped for a moment. Grab it again.')
    onTable((one) => one.away())
    join()
  } finally {
    catching = false
  }
}

async function landed(items: Item[]): Promise<void> {
  const [item] = items
  if (item!.text !== undefined) return read(item!.text)
  const how = APPLE ? (item!.picture ? 'Press and hold the picture to put it in Photos.' : 'Press Save to keep it.') : 'It is in your Downloads.'
  show('landed', 'Got it', `${about(items)}. ${how}`, { text: APPLE ? 'Save' : 'Save again', press: () => save(items) }, { text: 'Done', press: next })
  if (!APPLE) save(items)
  const still = (): boolean => is === 'landed' && title.textContent === 'Got it'
  const [place, image] = await Promise.all([table?.letGo() ?? null, item!.picture ? picture(`/see/${item!.id}`) : null])
  if (!still()) return
  if (image && prints) {
    // A real picture, with the white edge a print has.
    const edge = place ? (44 / (1200 + 88)) * Math.max(place.width, place.height) : 8
    Object.assign(image.style, { border: `${edge}px solid #ffffff`, background: '#ffffff' })
    image.alt = item!.name
    overlay(image, place)
    table?.hide(true)
  } else if (!place) {
    const [drawn] = await printsOf([item!], [])
    if (still()) overlay(drawn, null)
  }
}

/** What was copied on the PC. */
async function read(text: string): Promise<void> {
  const link = linkIn(text)
  const page = document.createElement('textarea')
  page.className = `paper${text.length < 90 ? ' few' : ''}${link ? ' link' : ''}`
  page.readOnly = true
  page.value = text
  page.ariaLabel = link ? 'The link' : 'The text'
  const [done, copy]: Button[] = [{ text: 'Done', press: next }, { text: 'Copy', press: () => (copyFrom(page) ? tell('Copied', 'Now paste it wherever you like.') : tell('Got it', 'Press and hold it to copy it.')) }]
  const tell = (heading: string, words: string): void => {
    show('landed', heading, words, ...(link ? [{ text: 'Open it', press: () => open(link) }, heading === 'Copied' ? done! : copy!] : [copy!, done!]))
  }
  tell('Got it', link ? `A link to ${new URL(link).host}.` : `${letters(text.length)}. Press Copy, then paste it wherever you like.`)
  const place = (await table?.letGo()) ?? null
  if (is !== 'landed') return
  overlay(page, place)
  table?.hide(true)
}

/** The new way of copying is only for pages with https. This one works everywhere, but only during a touch. */
function copyFrom(page: HTMLTextAreaElement): boolean {
  page.focus({ preventScroll: true })
  page.setSelectionRange(0, page.value.length)
  try {
    return document.execCommand('copy')
  } catch {
    return false
  }
}

function open(link: string): void {
  Object.assign(document.createElement('a'), { href: link, target: '_blank', rel: 'noopener noreferrer' }).click()
}

/** Whatever has come up in the meantime. */
function next(): void {
  idle()
  if (state?.load?.from === 'pc') heard(state)
}

function save(items: Item[]): void {
  items.forEach((item, i) =>
    setTimeout(() => {
      const link = document.createElement('a')
      link.href = `/file/${item.id}`
      link.download = item.name
      link.click()
    }, i * 400)
  )
}

// ---- Sending ----------------------------------------------------------------------------

files.addEventListener('change', () => {
  const chosen = [...(files.files ?? [])].slice(0, 20)
  files.value = ''
  if (chosen.length > 0) void send(chosen)
})

let laid: HTMLCanvasElement[] = []

/** So much is sent once more after a break, for the PC to see that it is still the same file. As in src/main/arrival.ts. */
const AGAIN = 65_536
/** Without a single new byte for so long, and somebody has to have a look. */
const LOST_MS = 3 * 60_000
/** From here on people want to know how long it will take. */
const LONG = 200_000_000

class NoRoom extends Error {
  constructor(readonly free: number, readonly needs: number) {
    super('No room')
  }
}

/** [straight]: onto the PC at once, without waiting for a hand. */
async function send(chosen: File[], straight = false): Promise<void> {
  const total = chosen.reduce((sum, one) => sum + one.size, 0)
  const stop = new AbortController()
  const { signal } = stop
  let done = 0
  mine = null
  progress.value = 0
  const what = `${describe(chosen)}, ${sizeText(total)}`
  show('sending', 'Getting it ready', what, { text: 'Stop', press: () => stop.abort() })
  const addresses = chosen.slice(0, 3).map((file) => (pictureType(file.name) ? URL.createObjectURL(file) : ''))
  const drawn = printsOf(chosen.map(({ name }) => ({ name, picture: pictureType(name) !== null })), addresses).then((canvases) => {
    addresses.forEach((one) => one && URL.revokeObjectURL(one))
    laid = canvases
    if (is === 'sending') onTable((one) => one.lay(laid))
  })
  const pace = new Pace()
  let said = 0
  const moved = (sent: number): void => {
    const [have, now] = [done + sent, Date.now()]
    progress.value = have / Math.max(total, 1)
    if (total < LONG || now - said < 1000 || signal.aborted) return
    said = now
    // Nobody wants to have that read out every second. Who asks the bar hears how far it is.
    lead.ariaLive = 'off'
    lead.textContent = `${describe(chosen)}. ${farText(have, total, pace.at(have, now))}. Keep this page open.`
  }
  const waits = (): void => {
    if (!signal.aborted) lead.textContent = 'The Wi-Fi has dropped. It goes on from here when it is back.'
  }
  let ids: string[] = []
  try {
    ids = await expected(chosen)
    for (const [i, file] of chosen.entries()) {
      await put(file, ids[i]!, moved, waits, signal)
      done += file.size
    }
    await drawn
    signal.throwIfAborted()
    const names = chosen.map(({ name }) => ({ name }))
    if (straight) return await swipe(ids, names)
    mine = { ids, names }
    hold()
  } catch (error) {
    if (signal.aborted) {
      void fetch('/unsend', { method: 'POST', body: JSON.stringify({ ids }) }).catch(() => {})
      return next()
    }
    if (error instanceof NoRoom) failed(error.needs > 0 ? `It needs ${sizeText(error.needs)}, and your PC has only ${sizeText(error.free)} left. Make some room there first.` : 'Your PC has no room for it. Is its disk full?')
    else failed()
  }
}

/** Says what is coming, and hears what the PC calls it. */
async function expected(chosen: File[]): Promise<string[]> {
  const answer = await fetch('/sending', { method: 'POST', body: JSON.stringify({ files: chosen.map(({ name, size }) => ({ name, size })) }) })
  if (answer.status === 507) {
    const { free, needs } = (await answer.json()) as { free: number; needs: number }
    throw new NoRoom(free, needs)
  }
  if (!answer.ok) throw new Error(String(answer.status))
  return ((await answer.json()) as { ids: string[] }).ids
}

/** Until it is there. A phone in a pocket, or one that has left the house for a moment, goes on where it was. */
async function put(file: File, id: string, sent: (bytes: number) => void, waits: () => void, signal: AbortSignal): Promise<void> {
  let [had, since] = [-1, Date.now()]
  for (;;) {
    signal.throwIfAborted()
    try {
      const answer = await fetch(`/send/${id}`, { signal })
      if (answer.status === 507) throw new NoRoom(0, 0)
      // The PC was started again, or has given up waiting.
      if (answer.status === 404 || answer.status === 401) throw new Gone()
      if (answer.ok) {
        const { have, done } = (await answer.json()) as { have: number; done: boolean }
        if (done) return
        if (have > had) [had, since] = [have, Date.now()]
        const from = Math.max(have - AGAIN, 0)
        if (await up(file.slice(from), `/send/${id}?from=${from}`, (bytes) => sent(from + bytes), signal)) return
      }
    } catch (error) {
      if (error instanceof NoRoom || error instanceof Gone || signal.aborted) throw error
    }
    // With the screen off nothing goes on here. That is no time it has lost.
    if (document.visibilityState === 'hidden') since = Date.now()
    if (Date.now() - since > LOST_MS) throw new Error('Lost')
    waits()
    await new Promise((done) => setTimeout(done, 1500))
  }
}

class Gone extends Error {}

/** False if it broke off, whatever the reason. */
function up(part: Blob, path: string, sent: (bytes: number) => void, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    // fetch cannot say how far it has got.
    const request = new XMLHttpRequest()
    const stop = (): void => request.abort()
    // With the Wi-Fi gone it would hope for minutes.
    let moved = Date.now()
    const watch = setInterval(() => Date.now() - moved > 25_000 && request.abort(), 2000)
    request.open('PUT', path)
    request.upload.onprogress = (event) => {
      moved = Date.now()
      sent(event.loaded)
    }
    request.onloadend = () => {
      clearInterval(watch)
      signal.removeEventListener('abort', stop)
      resolve(request.status === 200)
    }
    signal.addEventListener('abort', stop)
    request.send(part)
  })
}

function failed(why = 'Check the Wi-Fi and try again.'): void {
  show('idle', 'That did not get through', why, choose, pasted)
  onTable((one) => one.open())
}

// ---- Pasting ------------------------------------------------------------------------------

/**
 * A page without https may not look at what was copied. But it is given
 * whatever somebody pastes, so there has to be a place to do that.
 */
const sheet = document.createElement('div')
sheet.className = 'paper'
sheet.contentEditable = 'true'
sheet.role = 'textbox'
sheet.ariaLabel = 'Paste here'
sheet.ariaMultiLine = 'true'
sheet.addEventListener('paste', (event) => {
  event.preventDefault()
  const [some, text] = [[...(event.clipboardData?.files ?? [])].slice(0, 20), event.clipboardData?.getData('text/plain') ?? '']
  if (text.trim()) void write(text)
  else if (some.length > 0) void send(some, true)
  else lead.textContent = 'There is nothing on it that can be sent. Copy a text, a link or a photo first.'
})

function paste(): void {
  show(
    'pasting',
    'Paste it here',
    'Press and hold the white sheet, then choose Paste. It goes straight to your PC.',
    { text: 'Send', press: () => (sheet.innerText.trim() ? void write(sheet.innerText) : sheet.focus()) },
    { text: 'Cancel', press: next }
  )
  sheet.replaceChildren()
  onTable((one) => one.away())
  overlay(sheet, null)
  fitSheet()
  sheet.focus({ preventScroll: true })
}

/** Between the name of the PC and the words, however much the keyboard leaves of it. */
function fitSheet(): void {
  if (is !== 'pasting') return
  const [top, end] = [58, element('words').getBoundingClientRect().top - 22]
  Object.assign(print.style, { left: '22px', top: `${top}px`, width: `${innerWidth - 44}px`, height: `${Math.min(Math.max(end - top, 60), 340)}px`, rotate: '0rad' })
}
addEventListener('resize', fitSheet)

async function write(text: string): Promise<void> {
  const words = plain(text)
  const name = textName(words)
  if (words.length > LONGEST_TEXT) return send([new File([words], 'Pasted text.txt', { type: 'text/plain' })], true)
  show('sending', 'On its way', `${name}, ${letters(words.length)}`)
  progress.removeAttribute('value')
  try {
    const answer = await fetch('/send?text', { method: 'PUT', body: words })
    if (!answer.ok) throw new Error(String(answer.status))
    await swipe([((await answer.json()) as { id: string }).id], null)
  } catch {
    failed()
  }
}

/** [names]: of the files. A text has none. */
async function swipe(ids: string[], names: { name: string }[] | null): Promise<void> {
  const answer = await fetch('/swipe', { method: 'POST', body: JSON.stringify({ ids }) })
  if (answer.status === 507) return failed('Your PC could not save it. Is its disk full?')
  if (!answer.ok) throw new Error(String(answer.status))
  const { paste: ready } = (await answer.json()) as { paste: boolean }
  navigator.vibrate?.(25)
  show('sent', 'It is on your PC', arrived(names, ready), { text: 'Paste more', press: paste }, { text: 'Done', press: next })
  onTable((one) => one.open())
}

function arrived(names: { name: string }[] | null, ready: boolean): string {
  if (!names) return 'Press Ctrl+V there to paste it.'
  return `${describe(names)} ${names.length > 1 ? 'are' : 'is'} in Downloads.${ready ? ' Ctrl+V pastes it there too.' : ''}`
}

function about(items: Item[]): string {
  const size = items.reduce((sum, one) => sum + one.size, 0)
  return `${describe(items)}, ${items[0]?.text === undefined ? sizeText(size) : letters(size)}`
}

/** Lying on the phone's screen, waiting for a hand. */
function hold(): void {
  if (!mine) return idle()
  show('holding', 'Touch it to pick it up', describe(mine.names), { text: 'Change', press: () => files.click() }, { text: 'Cancel', press: next })
  if (table) table.lay(laid)
  else overlay(laid[0], null)
}

/** On its way to the PC. */
function carried(): void {
  show('carried', 'Now open your hand at your PC', 'Close it in front of the camera first, then open it.', {
    text: 'Put it back',
    press: () => void fetch('/letgo', { method: 'POST' }).catch(() => {})
  })
}

async function lift(): Promise<void> {
  if (!mine) return
  const { ids } = mine
  carried()
  void table?.take()
  navigator.vibrate?.(25)
  try {
    const answer = await fetch('/lift', { method: 'POST', body: JSON.stringify({ ids }) })
    if (answer.status === 404) {
      mine = null
      show('idle', 'It has gone cold', 'Choose it once more.', choose, pasted)
      onTable((one) => one.open())
    } else if (!answer.ok) hold()
  } catch {
    hold()
  }
}

void start()
