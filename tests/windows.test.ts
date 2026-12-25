import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { lanAddress } from '../src/main/address'
import { Picked } from '../src/main/picked'

/** What Windows says about itself, made up here so the tests run anywhere. */
const pc = vi.hoisted(() => ({ networks: {} as Record<string, string>, wayOut: '', selected: '' }))

vi.mock('node:os', () => ({
  networkInterfaces: () => Object.fromEntries(Object.entries(pc.networks).map(([name, address]) => [name, [{ family: 'IPv4', internal: false, address }]]))
}))
vi.mock('node:dgram', () => ({
  createSocket: () => ({ once: () => {}, close: () => {}, connect: (_port: number, _to: string, done: () => void) => done(), address: () => ({ address: pc.wayOut }) })
}))
vi.mock('node:child_process', () => ({
  spawn: () => {
    const [stdin, stdout, stderr] = [new PassThrough(), new PassThrough(), new PassThrough()]
    stdout.write('ready\n')
    stdin.on('data', (line: Buffer) => stdout.write(`${line.toString().split(' ')[0]}\t${pc.selected}\n`))
    return Object.assign(new EventEmitter(), { stdin, stdout, stderr, kill: () => {} })
  }
}))

describe('the address in the code', () => {
  beforeEach(() => (pc.wayOut = '192.168.1.20'))
  it('is the one on the Wi-Fi, not one of a virtual machine', async () => {
    pc.networks = { 'VMware Network Adapter VMnet8': '192.168.80.1', 'Wi-Fi': '192.168.1.20' }
    expect(await lanAddress()).toBe('192.168.1.20')
  })
  it('is still the Wi-Fi when a VPN has taken over the way out', async () => {
    pc.networks = { 'My VPN': '10.8.0.2', 'Wi-Fi': '192.168.1.20' }
    pc.wayOut = '10.8.0.2'
    expect(await lanAddress()).toBe('192.168.1.20')
  })
  it('is found behind a Hyper-V switch', async () => {
    pc.networks = { 'vEthernet (Default Switch)': '172.20.0.1', 'vEthernet (External)': '192.168.1.20' }
    expect(await lanAddress()).toBe('192.168.1.20')
  })
  it('is nothing without a network', async () => {
    pc.networks = {}
    expect(await lanAddress()).toBeNull()
  })
})

describe('what is selected', () => {
  const ask = (): Promise<string[] | null> => new Picked('picked.ps1').ask()
  it('is a list of files, or an empty one', async () => {
    pc.selected = '["C:\\\\a.txt"]'
    expect(await ask()).toEqual(['C:\\a.txt'])
    pc.selected = '[]'
    expect(await ask()).toEqual([])
  })
  // An empty list takes a picture of the whole screen. Not knowing must not.
  it('is not "nothing" when File Explorer would not say', async () => {
    pc.selected = 'null'
    expect(await ask()).toBeNull()
  })
})
