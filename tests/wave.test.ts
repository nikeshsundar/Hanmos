import { expect, it } from 'vitest'
import { wave } from '../src/shared/wave'

it('makes a sound file that fits what it says about itself', () => {
  const file = wave([{ from: 300, to: 900, seconds: 0.2, loud: 0.3 }, { from: 900, to: 300, seconds: 0.2, loud: 0.3, wait: 0.1 }])
  const view = new DataView(file.buffer)
  expect(Buffer.from(file.subarray(0, 4)).toString()).toBe('RIFF')
  expect(view.getUint32(4, true)).toBe(file.length - 8)
  expect(view.getUint32(40, true)).toBe(file.length - 44)
  expect((file.length - 44) / 2 / 44_100).toBeCloseTo(0.3, 3)
  const samples = new Int16Array(file.buffer, 44)
  expect(Math.max(...samples)).toBeGreaterThan(4000)
  expect(Math.max(...samples)).toBeLessThan(20_000)
  // Starts and ends in silence, or it would click.
  expect(Math.abs(samples[0]!)).toBeLessThan(50)
  expect(Math.abs(samples.at(-1)!)).toBeLessThan(50)
})
