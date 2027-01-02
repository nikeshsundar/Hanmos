import { Euler, Quaternion, Vector3 } from 'three'
import type { Looks } from '../../shared/bridge'
import { HumanHand } from './human'
import { closed } from './pose'
import { Print, type Place } from './print'
import { ease, mix, portion, soft, Stage, towards } from './stage'

/** Where a print has come to rest, in pixels from the upper left corner of the page. */
export interface Resting {
  left: number
  top: number
  width: number
  height: number
  turn: number
}

type Scene = 'away' | 'open' | 'offering' | 'letting go' | 'lying' | 'taking'

const HELD = 0.96
const LAND_MS = 520
const REACH_MS = 420
const PULL_MS = 460
/** Then whoever was looking has seen it. Without a graphics card, drawing takes all a PC has. */
const RESTS_MS = 30_000

/**
 * A blue table with a hand over it. On a phone it reaches in from the top, as if
 * from the PC; beside the QR code it comes up from below.
 */
export class Table {
  private readonly stage: Stage
  private readonly palm = new Vector3()
  private scene: Scene = 'away'
  private since = 0
  private prints: Print[] = []
  private start: Place[] = []
  private after: (() => void) | null = null
  private at = { y: 1e5, shut: 0 }
  private before = 0
  private running = false
  /** Opens and closes over and over, to show how it is done. */
  teaching = false

  private constructor(
    private readonly hand: HumanHand,
    private readonly canvas: HTMLCanvasElement,
    private readonly below: boolean
  ) {
    this.stage = new Stage(canvas, 0.42)
    for (const i of [1, 4, 7, 10, 13]) if (i > 1) this.palm.add(hand.rest.joints[i]!)
    this.palm.divideScalar(5)
    this.stage.scene.add(hand.group)
    addEventListener('resize', () => this.wake())
  }

  /** Fails where a browser has no 3D. The page has to work without it. */
  static async make(canvas: HTMLCanvasElement, below = false): Promise<Table> {
    return new Table(await HumanHand.make(), canvas, below)
  }

  look(looks: Looks | null): void {
    if (!looks) return
    this.hand.setTone(looks.tone)
    this.hand.setLeft(looks.left)
  }

  // ---- What happens on it ---------------------------------------------------------

  private go(scene: Scene, after: (() => void) | null = null): void {
    this.scene = scene
    this.since = performance.now()
    this.after = after
    this.wake()
  }

  private put(canvases: HTMLCanvasElement[]): void {
    for (const one of this.prints) one.dispose()
    this.prints = canvases.slice(0, 3).map((one) => new Print(one)).reverse()
    for (const one of this.prints) this.stage.scene.add(one.mesh)
  }

  /** An empty hand, waiting. */
  open(): void {
    this.put([])
    this.go('open')
  }

  /** Nothing but the table. */
  away(): void {
    this.put([])
    this.go('away')
  }

  offer(canvases: HTMLCanvasElement[]): void {
    this.put(canvases)
    this.at.shut = 1
    this.go('offering')
  }

  /** A sharper picture of what is already here. */
  redraw(canvas: HTMLCanvasElement): void {
    this.prints.at(-1)?.redraw(canvas)
    this.wake()
  }

  /** The hand opens and the prints come down. Null: it was touched before there were any. */
  letGo(): Promise<Resting | null> {
    if (this.prints.length === 0) {
      this.away()
      return Promise.resolve(null)
    }
    this.start = this.prints.map((one, i) => this.inHand(one, i))
    return new Promise((done) => this.go('letting go', () => done(this.resting())))
  }

  /** On the table, with no hand in sight. */
  lay(canvases: HTMLCanvasElement[]): void {
    this.put(canvases)
    this.go('lying')
  }

  /** The hand comes, closes on them and is off. */
  take(): Promise<void> {
    if (this.prints.length === 0) {
      this.away()
      return Promise.resolve()
    }
    this.hide(false)
    return new Promise((done) => this.go('taking', done))
  }

  /** While the page shows the real picture in the same place. */
  hide(is: boolean): void {
    const top = this.prints.at(-1)
    if (top) top.mesh.visible = !is
    this.wake()
  }

  // ---- Places -----------------------------------------------------------------------

  private fit(): void {
    this.stage.fit(this.canvas.clientWidth, this.canvas.clientHeight)
  }

  private get unit(): number {
    return this.below ? this.stage.height * 0.158 : Math.min(this.stage.width * 0.38, this.stage.height * (this.stage.width > this.stage.height ? 0.27 : 0.19))
  }

  /** Where prints lie: above the words, or beside them. */
  private get tableTop(): number {
    return this.stage.width > this.stage.height ? 0 : this.stage.height * 0.16
  }

  /** Towards the middle of the page from where the arm comes in. */
  private get inward(): number {
    return this.below ? 1 : -1
  }

  private edge(palms: number): number {
    return this.inward * (palms * this.unit - this.stage.height / 2)
  }

  private inHand(print: Print, order: number): Place {
    const size = print.within(Math.min(this.unit * (this.below ? 3.5 : 2.15), this.stage.width * 0.82))
    const turn = (order - (this.prints.length - 1) / 2) * 0.13 + (this.below ? 0 : 0.02 * Math.sin(performance.now() / 1100))
    const far = this.inward * (size.height / 2 - this.unit * 0.16)
    return { x: -Math.sin(turn) * far, y: this.at.y + Math.cos(turn) * far, z: this.unit * 0.95 + order * 4, ...size, turn, bow: this.below ? 0.15 : 0.9 }
  }

