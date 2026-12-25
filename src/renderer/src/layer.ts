import { Euler, Quaternion, Vector3 } from 'three'
import type { Ending, Scene } from '../../shared/bridge'
import type { Item } from '../../shared/carry'
import { Grip, OPEN_MS, PUT_BACK_MS } from '../../shared/grip'
import { HumanHand } from './human'
import { closed, poseFrom } from './pose'
import { Print, printOf, type Place } from './print'
import { cameDown, pickedUp, wentBack } from './sound'
import { ease, mix, portion, soft, Stage, towards } from './stage'
import { Watcher, type Seen } from './watch'

/**
 * The see-through layer: a hand that does what the person's hand does, and the
 * file it is holding. It never takes a click. Whatever is underneath stays in use.
 */
const hanmos = window.hanmos
const says = document.getElementById('says')!
const flash = document.getElementById('flash')!
const stage = new Stage(document.getElementById('stage') as HTMLCanvasElement, 0.34, 2048)

const TAKE_MS = 680
const SAY_MS = 3200
/** A hand gone this long is on its way to the phone. */
const GONE_MS = 1200

let scene: Scene = { watching: false, called: false, load: null, phones: 0, from: null, whole: false }
let cameraOn = false
let seen: Seen | null = null
let seenAt = -Infinity
let told = false
/** When a hand last closed on something, before it is known on what. */
let closedAt = -Infinity
let message: { text: string; until: number } | null = null

const grip = new Grip()
const watcher = new Watcher({
  on: () => (cameraOn = true),
  saw,
  failed: (why) => {
    cameraOn = false
    seen = null
    grip.forget()
    hanmos.cameraFailed(why)
  }
})

function saw(one: Seen | null, at: number): void {
  seen = one
  if (one) {
    seenAt = at
    told = false
  } else if (!told && at - seenAt > GONE_MS && scene.load) {
    told = true
    hanmos.handGone()
  }
  const move = grip.update(at, one?.pose ?? null)
  if (move) hanmos.moved(move)
  if (move === 'close') {
    closedAt = at
    if (watcher.tone && one) hanmos.looks({ tone: watcher.tone, left: one.left })
  }
}

// ---- The hand ---------------------------------------------------------------------

/** Where the middle of the palm is on the model. */
const PALM = new Vector3()

interface Stance {
  x: number
  y: number
  unit: number
  turn: Quaternion
  bones: Quaternion[]
  left: boolean
}

let hand: HumanHand | null = null
/** As it is drawn now, on its way to where it should be. */
const at = { x: 0, y: -9999, unit: 180 }
let speed = 0

const usual = (): number => Math.min(Math.max(innerHeight * 0.165, 120), 210)
const below = (unit: number): number => -innerHeight / 2 - unit * 2.4

/** The hand the camera sees. The edges of the screen are easy to reach. */
function mine({ palm, size, joints, left }: Seen): Stance {
  const { palm: turn, bones } = poseFrom(joints, left, hand!.rest)
  return {
    x: (palm.x - 0.5) * 1.25 * innerWidth,
    y: (0.5 - palm.y) * 1.25 * innerHeight,
    unit: Math.min(Math.max(size * innerHeight * 0.95, usual() * 0.7), usual() * 1.5),
    turn,
    bones,
    left
  }
}

/** A hand that shows how it is done: open, close, open. */
function guide(now: number): Stance {
  const unit = usual()
  const round = (now % 2800) / 2800
  const shut = ease(portion(round, 0.22, 0.14)) - ease(portion(round, 0.74, 0.14))
  const sway = Math.sin(now / 900)
  return {
    x: 0,
    y: -innerHeight / 2 + unit * 1.95 - shut * unit * 0.06,
    unit,
    turn: new Quaternion().setFromEuler(new Euler(-0.12 - shut * 0.1, 0.16 + sway * 0.05, 0.03 * sway)),
    bones: closed(shut),
    left: watcher.tone !== null && (seen?.left ?? hand!.group.scale.x < 0)
  }
}

