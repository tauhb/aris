// Lõi thuần của bộ che bí mật, dùng chung runtime (bot) và API (trang chia sẻ công khai).
import { redactKeys } from '@aris/contracts'

export interface NamedValue { name: string; value: string }
/**
 * `before`: chữ đứng ngay trước (chỉ để xét ranh trái của khoá, không trả lại); bộ che giá trị bỏ qua.
 * `holdFrom(text, at)`: cho chữ ghi theo nhiều lần (progress). Vị trí sớm nhất phải giữ lại để không cắt đôi một giá trị bí mật:
 * cuối `text` là phần đầu của một dạng giá trị, hoặc điểm cắt `at` (mặc định cuối chữ) rơi vào giữa một lần xuất hiện đủ. Không có thì trả `at`.
 */
export type Redactor = ((text: string, before?: string) => string) & {
  holdFrom?: (text: string, at?: number) => number
  /** Vùng giá trị bị che trong `text` (đã gộp), để chữ ghi theo nhiều lần dò khoá trên đúng bản đã che giá trị. */
  regions?: (text: string) => Region[]
  /** Chỉ phần che giá trị (không che khoá), có khi Redactor là withKeys của một bộ che giá trị. */
  values?: (text: string) => string
}
/** Một vùng bị che: [s, e) trong chữ gốc, thay bằng `text`. */
export interface Region { s: number; e: number; text: string }

/** Chuỗi ngắn hơn ngưỡng này trùng ngẫu nhiên quá dễ nên không che. */
export const REDACT_MIN = 4

/** Các dạng của giá trị cần che: thường, base64 (có/không padding, URL-safe, phần đầu ổn định) và URL-encoded. */
function forms(v: string): string[] {
  const buf = Buffer.from(v)
  const b64 = buf.toString('base64')
  // Phần base64 của các khối 3 byte đầy đủ: giống nhau dù sau giá trị còn gì (vd `echo $X | base64`).
  const stable = buf.subarray(0, buf.length - (buf.length % 3))
  const out = [v, b64, b64.replace(/=+$/, ''), buf.toString('base64url'), encodeURIComponent(v), encodeURIComponent(v).replace(/%20/g, '+')]
  if (stable.length >= 6) out.push(stable.toString('base64'), stable.toString('base64url'))
  return [...new Set(out)].filter((f) => f.length >= REDACT_MIN)
}

/** Thay mọi lần xuất hiện của giá trị bí mật (mọi dạng) bằng `[bí mật: tên]`; vùng chồng nhau được gộp. */
export function buildRedactor(secrets: NamedValue[]): Redactor {
  const pats = secrets.filter((s) => s.value.length >= REDACT_MIN)
    .flatMap((s) => forms(s.value).map((p) => ({ p, name: s.name })))
    .sort((a, b) => b.p.length - a.p.length)
  if (!pats.length) return (t) => t
  const allForms = [...new Set(pats.map((x) => x.p))]
  const holdFrom = (text: string, at = text.length): number => {
    let hold = at
    // Cuối chữ là phần đầu (1..len-1 ký tự) của một dạng: chữ sau có thể viết nốt.
    for (const p of allForms) {
      for (let j = Math.max(0, text.length - p.length + 1); j < text.length && j < hold; j++) {
        if (text.charCodeAt(j) === p.charCodeAt(0) && p.startsWith(text.slice(j))) { hold = j; break }
      }
    }
    // Lần xuất hiện đủ chứa điểm cắt: lùi tới đầu nó, lặp ngay trong lần gọi này tới khi không còn lần nào chứa điểm cắt
    // (giá trị tự chồng như `0000` gặp dãy dài: mỗi bước một indexOf trong cửa sổ, tuyến tính theo độ dài lùi; review Task 4, N1).
    for (let moved = true; moved;) {
      moved = false
      for (const p of allForms) {
        // Chỉ tìm trong cửa sổ quanh điểm cắt (không quét phần còn lại của chữ dài).
        for (;;) {
          const from = Math.max(0, hold - p.length + 1), i = text.slice(from, hold + p.length - 1).indexOf(p)
          if (i === -1 || from + i >= hold) break
          hold = from + i; moved = true
        }
      }
    }
    return hold
  }
  /** Vùng bị che (các lần xuất hiện chồng nhau đã gộp), theo thứ tự. */
  const regions = (text: string): Region[] => {
    const hits: Array<{ s: number; e: number; name: string; len: number }> = []
    for (const { p, name } of pats) {
      for (let i = text.indexOf(p); i !== -1; i = text.indexOf(p, i + 1)) hits.push({ s: i, e: i + p.length, name, len: p.length })
    }
    hits.sort((a, b) => a.s - b.s || b.len - a.len)
    const out: Region[] = []
    for (let k = 0; k < hits.length;) {
      const g = hits[k]!
      let e = g.e, best = g
      for (k++; k < hits.length && hits[k]!.s < e; k++) { e = Math.max(e, hits[k]!.e); if (hits[k]!.len > best.len) best = hits[k]! }
      out.push({ s: g.s, e, text: `[bí mật: ${best.name}]` })
    }
    return out
  }
  const r: Redactor = (text) => {
    if (!text) return text
    let out = '', at = 0
    for (const g of regions(text)) { out += `${text.slice(at, g.s)}${g.text}`; at = g.e }
    return out + text.slice(at)
  }
  r.holdFrom = holdFrom
  r.regions = regions
  return r
}

/** Bộ che chữ do bot viết hay đọc được: giá trị bí mật đã lưu rồi tới khoá theo tiền tố nhà cung cấp (NC3 phần D). */
export const withKeys = (r: Redactor): Redactor => {
  const w: Redactor = (t, before) => redactKeys(r(t), before)
  if (r.holdFrom) w.holdFrom = r.holdFrom
  if (r.regions) w.regions = r.regions
  w.values = (t) => r(t)
  return w
}