  private onTable(print: Print, order: number): Place {
    const { width, height } = this.stage
    const size = print.within(Math.min(width * 0.84, height * (width > height ? 0.72 : 0.44)))
    if (size.width > width * 0.84) Object.assign(size, { width: width * 0.84, height: (width * 0.84) / print.ratio })
    return { x: 0, y: this.tableTop, z: 3 + order * 2, ...size, turn: -0.035 + (this.prints.length - 1 - order) * 0.08, bow: 0 }
  }

  private resting(): Resting {
    const top = this.prints.length - 1
    const { x, y, width, height, turn } = this.onTable(this.prints[top]!, top)
    const page = this.canvas.getBoundingClientRect()
    return { left: page.left + this.stage.width / 2 + x - width / 2, top: page.top + this.stage.height / 2 - y - height / 2, width, height, turn: -turn }
  }

  // ---- The clock -----------------------------------------------------------------------

  private wake(): void {
    if (this.running) return
    this.running = true
    this.before = performance.now()
    requestAnimationFrame(() => this.frame())
  }

  private frame(): void {
    const now = performance.now()
    const seconds = Math.min((now - this.before) / 1000, 0.05)
    this.before = now
    this.fit()
    const age = now - this.since
    const calm = 1 - soft(portion(age, RESTS_MS, 1500))
    const bob = Math.sin(now / 760) * calm
    const hidden = this.edge(-2.2)
    let [goal, shut, quick, moving] = [hidden, 0.1, 7, true]

    if (this.scene === 'open') {
      const round = (now % 2800) / 2800
      const lesson = this.teaching ? (ease(portion(round, 0.22, 0.14)) - ease(portion(round, 0.74, 0.14))) * calm : 0
      ;[goal, shut] = [this.edge(1.12) + bob * 5, this.teaching ? lesson : 0.13 + 0.05 * bob]
    } else if (this.scene === 'offering') {
      ;[goal, shut] = [this.edge(this.below ? 0.92 : 0.95) + bob * (this.below ? 2 : 7), HELD]
    } else if (this.scene === 'letting go') {
      ;[goal, shut, quick] = [age > 170 ? hidden : this.at.y, 0, 9]
      this.prints.forEach((one, i) => one.lay(this.start[i]!, this.onTable(one, i), portion(age, 70 + i * 40, LAND_MS)))
      if (age > LAND_MS + 200) this.finish()
    } else if (this.scene === 'taking') {
      const [reach, pull] = [soft(portion(age, 0, REACH_MS)), ease(portion(age, REACH_MS, PULL_MS))]
      const top = this.prints.at(-1)!
      const place = this.onTable(top, 0)
      const hold = this.tableTop - this.inward * (place.height / 2 - this.unit * 0.3)
      this.at.y = mix(mix(hidden, hold, reach), hidden - this.inward * place.height, pull)
      ;[goal, shut] = [this.at.y, ease(portion(age, REACH_MS * 0.62, REACH_MS * 0.5))]
      this.prints.forEach((one, i) => {
        const from = this.onTable(one, i)
        one.lay(from, { ...from, y: from.y + this.at.y - hold, z: this.unit * 0.95 + i * 4, bow: 0.7 }, pull > 0 ? 1 : 0)
        if (pull > 0) one.lay({ ...from, y: from.y + this.at.y - hold }, { ...from, y: from.y + this.at.y - hold, z: this.unit * 0.95 + i * 4, turn: 0, bow: 0.7 }, soft(portion(pull, 0, 0.4)))
      })
      if (pull === 1) {
        this.put([])
        this.finish()
      }
    } else if (this.scene === 'lying') {
      this.prints.forEach((one, i) => one.lay(this.onTable(one, i), this.onTable(one, i), 1))
    }

    if (Math.abs(this.at.y) > 9e4) this.at.y = hidden
    this.at.y = mix(this.at.y, goal, towards(quick, seconds))
    this.at.shut = mix(this.at.shut, shut, towards(this.scene === 'letting go' ? 22 : this.scene === 'taking' ? 40 : 14, seconds))
    if (this.scene === 'offering') this.prints.forEach((one, i) => one.lay(this.inHand(one, i), this.inHand(one, i), 1))
    this.placeHand(now, calm)
    this.stage.draw()

    const away = Math.abs(this.at.y - hidden) < 2
    if ((this.scene === 'away' || this.scene === 'lying') && away) moving = false
    if ((this.scene === 'open' || this.scene === 'offering') && age > RESTS_MS + 3000 && Math.abs(this.at.y - goal) < 0.5) moving = false
    if (moving) requestAnimationFrame(() => this.frame())
    else this.running = false
  }

  private placeHand(now: number, calm: number): void {
    const { group, body } = this.hand
    const turn = new Euler(this.below ? -0.12 : 0.14, (this.below ? 0.12 : -0.14) + 0.03 * calm * Math.sin(now / 1300), this.below ? 0 : Math.PI + 0.03 * calm * Math.sin(now / 1700))
    body.quaternion.copy(new Quaternion().setFromEuler(turn))
    this.hand.bend(closed(this.at.shut))
    const left = group.scale.x < 0
    group.scale.setScalar(this.unit)
    this.hand.setLeft(left)
    const palm = this.palm.clone().applyQuaternion(body.quaternion)
    group.position.set(-palm.x * group.scale.x, this.at.y - palm.y * this.unit, this.unit * 1.25)
  }

  private finish(): void {
    const { after } = this
    this.after = null
    this.go(this.scene === 'taking' ? 'away' : 'lying')
    after?.()
  }
}
