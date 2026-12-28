// NC18: CSV của bảng dữ liệu. Phần thuần (không đụng cơ sở dữ liệu): đọc, đoán kiểu, chuyển ô, xuất.
import { newOptionId, SELECT_COLORS, TABLE_LIMITS, type Column, type Member } from '@aris/contracts/tables'
import { GONE_BOT } from './names.ts'
import type { RowRecord } from './query.ts'
import { TableError, parseVnDate, parseVnNumber, toStored } from './values.ts'

export type CsvDelimiter = ',' | ';' | '\t'
export type CsvType = 'text' | 'number' | 'date' | 'select'
export interface CsvGuess { name: string; type: CsvType; withTime?: boolean; options?: string[]; decimals?: number }
export type CsvCellError = { error: string }
export const isCsvError = (v: unknown): v is CsvCellError => typeof v === 'object' && v !== null && !Array.isArray(v) && typeof (v as CsvCellError).error === 'string'

const lower = (s: string) => s.toLocaleLowerCase('vi')

// ---- giải mã ----
export function decodeCsv(buf: Buffer): { text: string; encoding: 'utf-8' | 'windows-1258' } {
  const body = buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf ? buf.subarray(3) : buf
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(body), encoding: 'utf-8' }
  } catch { /* thử Windows-1258 */ }
  // Windows-1258 ghép dấu bằng ký tự rời: gộp lại thành chữ dựng sẵn.
  const text = new TextDecoder('windows-1258').decode(body).normalize('NFC')
  // Byte không có trong bảng mã 1258 giải ra U+FFFD hoặc ký tự điều khiển C1.
  if (/[�\u0080-\u009F]/.test(text)) throw new TableError('INVALID', 'Tệp không phải UTF-8 hay Windows-1258.')
  return { text, encoding: 'windows-1258' }
}

// ---- đọc RFC 4180 ----
const DELIMS: CsvDelimiter[] = [',', ';', '\t']

/** Dấu phân cách theo dòng đầu: đếm ngoài ngoặc kép, nhiều nhất thắng; hoà hay không có thì `,`. */
function detectDelimiter(text: string): CsvDelimiter {
  const counts = new Map<CsvDelimiter, number>(DELIMS.map((d) => [d, 0]))
  let quoted = false
  for (const ch of text) {
    if (ch === '"') quoted = !quoted
    else if (!quoted && (ch === '\n' || ch === '\r')) break
    else if (!quoted && counts.has(ch as CsvDelimiter)) counts.set(ch as CsvDelimiter, counts.get(ch as CsvDelimiter)! + 1)
  }
  let best: CsvDelimiter = ','
  for (const d of DELIMS) if (counts.get(d)! > counts.get(best)!) best = d
  return best
}

function records(text: string, delimiter: CsvDelimiter): string[][] {
  const out: string[][] = []
  let rec: string[] = [], cell = '', quoted = false, any = false
  const endCell = () => { rec.push(cell); cell = '' }
  const endRec = () => { endCell(); out.push(rec); rec = []; any = false }
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!
    if (quoted) {
      if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++ } else quoted = false }
      else cell += ch
    } else if (ch === '"' && cell === '') { quoted = true; any = true }
    else if (ch === delimiter) { endCell(); any = true }
    else if (ch === '\r' || ch === '\n') { if (ch === '\r' && text[i + 1] === '\n') i++; endRec() }
    else { cell += ch; any = true }
  }
  if (any || cell !== '' || rec.length) endRec()
  return out
}

const blank = (r: string[]) => r.every((c) => c.trim() === '')

export function parseCsv(text: string): { delimiter: CsvDelimiter; header: string[]; rows: string[][] } {
  const delimiter = detectDelimiter(text)
  const all = records(text, delimiter)
  while (all.length && blank(all[all.length - 1]!)) all.pop()
  const head = all.shift() ?? []
  const seen = new Map<string, number>()
  const header = head.map((raw, i) => {
    const base = raw.trim() || `Cột ${i + 1}`
    const k = lower(base)
    const n = (seen.get(k) ?? 0) + 1
    seen.set(k, n)
    return n === 1 ? base : `${base} (${n})`
  })
  const rows = all.map((r) => (r.length < header.length ? [...r, ...Array<string>(header.length - r.length).fill('')] : r))
  return { delimiter, header, rows }
}