/** Out of sight of the camera with something in it: waiting at the edge for the phone. */
function waiting(): Stance {
  const unit = usual()
  // Beside the words, on the side where the hand left.
  const clear = Math.min(innerWidth * 0.27, 520)
  return { x: at.x < 0 ? -clear : clear, y: -innerHeight / 2 + unit * 0.62, unit, turn: new Quaternion().setFromEuler(new Euler(-0.1, 0.1, 0)), bones: closed(1), left: hand!.group.scale.x < 0 }
}

function gone(): Stance {
  const unit = at.unit
  return { x: at.x, y: below(unit), unit, turn: hand!.body.quaternion.clone(), bones: closed(0.3), left: hand!.group.scale.x < 0 }
}

function wanted(now: number): { stance: Stance; quick: number } {
  if (seen) return { stance: mine(seen), quick: 24 }
  // The tracker blinks now and then. The hand is still there.
  if (now - seenAt < 260) return { stance: { ...gone(), y: at.y, bones: [] }, quick: 0 }
  if (scene.load?.from === 'pc') return { stance: waiting(), quick: 6 }
  if (scene.load?.from === 'phone' || (scene.called && now - closedAt > 1500)) return { stance: guide(now), quick: 9 }
  return { stance: gone(), quick: 7 }
}

function moveHand(now: number, seconds: number): void {
  if (!hand) return
  const { stance, quick } = wanted(now)
  const part = towards(quick, seconds)
  const before = at.x
  if (at.y <= below(at.unit) + 1) at.x = stance.x
  at.x = mix(at.x, stance.x, part)
  at.y = mix(at.y, stance.y, part)
  at.unit = mix(at.unit, stance.unit, towards(Math.min(quick, 10), seconds))
  speed = mix(speed, (at.x - before) / Math.max(seconds, 0.001), towards(12, seconds))
  hand.body.quaternion.slerp(stance.turn, part)
  hand.bend(stance.bones, part)
  if (watcher.tone) hand.setTone(watcher.tone)
  hand.group.scale.setScalar(at.unit)
  hand.setLeft(stance.left)
  const palm = PALM.clone().applyQuaternion(hand.body.quaternion)
  hand.group.position.set(at.x - palm.x * hand.group.scale.x, at.y - palm.y * at.unit, at.unit * 1.25)
  hand.group.visible = at.y > below(at.unit) + 4
}

// ---- What it holds ------------------------------------------------------------------

interface Sheet {
  print: Print
  item: Item
}
interface Bundle {
  sheets: Sheet[]
  /** Where it was before it was picked up. */
  source: Place
  born: number
  left: { how: Ending['how']; at: number; from: Place[] } | null
}
let held: Bundle | null = null
let last: Bundle | null = null
let swing = 0

function sheetOf(item: Item): Sheet {
  const sheet = { item, print: new Print(printOf(item, null, 1)) }
  void dress(sheet, item)
  stage.scene.add(sheet.print.mesh)
  return sheet
}

async function dress(sheet: Sheet, item: Item): Promise<void> {
  if (!item.thumb || !item.picture) return
  const image = new Image()
  image.src = item.thumb
  await image.decode().catch(() => {})
  if (image.naturalWidth) sheet.print.redraw(printOf(item, image, image.naturalWidth / image.naturalHeight))
}

function pickUp(items: Item[], fromHere: boolean): Bundle {
  const whole = fromHere && scene.whole
  const { x, y } = scene.from ?? { x: innerWidth / 2, y: innerHeight / 2 }
  const source: Place = whole
    ? { x: 0, y: 0, z: 2, width: innerWidth, height: innerHeight, turn: 0, bow: 0 }
    : { x: Math.min(Math.max(x, 0), innerWidth) - innerWidth / 2, y: innerHeight / 2 - Math.min(Math.max(y, 0), innerHeight), z: 2, width: 70, height: 70, turn: 0, bow: 0 }
  if (!fromHere) Object.assign(source, { x: 0, y: -innerHeight / 2 - 300, width: 300, height: 300 })
  if (whole) flash.animate([{ opacity: 0.75 }, { opacity: 0 }], { duration: 260, easing: 'ease-out' })
  // More than three are not worth counting by eye.
  return { sheets: items.slice(0, 3).map(sheetOf).reverse(), source, born: performance.now(), left: null }
}

