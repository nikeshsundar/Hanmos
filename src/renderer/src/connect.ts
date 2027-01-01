import qrcode from 'qrcode-generator'
import type { Code } from '../../shared/bridge'
import { Table } from './table'

const element = (id: string): HTMLElement => document.getElementById(id)!
const [title, lead, steps, help, hotkey, address, stuck, asks] = ['title', 'lead', 'steps', 'help', 'hotkey', 'address', 'stuck', 'asks'].map(element) as HTMLElement[]
const [yes, no, photos] = ['yes', 'no', 'photos'].map(element) as HTMLButtonElement[]

let now: Code | null = null
let shown = ''
let table: Table | null = null
let helping = false
/** What is being asked, so that a new question is noticed. */
let asked = ''

/** A white card with the code on it, and room below for the fingers. */
function card(text: string): HTMLCanvasElement {
  const code = qrcode(0, 'M')
  code.addData(text)
  code.make()
  const count = code.getModuleCount()
  const canvas = document.createElement('canvas')
  const [width, edge] = [1000, 84]
  Object.assign(canvas, { width, height: 1300 })
  const ink = canvas.getContext('2d')!
  ink.fillStyle = '#ffffff'
  ink.fillRect(0, 0, canvas.width, canvas.height)
  ink.fillStyle = '#0b1230'
  const side = (width - edge * 2) / count
  for (let row = 0; row < count; row++) {
    for (let column = 0; column < count; column++) {
      if (code.isDark(row, column)) ink.fillRect(Math.floor(edge + column * side), Math.floor(edge + row * side), Math.ceil(side), Math.ceil(side))
    }
  }
  return canvas
}

/** The same number as on the phone, large enough to compare from across the desk. */
function numberCard(number: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  Object.assign(canvas, { width: 1000, height: 780 })
  const ink = canvas.getContext('2d')!
  ink.fillStyle = '#ffffff'
  ink.fillRect(0, 0, 1000, 780)
  ink.fillStyle = '#2443d6'
  ink.font = `700 ${number > 99 ? 380 : 500}px 'Familjen Grotesk Variable', sans-serif`
  ink.textAlign = 'center'
  ink.fillText(String(number), 500, number > 99 ? 410 : 450)
  return canvas
}

/** A click that was meant for whatever lay here before must not let anybody in. */
function holdBack(question: string): void {
  if (question === asked) return
  asked = question
  if (!question) return
  yes!.disabled = true
  setTimeout(() => (yes!.disabled = false), 700)
}

function draw(): void {
  if (!now) return
  const { asking } = now
  const is = asking ? 'asking' : now.joined ? 'connected' : now.address ? 'waiting' : 'offline'
  document.body.dataset['is'] = is
  steps!.hidden = now.joined !== 'page' || asking !== null
  asks!.hidden = !asking
  photos!.hidden = asking !== null || !now.joined || !now.linked
  holdBack(asking ? `${asking.name} ${asking.number}` : '')
  if (is !== 'waiting') helping = false
  help!.hidden = !helping
  lead!.hidden = helping
  hotkey!.textContent = now.hotkey
  address!.textContent = now.address?.replace(/\/#.*$/, '') ?? ''
  stuck!.textContent = helping ? 'Back to the code' : 'The page does not open'
  stuck!.setAttribute('aria-expanded', String(helping))
  if (asking) {
    title!.textContent = `Connect ${asking.name}?`
    lead!.textContent = `It should show the number ${asking.number}. If you did not just press Connect on your phone, say no.${asking.link ? ' What you copy on this PC will go to it.' : ''}`
  } else if (is === 'connected') {
    title!.textContent = now.joined === 'app' && now.name ? `${now.name} is connected` : 'Your phone is ready'
    lead!.textContent = now.linked ? 'What you copy here can now be pasted there. Right-click the Hanmos icon by the clock to see its photos.' : now.joined === 'app' ? 'It stays connected. Choose a photo in the app and swipe it up. It lands in Downloads here, and Ctrl+V pastes it.' : 'Keep its page open. Now try it:'
  } else if (is === 'offline') {
    title!.textContent = 'This PC is not on a network'
    lead!.textContent = 'Connect it to the same Wi-Fi as your phone, and the code will appear here.'
  } else {
    title!.textContent = helping ? 'If the page does not open' : 'Connect your phone'
    lead!.textContent = 'Scan this with its camera. With the Hanmos app, open it on the same Wi-Fi and press Connect.'
  }
  if (!table) return
  const wanted = asking ? `number ${asking.number}` : now.joined === 'page' ? 'lesson' : now.joined === 'app' ? 'ready' : helping || !now.address ? 'nothing' : now.address
  if (wanted === shown) return
  shown = wanted
  table.teaching = wanted === 'lesson'
  if (wanted === 'lesson' || wanted === 'ready') table.open()
  else if (wanted === 'nothing') table.away()
  else if (asking) table.offer([numberCard(asking.number)])
  else table.offer([card(wanted)])
}

stuck!.addEventListener('click', () => {
  helping = !helping
  draw()
})
yes!.addEventListener('click', () => window.hanmos.answer(true))
no!.addEventListener('click', () => window.hanmos.answer(false))
photos!.addEventListener('click', () => window.hanmos.seePhotos())
window.hanmos.onCode((code) => {
  now = code
  draw()
})
window.hanmos.codeReady()
void Table.make(element('table') as HTMLCanvasElement, true).then((made) => {
  table = made
  draw()
})
