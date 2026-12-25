import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'

/**
 * Asks Windows which files are selected, through a small helper.
 *
 * It answers in a few milliseconds but can take many seconds to start, while
 * the virus scanner looks it over. So it starts with the app and is kept.
 */
export class Picked {
  private helper: ChildProcessWithoutNullStreams | null = null
  private waiting = new Map<number, (paths: string[] | null) => void>()
  private next = 1
  private ready = false
  /** It cannot run on this PC at all. Said once, so nobody waits for it again. */
  private broken = false

  constructor(private readonly script: string) {}

  start(): void {
    if (this.helper || this.broken) return
    this.ready = false
    const child = spawn(
      'powershell.exe',
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', this.script, '-Skip', String(process.pid)],
      { windowsHide: true }
    )
    this.helper = child
    let buffer = ''
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      buffer += chunk
      for (let at = buffer.indexOf('\n'); at >= 0; at = buffer.indexOf('\n')) {
        const line = buffer.slice(0, at).trim()
        if (line === 'ready') this.ready = true
        else this.hear(line)
        buffer = buffer.slice(at + 1)
      }
    })
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => console.error('Picked:', chunk.trim()))
    const gone = (): void => {
      if (this.helper !== child) return
      this.helper = null
      if (!this.ready) this.broken = true
      for (const answer of [...this.waiting.values()]) answer(this.broken ? [] : null)
    }
    child.on('error', gone)
    child.on('exit', gone)
    child.stdin.on('error', gone)
  }

  stop(): void {
    const child = this.helper
    this.helper = null
    for (const answer of [...this.waiting.values()]) answer(null)
    child?.kill()
  }

  /**
   * An empty list: nothing is selected. Null: it did not say, which is not the
   * same. Guessing would take the whole screen when a file was meant.
   */
  ask(window = 0, patience = 3000): Promise<string[] | null> {
    this.start()
    if (this.broken) return Promise.resolve([])
    const id = this.next++
    return new Promise((resolve) => {
      const done = (paths: string[] | null): void => {
        clearTimeout(late)
        this.waiting.delete(id)
        resolve(paths)
      }
      const late = setTimeout(() => done(null), patience)
      this.waiting.set(id, done)
      this.helper?.stdin.write(`${id} ${window}\n`)
    })
  }

  private hear(line: string): void {
    const tab = line.indexOf('\t')
    if (tab < 0) return
    try {
      const paths: unknown = JSON.parse(line.slice(tab + 1))
      const list = Array.isArray(paths) ? paths.filter((one): one is string => typeof one === 'string') : null
      this.waiting.get(Number(line.slice(0, tab)))?.(list)
    } catch {
      this.waiting.get(Number(line.slice(0, tab)))?.(null)
    }
  }
}