/** In the hand: its lower edge in the palm, the rest standing up out of the fist. */
function inHand({ print }: Sheet, order: number, count: number): Place {
  const { unit } = at
  const up = new Vector3(0, 1, 0).applyQuaternion(hand!.body.quaternion)
  const lean = Math.atan2(-up.x * Math.sign(hand!.group.scale.x), Math.max(up.y, 0.2))
  const turn = lean * 0.8 + swing + (order - (count - 1) / 2) * 0.13
  const size = print.within(unit * 2.05)
  const far = size.height / 2 - unit * 0.1
  return { x: at.x - Math.sin(turn) * far, y: at.y + Math.cos(turn) * far, z: unit * 0.95 + order * 5, ...size, turn, bow: 1 }
}

/** Lying on the screen, wherever the hand let go of it. */
function onDesk({ print }: Sheet, from: Place, order: number): Place {
  const size = print.within(Math.min(innerHeight * 0.42, 460))
  const inside = (n: number, half: number, all: number): number => Math.min(Math.max(n, half + 30 - all / 2), all / 2 - half - 30)
  return { x: inside(from.x, size.width / 2, innerWidth), y: inside(from.y, size.height / 2, innerHeight - 160), z: 5 + order * 3, ...size, turn: -0.045 + order * 0.07, bow: 0.12 }
}

function moveSheets(now: number, seconds: number): void {
  swing = mix(swing, Math.min(Math.max(-speed * 0.00022, -0.5), 0.5), towards(9, seconds))
  if (held && hand) {
    const t = portion(now, held.born, TAKE_MS)
    held.sheets.forEach((sheet, i, all) => sheet.print.lay(held!.source, inHand(sheet, i, all.length), t, at))
  }
  if (!last?.left) return
  const { how, at: since, from } = last.left
  const age = now - since
  let over = false
  last.sheets.forEach((sheet, i) => {
    const start = from[i]!
    if (how === 'back') {
      sheet.print.lay(start, last!.source, soft(portion(age, 0, 420)))
      sheet.print.fade(1 - portion(age, 260, 200))
      over = age > 480
    } else if (how === 'phone') {
      sheet.print.lay(start, { ...start, y: -innerHeight / 2 - start.height * 1.2 }, portion(age, 0, 420))
      over = age > 430
    } else {
      const desk = onDesk(sheet, how === 'swiped' ? { ...start, y: 0 } : start, i)
      const away = portion(age, 1900, 480)
      if (away === 0) sheet.print.lay(start, desk, portion(age, i * 60, 400))
      else sheet.print.lay(desk, { ...desk, x: 0, y: -innerHeight / 2, width: 60, height: 60 / sheet.print.ratio, turn: 0 }, away)
      sheet.print.fade(1 - portion(away, 0.6, 0.4))
      over = away === 1
    }
  })
  if (over) clear(last)
}

/** Swiped on a phone: in from below, as if it had flown off the top of that screen. */
function flyIn(items: Item[]): void {
  if (last) clear(last)
  last = pickUp(items, false)
  const { source, sheets, born } = last
  last.left = { how: 'swiped', at: born, from: sheets.map(() => source) }
}

function clear(bundle: Bundle): void {
  for (const { print } of bundle.sheets) print.dispose()
  if (last === bundle) last = null
  if (held === bundle) held = null
}

// ---- What the main program says -------------------------------------------------------

hanmos.onScene((next) => {
  const [was, is] = [scene.load?.items[0]?.id, next.load?.items[0]?.id]
  // Somebody is waiting for the camera. If it failed before, it gets another try.
  const asked = (next.called && !scene.called) || (next.load?.from === 'phone' && !scene.load)
  scene = next
  if (!next.watching) {
    cameraOn = false
    seen = null
    grip.forget()
  }
  watcher.set(next.watching, asked)
  grip.openFor = next.load?.from === 'pc' ? PUT_BACK_MS : OPEN_MS
  if (next.load && is !== was) {
    if (last) clear(last)
    if (held) clear(held)
    held = pickUp(next.load.items, next.load.from === 'pc')
    pickedUp()
  } else if (next.load && held) {
    // The small pictures took a little longer than the hand.
    for (const sheet of held.sheets) {
      const now = next.load.items.find(({ id }) => id === sheet.item.id)
      if (now && now.thumb !== sheet.item.thumb) void dress(sheet, (sheet.item = now))
    }
  } else if (!next.load && held) clear(held)
  wake()
})

