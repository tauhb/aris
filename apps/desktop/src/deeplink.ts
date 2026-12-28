import { normalizeServer } from './server-url.ts'
export type DeepLink = { kind: 'open'; path: string } | { kind: 'connect'; origin: string } | null
/** aris://app/…, aris://admin/… mở trang; aris://connect?server=<origin> (bản cũ: aris://ket-noi?may-chu=) đổi máy chủ (có xác nhận ở main). */
export function parseDeepLink(url: string): DeepLink {
  let u: URL
  try { u = new URL(url) } catch { return null }
  if (u.protocol !== 'aris:') return null
  if (u.hostname === 'connect' || u.hostname === 'ket-noi') {
    const raw = u.searchParams.get(u.hostname === 'connect' ? 'server' : 'may-chu')
    const origin = raw ? normalizeServer(raw) : null
    return origin ? { kind: 'connect', origin } : null
  }
  if (u.hostname !== 'app' && u.hostname !== 'admin') return null
  const path = `/${u.hostname}${u.pathname === '/' ? '' : u.pathname}`
  // URL đã gộp '..' khi chuẩn hoá, nên kiểm trên chuỗi gốc (kể cả dạng %2e).
  const rawPath = url.replace(/^aris:\/\//i, '').split(/[?#]/)[0] ?? ''
  const dots = (seg: string) => { try { seg = decodeURIComponent(seg) } catch { return true } return seg === '..' || seg === '.' }
  if (rawPath.split('/').some(dots)) return null
  return { kind: 'open', path: `${path}${u.search}` }
}
/** Windows đăng ký `aris.exe -- "%1"`: chỉ nhận link đứng sau `--` (phía trước có thể là cờ Chromium bị chèn). */
export function linkFromArgv(argv: readonly string[]): string | null {
  const i = argv.indexOf('--')
  if (i < 0) return null
  return argv.slice(i + 1).find((a) => a.startsWith('aris://')) ?? null
}
