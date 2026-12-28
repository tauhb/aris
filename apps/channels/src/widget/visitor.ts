import { createHash } from 'node:crypto'
export const visitorTokenOk = (t: string | undefined): t is string => !!t && /^[A-Za-z0-9_-]{43}$/.test(t)
export const visitorHash = (t: string) => createHash('sha256').update(t).digest('hex')
/** "Khách web #a1b2": 4 ký tự đầu của bản băm. */
export const visitorName = (hash: string) => `Khách web #${hash.slice(0, 4)}`
/** Chỉ origin + đường dẫn, không query, không hash; tối đa 300 ký tự. */
export function pageOf(u: unknown): string | null {
  if (typeof u !== 'string') return null
  try { const x = new URL(u); if (x.protocol !== 'https:' && x.protocol !== 'http:') return null; return `${x.host}${x.pathname}`.slice(0, 300) } catch { return null }
}
