// Biểu đồ trong chat (GĐ 5B): bot gọi render_plot, runtime kiểm số liệu rồi đăng thẻ `plot`. Không gọi ra ngoài, không ghi gì ngoài tin nhắn.
import { schema, type Db } from '@aris/db'
import { eq } from 'drizzle-orm'
import { readBotFile, type BridgeCall, type BridgeResult } from './computers/bridge-calls.ts'
import { HandError } from './computers/hub.ts'
import type { ComputerManager } from './computers/manager.ts'
import type { Projector } from './projector.ts'

export type PlotCall = Omit<BridgeCall, 'tool'> & { tool: 'plot.render' }
export const isPlotCall = (tool: string): tool is PlotCall['tool'] => tool === 'plot.render'

export const PLOT_KINDS = ['line', 'bar', 'stacked_bar', 'area', 'dot', 'pie'] as const
export type PlotKind = (typeof PLOT_KINDS)[number]
export const PLOT_LIMITS = { rows: 5000, bytes: 1 << 20, title: 120, y: 6, unit: 20, note: 200 } as const
/** Kiểu có chỗ trống hợp lệ: ô y trống thành null, đường đứt ở đó. Kiểu khác cần đủ số. */
const GAPS: ReadonlySet<PlotKind> = new Set(['line', 'area'])

export type PlotCell = string | number | null
export type PlotRow = Record<string, PlotCell>
export interface PlotSpec { title: string; plotKind: PlotKind; x: string; y: string[]; group?: string; unit?: string; note?: string }
/** Thẻ lưu cùng tin nhắn: mô tả và số liệu đã chuẩn hoá (chỉ các cột x, y, group). */
export interface PlotCard extends PlotSpec { kind: 'plot'; id: string; rows: PlotRow[]; rowCount: number }

const bad = (error: string) => ({ ok: false as const, error: `[PLOT_BAD_INPUT] ${error}` })
const bytes = (v: unknown) => Buffer.byteLength(JSON.stringify(v) ?? '')
const optText = (v: unknown, name: string, max: number): string | undefined | { error: string } => {
  if (v === undefined || v === null) return undefined
  if (typeof v !== 'string') return { error: `${name} phải là chuỗi` }
  const s = v.trim()
  if (s.length > max) return { error: `${name} tối đa ${max} ký tự` }
  return s || undefined
}

/** Ô số dài hơn thế này không thể là số người viết: từ chối trước khi chạy regex nào. */
const NUMBER_MAX = 40
/** Số thập phân dạng máy đọc: 1234, -3.5, .5, 1e3. Mỗi chữ số chỉ thuộc một nhánh nên không quay lui. Không nhận dấu phẩy, khoảng trắng giữa số, ký hiệu tiền. */
const NUMERIC = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/
/** 1.234 hay 12.345.678: có thể là dấu chấm ngăn nghìn kiểu Việt, không đoán. */
const THOUSANDS = /^[+-]?[1-9]\d{0,2}(?:\.\d{3})+$/
/** Tên cột hay giá trị trích vào lỗi: cắt ngắn để lỗi không chở cả tệp về model. */
const QUOTE_MAX = 60
const quote = (v: unknown) => { const s = String(v); return `"${s.length > QUOTE_MAX ? `${s.slice(0, QUOTE_MAX)}…` : s}"` }
/** Danh sách tên cột trong lỗi, tối đa khoảng 1 KB. */
function quoteList(names: string[]): string {
  let out = ''
  for (const [i, n] of names.entries()) {
    const next = `${out ? `${out}, ` : ''}${quote(n)}`
    if (next.length > 1000) return `${out}, … (còn ${names.length - i} cột)`
    out = next
  }
  return out
}

/** Ô của trục y: số, chuỗi số, hoặc trống (null). Trả lỗi khi không đọc chắc được. */
function numberOf(v: unknown): number | null | { error: string } {
  if (v === undefined || v === null) return null
  if (typeof v === 'number') return Number.isFinite(v) ? v : { error: 'không phải số hữu hạn' }
  if (typeof v !== 'string') return { error: 'không phải số' }
  // Cắt độ dài trước trim và mọi regex: ô 1 MB không được giữ vòng lặp sự kiện.
  if (v.length > NUMBER_MAX * 4) return { error: `${quote(v)} không phải số (quá dài)` }
  const s = v.trim()
  if (!s) return null
  if (s.length > NUMBER_MAX) return { error: `${quote(s)} không phải số (quá dài)` }
  if (THOUSANDS.test(s)) return { error: `${quote(s)} không rõ dấu chấm là phần thập phân hay ngăn nghìn; gửi số không có dấu ngăn nghìn (ví dụ 1234 hoặc 1.5)` }
  if (!NUMERIC.test(s)) return { error: `${quote(s)} không phải số` }
  const n = Number(s)
  return Number.isFinite(n) ? n : { error: `${quote(s)} không phải số hữu hạn` }
}

