import type { Column, ColumnType, FilterOp, Member, SelectColor } from '@aris/contracts/tables'

const pad = (n: number) => String(n).padStart(2, '0')
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/

function fmtDate(v: string, withTime: boolean): string {
  const m = DATE_ONLY.exec(v)
  if (m) return `${m[3]}/${m[2]}/${m[1]}`
  const d = new Date(v)
  if (Number.isNaN(d.getTime())) return v
  const day = `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`
  return withTime ? `${day} ${pad(d.getHours())}:${pad(d.getMinutes())}` : day
}

const asList = (v: unknown): unknown[] => (Array.isArray(v) ? v : v == null || v === '' ? [] : [v])

export const GONE_BOT = 'Bot đã xoá'
export const isBot = (id: string): boolean => id.startsWith('bot:')
/** Người chọn được ở một cột người: bot chỉ hiện khi cột cho chọn bot, bot đã xoá thì không gợi nữa. */
export const peopleFor = (col: Column, members: Member[]): Member[] => members.filter((m) => !isBot(m.id) || (!!col.person?.bots && !m.archived))

/** Giá trị một ô thành chữ để hiện: số theo vi-VN, ngày dd/mm/yyyy, chọn → nhãn, người → tên, tệp → "n tệp" hoặc tên khi một tệp. */
export function fmtCell(col: Column, v: unknown, ctx: { members: Map<string, Member> }): string {
  if (v == null || v === '') return ''
  switch (col.type) {
    case 'text': return String(v)
    case 'number': {
      if (typeof v !== 'number' || !Number.isFinite(v)) return String(v)
      const d = col.number?.decimals
      const nf = new Intl.NumberFormat('vi-VN', d == null ? { maximumFractionDigits: 6 } : { minimumFractionDigits: d, maximumFractionDigits: d })
      const s = nf.format(v)
      return col.number?.format === 'vnd' ? `${s} ₫` : col.number?.format === 'percent' ? `${s}%` : s
    }
    case 'date': return typeof v === 'string' ? fmtDate(v, !!col.date?.withTime) : String(v)
    case 'select': {
      const opts = new Map((col.select?.options ?? []).map((o) => [o.id, o.label]))
      return asList(v).flatMap((id) => { const l = opts.get(String(id)); return l ? [l] : [] }).join(', ')
    }
    case 'person': return asList(v).map((id) => ctx.members.get(String(id))?.name ?? (isBot(String(id)) ? GONE_BOT : 'Người đã rời')).join(', ')
    case 'file': {
      const list = asList(v)
      if (!list.length) return ''
      if (list.length === 1) { const f = list[0]; const name = f && typeof f === 'object' ? (f as { name?: unknown }).name : null; return typeof name === 'string' && name ? name : '1 tệp' }
      return `${list.length} tệp`
    }
  }
}

const OP_LABELS: Record<FilterOp, string> = {
  contains: 'chứa', not_contains: 'không chứa', eq: 'là', neq: 'không phải', starts_with: 'bắt đầu bằng', empty: 'trống', not_empty: 'không trống',
  lt: 'nhỏ hơn', lte: 'nhỏ hơn hoặc bằng', gt: 'lớn hơn', gte: 'lớn hơn hoặc bằng',
  before: 'trước', after: 'sau', on_or_before: 'đến ngày', on_or_after: 'từ ngày',
  is: 'là', is_not: 'không phải', any_of: 'một trong', none_of: 'không thuộc', has_any: 'có một trong', has_all: 'có tất cả', has_none: 'không có',
}
export const opLabel = (op: FilterOp): string => OP_LABELS[op]

const TYPE_LABELS: Record<ColumnType, string> = { text: 'Chữ', number: 'Số', date: 'Ngày', select: 'Chọn', person: 'Người', file: 'Tệp' }
export const typeLabel = (type: ColumnType): string => TYPE_LABELS[type]

/** Cặp nền/chữ của nhãn màu; giá trị hai bản sáng tối nằm ở tokens.css. */
export function colorVars(color: SelectColor): { background: string; color: string } {
  return { background: `var(--tb-${color}-bg)`, color: `var(--tb-${color}-fg)` }
}

/** Lúc sửa: trong ngày hôm nay chỉ giờ phút, ngày khác thêm dd/mm. */
export function fmtAt(d: Date, now = new Date()): string {
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`
  const same = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()
  return same ? hm : `${pad(d.getDate())}/${pad(d.getMonth() + 1)} ${hm}`
}
export const fmtDay = (d: Date): string => `${pad(d.getDate())}/${pad(d.getMonth() + 1)}`

/** Tên người làm thay đổi: bot ghi "Bot <tên>", workflow ghi "Workflow <tên>", nhập CSV ghi "<tên> (nhập CSV)". */
/** Bot hoặc workflow ghi (không phải người): hiện chấm màu nhấn và nền "vừa được máy sửa". */
export const isAutomated = (a: { kind: string }): boolean => a.kind === 'bot' || a.kind === 'workflow'

export function actorText(a: { kind: 'user' | 'bot' | 'csv' | 'workflow' | 'system'; name: string }): string {
  return a.kind === 'bot' ? `Bot ${a.name}` : a.kind === 'workflow' ? `Workflow ${a.name}` : a.kind === 'csv' ? `${a.name} (nhập CSV)` : a.kind === 'system' ? 'Hệ thống' : a.name
}
