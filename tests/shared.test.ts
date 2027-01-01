import { describe as group, expect, it } from 'vitest'
import { Carrying, TIRED_MS, type Item } from '../src/shared/carry'
import { describe, numbered, pictureType, safeName, sizeText } from '../src/shared/names'
import { DEFAULTS, settingsFrom } from '../src/shared/settings'

const item = (name = 'a.jpg'): Item => ({ id: name, name, size: 1, picture: true, thumb: '' })

group('carrying', () => {
  it('comes down on the other side, once', () => {
    const hand = new Carrying()
    expect(hand.lift('pc', [item()], 0)).toBe(true)
    expect(hand.land('pc')).toBeNull()
    expect(hand.land('phone')).toHaveLength(1)
    expect(hand.land('phone')).toBeNull()
  })
  it('holds one thing at a time', () => {
    const hand = new Carrying()
    hand.lift('pc', [item('first')], 0)
    expect(hand.lift('phone', [item('second')], 1)).toBe(false)
    expect(hand.now()?.items[0]?.name).toBe('first')
  })
  it('does not lift nothing', () => expect(new Carrying().lift('pc', [], 0)).toBe(false))
  it('gets tired', () => {
    const hand = new Carrying()
    expect(hand.tired(1e9)).toBe(false)
    hand.lift('pc', [item()], 1000)
    expect(hand.tired(1000 + TIRED_MS - 1)).toBe(false)
    expect(hand.tired(1000 + TIRED_MS)).toBe(true)
  })
})

group('names from a phone', () => {
  it('cannot leave the folder', () => {
    expect(safeName('../../Windows/System32/x.dll')).toBe('x.dll')
    expect(safeName('C:\\Users\\me\\a.txt')).toBe('a.txt')
    expect(safeName('..')).toBe('file')
    expect(safeName('a.txt:hidden')).toBe('a.txthidden')
  })
  it('cannot be a name Windows keeps', () => {
    expect(safeName('CON')).toBe('_CON')
    expect(safeName('nul.txt')).toBe('_nul.txt')
    expect(safeName('console.txt')).toBe('console.txt')
  })
  it('cannot hide what it is', () => {
    expect(safeName('photo\u202egpj.exe')).toBe('photogpj.exe')
    expect(safeName('photo.jpg. . ')).toBe('photo.jpg')
  })
  it('keeps other alphabets', () => expect(safeName('பொங்கல் 2026.jpg')).toBe('பொங்கல் 2026.jpg'))
  it('shortens and keeps the ending', () => {
    const short = safeName(`${'a'.repeat(400)}.jpeg`)
    expect(short).toHaveLength(120)
    expect(short.endsWith('a.jpeg')).toBe(true)
  })
  it('counts up beside a file that is there', () => {
    expect(numbered('a.b.jpg', 1)).toBe('a.b.jpg')
    expect(numbered('a.b.jpg', 2)).toBe('a.b (2).jpg')
    expect(numbered('notes', 3)).toBe('notes (3)')
  })
})

group('words', () => {
  it('says sizes', () => {
    expect(sizeText(0)).toBe('0 bytes')
    expect(sizeText(2_400_000)).toBe('2.4 MB')
    expect(sizeText(999_900)).toBe('1.0 MB')
    expect(sizeText(48_000)).toBe('48 KB')
  })
  it('says what is held', () => {
    expect(describe([item()])).toBe('a.jpg')
    expect(describe([item(), item(), item()])).toBe('a.jpg and 2 more')
  })
  it('only shows kinds that cannot run', () => {
    expect(pictureType('a.JPG')).toBe('image/jpeg')
    expect(pictureType('a.svg')).toBeNull()
    expect(pictureType('a.html')).toBeNull()
  })
})

group('settings', () => {
  it('survives a damaged file', () => {
    expect(settingsFrom('')).toEqual(DEFAULTS)
    expect(settingsFrom('{"port":"x","key":7,"always":"yes"')).toEqual(DEFAULTS)
    expect(settingsFrom('null')).toEqual(DEFAULTS)
    expect(settingsFrom('{"port":80,"key":"short"}')).toEqual(DEFAULTS)
  })
  it('keeps what is good', () => {
    const good = { hotkey: 'Control+Alt+H', key: 'abcdefghijklmnopqrstuvwx', port: 5000, always: true, line: 5001, share: false, linked: [{ id: 'one', name: 'Pixel 8', hash: 'h'.repeat(43) }] }
    expect(settingsFrom(JSON.stringify(good))).toEqual(good)
  })
  it('knows the ones from before there were linked phones', () => {
    expect(settingsFrom('{"key":"abcdefghijklmnopqrstuvwx","port":5000}')).toMatchObject({ port: 5000, line: 4748, share: true, linked: [] })
  })
  it('lets in no phone that is only half written down', () => {
    for (const linked of [7, {}, [null, 7, {}, { id: 'a', name: 'b', hash: '' }, { id: '../a', name: 'b', hash: 'h'.repeat(43) }]]) expect(settingsFrom(JSON.stringify({ linked })).linked).toEqual([])
  })
})