/** Ô của trục x hay cột nhóm: chuỗi hoặc số, giữ nguyên kiểu; trống là lỗi. */
function labelOf(v: unknown): string | number | undefined {
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined
  if (typeof v === 'boolean') return String(v)
  if (typeof v === 'string') return v.trim() ? v : undefined
  return undefined
}

/**
 * Kiểm tham số và số liệu của render_plot. `rows` là số liệu thô: `input.rows` hoặc tệp đã đọc.
 * Ô y trống (thiếu, null, chuỗi rỗng) thành null với line và area (đường đứt), là lỗi với kiểu khác. x và group không được trống.
 */
export function validatePlot(input: unknown, rows: unknown): { ok: true; spec: PlotSpec; rows: PlotRow[] } | { ok: false; error: string } {
  const a = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const title = typeof a.title === 'string' ? a.title.trim() : ''
  if (!title) return bad('thiếu title')
  if (title.length > PLOT_LIMITS.title) return bad(`title tối đa ${PLOT_LIMITS.title} ký tự`)
  if (!PLOT_KINDS.includes(a.kind as PlotKind)) return bad(`kind phải là một trong ${PLOT_KINDS.join(', ')}`)
  const plotKind = a.kind as PlotKind
  if (typeof a.x !== 'string' || !a.x) return bad('thiếu x (tên cột trục x)')
  const x = a.x
  const y = typeof a.y === 'string' ? [a.y] : Array.isArray(a.y) ? a.y : undefined
  if (!y?.length || y.some((c) => typeof c !== 'string' || !c)) return bad('y phải là tên cột hoặc danh sách tên cột')
  if (y.length > PLOT_LIMITS.y) return bad(`y tối đa ${PLOT_LIMITS.y} cột`)
  if (new Set(y).size !== y.length) return bad('y có cột trùng')
  const ys = y as string[]
  // Chuỗi rỗng là không có: model hay điền "" cho tham số không dùng.
  if (a.group !== undefined && a.group !== null && typeof a.group !== 'string') return bad('group phải là tên cột')
  const group = typeof a.group === 'string' && a.group.trim() ? a.group : undefined
  const unit = optText(a.unit, 'unit', PLOT_LIMITS.unit)
  if (typeof unit === 'object') return bad(unit.error)
  const note = optText(a.note, 'note', PLOT_LIMITS.note)
  if (typeof note === 'object') return bad(note.error)
  if (plotKind === 'pie' && ys.length > 1) return bad('pie chỉ có một cột y')
  if (plotKind === 'pie' && group) return bad('pie không dùng group')
  if (group && (group === x || ys.includes(group))) return bad('group phải khác x và y')
  if (ys.includes(x)) return bad('x không được nằm trong y')

  if (!Array.isArray(rows)) return bad('rows phải là mảng đối tượng')
  if (!rows.length) return bad('không có dòng số liệu nào')
  if (rows.length > PLOT_LIMITS.rows) return bad(`quá ${PLOT_LIMITS.rows} dòng (có ${rows.length}); gộp hoặc lọc bớt số liệu`)
  if (rows === a.rows && bytes(rows) > PLOT_LIMITS.bytes) return bad('rows quá 1 MB')
  const cols = new Set<string>()
  for (const [i, r] of rows.entries()) {
    if (!r || typeof r !== 'object' || Array.isArray(r)) return bad(`dòng ${i + 1} không phải đối tượng`)
    for (const k of Object.keys(r)) cols.add(k)
  }
  const missing = [x, ...ys, ...(group ? [group] : [])].filter((c) => !cols.has(c))
  if (missing.length) return bad(`không có cột ${quoteList(missing)}; các cột có: ${quoteList([...cols].slice(0, 30))}`)

  const out: PlotRow[] = []
  for (const [i, r] of (rows as Array<Record<string, unknown>>).entries()) {
    const row: PlotRow = Object.create(null) // cột tên __proto__ phải thành thuộc tính thật
    const xv = labelOf(r[x])
    if (xv === undefined) return bad(`dòng ${i + 1}: cột ${quote(x)} (x) trống hoặc không phải chữ/số`)
    row[x] = xv
    if (group) {
      const g = labelOf(r[group])
      if (g === undefined) return bad(`dòng ${i + 1}: cột ${quote(group)} (group) trống hoặc không phải chữ/số`)
      row[group] = String(g)
    }
    for (const c of ys) {
      const n = numberOf(r[c])
      if (n !== null && typeof n === 'object') return bad(`dòng ${i + 1}, cột ${quote(c)}: ${n.error}`)
      if (n === null && !GAPS.has(plotKind)) return bad(`dòng ${i + 1}, cột ${quote(c)}: ô trống; chỉ line và area cho phép ô trống`)
      row[c] = n
    }
    out.push(row)
  }
  if (bytes(out) > PLOT_LIMITS.bytes) return bad('số liệu quá 1 MB')
  return { ok: true, spec: { title, plotKind, x, y: ys, ...(group ? { group } : {}), ...(unit ? { unit } : {}), ...(note ? { note } : {}) }, rows: out }
}