// ---- đoán kiểu ----
const ALWAYS_TEXT = /điện thoại|dien thoai|sđt|sdt|phone|mã/
const MAX_GUESS_OPTIONS = 20

/** Số chữ số thập phân cần giữ (tối đa 4) để không làm tròn số trong cột. */
export function decimalsOf(values: string[]): number {
  let d = 0
  for (const v of values) {
    const n = parseVnNumber(v)
    if (n === null) continue
    const frac = String(n).split('.')[1]
    if (frac) d = Math.max(d, Math.min(4, frac.length))
  }
  return d
}

/** Nhãn khác nhau (không phân biệt hoa thường), giữ thứ tự và cách viết lần đầu. */
export function distinctLabels(values: string[]): string[] {
  const seen = new Set<string>(), out: string[] = []
  for (const v of values) {
    const t = v.trim()
    if (!t || seen.has(lower(t))) continue
    seen.add(lower(t)); out.push(t)
  }
  return out
}

function guessOne(name: string, cells: string[]): CsvGuess {
  const vals = cells.map((c) => c.trim()).filter(Boolean)
  if (!vals.length || ALWAYS_TEXT.test(lower(name))) return { name, type: 'text' }
  if (vals.every((v) => parseVnNumber(v) !== null) && !vals.some((v) => /^0\d/.test(v))) return { name, type: 'number', decimals: decimalsOf(vals) }
  const dates = vals.map(parseVnDate)
  if (dates.every((d) => d !== null)) return { name, type: 'date', withTime: dates.some((d) => d!.time !== undefined) }
  const labels = distinctLabels(vals)
  if (labels.length <= MAX_GUESS_OPTIONS && vals.length / labels.length >= 2) return { name, type: 'select', options: labels }
  return { name, type: 'text' }
}

export function inferColumns(header: string[], rows: string[][]): CsvGuess[] {
  return header.map((name, i) => guessOne(name, rows.map((r) => r[i] ?? '')))
}

// ---- một ô CSV → giá trị theo kiểu cột ----
const short = (s: string) => (s.length > 40 ? `${s.slice(0, 40)}…` : s)

export function labelsOf(col: Column, raw: string): string[] {
  const t = raw.trim()
  if (!t) return []
  const parts = (col.select?.multi ?? false) ? t.split(t.includes(';') ? ';' : ',') : [t]
  return distinctLabels(parts)
}

/** Giá trị đã đổi (id chọn, số, ngày ISO…), `undefined` khi ô trống, `{ error }` khi không đổi được. Cột tệp không nhập từ CSV được. */
export function csvCell(col: Column, raw: string, ctx: { members: readonly Member[] }): unknown {
  const s = raw.trim()
  if (!s) return undefined
  switch (col.type) {
    case 'text': return s
    case 'number': {
      const n = parseVnNumber(s)
      return n === null ? { error: `"${short(s)}" không phải số.` } : n
    }
    case 'date': {
      const p = parseVnDate(s)
      return p ? toStored(p, col.date?.withTime ?? false) : { error: `"${short(s)}" không đọc được thành ngày (dạng dd/mm/yyyy).` }
    }
    case 'select': {
      const ids: string[] = []
      for (const label of labelsOf(col, s)) {
        const o = col.select?.options.find((x) => lower(x.label) === lower(label))
        if (!o) return { error: `Không có lựa chọn "${short(label)}".` }
        ids.push(o.id)
      }
      if (!ids.length) return undefined
      if (!(col.select?.multi ?? false) && ids.length > 1) return { error: 'Cột chỉ chọn một giá trị.' }
      return col.select?.multi ? ids : ids[0]
    }
    case 'person': {
      const ids: string[] = []
      for (const part of (col.person?.multi ?? false) ? s.split(';') : [s]) {
        const k = lower(part.trim())
        if (!k) continue
        const byId = ctx.members.find((m) => col.person?.bots && m.id.startsWith('bot:') && !m.archived && m.id === part.trim())
        if (byId) { ids.push(byId.id); continue }
        const hits = ctx.members.filter((m) => (col.person?.bots || !m.id.startsWith('bot:')) && !m.archived && (lower(m.name) === k || lower(m.email) === k))
        if (hits.length !== 1) return { error: hits.length ? `Có nhiều người tên "${short(part.trim())}", hãy dùng email${hits.some((m) => m.id.startsWith('bot:')) ? ' hoặc mã' : ''}.` : `"${short(part.trim())}" không phải thành viên space.` }
        ids.push(hits[0]!.id)
      }
      if (!ids.length) return undefined
      return col.person?.multi ? [...new Set(ids)] : ids[0]
    }
    case 'file': return { error: 'Không nhập được tệp từ CSV.' }
  }
}

