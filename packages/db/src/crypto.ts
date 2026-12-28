import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

const b64u = (b: Buffer) => b.toString('base64url')
const fromB64u = (s: string) => Buffer.from(s, 'base64url')

export function parseMasterKey(b64: string): Buffer {
  const k = Buffer.from(b64, 'base64')
  if (k.length !== 32) throw new Error('ARIS_MASTER_KEY phải là 32 byte dạng base64')
  return k
}

export function sealBytes(key: Buffer, data: Buffer, aad: string): string {
  const iv = randomBytes(12)
  const c = createCipheriv('aes-256-gcm', key, iv)
  c.setAAD(Buffer.from(aad, 'utf8'))
  const ct = Buffer.concat([c.update(data), c.final(), c.getAuthTag()])
  return `v1.${b64u(iv)}.${b64u(ct)}`
}

export function openBytes(key: Buffer, sealed: string, aad: string): Buffer {
  const [v, ivS, ctS] = sealed.split('.')
  if (v !== 'v1' || !ivS || !ctS) throw new Error('ciphertext không đúng định dạng v1')
  const buf = fromB64u(ctS)
  const d = createDecipheriv('aes-256-gcm', key, fromB64u(ivS))
  d.setAAD(Buffer.from(aad, 'utf8'))
  d.setAuthTag(buf.subarray(buf.length - 16))
  return Buffer.concat([d.update(buf.subarray(0, buf.length - 16)), d.final()])
}

/** Như sealBytes nhưng Buffer vào, Buffer ra (iv | ct | tag), không base64: dùng cho mảnh tệp. */
export function sealRaw(key: Buffer, data: Buffer, aad: string): Buffer {
  const iv = randomBytes(12)
  const c = createCipheriv('aes-256-gcm', key, iv)
  c.setAAD(Buffer.from(aad, 'utf8'))
  return Buffer.concat([iv, c.update(data), c.final(), c.getAuthTag()])
}

export function openRaw(key: Buffer, sealed: Buffer, aad: string): Buffer {
  const d = createDecipheriv('aes-256-gcm', key, sealed.subarray(0, 12))
  d.setAAD(Buffer.from(aad, 'utf8'))
  d.setAuthTag(sealed.subarray(sealed.length - 16))
  return Buffer.concat([d.update(sealed.subarray(12, sealed.length - 16)), d.final()])
}

export const seal = (key: Buffer, plaintext: string, aad: string) => sealBytes(key, Buffer.from(plaintext, 'utf8'), aad)
export const open = (key: Buffer, sealed: string, aad: string) => openBytes(key, sealed, aad).toString('utf8')

export const sealJson = (key: Buffer, value: unknown, aad: string) => seal(key, JSON.stringify(value), aad)
export const openJson = <T>(key: Buffer, sealed: string, aad: string): T => JSON.parse(open(key, sealed, aad)) as T

export function newWrappedSpaceKey(master: Buffer, spaceId: string): string {
  return seal(master, randomBytes(32).toString('base64'), `space_key:${spaceId}`)
}

export function unwrapSpaceKey(master: Buffer, wrapped: string, spaceId: string): Buffer {
  return Buffer.from(open(master, wrapped, `space_key:${spaceId}`), 'base64')
}

export function newWrappedOrgKey(master: Buffer, orgId: string): string {
  return seal(master, randomBytes(32).toString('base64'), `org_key:${orgId}`)
}

export function unwrapOrgKey(master: Buffer, wrapped: string, orgId: string): Buffer {
  return Buffer.from(open(master, wrapped, `org_key:${orgId}`), 'base64')
}