/**
 * CSV: dòng đầu là tên cột, dấu phẩy, ngoặc kép bao cả ô (`""` là một dấu ngoặc), xuống dòng trong ngoặc. Ô thiếu ở cuối dòng là ô trống.
 * Ngoặc kép giữa ô hay chữ sau ngoặc kép đóng là lỗi, không đoán. Dòng trắng bị bỏ; dòng chỉ có `""` là một ô rỗng.
 */
export function parseCsv(text: string): Array<Record<string, string>> | { error: string } {
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
  const records: string[][] = []
  // closed: ô vừa đóng ngoặc, chỉ còn được theo sau bởi dấu phẩy hoặc hết dòng. wasQuoted: ô có ngoặc (dù rỗng) nên dòng không trắng.
  let field = '', rec: string[] = [], quoted = false, closed = false, wasQuoted = false, i = 0
  const endField = () => { rec.push(field); field = ''; closed = false; wasQuoted = false }
  const endRecord = () => {
    const blank = rec.length === 0 && field === '' && !wasQuoted
    endField()
    if (!blank) records.push(rec)
    rec = []
  }
  while (i < src.length) {
    const ch = src[i]!
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') { field += '"'; i += 2; continue }
        quoted = false; closed = true; i++; continue
      }
      field += ch; i++; continue
    }
    if (ch === ',') { endField(); i++; continue }
    if (ch === '\r' && src[i + 1] === '\n') { endRecord(); i += 2; continue }
    if (ch === '\n' || ch === '\r') { endRecord(); i++; continue }
    if (closed) return { error: `CSV dòng ${records.length + 1}: có chữ sau ngoặc kép đóng` }
    if (ch === '"') {
      if (field !== '') return { error: `CSV dòng ${records.length + 1}: ngoặc kép giữa ô; cả ô phải nằm trong ngoặc kép` }
      quoted = true; wasQuoted = true; i++; continue
    }
    field += ch; i++
  }
  if (quoted) return { error: 'CSV có ngoặc kép chưa đóng' }
  if (field !== '' || rec.length || wasQuoted) endRecord()
  const [head, ...body] = records
  if (!head) return { error: 'CSV trống' }
  const names = head.map((h) => h.trim())
  if (names.some((n) => !n)) return { error: 'CSV có tên cột trống ở dòng đầu' }
  if (new Set(names).size !== names.length) return { error: 'CSV có tên cột trùng ở dòng đầu' }
  const out: Array<Record<string, string>> = []
  for (const [k, r] of body.entries()) {
    if (r.length > names.length) return { error: `CSV dòng ${k + 2} có ${r.length} ô, nhiều hơn ${names.length} cột` }
    out.push(Object.fromEntries(names.map((n, j) => [n, r[j] ?? ''])))
  }
  return out
}

/** Nội dung tệp thành dòng: .json (hoặc bắt đầu bằng `[`) là mảng đối tượng, còn lại là CSV. */
export function rowsOfFile(path: string, text: string): unknown[] | { error: string } {
  const json = /\.json$/i.test(path) || (!/\.csv$/i.test(path) && text.trimStart().startsWith('['))
  if (!json) return parseCsv(text)
  try {
    const v = JSON.parse(text) as unknown
    return Array.isArray(v) ? v : { error: 'tệp JSON phải là mảng đối tượng' }
  } catch {
    return { error: 'tệp JSON không đọc được' }
  }
}

