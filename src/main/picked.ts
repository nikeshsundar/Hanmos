import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'

/**
 * Asks Windows which files are selected, and puts files where Ctrl+V finds
 * them, through a small helper.
 *
 * It answers in a few milliseconds but can take many seconds to start, while
 * the virus scanner looks it over. So it starts with the app and is kept.
 */
export class Picked {
  private helper: ChildProcessWithoutNullStreams | null = null
  private waiting = new Map<number, (answer: unknown) => void>()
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
      for (const answer of [...this.waiting.values()]) answer(null)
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
  async ask(window = 0): Promise<string[] | null> {
    const paths = await this.say(String(window))
    if (this.broken) return []
    return Array.isArray(paths) ? paths.filter((one): one is string => typeof one === 'string') : null
  }

  /** How often the clipboard has changed, and whether what is there now asked not to be shown around. */
  async copies(): Promise<{ count: number; secret: boolean } | null> {
    // Asked every second. Not a reason to start it again and again if it keeps falling over.
    if (!this.helper) return null
    const answer = await this.say('copies')
    if (!Array.isArray(answer) || typeof answer[0] !== 'number') return null
    return { count: answer[0], secret: answer[1] === true }
  }

  /** Ready to paste, as if they had been copied in File Explorer. One picture can also be pasted as a picture. */
  async paste(paths: string[]): Promise<boolean> {
    // In letters every code page knows. Which one the helper reads with is up to the PC.
    const list = Buffer.from(JSON.stringify(paths)).toString('base64')
    // Right after Hanmos has started for the first time, the helper may still be on its way.
    return (await this.say(`paste ${list}`, 12_000)) === true
  }

  private say(what: string, patience = 3000): Promise<unknown> {
    this.start()
    if (this.broken) return Promise.resolve(null)
    const id = this.next++
    return new Promise((resolve) => {
      const done = (answer: unknown): void => {
        clearTimeout(late)
        this.waiting.delete(id)
        resolve(answer)
      }
      const late = setTimeout(() => done(null), patience)
      this.waiting.set(id, done)
      this.helper?.stdin.write(`${id} ${what}\n`)
    })
  }

  private hear(line: string): void {
    const tab = line.indexOf('\t')
    if (tab < 0) return
    try {
      this.waiting.get(Number(line.slice(0, tab)))?.(JSON.parse(line.slice(tab + 1)))
    } catch {
      this.waiting.get(Number(line.slice(0, tab)))?.(null)
    }
  }
}
