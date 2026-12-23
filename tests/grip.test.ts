import { describe, expect, it } from 'vitest'
import { Grip, poseOf, type Move, type Point3, type Pose } from '../src/shared/grip'

/** Runs poses past the grip at 30 pictures a second and says what came out. */
function play(...parts: [Pose | null, number][]): Move[] {
  const grip = new Grip()
  const moves: Move[] = []
  let now = 1000
  for (const [pose, long] of parts) {
    for (const end = now + long; now < end; now += 33) {
      const move = grip.update(now, pose)
      if (move) moves.push(move)
    }
  }
  return moves
}

/** A hand with every finger as far along as asked: 1 is straight, 0 is curled. */
function hand(...straight: number[]): Point3[] {
  const joints: Point3[] = Array.from({ length: 21 }, () => ({ x: 0, y: 0, z: 0 }))
  straight.forEach((one, finger) => {
    const x = (finger - 1.5) * 0.02
    const at = 5 + finger * 4
    joints[at] = { x, y: 0.09, z: 0 }
    joints[at + 1] = { x, y: 0.12, z: 0.01 }
    joints[at + 2] = { x, y: 0.12 + (one - 0.5) * 0.04, z: 0.02 }
    joints[at + 3] = { x, y: 0.12 + (one - 0.5) * 0.1, z: 0.02 }
  })
  return joints
}

describe('the shape of a hand', () => {
  it('knows open from closed', () => {
    expect(poseOf(hand(1, 1, 1, 1))).toBe('open')
    expect(poseOf(hand(0, 0, 0, 0))).toBe('fist')
  })
  it('does not take pointing or a victory sign for either', () => {
    expect(poseOf(hand(1, 0, 0, 0))).toBe('other')
    expect(poseOf(hand(1, 1, 0, 0))).toBe('other')
  })
  it('says nothing about half a hand', () => expect(poseOf([])).toBe('other'))
})

describe('closing and opening', () => {
  it('grabs when an open hand closes', () => expect(play(['open', 400], ['fist', 400])).toEqual(['close']))
  it('allows for the shapes in between', () => {
    expect(play(['open', 400], ['other', 300], ['fist', 400])).toEqual(['close'])
  })
  it('lets go when it opens again', () => {
    expect(play(['open', 400], ['fist', 900], ['open', 400])).toEqual(['close', 'open'])
  })
  it('ignores a fist that was never open: a chin in a hand', () => expect(play(['fist', 5000])).toEqual([]))
  it('ignores a hand that is only open: waving', () => expect(play(['open', 5000])).toEqual([]))
  it('ignores one bad picture', () => {
    expect(play(['open', 400], ['fist', 33], ['open', 400])).toEqual([])
    expect(play(['fist', 400], ['open', 66], ['fist', 400])).toEqual([])
  })
  it('ignores a slow change', () => expect(play(['open', 400], ['other', 1500], ['fist', 400])).toEqual([]))
  it('gets over a short blink of the tracker', () => {
    expect(play(['open', 400], [null, 200], ['fist', 400])).toEqual(['close'])
  })
  it('starts again when the hand has been away', () => {
    expect(play(['open', 400], [null, 900], ['fist', 400])).toEqual([])
    expect(play(['open', 400], ['fist', 400], [null, 900], ['open', 900])).toEqual(['close'])
  })
  it('can be asked to be surer about opening', () => {
    const grip = new Grip()
    grip.openFor = 550
    const seen: Move[] = []
    for (let t = 0; t < 1200; t += 33) seen.push(grip.update(t, t < 300 ? 'fist' : 'open'))
    const at = seen.indexOf('open') * 33
    expect(at).toBeGreaterThanOrEqual(840)
    expect(at).toBeLessThan(950)
  })
})