/** Lựa chọn mới cho nhãn chưa có (màu xoay vòng). Nhãn quá 60 ký tự không tạo được. */
export function newOption(existing: number, label: string) {
  return { id: newOptionId(), label, color: SELECT_COLORS[existing % SELECT_COLORS.length]! }
}
export const OPTION_LABEL_MAX = 60
export const OPTIONS_MAX = TABLE_LIMITS.options

// ---- xuất ----
const pad = (n: number) => String(n).padStart(2, '0')
const DAY = /^\d{4}-\d{2}-\d{2}$/

function zoned(iso: string, tz: string) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(iso))
  const g = (t: string) => parts.find((p) => p.type === t)!.value
  return { d: `${g('day')}/${g('month')}/${g('year')}`, t: `${g('hour')}:${g('minute')}` }
}

function dateOut(v: string, withTime: boolean, tz: string): string {
  if (DAY.test(v)) return `${v.slice(8, 10)}/${v.slice(5, 7)}/${v.slice(0, 4)}${withTime ? ' 00:00' : ''}`
  const z = zoned(v, tz)
  return withTime ? `${z.d} ${z.t}` : z.d
}

const quote = (s: string) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s)

/** Excel/Sheets hiểu ô bắt đầu bằng = + - @ (hoặc tab, CR) là công thức: thêm dấu ' phía trước. Ô số không bị ảnh hưởng. */
const safe = (s: string) => (/^[=+\-@\t\r]/.test(s) ? `'${s}` : s)

export interface ExportCtx { members: readonly Member[]; fileNames: ReadonlyMap<string, string>; tz: string }

function cellOut(col: Column, v: unknown, ctx: ExportCtx): string {
  if (v === undefined || v === null) return ''
  switch (col.type) {
    case 'text': return safe(String(v))
    case 'number': return typeof v === 'number' ? String(v) : ''
    case 'date': return typeof v === 'string' ? dateOut(v, col.date?.withTime ?? false, ctx.tz) : ''
    case 'select': {
      const ids = Array.isArray(v) ? v.map(String) : [String(v)]
      return safe(ids.map((id) => col.select?.options.find((o) => o.id === id)?.label ?? id).join('; '))
    }
    case 'person': {
      const ids = Array.isArray(v) ? v.map(String) : [String(v)]
      return safe(ids.map((id) => ctx.members.find((m) => m.id === id)?.name ?? (id.startsWith('bot:') ? GONE_BOT : '')).filter(Boolean).join('; '))
    }
    case 'file': return safe((Array.isArray(v) ? v : []).map((id) => ctx.fileNames.get(String(id)) ?? '').filter(Boolean).join('; '))
  }
}

/** `columns` đã theo thứ tự hiển thị và bỏ cột ẩn. */
export function toCsv(columns: Column[], rows: Array<Pick<RowRecord, 'values'>>, ctx: ExportCtx): string {
  const lines = [columns.map((c) => quote(safe(c.name))).join(',')]
  for (const r of rows) lines.push(columns.map((c) => quote(cellOut(c, r.values[c.id], ctx))).join(','))
  return `﻿${lines.join('\r\n')}\r\n`
}
