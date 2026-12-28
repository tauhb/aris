import { createHmac, timingSafeEqual } from 'node:crypto'

const mac = (secret: string, parts: string[], exp: number) => createHmac('sha256', secret).update([...parts, String(exp)].join('\n')).digest('base64url')

/** Mã có hạn: `<hạn ms>.<HMAC-SHA256 base64url>`. `exp` là mốc tuyệt đối (ms). */
export function signToken(secret: string, parts: string[], exp: number): string { return `${exp}.${mac(secret, parts, exp)}` }

export function verifyToken(secret: string, token: string, parts: string[], now: number): boolean {
  const [e, m, extra] = token.split('.')
  // Hạn chỉ nhận dạng chữ số chuẩn: `0…`, `+…`, khoảng trắng, hex cùng giá trị không được qua với cùng chữ ký (vé một lần, link tệp).
  if (!e || !m || extra !== undefined || !/^[1-9]\d{0,14}$/.test(e)) return false
  const exp = Number(e)
  if (now > exp) return false
  const a = Buffer.from(m), b = Buffer.from(mac(secret, parts, exp))
  return a.length === b.length && timingSafeEqual(a, b)
}
