import { Matrix4, Quaternion, Vector3 } from 'three'
import type { Point3 } from '../../shared/grip'

/** How a hand is held: which way the palm faces, and each bone against its rest. */
export interface HandPose {
  palm: Quaternion
  /** The thumb first, then index to little finger. Three bones each, from the palm out. */
  bones: Quaternion[]
}

/** Where the joints of the resting hand are: wrist, fifteen finger joints, five tips. */
export interface Rest {
  joints: Vector3[]
  tips: Vector3[]
}

const X = new Vector3(1, 0, 0)
const Z = new Vector3(0, 0, 1)
const RAD = Math.PI / 180
const clamp = (n: number, low: number, high: number): number => Math.min(Math.max(n, low), high)

/** The four points of a finger, from the knuckle to the tip. */
const chain = (rest: Rest, finger: number): Vector3[] => [0, 1, 2].map((part) => rest.joints[1 + finger * 3 + part]!).concat(rest.tips[finger]!)
const steps = (points: Vector3[]): Vector3[] => [0, 1, 2].map((i) => points[i + 1]!.clone().sub(points[i]!).normalize())

/** How far a finger's parts are bent towards the palm, and how far it leans aside. */
function bends([one, two, three]: Vector3[]): { curl: number[]; lean: number } {
  const between = (a: Vector3, b: Vector3): number => Math.atan2(-new Vector3().crossVectors(a, b).dot(X), a.dot(b))
  return { curl: [Math.atan2(-one!.z, one!.y), between(one!, two!), between(two!, three!)], lean: Math.asin(clamp(one!.x, -1, 1)) }
}

/** Fingers are hinges. They fold towards the palm and hardly any other way. */
const LIMITS = [[-22, 92], [-4, 108], [-6, 78]] as const

function finger(rest: Rest, which: number, curl: number[], lean: number): Quaternion[] {
  const [along] = steps(chain(rest, which))
  const hinge = new Vector3().crossVectors(Z, along!).normalize()
  return curl.map((angle, i) => {
    const [low, high] = LIMITS[i]!
    const fold = new Quaternion().setFromAxisAngle(hinge, clamp(angle, low * RAD, high * RAD))
    if (i > 0) return fold
    // A closed fist has no room to spread.
    const room = clamp(1 - angle / (70 * RAD), 0, 1)
    return new Quaternion().setFromAxisAngle(Z, -clamp(lean, -16 * RAD, 16 * RAD) * room).multiply(fold)
  })
}

/**
 * From the camera's 21 points to a hand that bends the way hands do.
 *
 * The points jitter and now and then bend a finger sideways. So only the angles
 * are taken from them, each one held to what a real joint can do, and the hand
 * keeps its own proportions.
 *
 * The person sees the back of their own hand, as if it reached into the screen.
 * That is the camera's picture mirrored, with near and far changed over: a turn
 * and not a reflection, so a right hand stays a right hand. A left one is told
 * as its mirror image, and drawn mirrored.
 */
export function poseFrom(world: Point3[], left: boolean, rest: Rest): HandPose {
  const at = world.map(({ x, y, z }) => new Vector3(left ? x : -x, -y, z))
  const up = new Vector3().add(at[5]!).add(at[9]!).add(at[13]!).add(at[17]!).divideScalar(4).sub(at[0]!).normalize()
  const side = at[17]!.clone().sub(at[5]!)
  side.addScaledVector(up, -side.dot(up)).normalize()
  const palm = new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(side, up, new Vector3().crossVectors(side, up)))
  const home = palm.clone().invert()
  const local = at.map((one) => one.clone().sub(at[0]!).applyQuaternion(home))

  const bones: Quaternion[] = []
  // The thumb goes round as well as to and fro, so it follows where it points.
  let before = new Quaternion()
  const [now, was] = [steps(local.slice(1, 5)), steps(chain(rest, 0))]
  for (let i = 0; i < 3; i++) {
    const carried = was[i]!.clone().applyQuaternion(before)
    const swing = new Quaternion().setFromUnitVectors(carried, now[i]!)
    const angle = 2 * Math.acos(clamp(Math.abs(swing.w), 0, 1))
    const most = 62 * RAD
    if (angle > most) swing.slerp(new Quaternion(), 1 - most / angle)
    const after = swing.multiply(before)
    bones.push(before.clone().invert().multiply(after))
    before = after.clone()
  }
  for (let i = 1; i < 5; i++) {
    const [seen, still] = [bends(steps(local.slice(1 + i * 4, 5 + i * 4))), bends(steps(chain(rest, i)))]
    bones.push(...finger(rest, i, seen.curl.map((one, k) => one - still.curl[k]!), seen.lean - still.lean))
  }
  return { palm, bones }
}