/** Câu trả về cho model: ngắn, không lặp lại bảng số. */
export const plotDone = (title: string, n: number) => `Đã vẽ biểu đồ "${title}" (${n} dòng).`

/**
 * Che bí mật trên thẻ (số liệu có thể đến từ tệp trong máy): tiêu đề, đơn vị, ghi chú, tên cột và nhãn (x, group). Số không che.
 * plotKind, kind, id là giá trị của aris, không che. Hai cột che thành cùng một tên thì từ chối thay vì lặng lẽ mất một cột.
 */
export function redactPlot(card: PlotCard, redact: (t: string) => string): PlotCard | { error: string } {
  const cols = [card.x, ...card.y, ...(card.group ? [card.group] : [])]
  const name = new Map(cols.map((c) => [c, redact(c)]))
  if (new Set(name.values()).size !== cols.length) return { error: '[PLOT_BAD_INPUT] tên cột chứa bí mật nên bị che, và hai cột thành trùng tên; đổi tên cột rồi gọi lại' }
  const label = new Set([card.x, ...(card.group ? [card.group] : [])])
  const rows = card.rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [name.get(k) ?? redact(k), label.has(k) && typeof v === 'string' ? redact(v) : v])))
  return {
    ...card, title: redact(card.title), x: name.get(card.x)!, y: card.y.map((c) => name.get(c)!),
    ...(card.group ? { group: name.get(card.group)! } : {}), ...(card.unit ? { unit: redact(card.unit) } : {}), ...(card.note ? { note: redact(card.note) } : {}), rows,
  }
}

/**
 * Bridge-call `plot.render`. `file` đọc bằng readBotFile, đúng lệnh và cửa duyệt máy ngoài của read_file; cửa duyệt của aris đã áp luật Chặn
 * của read_file cho đường dẫn này (policy.ts), và bridge báo nhiễm như read_file khi tệp ở Downloads.
 */
export async function handlePlotCall(d: { db: Db; manager: ComputerManager; projector: Pick<Projector, 'postCard'>; redact?: (botId: string) => Promise<(t: string) => string> },
  scope: string, m: PlotCall, signal?: AbortSignal): Promise<BridgeResult> {
  const fail = (text: string): BridgeResult => ({ type: 'computer.result', callId: m.callId, ok: false, text })
  try {
    const [b] = await d.db.select({ spaceId: schema.bot.spaceId }).from(schema.bot).where(eq(schema.bot.id, m.botId))
    if (!b || `space:${b.spaceId}` !== scope) throw new HandError('DENIED', 'bot không thuộc runner này')
    const a = m.args ?? {}
    // file "" là không có, như group, unit, note.
    const hasRows = a.rows !== undefined && a.rows !== null, hasFile = a.file !== undefined && a.file !== null && !(typeof a.file === 'string' && !a.file.trim())
    if (hasRows === hasFile) return fail('[PLOT_BAD_INPUT] cần đúng một trong rows hoặc file')
    let rows: unknown = a.rows
    if (hasFile) {
      if (typeof a.file !== 'string' || !a.file.trim()) return fail('[PLOT_BAD_INPUT] file phải là đường dẫn')
      let text: string
      try {
        text = await readBotFile(d.manager, m, a.file, signal)
      } catch (e) {
        if (e instanceof HandError && e.code === 'TOO_LARGE') return fail('[PLOT_BAD_INPUT] tệp quá 1 MB')
        throw e
      }
      if (Buffer.byteLength(text) > PLOT_LIMITS.bytes) return fail('[PLOT_BAD_INPUT] tệp quá 1 MB')
      const parsed = rowsOfFile(a.file, text)
      if (!Array.isArray(parsed)) return fail(`[PLOT_BAD_INPUT] ${parsed.error}`)
      rows = parsed
    }
    const v = validatePlot(a, rows)
    if (!v.ok) return fail(v.error)
    const raw: PlotCard = { kind: 'plot', id: crypto.randomUUID(), ...v.spec, rows: v.rows, rowCount: v.rows.length }
    const card = d.redact ? redactPlot(raw, await d.redact(m.botId)) : raw
    if ('error' in card) return fail(card.error)
    await d.projector.postCard(m.session ?? m.botId, m.runId, card as unknown as Record<string, unknown>)
    return { type: 'computer.result', callId: m.callId, ok: true, text: plotDone(card.title, card.rowCount) }
  } catch (e) {
    const code = e instanceof HandError ? e.code : 'INTERNAL'
    return fail(`[${code}] ${(e as Error).message}`)
  }
}
