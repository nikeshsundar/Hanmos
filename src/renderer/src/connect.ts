import qrcode from 'qrcode-generator'
import type { Code } from '../../shared/bridge'
import { Table } from './table'

const element = (id: string): HTMLElement => document.getElementById(id)!
const [title, lead, steps, help, hotkey, address, stuck] = ['title', 'lead', 'steps', 'help', 'hotkey', 'address', 'stuck'].map(element) as HTMLElement[]

let now: Code | null = null
let shown = ''
let table: Table | null = null
let helping = false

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

function draw(): void {
  if (!now) return
  const is = now.joined ? 'connected' : now.address ? 'waiting' : 'offline'
  document.body.dataset['is'] = is
  steps!.hidden = now.joined !== 'page'
  if (is !== 'waiting') helping = false
  help!.hidden = !helping
  lead!.hidden = helping
  hotkey!.textContent = now.hotkey
  address!.textContent = now.address?.replace(/\/#.*$/, '') ?? ''
  stuck!.textContent = helping ? 'Back to the code' : 'The page does not open'
  stuck!.setAttribute('aria-expanded', String(helping))
  if (is === 'connected') {
    title!.textContent = 'Your phone is ready'
    lead!.textContent = now.joined === 'app' ? 'Choose a photo in the app and swipe it up. It lands in Downloads here, and Ctrl+V pastes it.' : 'Keep its page open. Now try it:'
  } else if (is === 'offline') {
    title!.textContent = 'This PC is not on a network'
    lead!.textContent = 'Connect it to the same Wi-Fi as your phone, and the code will appear here.'
  } else {
    title!.textContent = helping ? 'If the page does not open' : 'Scan this with your phone'
    lead!.textContent = 'Use its camera or the Hanmos app, on the same Wi-Fi as this PC.'
  }
  if (!table) return
  const wanted = now.joined === 'page' ? 'lesson' : now.joined === 'app' ? 'ready' : helping || !now.address ? 'nothing' : now.address
  if (wanted === shown) return
  shown = wanted
  table.teaching = wanted === 'lesson'
  if (wanted === 'lesson' || wanted === 'ready') table.open()
  else if (wanted === 'nothing') table.away()
  else table.offer([card(wanted)])
}

stuck!.addEventListener('click', () => {
  helping = !helping
  draw()
})
window.hanmos.onCode((code) => {
  now = code
  draw()
})
window.hanmos.codeReady()
void Table.make(element('table') as HTMLCanvasElement, true).then((made) => {
  table = made
  draw()
})