/**
 * The points in space are the better guide to how far a finger is bent, but for
 * some hands they are simply wrong. The points on the picture never are, so
 * they decide: if the two do not fit on top of each other, the picture wins.
 */
export function trusted(world: Point3[], picture: Point3[]): Point3[] {
  const middle = (points: Point3[]): [number, number] => [points.reduce((sum, p) => sum + p.x, 0) / points.length, points.reduce((sum, p) => sum + p.y, 0) / points.length]
  const [[ax, ay], [bx, by]] = [middle(world), middle(picture)]
  // The one turn and size that lays the first over the second best.
  let [same, cross, size, spread] = [0, 0, 0, 0]
  world.forEach((w, i) => {
    const [x, y, u, v] = [w.x - ax, w.y - ay, picture[i]!.x - bx, picture[i]!.y - by]
    same += x * u + y * v
    cross += x * v - y * u
    size += x * x + y * y
    spread += u * u + v * v
  })
  if (size === 0 || spread === 0) return picture
  const missed = 1 - (same * same + cross * cross) / (size * spread)
  return missed < 0.06 ? world : picture
}

/** Measured from photographs of real hands. */
const OPEN = [
  [0.096, 0.074, -0.073, 0.99], [-0.005, -0.017, -0.025, 1], [0.011, 0.068, 0.112, 0.991],
  [-0.012, -0.002, -0.055, 0.998], [0.034, 0.009, 0, 0.999], [0.022, 0.006, 0, 1],
  [-0.014, 0, -0.008, 1], [0.035, -0.001, 0, 0.999], [0.007, 0, 0, 1],
  [0.006, -0.001, 0.002, 1], [0.034, -0.007, 0, 0.999], [-0.018, 0.004, 0, 1],
  [0.124, -0.039, -0.045, 0.99], [0.034, -0.009, 0, 0.999], [-0.03, 0.008, 0, 1]
]
const FIST = [
  [0.047, 0.004, -0.094, 0.994], [0.057, -0.067, -0.202, 0.975], [0.114, -0.184, -0.467, 0.857],
  [-0.391, -0.086, -0.03, 0.916], [-0.711, -0.182, 0, 0.679], [-0.513, -0.131, 0, 0.848],
  [-0.485, 0.009, 0.009, 0.874], [-0.68, 0.019, 0, 0.733], [-0.629, 0.018, 0, 0.777],
  [-0.548, 0.104, 0.004, 0.83], [-0.59, 0.115, 0, 0.799], [-0.618, 0.12, 0, 0.777],
  [-0.327, 0.066, 0.058, 0.941], [-0.489, 0.131, 0, 0.862], [-0.608, 0.163, 0, 0.777]
]

/** A hand nobody is holding up, for showing how it is done. 0 is open, 1 is a fist. */
export function closed(much: number): Quaternion[] {
  return OPEN.map((open, i) => {
    // The little finger goes first and the thumb last, as they do.
    const late = [0.3, 0.22, 0.14, 0.07, 0][Math.floor(i / 3)]!
    const t = clamp((much * 1.3 - late) / 1, 0, 1)
    return new Quaternion().fromArray(open).normalize().slerp(new Quaternion().fromArray(FIST[i]!).normalize(), t)
  })
}
