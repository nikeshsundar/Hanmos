import { CanvasTexture, Color, DoubleSide, Mesh, MeshLambertMaterial, PlaneGeometry, SRGBColorSpace, type BufferAttribute } from 'three'
import type { Item } from '../../shared/carry'
import { splitName } from '../../shared/names'
import { linkIn } from '../../shared/words'
import { ease, mix } from './stage'

/** Where a print is: its middle, its size, how it is turned and how high it is held. */
export interface Place {
  x: number
  y: number
  z: number
  width: number
  height: number
  turn: number
  /** How much the paper bends: 0 is flat on the table. */
  bow: number
}

const [ACROSS, DOWN] = [30, 22]
const FONT = "'Familjen Grotesk Variable', 'Segoe UI', system-ui, sans-serif"

/** The file as something to hold: a photo with a white edge, or a sheet of paper with its kind or its words on it. */
export function printOf(item: Pick<Item, 'name' | 'picture' | 'text'>, image: CanvasImageSource | null, ratio: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  const ink = canvas.getContext('2d')!
  if (item.picture && image) {
    const [w, h] = ratio >= 1 ? [1200, 1200 / ratio] : [1200 * ratio, 1200]
    const edge = 44
    canvas.width = Math.round(w + edge * 2)
    canvas.height = Math.round(h + edge * 2)
    ink.fillStyle = '#ffffff'
    ink.fillRect(0, 0, canvas.width, canvas.height)
    ink.imageSmoothingQuality = 'high'
    ink.drawImage(image, edge, edge, w, h)
    return canvas
  }
  canvas.width = 900
  canvas.height = 1180
  ink.fillStyle = '#ffffff'
  ink.fillRect(0, 0, 900, 1180)
  if (item.text) {
    write(ink, item.text.trim())
    return canvas
  }
  // What kind of file it is, as large as it will go.
  const kind = item.text === undefined ? splitName(item.name).ending.slice(1, 6).toUpperCase() || 'FILE' : item.name.toUpperCase()
  ink.fillStyle = '#2443d6'
  ink.font = `700 100px ${FONT}`
  const size = Math.min((100 * 740) / ink.measureText(kind).width, 380)
  ink.font = `700 ${size}px ${FONT}`
  ink.fillText(kind, 76, 90 + size * 0.74)
  if (item.text !== undefined) return canvas
  ink.fillStyle = '#101a4d'
  ink.font = `500 62px ${FONT}`
  let [line, y] = ['', 230 + size * 0.74]
  for (const letter of splitName(item.name).stem) {
    if (ink.measureText(line + letter).width > 740) {
      ink.fillText(line, 78, y)
      ;[line, y] = ['', y + 76]
      if (y > 1080) break
    }
    line += letter
  }
  if (y <= 1080) ink.fillText(line, 78, y)
  return canvas
}

/** A few words are large, and a long text is small and runs off the end. */
function write(ink: CanvasRenderingContext2D, text: string): void {
  const [left, top, width, height] = [78, 78, 744, 1024]
  ink.fillStyle = linkIn(text) ? '#2443d6' : '#101a4d'
  for (const size of [132, 104, 82, 64, 52, 44]) {
    ink.font = `${size > 70 ? 700 : 500} ${size}px ${FONT}`
    const step = size * 1.2
    const most = Math.floor(height / step)
    const lines = linesOf(ink, text, width, most + 1)
    if (lines.length > most && size > 44) continue
    lines.slice(0, most).forEach((line, i) => ink.fillText(line, left, top + size * 0.78 + i * step))
    return
  }
}

function linesOf(ink: CanvasRenderingContext2D, text: string, width: number, most: number): string[] {
  const lines: string[] = []
  const fits = (one: string): boolean => ink.measureText(one).width <= width
  for (const part of text.split('\n')) {
    let line = ''
    for (const word of part.match(/\s*\S+/g) ?? []) {
      if (fits(line + word)) {
        line += word
        continue
      }
      if (line) lines.push(line)
      line = ''
      // A web address has no spaces to break it at.
      for (const letter of word.trimStart()) {
        if (!fits(line + letter)) {
          lines.push(line)
          line = ''
        }
        line += letter
      }
      if (lines.length >= most) return lines
    }
    lines.push(line)
    if (lines.length >= most) return lines
  }
  return lines
}

