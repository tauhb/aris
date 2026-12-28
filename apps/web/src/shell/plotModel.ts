// Phần thuần của thẻ biểu đồ: đọc thẻ `plot` thành chuỗi số liệu, bảng, CSV. Không đụng DOM, không tải thư viện vẽ.

export type PlotKind = 'line' | 'bar' | 'stacked_bar' | 'area' | 'dot' | 'pie'
export type PlotCell = string | number | null
/** Thẻ `plot` runtime đăng (apps/runtime/src/plot.ts): rows chỉ có cột x, y và group. */
export interface PlotCardData {
  kind: 'plot'; id: string; title: string; plotKind: PlotKind
  x: string; y: string[]; group?: string; unit?: string; note?: string
  rows: Array<Record<string, PlotCell>>; rowCount: number
}

export type AxisType = 'number' | 'date' | 'category'
/** Một điểm: nhãn x gốc (để hiện), giá trị x đã đổi theo kiểu trục, tên chuỗi, giá trị (null là chỗ trống). */
export interface Point { label: string; x: number | Date | string; s: string; v: number | null }
export interface PlotModel {
  axis: AxisType
  series: string[]
  points: Point[]
  /** Các giá trị x theo thứ tự trục (đã sắp với số và ngày, theo thứ tự xuất hiện với nhãn chữ). */
  xs: Array<{ label: string; x: number | Date | string }>
  /** Trục số mà mọi mốc là số nguyên: chỉ hiện nhãn số nguyên. */
  intX: boolean
}

const NUM = new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 2 })
/** Số kiểu Việt: 1.240, 1,5. */
export const fmtNum = (n: number) => NUM.format(n)
export const fmtCell = (v: PlotCell) => (v === null ? '' : typeof v === 'number' ? fmtNum(v) : v)

const NUMERIC = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/
/** 1.234 hay 12.345.678: có thể là dấu chấm ngăn nghìn kiểu Việt; nhãn x như vậy là chữ, không đoán thành số thập phân (như runtime với y). */
const THOUSANDS = /^[+-]?[1-9]\d{0,2}(?:\.\d{3})+$/
/** Tên cột kiểu năm: trục năm là nhãn, không phải số có dấu ngăn nghìn. */
const YEAR_COL = /(^|[^a-zà-ỹ])(năm|nam|year)s?($|[^a-zà-ỹ])/i
/** Ngày dạng máy (2026-09, 2026-09-01, 2026-09-01T10:00): không đoán 1/9 là ngày hay tháng. */
const ISO_DATE = /^\d{4}-\d{2}(?:-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?)?$/

function dateOf(s: string): Date | null {
  if (!ISO_DATE.test(s)) return null
  // Mọi phép tính trục theo UTC: ngày giờ không có múi giờ coi như UTC để hiện đúng như đã ghi (không lệch theo múi giờ máy).
  const iso = s.length === 7 ? `${s}-01T00:00:00Z` : s.length === 10 ? `${s}T00:00:00Z` : /(?:Z|[+-]\d{2}:?\d{2})$/.test(s) ? s.replace(' ', 'T') : `${s.replace(' ', 'T')}Z`
  const t = Date.parse(iso)
  return Number.isFinite(t) ? new Date(t) : null
}

/** Kiểu trục x: số nếu mọi ô là số (hoặc chuỗi số), ngày nếu mọi ô là ngày ISO, còn lại là nhãn chữ. Bánh không có trục. */
export function axisOf(values: PlotCell[]): AxisType {
  const xs = values.filter((v) => v !== null)
  if (!xs.length) return 'category'
  if (xs.every((v) => typeof v === 'number' || (typeof v === 'string' && NUMERIC.test(v.trim()) && !THOUSANDS.test(v.trim())))) return 'number'
  if (xs.every((v) => typeof v === 'string' && dateOf(v.trim()))) return 'date'
  return 'category'
}

