import { createSocket } from 'node:dgram'
import { networkInterfaces } from 'node:os'

/** Networks that only exist inside this PC. No phone is on them. */
const PRETEND = /vmware|virtualbox|vbox|hyper-v|vethernet|wsl|docker|loopback|tailscale|zerotier|vpn|tap|tun/i

export function addresses(): { name: string; address: string }[] {
  return Object.entries(networkInterfaces()).flatMap(([name, all]) =>
    (all ?? []).filter((one) => one.family === 'IPv4' && !one.internal).map(({ address }) => ({ name, address }))
  )
}

const bits = (address: string): number => address.split('.').reduce((all, part) => all * 256 + Number(part), 0)

/** This PC's own address on the network that [peer] is on. */
export function addressFacing(peer: string): string | null {
  for (const one of Object.values(networkInterfaces()).flatMap((all) => all ?? [])) {
    if (one.family !== 'IPv4') continue
    const mask = bits(one.netmask)
    if ((bits(one.address) & mask) === (bits(peer) & mask)) return one.address
  }
  return null
}

/**
 * The address a phone on the same Wi-Fi can reach.
 *
 * A PC with VMware or VirtualBox has several, and most lead nowhere. Asking
 * which one it would use to get out answers it: "connecting" a UDP socket only
 * looks up the way there. Nothing is sent.
 */
export async function lanAddress(): Promise<string | null> {
  const all = addresses()
  const out = await new Promise<string | null>((resolve) => {
    const socket = createSocket('udp4')
    const done = (answer: string | null): void => {
      socket.close()
      resolve(answer)
    }
    socket.once('error', () => done(null))
    socket.connect(53, '192.0.2.1', () => done(socket.address().address))
  })
  const real = all.filter(({ name }) => !PRETEND.test(name))
  if (out && real.some(({ address }) => address === out)) return out
  // No internet, or a VPN has taken over the way out. The Wi-Fi is still there.
  // With a Hyper-V switch on the network card, the real address sits on a pretend one.
  return (real.find(({ name }) => /wi-?fi|wlan|wireless/i.test(name)) ?? real[0] ?? all.find(({ address }) => address === out) ?? all[0])?.address ?? null
}
