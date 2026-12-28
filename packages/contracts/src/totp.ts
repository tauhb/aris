/** TOTP (RFC 6238) dùng chung web, runtime: Web Crypto có sẵn ở trình duyệt và Node 24. */
export interface Totp { secret: string; algorithm: 'SHA1' | 'SHA256' | 'SHA512'; digits: number; period: number }
export class TotpError extends Error {}

const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
const BAD = 'Khoá mã 2 lớp không hợp lệ'
const ALGS = new Set(['SHA1', 'SHA256', 'SHA512'])

function check(t: { secret: string; algorithm: string; digits: number; period: number }): Totp {
  const secret = t.secret.toUpperCase().replace(/[\s=-]/g, '')
  if (!/^[A-Z2-7]{16,256}$/.test(secret)) throw new TotpError(BAD)
  if (!ALGS.has(t.algorithm) || !Number.isInteger(t.digits) || t.digits < 6 || t.digits > 8 || !Number.isInteger(t.period) || t.period < 10 || t.period > 300) throw new TotpError(BAD)
  return { secret, algorithm: t.algorithm as Totp['algorithm'], digits: t.digits, period: t.period }
}

/** Khoá base32 hoặc link otpauth://totp. Từ chối otpauth://hotp: mã tiến lên khi dùng nên không chia sẻ được với app của người. */
export function parseTotp(input: string): Totp {
  const s = input.trim()
  if (!/^otpauth:/i.test(s)) return check({ secret: s, algorithm: 'SHA1', digits: 6, period: 30 })
  let u: URL
  try { u = new URL(s) } catch { throw new TotpError(BAD) }
  const kind = u.host.toLowerCase()
  if (kind === 'hotp') throw new TotpError('Mã kiểu bộ đếm không dùng chung được với app của bạn')
  if (kind !== 'totp') throw new TotpError(BAD)
  const q = u.searchParams
  return check({ secret: q.get('secret') ?? '', algorithm: (q.get('algorithm') ?? 'SHA1').toUpperCase(), digits: Number(q.get('digits') ?? 6), period: Number(q.get('period') ?? 30) })
}

function decode(b32: string): Uint8Array<ArrayBuffer> {
  const out: number[] = []
  let bits = 0, acc = 0
  for (const c of b32) {
    acc = (acc << 5) | A.indexOf(c); bits += 5
    if (bits >= 8) { bits -= 8; out.push((acc >> bits) & 0xff) }
  }
  return new Uint8Array(out)
}

export async function totpCode(t: Totp, now: number = Date.now()): Promise<{ code: string; remainingMs: number }> {
  const step = t.period * 1000
  const counter = Math.floor(now / step)
  const msg = new Uint8Array(8)
  new DataView(msg.buffer).setBigUint64(0, BigInt(counter))
  const hash = { SHA1: 'SHA-1', SHA256: 'SHA-256', SHA512: 'SHA-512' }[t.algorithm]
  const key = await globalThis.crypto.subtle.importKey('raw', decode(t.secret), { name: 'HMAC', hash }, false, ['sign'])
  const mac = new Uint8Array(await globalThis.crypto.subtle.sign('HMAC', key, msg))
  const o = mac[mac.length - 1] & 0x0f
  const bin = ((mac[o] & 0x7f) << 24) | (mac[o + 1] << 16) | (mac[o + 2] << 8) | mac[o + 3]
  return { code: String(bin % 10 ** t.digits).padStart(t.digits, '0'), remainingMs: step - (now % step) }
}