/** Tên chuỗi của một ô: theo nhóm (kèm tên cột y khi nhiều y), hoặc tên cột y. */
const seriesName = (card: PlotCardData, row: Record<string, PlotCell>, y: string) => {
  if (!card.group) return y
  const g = String(row[card.group] ?? '')
  return card.y.length > 1 ? `${g} · ${y}` : g
}

/**
 * Đổi thẻ thành điểm vẽ. Cột (bar, stacked_bar) luôn dùng trục nhãn: số và ngày thành nhãn theo thứ tự tăng dần.
 * Đường, miền, chấm dùng trục số hay ngày khi đọc được, để khoảng cách giữa các mốc đúng tỉ lệ.
 */
export function modelOf(card: PlotCardData): PlotModel {
  const raw = card.rows.map((r) => r[card.x] ?? null)
  const detected = axisOf(raw)
  const banded = card.plotKind === 'bar' || card.plotKind === 'stacked_bar' || card.plotKind === 'pie'
  const nums = detected === 'number' ? raw.filter((v) => v !== null).map((v) => Number(v)) : []
  const intX = nums.length > 0 && nums.every((n) => Number.isInteger(n))
  // Năm (số nguyên 1000–2999, hoặc cột tên năm/year): trục nhãn theo thứ tự tăng, nhãn đúng như ghi (2024, không 2.024).
  const yearLike = intX && (nums.every((n) => n >= 1000 && n <= 2999) || YEAR_COL.test(card.x))
  const axis: AxisType = banded || yearLike ? 'category' : detected
  const xOf = (v: PlotCell): number | Date | string => {
    const s = v === null ? '' : String(v)
    if (axis === 'number') return typeof v === 'number' ? v : Number(s.trim())
    if (axis === 'date') return dateOf(s.trim())!
    return s
  }
  const series: string[] = []
  const points: Point[] = []
  for (const r of card.rows) {
    for (const y of card.y) {
      const s = seriesName(card, r, y)
      if (!series.includes(s)) series.push(s)
      const v = r[y]
      points.push({ label: r[card.x] === null || r[card.x] === undefined ? '' : String(r[card.x]), x: xOf(r[card.x] ?? null), s, v: typeof v === 'number' && Number.isFinite(v) ? v : null })
    }
  }
  // Thứ tự trục: nhãn chữ theo lần xuất hiện; số và ngày tăng dần (cột cũng sắp theo giá trị gốc nếu gốc là số hay ngày).
  const seen = new Map<string, { label: string; x: number | Date | string; key: number }>()
  for (const p of points) {
    if (seen.has(p.label)) continue
    const key = detected === 'number' ? Number(p.label) : detected === 'date' ? (dateOf(p.label)?.getTime() ?? 0) : seen.size
    seen.set(p.label, { label: p.label, x: p.x, key })
  }
  const xs = [...seen.values()].sort((a, b) => a.key - b.key).map(({ label, x }) => ({ label, x }))
  const rank = new Map(xs.map((x, i) => [x.label, i]))
  points.sort((a, b) => rank.get(a.label)! - rank.get(b.label)!)
  return { axis, series, points, xs, intX: axis === 'number' && intX }
}

/** Các giá trị của từng chuỗi tại một mốc x (cộng dồn nếu một chuỗi có nhiều dòng cùng mốc). */
export function valuesAt(model: PlotModel, label: string): Array<{ s: string; v: number | null }> {
  return model.series.map((s) => {
    const hits = model.points.filter((p) => p.label === label && p.s === s)
    const nums = hits.map((p) => p.v).filter((v): v is number => v !== null)
    return { s, v: nums.length ? nums.reduce((a, b) => a + b, 0) : null }
  })
}

/** Số lát bánh tối đa: bằng số màu chuỗi, để không lát nào trùng màu. */
export const PIE_MAX = 6
const OTHER = 'Khác'

/**
 * Lát bánh: cộng theo nhãn x, bỏ giá trị không dương. Quá PIE_MAX lát thì giữ 5 lát lớn nhất (theo thứ tự gốc),
 * phần còn lại gộp vào "Khác" (cộng cả lát "Khác" sẵn có).
 */
