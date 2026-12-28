// Đọc số và ngày kiểu Việt. Dùng chung db (bảng) và công thức (web, runtime): không node:*, không phụ thuộc db.

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/
export const isDayText = (s: string): boolean => DAY_RE.test(s)

export const validDay = (y: number, m: number, d: number): boolean => {
  const t = new Date(Date.UTC(y, m - 1, d))
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d
}
export const pad = (n: number): string => String(n).padStart(2, '0')

// Dựng Intl.DateTimeFormat khá đắt: nhớ theo múi giờ (Map nhỏ có trần).
const FORMATTERS = new Map<string, Intl.DateTimeFormat>()
function formatter(timezone: string): Intl.DateTimeFormat {
  let f = FORMATTERS.get(timezone)
  if (!f) {
    f = new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
    if (FORMATTERS.size >= 16) FORMATTERS.clear()
    FORMATTERS.set(timezone, f)
  }
  return f
}

export function zoneParts(ms: number, timezone: string): { y: number; m: number; d: number; hh: number; mm: number } {
  const parts = formatter(timezone).formatToParts(new Date(ms))
  const g = (t: string) => Number(parts.find((p) => p.type === t)?.value)
  return { y: g('year'), m: g('month'), d: g('day'), hh: g('hour') % 24, mm: g('minute') }
}

/** Mốc UTC (ms) của giờ địa phương theo `timezone`. */
export function zonedToMs(y: number, m: number, d: number, hh: number, mm: number, timezone: string): number {
  const guess = Date.UTC(y, m - 1, d, hh, mm)
  const p = zoneParts(guess, timezone)
  const asUtc = Date.UTC(p.y, p.m - 1, p.d, p.hh, p.mm)
  return guess - (asUtc - guess)
}

export const dayOfIso = (iso: string, timezone: string): string => { const p = zoneParts(Date.parse(iso), timezone); return `${p.y}-${pad(p.m)}-${pad(p.d)}` }

export type ParsedDate = { day: string; time?: { hh: number; mm: number } }

/** `dd/mm/yyyy`, `dd-mm-yyyy`, `yyyy-mm-dd`, kèm `HH:mm` tuỳ chọn. Không đọc được → null. */
export function parseVnDate(s: string): ParsedDate | null {
  const m = /^(\d{1,4})[/-](\d{1,2})[/-](\d{1,4})(?:[ T]+(\d{1,2}):(\d{2}))?$/.exec(s.trim())
  if (!m) return null
  let y: number, mo: number, d: number
  if (m[1]!.length === 4) { y = Number(m[1]); mo = Number(m[2]); d = Number(m[3]); if (m[3]!.length > 2) return null }
  else if (m[3]!.length === 4) { d = Number(m[1]); mo = Number(m[2]); y = Number(m[3]) }
  else return null
  if (!validDay(y, mo, d)) return null
  const day = `${y}-${pad(mo)}-${pad(d)}`
  if (m[4] === undefined) return { day }
  const hh = Number(m[4]), mm = Number(m[5])
  if (hh > 23 || mm > 59) return null
  return { day, time: { hh, mm } }
}

/** Số kiểu Việt: `1.234.567`, `1,5`, `1 234`, `12%`, `1.000đ`. Không đọc được → null. */
export function parseVnNumber(s: string): number | null {
  const raw = s.trim()
  if (raw.length > 64) return null // số thật không dài thế; chặn để các mẫu bên dưới không phải quét chuỗi khổng lồ
  let t = raw.replace(/^(?:vnd|₫|đ)\s*/i, '').replace(/\s*(?:vnd|₫|đ|%)$/i, '').replace(/\s+/g, '')
  if (!/^-?[\d.,]+$/.test(t) || !/\d/.test(t)) return null
  const dots = (t.match(/\./g) ?? []).length
  const commas = (t.match(/,/g) ?? []).length
  if (dots && commas) {
    const dec = t.lastIndexOf('.') > t.lastIndexOf(',') ? '.' : ','
    const thou = dec === '.' ? ',' : '.'
    const [int, frac, ...rest] = t.split(dec)
    const grouped = new RegExp(`^-?\\d{1,3}(\\${thou}\\d{3})+$`)
    if (rest.length || !grouped.test(int!) || !/^\d+$/.test(frac ?? '')) return null
    t = `${int!.split(thou).join('')}.${frac}`
  } else if (dots) {
    if (dots > 1) { if (!/^-?\d{1,3}(\.\d{3})+$/.test(t)) return null; t = t.replace(/\./g, '') }
    else if (/^-?\d{1,3}\.\d{3}$/.test(t)) t = t.replace('.', '')
  } else if (commas) {
    if (commas > 1) { if (!/^-?\d{1,3}(,\d{3})+$/.test(t)) return null; t = t.replace(/,/g, '') }
    else t = t.replace(',', '.')
  }
  const n = Number(t)
  return Number.isFinite(n) ? n : null
}
