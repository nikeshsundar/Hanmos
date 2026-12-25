import { NEAR, palmOf, poseOf, sizeOf, type Point, type Point3, type Pose } from '../../shared/grip'
import type { Tone } from './human'
import { trusted } from './pose'
import type { Found, FromTracker } from './tracker'

export interface Seen {
  pose: Pose
  /** The middle of the palm, 0 to 1, the way a mirror shows it. */
  palm: Point
  /** From the wrist to the middle knuckle, in heights of the picture. */
  size: number
  /** The 21 points in space, as the camera sees them. */
  joints: Point3[]
  left: boolean
}

export interface WatchEvents {
  on(): void
  /** Every picture from the camera, with the hand in it or without one. */
  saw(hand: Seen | null, at: number): void
  failed(why: string): void
}

/**
 * The camera, and the hand in front of it.
 *
 * Pictures go from the camera to the tracker's thread and are gone with the next
 * one. None is kept, and none is sent to any other part of the app.
 */
export class Watcher {
  private readonly video = document.createElement('video')
  private tracker: Promise<Worker> | null = null
  /** The tracker takes one picture at a time. Those in between are skipped. */
  private busy = false
  private stream: MediaStream | null = null
  /** Goes up at every start and stop, so a late answer knows it is late. */
  private turn = 0
  private wanted = false
  private broken = false
  private reopened = false
  private leftness = 0.5
  private left = false
  /** The colour of the skin in front of the camera. Never leaves the app's own windows. */
  tone: Tone | null = null

  constructor(private readonly events: WatchEvents) {
    this.video.muted = true
    this.video.playsInline = true
  }

  /** One that failed stays off, however often it is told to be on, until somebody asks for it again. */
  set(on: boolean, asked = false): void {
    if (on === this.wanted && !(on && asked && this.broken)) return
    this.wanted = on
    this.broken = this.reopened = false
    this.turn++
    if (on) void this.start(this.turn)
    else this.stop()
  }

  /** Loads the tracker ahead of time. It takes seconds, and the camera stays off. */
  warm(): Promise<Worker> {
    if (!this.tracker) {
      this.tracker = load(
        (found) => this.hear(found),
        (why) => {
          console.error('The hand tracker stopped', why)
          this.tracker = null
          this.busy = false
          if (this.wanted && !this.broken) this.fail(why)
        }
      )
      // Not for good: the next try starts afresh.
      this.tracker.catch(() => (this.tracker = null))
    }
    return this.tracker
  }

  private async start(turn: number): Promise<void> {
    try {
      const tracker = await this.warm()
      if (turn !== this.turn) return
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 } }
      })
      if (turn !== this.turn) return stream.getTracks().forEach((one) => one.stop())
      this.stream = stream
      stream.getVideoTracks()[0]?.addEventListener('ended', () => {
        if (turn !== this.turn) return
        this.stop()
        if (this.reopened) return this.fail('AbortError')
        // Chromium drops a camera that was opened while it was still counting
        // them, just after the start. A second time in a row it means it.
        this.reopened = true
        void this.start(++this.turn)
      })
      this.video.srcObject = stream
      await this.video.play()
      if (turn !== this.turn) return
      this.events.on()
      this.look(tracker, turn)
    } catch (error) {
      if (turn !== this.turn) return
      this.fail(error instanceof DOMException ? error.name : String(error))
    }
  }

  private fail(why: string): void {
    this.turn++
    this.broken = true
    this.stop()
    this.events.failed(why)
  }

  private stop(): void {
    this.stream?.getTracks().forEach((one) => one.stop())
    this.stream = null
    this.video.srcObject = null
  }

  private look(tracker: Worker, turn: number): void {
    this.video.requestVideoFrameCallback(() => {
      if (turn !== this.turn) return
      this.look(tracker, turn)
      if (this.busy) return
      this.busy = true
      const at = performance.now()
      createImageBitmap(this.video).then(
        (picture) => tracker.postMessage({ picture, at }, [picture]),
        () => (this.busy = false)
      )
    })
  }

  private hear({ at, points, world, left, skin }: Found): void {
    this.busy = false
    if (!this.wanted || !this.stream) return
    const [width, height] = [this.video.videoWidth, this.video.videoHeight]
    if (!points || !world || sizeOf(points, width / height) < NEAR) {
      this.leftness += (0.5 - this.leftness) * 0.1
      return this.events.saw(null, at)
    }
    const picture = points.map(({ x, y, z }) => ({ x: x * width, y: y * height, z: z * width }))
    const joints = trusted(world, picture)
    const [wrist, knuckle] = [picture[0]!, picture[9]!]
    // It takes several pictures to change its mind about which hand this is.
    this.leftness += ((left ? 1 : 0) - this.leftness) * 0.25
    if (Math.abs(this.leftness - 0.5) > 0.2) this.left = this.leftness > 0.5
    const likely = skin && likelyTone(skin)
    if (likely) this.tone = this.tone ? (this.tone.map((one, i) => one + (likely[i]! - one) * 0.35) as Tone) : likely
    this.events.saw(
      {
        pose: poseOf(joints),
        palm: palmOf(points.map(({ x, y }) => ({ x: 1 - x, y }))),
        size: Math.hypot(wrist.x - knuckle.x, wrist.y - knuckle.y, wrist.z - knuckle.z) / height,
        joints,
        left: this.left
      },
      at
    )
  }
}

/** Between these two lies every skin. A lamp or a screen can tint a picture far outside. */
const PALE: Tone = [226, 172, 142]
const DEEP: Tone = [82, 52, 39]

/**
 * What the camera calls the colour of a hand depends on the light in the room.
 * How bright it is counts most, and its own tint only a little.
 */
export function likelyTone([r, g, b]: Tone): Tone | null {
  if (r <= b || r < 35) return null
  const light = r * 0.3 + g * 0.59 + b * 0.11
  const [high, low] = [PALE, DEEP].map(([x, y, z]) => x * 0.3 + y * 0.59 + z * 0.11) as [number, number]
  // The palm faces the camera and is paler than the back. A webcam indoors is darker than both.
  const t = Math.min(Math.max((light * 1.04 - low) / (high - low), 0), 1)
  return PALE.map((pale, i) => {
    const usual = DEEP[i]! + (pale - DEEP[i]!) * t
    const tint = [r, g, b][i]! / light
    const usualTint = usual / (low + (high - low) * t)
    return usual * (1 + Math.min(Math.max(tint / usualTint - 1, -0.3), 0.3) * 0.3)
  }) as Tone
}

/** `died` is for a tracker that worked and then stopped. One that never starts is a failed promise. */
function load(hear: (found: Found) => void, died: (why: string) => void): Promise<Worker> {
  return new Promise((resolve, reject) => {
    const tracker = new Worker(new URL('./tracker.ts', import.meta.url))
    let ready = false
    const broken = (why: string): void => {
      tracker.terminate()
      if (ready) died(why)
      else reject(new Error(why))
    }
    tracker.onerror = (event) => broken(event.message)
    tracker.onmessage = ({ data }: MessageEvent<FromTracker>) => {
      if ('found' in data) hear(data.found)
      else if ('ready' in data) {
        ready = true
        resolve(tracker)
      } else broken(data.broken)
    }
  })
}