export function slicesOf(card: PlotCardData): Array<{ label: string; v: number; share: number }> {
  const all = rawSlices(card)
  if (all.length <= PIE_MAX) return all
  const keep = new Set(all.filter((s) => s.label !== OTHER).sort((a, b) => b.v - a.v).slice(0, PIE_MAX - 1).map((s) => s.label))
  const rest = all.filter((s) => !keep.has(s.label))
  return [...all.filter((s) => keep.has(s.label)), { label: OTHER, v: rest.reduce((a, s) => a + s.v, 0), share: rest.reduce((a, s) => a + s.share, 0) }]
}

function rawSlices(card: PlotCardData): Array<{ label: string; v: number; share: number }> {
  const y = card.y[0]!
  const sums = new Map<string, number>()
  for (const r of card.rows) {
    const v = r[y]
    if (typeof v !== 'number' || !(v > 0)) continue
    const k = r[card.x] === null || r[card.x] === undefined ? '' : String(r[card.x])
    sums.set(k, (sums.get(k) ?? 0) + v)
  }
  const total = [...sums.values()].reduce((a, b) => a + b, 0)
  return [...sums].map(([label, v]) => ({ label, v, share: total ? v / total : 0 }))
}

/** Bảng số: có nhóm thì xoay thành cột theo chuỗi (như bản vẽ), không có nhóm thì đúng các cột x và y. */
export function tableOf(card: PlotCardData): { head: string[]; rows: PlotCell[][] } {
  if (!card.group || card.plotKind === 'pie') return { head: [card.x, ...card.y], rows: card.rows.map((r) => [r[card.x] ?? null, ...card.y.map((y) => r[y] ?? null)]) }
  const m = modelOf(card)
  return { head: [card.x, ...m.series], rows: m.xs.map((x) => [x.label, ...valuesAt(m, x.label).map((c) => c.v)]) }
}

/** Một ô CSV: ngoặc kép khi có dấu phẩy, ngoặc kép, xuống dòng hay khoảng trắng ở đầu/cuối; ngoặc kép bên trong nhân đôi. */
export function csvCell(v: PlotCell): string {
  if (v === null || v === undefined) return ''
  // Chữ mở đầu bằng = + - @ tab CR thì Excel/Sheets chạy như công thức: thêm ' phía trước. Số giữ nguyên (số âm không bị đổi).
  const s = typeof v === 'string' && /^[=+\-@\t\r]/.test(v) ? `'${v}` : String(v)
  return /[",\r\n]|^\s|\s$/.test(s) ? `"${s.replaceAll('"', '""')}"` : s
}

/** CSV đúng số liệu của thẻ (cột x, nhóm, y; số dạng máy), CRLF, có BOM để Excel đọc đúng tiếng Việt. */
export function csvOf(card: PlotCardData): string {
  const cols = [card.x, ...(card.group ? [card.group] : []), ...card.y]
  const lines = [cols.map(csvCell).join(','), ...card.rows.map((r) => cols.map((c) => csvCell(r[c] ?? null)).join(','))]
  return `\uFEFF${lines.join('\r\n')}\r\n`
}

/** Tên tệp từ tiêu đề: bỏ ký tự hệ điều hành cấm, gọn khoảng trắng, tối đa 80 ký tự. */
export function fileNameOf(title: string, ext: 'png' | 'csv'): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: bỏ ký tự điều khiển khỏi tên tệp
  const base = title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').slice(0, 80).trim()
  return `${base || 'bieu-do'}.${ext}`
}

/** Dòng ghi chú dưới biểu đồ: đơn vị · số dòng · ghi chú. */
export const noteOf = (card: PlotCardData) => [card.unit, `${fmtNum(card.rowCount)} dòng`, card.note].filter(Boolean).join(' · ')

/** Nhãn mốc ngày ngắn: tháng/năm khi mọi mốc là ngày 1, còn lại ngày/tháng. */
export function dateLabel(d: Date, monthly: boolean): string {
  return monthly ? `T${d.getUTCMonth() + 1}/${d.getUTCFullYear()}` : `${d.getUTCDate()}/${d.getUTCMonth() + 1}`
}
