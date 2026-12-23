import { readFileSync } from 'node:fs'
import { Quaternion, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import { closed, poseFrom, trusted, type Rest } from '../src/renderer/src/pose'
import { likelyTone } from '../src/renderer/src/watch'
import type { Point3 } from '../src/shared/grip'

/** The hand the app draws. */
const rest = ((): Rest => {
  const file = readFileSync('src/renderer/src/assets/hand.bin')
  const about = JSON.parse(file.toString('utf8', 4, 4 + file.readUInt32LE(0))) as { joints: number[][]; tips: number[][] }
  const points = (list: number[][]): Vector3[] => list.map(([x, y, z]) => new Vector3(x, y, z))
  return { joints: points(about.joints), tips: points(about.tips) }
})()

const points = (list: number[][]): Point3[] => list.map(([x, y, z = 0]) => ({ x: x!, y: y!, z }))

/** What MediaPipe said about two photographs of real hands. */
const VICTORY = points([[1.2, 9.3, 1], [3.6, 6.6, -1.1], [4, 3.9, -2.9], [1.9, 1.3, -4.8], [-1.2, 0, -4.3], [2.6, -0.8, -0.6], [2.8, -3.8, -1], [3, -6, -1.4], [2.7, -7.8, -3.3], [0.1, -0.5, 0.6], [-0.3, -4.5, -0.3], [-0.9, -6.7, -2], [-0.9, -9, -3.7], [-1.8, 0.4, 0.5], [-2.2, -1.1, -2.3], [-1.2, 0.8, -3.7], [0.1, 2.7, -3.6], [-3.5, 2.2, 0], [-3.5, 1.1, -1.6], [-2.3, 1.9, -2.6], [-1.3, 3.4, -2.4]])
const VICTORY_SEEN = points([[177, 292], [208, 258], [215, 214], [181, 190], [146, 181], [192, 163], [197, 116], [198, 88], [199, 61], [160, 167], [151, 114], [145, 80], [138, 50], [135, 183], [124, 159], [143, 191], [155, 216], [114, 208], [106, 184], [122, 203], [135, 222]])
const WRONG = points([[-0.7, 3.4, 3.1], [0.8, 1.5, 2.5], [1.8, 0.6, 1.7], [2.9, 0.4, 1.3], [4.6, -0.4, 0.2], [-0.6, -0.8, -0.1], [0.3, -0.8, -0.3], [1.2, -2.7, 0.3], [1.6, -5.2, 0.7], [-0.2, -0.2, -0.1], [-0.2, -0.6, -0.1], [-0.5, -4.1, 0.2], [0.1, -6.7, 1.5], [0.4, 0.5, 0], [-0.6, 0.1, 0], [-1.6, -2.9, 0.5], [-1.1, -5.4, 1.1], [-0.1, 1, 0.8], [-1.2, 0.2, 0.8], [-2.5, -1.8, 0.6], [-2.7, -3.5, 0.4]])
const WRONG_SEEN = points([[136, 351], [203, 335], [254, 291], [291, 236], [323, 202], [217, 222], [240, 140], [251, 90], [256, 49], [173, 211], [182, 121], [184, 63], [184, 21], [132, 213], [128, 133], [126, 80], [121, 39], [99, 223], [85, 161], [74, 121], [66, 87]])

/** Where the fingertips end up, thumb first, with the wrist at nought. */
function tips(bones: Quaternion[]): Vector3[] {
  return rest.tips.map((tip, finger) => {
    const chain = [0, 1, 2].map((i) => rest.joints[1 + finger * 3 + i]!)
    const [turn, at] = [new Quaternion(), chain[0]!.clone()]
    for (let i = 0; i < 3; i++) at.add((chain[i + 1] ?? tip).clone().sub(chain[i]!).applyQuaternion(turn.multiply(bones[finger * 3 + i]!)))
    return at
  })
}
const reach = (bones: Quaternion[]): number[] => tips(bones).map((one) => one.length())
const mirrored = (list: Point3[]): Point3[] => list.map(({ x, y, z }) => ({ x: -x, y, z }))

describe('the hand on the screen', () => {
  it('stretches the same fingers as the hand in the photograph', () => {
    const [, index, middle, ring, little] = reach(poseFrom(VICTORY, false, rest).bones)
    expect(index).toBeGreaterThan(1.5)
    expect(middle).toBeGreaterThan(1.6)
    expect(ring).toBeLessThan(1.1)
    expect(little).toBeLessThan(1.1)
  })
  it('points up when the hand does, and shows its back', () => {
    const { palm } = poseFrom(VICTORY, false, rest)
    expect(new Vector3(0, 1, 0).applyQuaternion(palm).y).toBeGreaterThan(0.8)
    expect(new Vector3(0, 0, 1).applyQuaternion(palm).z).toBeGreaterThan(0.7)
  })
  it('does the same with a left hand, as its mirror image', () => {
    const [right, left] = [poseFrom(VICTORY, false, rest), poseFrom(mirrored(VICTORY), true, rest)]
    ;[right.palm, ...right.bones].forEach((one, i) => expect([left.palm, ...left.bones][i]!.angleTo(one)).toBeLessThan(1e-4))
  })
  it('never folds a finger backwards, whatever the camera says', () => {
    const broken = VICTORY.map(({ x, y, z }, i) => ({ x, y, z: i > 5 ? z + 9 : z }))
    const { bones } = poseFrom(broken, false, rest)
    for (const one of bones) expect(one.toArray().every(Number.isFinite)).toBe(true)
    // Behind the back of the hand is where no fingertip can go.
    for (const tip of tips(bones).slice(1)) expect(tip.z).toBeLessThan(0.8)
  })
  it('closes when it shows how it is done', () => {
    const [open, half, fist] = [0, 0.5, 1].map((much) => reach(closed(much)).slice(1))
    open!.forEach((far, i) => {
      expect(far).toBeGreaterThan(half![i]!)
      expect(half![i]!).toBeGreaterThan(fist![i]!)
      expect(fist![i]!).toBeLessThan(1.1)
    })
  })
})

describe('which points to believe', () => {
  it('takes the ones in space when they fit the picture', () => expect(trusted(VICTORY, VICTORY_SEEN)).toBe(VICTORY))
  it('takes the picture when they do not', () => expect(trusted(WRONG, WRONG_SEEN)).toBe(WRONG_SEEN))
  it('survives points that are all in one place', () => {
    const none = VICTORY.map(() => ({ x: 1, y: 1, z: 1 }))
    expect(trusted(none, VICTORY_SEEN)).toBe(VICTORY_SEEN)
  })
})

describe('the colour of the skin', () => {
  const bright = ([r, g, b]: number[]): number => r! * 0.3 + g! * 0.59 + b! * 0.11
  it('goes from deep to pale with the hand', () => {
    const [deep, middle, pale] = [[80, 50, 38], [150, 105, 80], [225, 175, 150]].map((one) => bright(likelyTone(one as [number, number, number])!))
    expect(deep).toBeLessThan(middle!)
    expect(middle).toBeLessThan(pale!)
  })
  it('stays a skin in strange light', () => {
    for (const light of [[255, 120, 90], [255, 255, 200], [140, 130, 120], [60, 20, 10]] as const) {
      const [r, g, b] = likelyTone([...light])!
      expect(r).toBeGreaterThan(g)
      expect(g).toBeGreaterThan(b)
      expect(r).toBeLessThanOrEqual(255)
    }
  })
  it('says nothing when there is no telling', () => {
    expect(likelyTone([60, 70, 160])).toBeNull()
    expect(likelyTone([10, 8, 5])).toBeNull()
  })
})
