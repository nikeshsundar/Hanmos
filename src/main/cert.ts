import { X509Certificate, createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto'

/** What this PC is known by to the phones it is linked with. */
export interface Identity {
  cert: string
  key: string
}

/** One piece of a certificate: what it is, how long it is, and what is in it. */
function piece(tag: number, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts)
  const size: number[] = []
  for (let left = body.length; left > 0; left >>>= 8) size.unshift(left & 255)
  return Buffer.concat([Buffer.from(body.length < 128 ? [tag, body.length] : [tag, 128 | size.length, ...size]), body])
}
const list = (...parts: Buffer[]): Buffer => piece(0x30, ...parts)
const bits = (of: Buffer): Buffer => piece(0x03, Buffer.from([0]), of)
const ECDSA_SHA256 = list(Buffer.from('06082a8648ce3d040302', 'hex'))
const COMMON_NAME = Buffer.from('0603550403', 'hex')

/**
 * A certificate that this PC makes for itself. Nobody vouches for it, and nobody
 * has to: a phone remembers exactly this one when it is linked, see [pinOf], and
 * talks to no other. So it says nothing about the PC and never runs out.
 */
export function newIdentity(): Identity {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const name = list(piece(0x31, list(COMMON_NAME, piece(0x0c, Buffer.from('Hanmos')))))
  const serial = randomBytes(16)
  // Above zero and without a leading nothing, as the rules want it.
  serial[0] = (serial[0]! & 0x7f) | 0x40
  const inside = list(
    piece(0xa0, piece(0x02, Buffer.from([2]))),
    piece(0x02, serial),
    ECDSA_SHA256,
    name,
    // A PC whose clock is wrong should still be able to start.
    list(piece(0x17, Buffer.from('200101000000Z')), piece(0x18, Buffer.from('99991231235959Z'))),
    name,
    publicKey.export({ type: 'spki', format: 'der' })
  )
  const der = list(inside, ECDSA_SHA256, bits(sign('sha256', inside, privateKey)))
  const lines = der.toString('base64').match(/.{1,64}/g)!.join('\n')
  return { cert: `-----BEGIN CERTIFICATE-----\n${lines}\n-----END CERTIFICATE-----\n`, key: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string }
}

/** What a phone remembers of it. Throws if it is not a certificate at all. */
export const pinOf = (cert: string): string => createHash('sha256').update(new X509Certificate(cert).raw).digest('base64url')
