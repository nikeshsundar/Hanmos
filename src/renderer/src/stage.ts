import { DirectionalLight, HemisphereLight, Mesh, OrthographicCamera, PlaneGeometry, Scene, ShadowMaterial, PCFShadowMap, WebGLRenderer } from 'three'

/**
 * A sheet of glass over the page, with things lying on it and held above it.
 *
 * One unit is one CSS pixel, the middle is 0, and up is up. Light falls from the
 * upper left, and whatever is lifted off the sheet throws its shadow on it.
 */
export class Stage {
  readonly scene = new Scene()
  private readonly renderer: WebGLRenderer
  private readonly camera = new OrthographicCamera(-1, 1, 1, -1, -3000, 3000)
  private readonly sun = new DirectionalLight('#fff3e2', 2.5)
  private readonly floor = new Mesh(new PlaneGeometry(1, 1), new ShadowMaterial({ color: '#070d33' }))
  width = 0
  height = 0

  constructor(canvas: HTMLCanvasElement, darkness = 0.34, detail = 1024) {
    this.renderer = new WebGLRenderer({ canvas, alpha: true, antialias: true, premultipliedAlpha: true })
    this.renderer.setClearColor(0, 0)
    this.renderer.shadowMap.enabled = true
    this.renderer.shadowMap.type = PCFShadowMap
    this.floor.material.opacity = darkness
    this.floor.receiveShadow = true
    this.sun.castShadow = true
    this.sun.shadow.mapSize.set(detail, detail)
    this.sun.shadow.radius = 5
    this.sun.shadow.bias = -0.002
    this.sun.shadow.normalBias = 3
    this.scene.add(new HemisphereLight('#ffffff', '#9a6a58', 1.55), this.sun, this.sun.target, this.floor)
  }

  /** Fits the canvas to its place on the page. Call before drawing; it is cheap. */
  fit(width: number, height: number): void {
    const sharp = Math.min(devicePixelRatio, 2)
    if (width === this.width && height === this.height && this.renderer.getPixelRatio() === sharp) return
    this.width = width
    this.height = height
    this.renderer.setPixelRatio(sharp)
    this.renderer.setSize(width, height, false)
    Object.assign(this.camera, { left: -width / 2, right: width / 2, top: height / 2, bottom: -height / 2 }).updateProjectionMatrix()
    this.shade()
    // Seen from the sun, all of the sheet and whatever is lifted off it.
    const half = Math.hypot(width, height) * 0.62
    const reach = half * 2
    this.sun.position.set(-reach * 0.24, reach * 0.4, reach)
    Object.assign(this.sun.shadow.camera, { left: -half, right: half, top: half, bottom: -half, near: 1, far: reach * 3 }).updateProjectionMatrix()
    this.sun.shadow.needsUpdate = true
  }

  /**
   * Where shadows may fall; everywhere, if not said. Looking for shadows on the
   * whole of a large screen is the most work there is, and most of it is empty.
   */
  shade(left = -this.width / 2, bottom = -this.height / 2, right = this.width / 2, top = this.height / 2): void {
    this.floor.position.set((left + right) / 2, (bottom + top) / 2, 0)
    this.floor.scale.set(right - left, top - bottom, 1)
  }

  draw(): void {
    this.renderer.render(this.scene, this.camera)
  }

  clear(): void {
    this.renderer.clear()
  }
}

export const ease = (t: number): number => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2)
export const soft = (t: number): number => 1 - (1 - t) ** 3
export const mix = (a: number, b: number, t: number): number => a + (b - a) * t
export const portion = (now: number, since: number, long: number): number => Math.min(Math.max((now - since) / long, 0), 1)
/** How much of the way to go in this frame, whatever the frame rate. */
export const towards = (speed: number, seconds: number): number => 1 - Math.exp(-speed * seconds)
