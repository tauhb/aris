// Băm mật khẩu link công khai trang App (NC8b): scrypt N=2^15, r=8, p=1, muối 16 byte; lưu `scrypt$<muối b64url>$<băm b64url>`.
import { randomBytes, scrypt as scryptCb, timingSafeEqual, type ScryptOptions } from 'node:crypto'

const KEY_LEN = 32
// N=2^15, r=8 cần 128·N·r = 32 MB, đúng bằng maxmem mặc định của Node (vượt là lỗi): đặt rõ 64 MB.
const OPTS: ScryptOptions = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }
const B64URL = /^[A-Za-z0-9_-]+$/

// Chuẩn hoá NFC: cùng một mật khẩu tiếng Việt gõ từ bộ gõ khác nhau (dựng sẵn hay tổ hợp) vẫn khớp.
const scrypt = (pw: string, salt: Buffer, len: number) => new Promise<Buffer>((resolve, reject) => {
  scryptCb(pw.normalize('NFC'), salt, len, OPTS, (e, key) => (e ? reject(e) : resolve(key)))
})

export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16)
  const h = await scrypt(pw, salt, KEY_LEN)
  return `scrypt$${salt.toString('base64url')}$${h.toString('base64url')}`
}

/** Sai dạng (thiếu phần, không phải scrypt, base64url hỏng, độ dài lạ) thì false, không ném. */
export async function verifyPassword(pw: string, stored: string): Promise<boolean> {
  const parts = stored.split('$')
  if (parts.length !== 3) return false
  const [kind, s, h] = parts as [string, string, string]
  if (kind !== 'scrypt' || !B64URL.test(s) || !B64URL.test(h)) return false
  const salt = Buffer.from(s, 'base64url'), want = Buffer.from(h, 'base64url')
  if (salt.length !== 16 || want.length !== KEY_LEN) return false
  const got = await scrypt(pw, salt, KEY_LEN)
  return timingSafeEqual(got, want)
}