hanmos.onEnding(({ how, items, paste }) => {
  if (how === 'swiped') flyIn(items)
  else if (held && hand) {
    if (last) clear(last)
    last = held
    held = null
    last.left = { how, at: performance.now(), from: last.sheets.map((sheet, i, all) => inHand(sheet, i, all.length)) }
  }
  if (how === 'back') wentBack()
  else cameDown()
  tell(how === 'phone' ? 'It is on your phone' : how === 'back' ? 'Put back' : items[0]?.text !== undefined ? 'Ctrl+V pastes it' : paste ? 'Saved in Downloads. Ctrl+V pastes it' : 'Saved in Downloads')
  wake()
})

hanmos.onSay((text) => {
  tell(text)
  wake()
})

const tell = (text: string): void => void (message = { text, until: performance.now() + SAY_MS })

// ---- Words ------------------------------------------------------------------------------

function sentence(now: number): string {
  if (message && message.until > now) return message.text
  const { load, called, phones } = scene
  if (load?.from === 'pc') {
    const next = phones === 0 ? 'Scan the code with your phone' : 'Now touch your phone'
    const [one] = load.items
    if (one?.text !== undefined) return `${one.name}. ${next}`
    return load.items.length > 1 ? `${load.items.length} files. ${next}` : next
  }
  if (load) return seen && seen.pose === 'fist' ? 'Now open it' : 'Close your hand here, then open it'
  if (!called) return ''
  if (!cameraOn) return 'Starting the camera'
  if (now - closedAt < 3000) return 'Got it'
  if (grip.isReady()) return 'Now close it'
  return seen ? 'Open your hand first' : 'Do this in front of your camera'
}

function speak(now: number): void {
  const text = sentence(now)
  if (text && says.textContent !== text) says.textContent = text
  says.dataset['shown'] = text ? 'yes' : 'no'
  says.dataset['camera'] = cameraOn ? 'on' : 'off'
}

// ---- The clock ----------------------------------------------------------------------------

let running = false
let before = 0

function wake(): void {
  if (running) return
  running = true
  before = performance.now()
  requestAnimationFrame(frame)
}

function frame(): void {
  const now = performance.now()
  const seconds = Math.min((now - before) / 1000, 0.05)
  before = now
  stage.fit(innerWidth, innerHeight)
  moveHand(now, seconds)
  moveSheets(now, seconds)
  // Something may be flying across the whole screen. Otherwise it is all around the hand.
  if (last || (held && now - held.born < TAKE_MS)) stage.shade()
  else stage.shade(at.x - at.unit * 4, -innerHeight / 2, at.x + at.unit * 5, Math.max(at.y + at.unit * 4, -innerHeight / 2 + 1))
  stage.draw()
  speak(now)
  const busy = scene.watching || held || last || (message && message.until > now) || hand?.group.visible
  if (busy) requestAnimationFrame(frame)
  else {
    running = false
    stage.clear()
    says.dataset['shown'] = 'no'
  }
}

hanmos.layerReady()
void watcher.warm().catch((error: unknown) => console.error('The hand tracker did not load', error))
void document.fonts.load("600 20px 'Familjen Grotesk Variable'")
void HumanHand.make().then((made) => {
  hand = made
  for (const i of [0, 4, 7, 10, 13]) PALM.add(i === 0 ? new Vector3() : made.rest.joints[i]!)
  PALM.divideScalar(5)
  made.group.visible = false
  stage.scene.add(made.group)
  // Drawn once out of sight, so the first real picture does not have to wait for the graphics card.
  stage.fit(innerWidth, innerHeight)
  made.group.visible = true
  stage.draw()
  made.group.visible = false
  stage.draw()
  wake()
})
