import { wave, type Note } from '../../shared/wave'

/**
 * Made once and played as ordinary clips. An AudioContext would be shorter, but
 * making one stops the whole window for about two seconds on some PCs, exactly
 * when the file should be jumping into the hand.
 */
function clip(...notes: Note[]): () => void {
  const sound = new Audio(URL.createObjectURL(new Blob([wave(notes)], { type: 'audio/wav' })))
  sound.preload = 'auto'
  return () => {
    sound.currentTime = 0
    // A PC with no speakers is no reason to complain.
    sound.play().catch(() => {})
  }
}

export const pickedUp = clip({ from: 300, to: 900, seconds: 0.2, loud: 0.3 })
export const cameDown = clip({ from: 1100, to: 420, seconds: 0.26, loud: 0.3 }, { from: 1500, to: 640, seconds: 0.26, loud: 0.17, wait: 0.09 })
export const wentBack = clip({ from: 620, to: 240, seconds: 0.24, loud: 0.2 })
