import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { addressFacing, lanAddress } from '../src/main/address'
import { Picked } from '../src/main/picked'

/** What Windows says about itself, made up here so the tests run anywhere. */
const pc = vi.hoisted(() => ({ networks: {} as Record<string, string>, wayOut: '', selected: '', asked: [] as string[] }))

vi.mock('node:os', () => ({
  networkInterfaces: () => Object.fromEntries(Object.entries(pc.networks).map(([name, address]) => [name, [{ family: 'IPv4', internal: false, address, netmask: '255.255.255.0' }]]))
}))
vi.mock('node:dgram', () => ({
  createSocket: () => ({ once: () => {}, close: () => {}, connect: (_port: number, _to: string, done: () => void) => done(), address: () => ({ address: pc.wayOut }) })
}))
vi.mock('node:child_process', () => ({
  spawn: () => {
    const [stdin, stdout, stderr] = [new PassThrough(), new PassThrough(), new PassThrough()]
    stdout.write('ready\n')
    stdin.on('data', (line: Buffer) => {
      const [id, ...what] = line.toString().trim().split(' ')
      pc.asked = what
      stdout.write(`${id}\t${pc.selected}\n`)
    })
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

describe('the address on the network of a phone', () => {
  it('is the one that phone can see', () => {
    pc.networks = { 'Ethernet 2': '10.0.7.2', 'Wi-Fi': '192.168.1.20' }
    expect(addressFacing('192.168.1.77')).toBe('192.168.1.20')
    expect(addressFacing('10.0.7.200')).toBe('10.0.7.2')
    expect(addressFacing('172.16.0.1')).toBeNull()
  })
})

describe('the clipboard', () => {
  it('is only asked how often it has changed', async () => {
    const picked = new Picked('picked.ps1')
    expect(await picked.copies()).toBeNull()
    picked.start()
    pc.selected = '[42,true]'
    expect(await picked.copies()).toEqual({ count: 42, secret: true })
    pc.selected = 'null'
    expect(await picked.copies()).toBeNull()
  })
  it('gets paths in letters that every PC reads the same', async () => {
    pc.selected = 'true'
    expect(await new Picked('picked.ps1').paste(['C:\\Grüße 日本.jpg'])).toBe(true)
    expect(pc.asked[0]).toBe('paste')
    expect(pc.asked[1]).toMatch(/^[\w+/=]+$/)
    expect(JSON.parse(Buffer.from(pc.asked[1]!, 'base64').toString())).toEqual(['C:\\Grüße 日本.jpg'])
    pc.selected = 'null'
    expect(await new Picked('picked.ps1').paste(['C:\\a.jpg'])).toBe(false)
  })
})