/** A piece of paper that can be flat, held, or on its way between the two. */
export class Print {
  readonly mesh: Mesh<PlaneGeometry, MeshLambertMaterial>
  ratio: number

  constructor(canvas: HTMLCanvasElement) {
    this.ratio = canvas.width / canvas.height
    // Mostly its own colours: a photo has to look like the photo, whatever the lamp does.
    const material = new MeshLambertMaterial({ map: this.texture(canvas), color: '#5c5e66', side: DoubleSide, transparent: true, emissive: new Color('#ffffff'), emissiveIntensity: 0.84 })
    material.emissiveMap = material.map
    this.mesh = new Mesh(new PlaneGeometry(1, 1, ACROSS, DOWN), material)
    this.mesh.castShadow = true
    this.mesh.frustumCulled = false
  }

  private texture(canvas: HTMLCanvasElement): CanvasTexture {
    const map = new CanvasTexture(canvas)
    map.colorSpace = SRGBColorSpace
    map.anisotropy = 8
    return map
  }

  /** A sharper picture has arrived. */
  redraw(canvas: HTMLCanvasElement): void {
    this.mesh.material.map?.dispose()
    this.ratio = canvas.width / canvas.height
    this.mesh.material.map = this.mesh.material.emissiveMap = this.texture(canvas)
  }

  /** As big as fits into a square of this side. */
  within(side: number): { width: number; height: number } {
    return this.ratio >= 1 ? { width: side, height: side / this.ratio } : { width: side * this.ratio, height: side }
  }

  fade(alpha: number): void {
    this.mesh.material.opacity = alpha
    this.mesh.castShadow = alpha > 0.5
    this.mesh.visible = alpha > 0.01
  }

  /**
   * Somewhere between two places. The corner nearest to the hand goes first and
   * the rest is pulled along behind it, the way a sheet is snatched off a desk.
   */
  lay(from: Place, to: Place, t: number, hand?: { x: number; y: number }): void {
    const points = this.mesh.geometry.getAttribute('position') as BufferAttribute
    const farthest = hand ? Math.hypot(Math.abs(hand.x - from.x) + from.width / 2, Math.abs(hand.y - from.y) + from.height / 2) : 1
    const lag = hand && t < 1 ? 0.55 : 0
    for (let j = 0, i = 0; j <= DOWN; j++) {
      for (let k = 0; k <= ACROSS; k++, i++) {
        const [u, v] = [k / ACROSS - 0.5, 0.5 - j / DOWN]
        const [ax, ay, az] = spot(from, u, v)
        const [bx, by, bz] = spot(to, u, v)
        const far = lag ? Math.min(Math.hypot(ax - hand!.x, ay - hand!.y) / farthest, 1) : 0
        const s = ease(Math.min(Math.max(t * (1 + lag) - far * lag, 0), 1))
        // It rises off the desk on the way.
        points.setXYZ(i, mix(ax, bx, s), mix(ay, by, s), mix(az, bz, s) + (lag ? Math.sin(s * Math.PI) * 60 : 0))
      }
    }
    points.needsUpdate = true
    this.mesh.geometry.computeVertexNormals()
  }

  dispose(): void {
    this.mesh.removeFromParent()
    this.mesh.material.map?.dispose()
    this.mesh.material.dispose()
    this.mesh.geometry.dispose()
  }
}

function spot({ x, y, z, width, height, turn, bow }: Place, u: number, v: number): [number, number, number] {
  const [px, py] = [u * width, v * height]
  const [c, s] = [Math.cos(turn), Math.sin(turn)]
  return [x + px * c - py * s, y + px * s + py * c, z + bow * (4 * u * u - 0.35 + (0.5 - v) * 0.4) * width * 0.12]
}
