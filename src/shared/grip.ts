export interface Point {
  x: number
  y: number
}
export interface Point3 extends Point {
  z: number
}

export type Pose = 'open' | 'fist' | 'other'

/** Where the tracker puts things: the wrist, then four joints for each finger. */
const WRIST = 0
const PALM = [0, 5, 9, 13, 17]
/** The middle joint and the tip of each finger. The thumb does as it likes. */
const FINGERS = [[6, 8], [10, 12], [14, 16], [18, 20]] as const

/** How far a fingertip reaches past its middle joint, seen from the wrist. */
const STRAIGHT = 1.2
const CURLED = 1.0

const apart = (a: Point3, b: Point3): number => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)

/**
 * Open, a fist, or something else. Uses the hand's real shape in space rather
 * than the picture, so it does not matter how the hand is turned.
 */
export function poseOf(joints: Point3[]): Pose {
  if (joints.length < 21) return 'other'
  const wrist = joints[WRIST]!
  const reach = FINGERS.map(([middle, tip]) => apart(joints[tip]!, wrist) / apart(joints[middle]!, wrist))
  if (reach.every((one) => one > STRAIGHT)) return 'open'
  if (reach.every((one) => one < CURLED)) return 'fist'
  return 'other'
}

/** The middle of the palm. It hardly moves when the fingers do. */
export function palmOf(points: Point[]): Point {
  const sum = PALM.reduce((so, i) => ({ x: so.x + points[i]!.x, y: so.y + points[i]!.y }), { x: 0, y: 0 })
  return { x: sum.x / PALM.length, y: sum.y / PALM.length }
}

/** How big the palm looks, in heights of the picture. Small means far away. */
export function sizeOf(points: Point[], aspect: number): number {
  const [wrist, knuckle] = [points[WRIST]!, points[9]!]
  return Math.hypot((wrist.x - knuckle.x) * aspect, wrist.y - knuckle.y)
}

/** Someone across the room is not talking to this PC. */
export const NEAR = 0.1

/** A pose has to last before it counts. Fingers pass through every shape on the way. */
const OPEN_MS = 180
const FIST_MS = 110
/** From one to the other in one go. Any slower and it is just a hand moving about. */
const TURN_MS = 900
/** A moving hand blurs, and the tracker loses it for a moment. */
const LOST_MS = 600

export type Move = 'close' | 'open' | null

/**
 * Turns a stream of poses into two events: the hand closed, the hand opened.
 *
 * Closing only counts straight after the hand was open, and the other way
 * round. A fist by itself is somebody resting their chin.
 */
export class Grip {
  /** How long the hand must be open for that to count. Putting back takes longer. */
  openFor = OPEN_MS
  private settled: 'open' | 'fist' | null = null
  private settledAt = 0
  private pose: Pose = 'other'
  private since = 0
  private seen = -Infinity

  update(at: number, pose: Pose | null): Move {
    if (pose === null) {
      if (at - this.seen > LOST_MS) this.forget()
      return null
    }
    if (at - this.seen > LOST_MS) this.forget()
    this.seen = at
    if (pose !== this.pose) {
      this.pose = pose
      this.since = at
    }
    if (pose === 'other') return null
    if (pose === this.settled) {
      this.settledAt = at
      return null
    }
    if (at - this.since < (pose === 'open' ? this.openFor : FIST_MS)) return null
    const turned = this.settled !== null && this.since - this.settledAt <= TURN_MS
    this.settled = pose
    this.settledAt = at
    return turned ? (pose === 'fist' ? 'close' : 'open') : null
  }

  /** Open and waiting to close, for telling the person they are doing it right. */
  isReady(): boolean {
    return this.settled === 'open'
  }

  forget(): void {
    this.settled = null
    this.pose = 'other'
    this.since = 0
  }
}

export { OPEN_MS }
/** Opening the hand over the PC again puts the file back. Not by accident. */
export const PUT_BACK_MS = 550
