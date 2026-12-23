import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision'
import type { Point, Point3 } from '../../shared/grip'
import type { Tone } from './human'

/**
 * Finds the hand in a picture, on a thread of its own: it takes longer than one
 * frame of the screen, and the hand on the screen should not stutter for it.
 *
 * The tracker is Google's MediaPipe, and it tries to report how it is used. A
 * thread does not take over the rules of the page that started it, so they come
 * with the file itself: see src/shared/policy.ts, and tests/private.test.ts.
 */
export interface Found {
  at: number
  /** On the picture, 0 to 1. */
  points: Point3[] | null
  world: Point3[] | null
  left: boolean
  /** The colour of the palm, now and then. */
  skin: Tone | null
}
export type FromTracker = { ready: true } | { broken: string } | { found: Found }

const thread = self as unknown as { postMessage(what: FromTracker): void; onmessage: ((event: MessageEvent<{ picture: ImageBitmap; at: number }>) => void) | null }

/**
 * On the processor, not the graphics chip. There it asks the chip for an answer
 * many times for each picture, and every time it waits behind the hand being
 * drawn: 380 ms a picture on a laptop without a graphics card, against 50.
 */
async function load(): Promise<HandLandmarker> {
  const tracker = await HandLandmarker.createFromOptions(await FilesetResolver.forVisionTasks('/hand'), {
    baseOptions: { modelAssetPath: '/hand/hand_landmarker.task', delegate: 'CPU' },
    runningMode: 'VIDEO',
    numHands: 1,
    canvas: new OffscreenCanvas(1, 1)
  })
  // The first look is the slow one. Better at an empty picture than at a hand.
  const nothing = new OffscreenCanvas(640, 480)
  nothing.getContext('2d')!.fillRect(0, 0, 640, 480)
  tracker.detectForVideo(nothing.transferToImageBitmap(), performance.now())
  return tracker
}

const swatch = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true })!
let swatchAt = 0
const SPOTS = [[0, 5, 0.5], [0, 9, 0.45], [0, 9, 0.7], [0, 13, 0.6], [0, 17, 0.55], [5, 17, 0.3], [5, 17, 0.6]] as const

/** The middle of a few spots on the palm, so a ring or a shadow does not count. */
function skinOf(picture: ImageBitmap, points: Point[]): Tone {
  const spots = SPOTS.map(([a, b, t]) => {
    const x = (points[a]!.x + (points[b]!.x - points[a]!.x) * t) * picture.width
    const y = (points[a]!.y + (points[b]!.y - points[a]!.y) * t) * picture.height
    swatch.drawImage(picture, x - 3, y - 3, 6, 6, 0, 0, 1, 1)
    return swatch.getImageData(0, 0, 1, 1).data
  })
  return [0, 1, 2].map((i) => spots.map((one) => one[i]!).sort((p, q) => p - q)[3]!) as Tone
}

const plain = (points: Point3[] | undefined): Point3[] | null => points?.map(({ x, y, z }) => ({ x, y, z })) ?? null

load().then(
  (tracker) => {
    thread.onmessage = ({ data: { picture, at } }) => {
      const { landmarks, worldLandmarks, handedness } = tracker.detectForVideo(picture, performance.now())
      const points = plain(landmarks[0])
      let skin: Tone | null = null
      if (points && at - swatchAt > 300) {
        swatchAt = at
        skin = skinOf(picture, points)
      }
      picture.close()
      thread.postMessage({ found: { at, points, world: plain(worldLandmarks[0]), left: handedness[0]?.[0]?.categoryName === 'Left', skin } })
    }
    thread.postMessage({ ready: true })
  },
  (error: unknown) => thread.postMessage({ broken: String(error) })
)
