import { describe, expect, it } from 'vitest'
import { Copied, FRESH_MS, forWindows, letters, linkIn, plain, textName } from '../src/shared/words'

describe('a link', () => {
  it('is a web address and nothing else', () => {
    expect(linkIn('  https://example.com/a?b=c#d \n')).toBe('https://example.com/a?b=c#d')
    expect(linkIn('HTTP://EXAMPLE.com')).toBe('http://example.com/')
    for (const text of ['see https://example.com', 'https://a.com https://b.com', 'example.com', '', 'https://']) expect(linkIn(text), text).toBeNull()
  })
  it('is never something that starts a program', () => {
    for (const text of ['file:///C:/Windows/System32/calc.exe', 'javascript:alert(1)', 'ms-settings:privacy', 'C:\\Windows', '\\\\server\\share', 'mailto:a@b.c']) expect(linkIn(text), text).toBeNull()
  })
  it('is called one', () => {
    expect([textName('https://example.com'), textName('hello')]).toEqual(['Link', 'Text'])
  })
})

describe('the ends of lines', () => {
  it('are what each side expects', () => {
    expect(forWindows('a\nb\r\nc\rd')).toBe('a\r\nb\r\nc\r\nd')
    expect(plain('a\r\nb\rc\nd\0')).toBe('a\nb\nc\nd')
    expect([letters(1), letters(1234)]).toEqual(['1 letter', '1,234 letters'])
  })
})

describe('what was just copied', () => {
  it('is not what was there before Hanmos started', () => {
    const copied = new Copied()
    copied.saw(7, 1000)
    copied.saw(7, 2000)
    expect(copied.isFresh(2000)).toBe(false)
  })
  it('goes stale', () => {
    const copied = new Copied()
    copied.saw(7, 0)
    copied.saw(8, 1000)
    copied.saw(8, 2000)
    expect(copied.isFresh(1000 + FRESH_MS)).toBe(true)
    expect(copied.isFresh(1001 + FRESH_MS)).toBe(false)
  })
  it('is picked up once, until something else is copied', () => {
    const copied = new Copied()
    copied.saw(7, 0)
    copied.saw(8, 1000)
    copied.done()
    copied.saw(8, 2000)
    expect(copied.isFresh(2000)).toBe(false)
    copied.saw(9, 3000)
    expect(copied.isFresh(3000)).toBe(true)
  })
  it('is not what Hanmos put there itself, whether it knows the count or not', () => {
    for (const count of [9, null]) {
      const copied = new Copied()
      copied.saw(7, 0)
      copied.saw(8, 1000)
      copied.done(count)
      copied.saw(9, 1100)
      expect(copied.isFresh(1100), String(count)).toBe(false)
    }
  })
})
