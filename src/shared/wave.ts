/** One note that slides from one pitch to another, like a drop of something heavy. */
export interface Note {
  from: number
  to: number
  seconds: number
  loud: number
  /** Seconds before it begins. */
  wait?: number
}

const RATE = 44_100

/** The notes as a .wav file. */
export function wave(notes: Note[]): Uint8Array<ArrayBuffer> {
  const long = Math.max(...notes.map(({ seconds, wait = 0 }) => seconds + wait))
  const sound = new Float32Array(Math.ceil(long * RATE))
  for (const { from, to, seconds, loud, wait = 0 } of notes) {
    let turn = 0
    const start = Math.round(wait * RATE)
    const count = Math.floor(seconds * RATE)
    for (let i = 0; i < count && start + i < sound.length; i++) {
      const t = i / count
      const pitch = from * (to / from) ** Math.min(t / 0.7, 1)
      turn += (pitch * 2 * Math.PI) / RATE
      // In at once, but not with a click, and away to nothing.
      const volume = Math.min(i / (0.008 * RATE), 1) * loud * Math.exp(-5 * t) * (1 - t)
      sound[start + i]! += Math.sin(turn) * volume
    }
  }
  const file = new DataView(new ArrayBuffer(44 + sound.length * 2))
  const text = (at: number, letters: string): void => [...letters].forEach((one, i) => file.setUint8(at + i, one.charCodeAt(0)))
  text(0, 'RIFF')
  file.setUint32(4, 36 + sound.length * 2, true)
  text(8, 'WAVEfmt ')
  file.setUint32(16, 16, true)
  file.setUint16(20, 1, true)
  file.setUint16(22, 1, true)
  file.setUint32(24, RATE, true)
  file.setUint32(28, RATE * 2, true)
  file.setUint16(32, 2, true)
  file.setUint16(34, 16, true)
  text(36, 'data')
  file.setUint32(40, sound.length * 2, true)
  sound.forEach((one, i) => file.setInt16(44 + i * 2, Math.max(-1, Math.min(1, one)) * 32_767, true))
  return new Uint8Array(file.buffer)
}
