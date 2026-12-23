import {
  Bone,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  DoubleSide,
  Group,
  Matrix4,
  Mesh,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  Quaternion,
  Skeleton,
  SkinnedMesh,
  SRGBColorSpace,
  Vector3
} from 'three'
import handFile from './assets/hand.bin?url'
import darkSkin from './assets/skin-dark.jpg'
import lightSkin from './assets/skin-light.jpg'
import type { Rest } from './pose'

export type Tone = [red: number, green: number, blue: number]

/** Used until the camera has seen the person's own. */
export const SOME_TONE: Tone = [178, 124, 92]
/** The back of the hand in the two photographs. */
const LIGHT: Tone = [212, 152, 120]
const DARK: Tone = [94, 60, 44]
const SLEEVE = '#ffb51f'

const bright = ([r, g, b]: Tone): number => r * 0.3 + g * 0.59 + b * 0.11

interface Parts {
  geometry: BufferGeometry
  rest: Rest
  skins: [HTMLImageElement, HTMLImageElement]
}

let parts: Promise<Parts> | null = null

function picture(from: string): Promise<HTMLImageElement> {
  const image = new Image()
  image.src = from
  return image.decode().then(() => image)
}

async function load(): Promise<Parts> {
  const [bytes, light, dark] = await Promise.all([fetch(handFile).then((answer) => answer.arrayBuffer()), picture(lightSkin), picture(darkSkin)])
  const long = new DataView(bytes).getUint32(0, true)
  const about = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 4, long))) as { corners: number; index: number; joints: number[][]; tips: number[][] }
  let at = 4 + long
  const floats = (count: number): Float32Array => {
    const part = new Float32Array(bytes, at, count)
    at += count * 4
    return part
  }
  const small = (count: number): Uint8Array => {
    const part = new Uint8Array(bytes, at, count)
    at += count
    return part
  }
  const n = about.corners
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(floats(n * 3), 3))
  geometry.setAttribute('normal', new BufferAttribute(floats(n * 3), 3))
  geometry.setAttribute('uv', new BufferAttribute(floats(n * 2), 2))
  geometry.setAttribute('skinIndex', new BufferAttribute(small(n * 4), 4))
  geometry.setAttribute('skinWeight', new BufferAttribute(small(n * 4), 4, true))
  geometry.setIndex(new BufferAttribute(new Uint16Array(bytes, at, about.index), 1))
  const points = (list: number[][]): Vector3[] => list.map(([x, y, z]) => new Vector3(x, y, z))
  return { geometry, rest: { joints: points(about.joints), tips: points(about.tips) }, skins: [light, dark] }
}

/** A shirt sleeve with a turned cuff. It also hides where the arm stops. */
function sleeve(): Mesh {
  const [around, down] = [56, 34]
  const corners: number[] = []
  const index: number[] = []
  for (let j = 0; j <= down; j++) {
    // The first rings run up the inside of the cuff, over its edge and down again.
    const inside = j < 4
    const t = inside ? 0 : (j - 4) / (down - 4)
    const y = inside ? -0.52 + j * 0.115 : -0.14 - t ** 1.15 * 4.5
    const cuff = !inside && y > -0.74
    const wide = (inside ? 0.37 + (j === 3 ? 0.018 : 0) : cuff ? 0.425 : 0.4 + t * 0.2) + (j === 4 ? -0.012 : 0)
    for (let i = 0; i <= around; i++) {
      const angle = (i / around) * Math.PI * 2
      const fold = cuff || inside ? 0 : 0.022 * Math.sin(angle * 3 + y * 4.2) + 0.018 * Math.sin(angle * 2 - y * 7.5 + 1) + 0.012 * Math.sin(y * 13 + angle * 5)
      corners.push(Math.cos(angle) * (wide + fold) * 1.02 + 0.02, y + 0.012 * Math.sin(angle * 2 + 0.6), Math.sin(angle) * (wide + fold) * 0.84 - 0.02)
      if (i < around && j < down) {
        const a = j * (around + 1) + i
        index.push(a, a + 1, a + around + 1, a + 1, a + around + 2, a + around + 1)
      }
    }
  }
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(corners), 3))
  geometry.setIndex(index)
  geometry.computeVertexNormals()
  const mesh = new Mesh(geometry, new MeshStandardMaterial({ color: SLEEVE, roughness: 0.92, side: DoubleSide }))
  mesh.castShadow = mesh.receiveShadow = true
  return mesh
}

/**
 * A human hand in a sleeve. One unit is the length of the palm; the fingers
 * point up and the back of the hand faces the viewer until it is posed.
 */
