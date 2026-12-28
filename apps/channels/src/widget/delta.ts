import { KEY_PREFIX_STRINGS, keyLeftBoundary, redactKeys } from '@aris/contracts'

const HOLD = 12
/** Đầu chữ là tín hiệu im (cùng mẫu `isGuestSilent` của runtime, xét như tiền tố). */
const SILENT = /^\[?\s*im lặng/iu
/** Chữ còn có thể thành tín hiệu im nếu đọc thêm: chưa đủ để quyết. */
const SILENT_PARTIAL = /^\[?\s*(i(m(\s(l(ặ(n)?)?)?)?)?)?$/iu
const KEY_CHAR = /[A-Za-z0-9_.:-]/
const PEM = '-----BEGIN '

/**
 * Vị trí đầu phần đuôi của `s` có thể là (đầu của) một khoá chưa trọn: giữ lại, chưa phát.
 * Khoá không có khoảng trắng (trừ PEM, xét riêng); chỉ cần xét dãy ký tự khoá cuối chuỗi.
 */
function holdFrom(s: string): number {
  let at = s.length
  const pem = s.lastIndexOf(PEM)
  if (pem >= 0 && s.indexOf('-----END ', pem) < 0) at = pem
  let start = s.length
  while (start > 0 && KEY_CHAR.test(s[start - 1]!)) start--
  for (let i = start; i < s.length && i < at; i++) {
    if (!keyLeftBoundary(s, i)) continue
    const tail = s.slice(i)
    const maybe = KEY_PREFIX_STRINGS.some((p) => p.startsWith(tail) || tail.startsWith(p)) || /^\d+(:[A-Za-z0-9_-]*)?$/.test(tail)
    if (maybe) { at = i; break }
  }
  return at
}

/**
 * Lớp phòng hờ trước khi phát chữ đang chạy cho khách: chữ vào đây đã được projector che (`thread.progress`).
 * Giữ 12 ký tự đầu tới khi chắc lượt không phải `[im lặng]`; che khoá trên phần tích luỹ (khoá cắt ngang hai mẩu vẫn bị che);
 * giữ đuôi có thể là đầu khoá. Phần đã phát mà bị bản che mới làm đổi (không được xảy ra) thì ngừng phát lượt đó.
 */
export class DeltaGate {
  private acc = new Map<string, { text: string; sent: string; silent: boolean }>()

  push(runId: string, delta: string): string | null {
    const s = this.acc.get(runId) ?? { text: '', sent: '', silent: false }
    s.text += delta
    this.acc.set(runId, s)
    if (this.acc.size > 200) this.acc.delete(this.acc.keys().next().value!)
    if (s.silent) return null
    if (!s.sent) {
      const head = s.text.trimStart()
      if (SILENT.test(head)) { s.silent = true; return null }
      if (head.length < HOLD || SILENT_PARTIAL.test(head)) return null
    }
    let safe: string
    try { safe = redactKeys(s.text) } catch { s.silent = true; return null }
    if (!safe.startsWith(s.sent)) { s.silent = true; return null }
    const cut = Math.max(s.sent.length, holdFrom(safe))
    const out = safe.slice(s.sent.length, cut)
    if (!out) return null
    s.sent += out
    return out
  }

  reset(runId: string): void { this.acc.delete(runId) }
  /** Quên mọi lượt (đổi thread hệ thống). */
  clear(): void { this.acc.clear() }
}
