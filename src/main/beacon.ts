import { createHmac, randomUUID } from 'node:crypto'
import { createSocket, type Socket } from 'node:dgram'

/** Where phones call out. The same on every PC, or they would not know where. */
export const BEACON_PORT = 4747

export interface About {
  /** What this PC calls itself. */
  name: string
  /** Where the web server is, see link.ts. */
  port: number
  /** The encrypted line for the app, see line.ts, and the certificate it shows. */
  line: number
  pin: string
  key: string
  /** This PC's address on the network that the phone is on. */
  address: string | null
}

/** One per start. A PC that is heard twice, over Wi-Fi and cable, is still one PC. */
const ME = randomUUID().slice(0, 8)

/**
 * The answer to a phone that calls out "is there a Hanmos here?", or null if
 * that was not what it said.
 *
 * The proof is for phones that have the key already, and look for this PC
 * because it has a new address. Only a PC with the same key can make it, and it
 * holds for this address and this question alone. To everybody else it is noise.
 * It is for the app before 0.4. From then on a phone goes by the certificate: it
 * does not have to believe the pin it hears here, the line itself has to prove it.
 */
export function answerTo(said: Buffer, about: About): string | null {
  if (said.length > 512) return null
  let ask: unknown
  try {
    const value = JSON.parse(said.toString()) as { hanmos?: unknown; ask?: unknown } | null
    if (value?.hanmos !== 1) return null
    ask = value.ask
  } catch {
    return null
  }
  if (typeof ask !== 'string' || !/^[\w-]{16,64}$/.test(ask)) return null
  const proof = createHmac('sha256', about.key).update(`${ask} ${about.address}:${about.port}`).digest('base64url')
  return JSON.stringify({ hanmos: 1, id: ME, pc: about.name, port: about.port, ask, proof, line: about.line, pin: about.pin })
}

/** Hears phones that look around on the Wi-Fi, so nobody has to scan a code. */
export class Beacon {
  private socket: Socket | null = null

  constructor(private readonly about: (from: string) => About) {}

  open(port = BEACON_PORT): Promise<boolean> {
    return new Promise((resolve) => {
      const socket = createSocket('udp4')
      socket.on('error', (error) => {
        // Taken by something else, or a phone that hung up before the answer. The code still works.
        console.error('Beacon:', error)
        resolve(false)
      })
      socket.on('message', (said, { address, port: back }) => {
        const answer = answerTo(said, this.about(address))
        if (answer) socket.send(answer, back, address, (error) => error && console.error('Beacon:', error))
      })
      socket.bind(port, () => resolve(true))
      this.socket = socket
    })
  }

  close(): void {
    this.socket?.close()
    this.socket = null
  }
}