export class HumanHand {
  /** Where it is, how big, and whether it is a left one. */
  readonly group = new Group()
  /** Which way it is turned. Inside the mirror, so a left hand turns like a left hand. */
  readonly body = new Group()
  readonly rest: Rest
  private readonly bones: Bone[]
  private readonly skin: MeshPhysicalMaterial
  private readonly canvas = document.createElement('canvas')
  private tone: Tone = [0, 0, 0]

  private constructor(private readonly from: Parts) {
    this.rest = from.rest
    const { joints } = from.rest
    // The wrist, three for each finger, and the arm. None is turned at rest.
    this.bones = Array.from({ length: 17 }, () => new Bone())
    this.bones.forEach((bone, i) => {
      if (i === 0) return
      const parent = i === 16 || (i - 1) % 3 === 0 ? 0 : i - 1
      this.bones[parent]!.add(bone)
      bone.position.copy(i === 16 ? new Vector3() : joints[i]!.clone().sub(parent === 0 ? new Vector3() : joints[parent]!))
    })
    this.canvas.width = this.canvas.height = 1024
    const map = new CanvasTexture(this.canvas)
    map.colorSpace = SRGBColorSpace
    map.flipY = false
    map.anisotropy = 8
    const bumps = new CanvasTexture(this.relief())
    bumps.flipY = false
    this.skin = new MeshPhysicalMaterial({ map, bumpMap: bumps, bumpScale: 1.6, roughness: 0.56, specularIntensity: 0.55, sheen: 0.35, sheenRoughness: 0.5, sheenColor: new Color('#ff9a7a') })
    const mesh = new SkinnedMesh(from.geometry, this.skin)
    mesh.frustumCulled = false
    mesh.castShadow = mesh.receiveShadow = true
    mesh.add(this.bones[0]!)
    // The skeleton takes its rest from where the bones are now.
    mesh.updateMatrixWorld(true)
    mesh.bind(new Skeleton(this.bones), new Matrix4())
    this.body.add(mesh)
    this.group.add(this.body)
    this.bones[16]!.add(sleeve())
    this.setTone(SOME_TONE)
  }

  static async make(): Promise<HumanHand> {
    return new HumanHand(await (parts ??= load()))
  }

  /** The lines and pores of the skin, as heights. */
  private relief(): HTMLCanvasElement {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 1024
    const ink = canvas.getContext('2d', { willReadFrequently: true })!
    ink.filter = 'grayscale(1) contrast(1.25)'
    ink.drawImage(this.from.skins[1], 0, 0)
    ink.globalCompositeOperation = 'difference'
    ink.filter = 'grayscale(1) contrast(1.25) blur(14px)'
    ink.drawImage(this.from.skins[1], 0, 0)
    ink.filter = 'none'
    ink.globalCompositeOperation = 'source-over'
    const image = ink.getImageData(0, 0, 1024, 1024)
    let seed = 7
    for (let i = 0; i < image.data.length; i += 4) {
      seed = (seed * 16_807) % 2_147_483_647
      const height = 150 - image.data[i]! * 1.5 + (seed / 2_147_483_647 - 0.5) * 16
      image.data[i] = image.data[i + 1] = image.data[i + 2] = height
    }
    ink.putImageData(image, 0, 0)
    return canvas
  }

  /** Skin of this colour: between the two photographs, then brought to it exactly. */
  setTone(tone: Tone): void {
    if (tone.every((one, i) => Math.abs(one - this.tone[i]!) < 2)) return
    this.tone = [...tone]
    const dark = Math.min(Math.max((bright(LIGHT) - bright(tone)) / (bright(LIGHT) - bright(DARK)), 0), 1)
    const ink = this.canvas.getContext('2d')!
    ink.globalAlpha = 1
    ink.drawImage(this.from.skins[0], 0, 0)
    ink.globalAlpha = dark
    ink.drawImage(this.from.skins[1], 0, 0)
    ink.globalAlpha = 1
    this.skin.map!.needsUpdate = true
    const mixed = LIGHT.map((one, i) => one + (DARK[i]! - one) * dark)
    const linear = (n: number): number => (n / 255) ** 2.2
    this.skin.color.setRGB(...(tone.map((one, i) => linear(one) / linear(mixed[i]!)) as Tone))
  }

  /** Goes part of the way there. 1 is all of it. */
  bend(bones: Quaternion[], part = 1): void {
    bones.forEach((one, i) => this.bones[i + 1]!.quaternion.slerp(one, part))
  }

  setLeft(left: boolean): void {
    this.group.scale.x = Math.abs(this.group.scale.x) * (left ? -1 : 1)
  }
}
