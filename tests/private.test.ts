import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { APP_POLICY } from '../src/shared/policy'

/**
 * The hand tracker tries to send usage reports to Google. Neither the page nor
 * the thread it runs in is allowed to talk to anybody, and this makes sure it
 * stays that way.
 */
const rulesOf = (policy: string): Record<string, string[]> =>
  Object.fromEntries(policy.split(';').map((one) => { const [name, ...rest] = one.trim().split(/\s+/); return [name!, rest] }))

const page = readFileSync('src/renderer/index.html', 'utf8')
const inPage = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(page)?.[1] ?? ''

describe.each([['the page with the camera', inPage], ['every file the app hands out, threads included', APP_POLICY]])('%s', (_name, policy) => {
  const rules = rulesOf(policy)
  it('starts from nothing allowed', () => expect(rules['default-src']).toEqual(["'none'"]))
  it('can only reach the app itself', () => {
    expect(rules['connect-src']).toEqual(["'self'"])
    expect(policy).not.toMatch(/https?:|wss?:|\*/)
  })
})

describe('the main program', () => {
  const main = readFileSync('src/main/index.ts', 'utf8')
  it('sends the rules along with every file', () => expect(main).toContain("headers.set('Content-Security-Policy', APP_POLICY)"))
  it('turns away anything meant for the web', () => expect(main).toMatch(/onBeforeRequest\(\{ urls: \['http:\/\/\*\/\*', 'https:\/\/\*\/\*', 'ws:\/\/\*\/\*', 'wss:\/\/\*\/\*'\] \}, \(_request, answer\) => answer\(\{ cancel: true \}\)\)/))
})
