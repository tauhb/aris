const LOCAL = new Set(['localhost', '127.0.0.1'])
/** Địa chỉ máy chủ aris → origin; https bắt buộc trừ localhost/127.0.0.1 (dev). */
export function normalizeServer(input: string): string | null {
  const s = input.trim()
  if (!s) return null
  let u: URL
  try { u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(s) ? s : `https://${s}`) } catch { return null }
  if (u.username || u.password || !u.hostname) return null
  if (u.protocol === 'https:') return u.origin
  if (u.protocol === 'http:' && LOCAL.has(u.hostname)) return u.origin
  return null
}
