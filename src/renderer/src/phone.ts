import type { PhoneState } from '../../shared/bridge'
import { LARGEST, type Item } from '../../shared/carry'
import { describe, pictureType, sizeText } from '../../shared/names'
import type { Resting, Table } from './table'

/**
 * The page on the phone. It runs in whatever browser the phone has, over plain
 * http, so it cannot use the phone's camera or keep the screen on: browsers
 * only allow that over https. A touch works everywhere.
 *
 * The words and buttons come first and work alone. The hand is loaded after
 * them, and a phone that cannot draw it still sends and catches.
 */
type Is = 'joining' | 'scan' | 'lost' | 'idle' | 'air' | 'landed' | 'sending' | 'holding' | 'carried' | 'sent'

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
let sending: XMLHttpRequest | null = null
let catching = false

interface Button {
  text: string
  press(): void
}

function show(next: Is, heading: string, text: string, ...buttons: Button[]): void {
  is = next
  document.body.dataset['is'] = next
  progress.hidden = next !== 'sending'
  if (next !== 'landed' && next !== 'holding') print.hidden = true
  title.textContent = heading
  lead.textContent = text
  for (const [i, button] of [first, second].entries()) {
    const wanted = buttons[i]
    button.hidden = !wanted
    button.textContent = wanted?.text ?? ''
    button.onclick = wanted ? () => wanted.press() : null
  }
}

const choose: Button = { text: 'Send a photo or file', press: () => files.click() }

function idle(): void {
  mine = null
  show('idle', 'Grab something on your PC', 'Close your hand on it there, then touch here.', choose)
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
async function printsOf(items: Pick<Item, 'name' | 'picture'>[], sources: string[]): Promise<HTMLCanvasElement[]> {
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
    const size = load.items.reduce((sum, one) => sum + one.size, 0)
    show('air', 'Touch to take it', `${describe(load.items)}, ${sizeText(size)}`)
    if (!same) void offer(load.items)
    return
  }
  if (mine && !load && next.landed && mine.ids.includes(next.landed) && (is === 'carried' || is === 'holding' || is === 'lost')) {
    show('sent', 'It is on your PC', `${describe(mine.names)} is in Downloads.`, { text: 'Send another', press: () => files.click() }, { text: 'Done', press: idle })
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
  const size = sizeText(items.reduce((sum, one) => sum + one.size, 0))
  const how = APPLE ? (item!.picture ? 'Press and hold the picture to put it in Photos.' : 'Press Save to keep it.') : 'It is in your Downloads.'
  show('landed', 'Got it', `${describe(items)}, ${size}. ${how}`, { text: APPLE ? 'Save' : 'Save again', press: () => save(items) }, { text: 'Done', press: next })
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
  const heavy = chosen.find(({ size }) => size > LARGEST)
  if (heavy) {
    idle()
    lead.textContent = `${describe([heavy])} is too big to carry. ${sizeText(LARGEST)} is the most.`
  } else if (chosen.length > 0) void send(chosen)
})

let laid: HTMLCanvasElement[] = []

async function send(chosen: File[]): Promise<void> {
  const total = chosen.reduce((sum, one) => sum + one.size, 0)
  let [stopped, done] = [false, 0]
  mine = null
  progress.value = 0
  show('sending', 'Getting it ready', `${describe(chosen)}, ${sizeText(total)}`, {
    text: 'Stop',
    press: () => {
      stopped = true
      sending?.abort()
    }
  })
  const addresses = chosen.slice(0, 3).map((file) => (pictureType(file.name) ? URL.createObjectURL(file) : ''))
  const drawn = printsOf(chosen.map(({ name }) => ({ name, picture: pictureType(name) !== null })), addresses).then((canvases) => {
    addresses.forEach((one) => one && URL.revokeObjectURL(one))
    laid = canvases
    if (is === 'sending') onTable((one) => one.lay(laid))
  })
  try {
    const ids: string[] = []
    for (const file of chosen) {
      ids.push(await put(file, (sent) => (progress.value = (done + sent) / Math.max(total, 1))))
      done += file.size
    }
    await drawn
    if (stopped) return next()
    mine = { ids, names: chosen.map(({ name }) => ({ name })) }
    hold()
  } catch {
    if (stopped) return next()
    show('idle', 'That did not get through', 'Check the Wi-Fi and try again.', choose)
    onTable((one) => one.open())
  }
}

function put(file: File, sent: (bytes: number) => void): Promise<string> {
  return new Promise((resolve, reject) => {
    // fetch cannot say how far it has got.
    const request = new XMLHttpRequest()
    sending = request
    request.open('PUT', `/send?name=${encodeURIComponent(file.name)}`)
    request.upload.onprogress = (event) => sent(event.loaded)
    request.onload = () => (request.status === 200 ? resolve((JSON.parse(request.responseText) as { id: string }).id) : reject(new Error(String(request.status))))
    request.onerror = request.onabort = () => reject(new Error('Stopped'))
    request.send(file)
  })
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
      show('idle', 'It has gone cold', 'Choose it once more.', choose)
      onTable((one) => one.open())
    } else if (!answer.ok) hold()
  } catch {
    hold()
  }
}

void start()
