import { TABLE_LIMITS, type Column } from '@aris/contracts/tables'
import { dayOfIso as vnDayOfIso, pad, parseVnDate, parseVnNumber, validDay, zoneParts as vnZoneParts, zonedToMs as vnZonedToMs, type ParsedDate } from '@aris/contracts/vn-values'
import { DEFAULT_TIMEZONE } from '../schedule.ts'

export type TableErrorCode = 'NOT_FOUND' | 'CONFLICT' | 'LIMIT' | 'INVALID' | 'CONVERT' | 'IN_USE' | 'TEMPLATE_ROLE'

export class TableError extends Error {
  constructor(public code: TableErrorCode, message: string, public data?: Record<string, unknown>) {
    super(message)
    this.name = 'TableError'
  }
}

/** Mã thành viên space hiện tại (kèm `bot:<id>` còn hoạt động) và mã tệp `folder='table'` của bảng. */
export interface ValueCtx { members: ReadonlySet<string>; files: ReadonlySet<string> }

const short = (x: unknown) => {
  const s = typeof x === 'string' ? x : JSON.stringify(x) ?? String(x)
  return s.length > 40 ? `${s.slice(0, 40)}…` : s
}
const bad = (col: Column, msg: string): never => { throw new TableError('INVALID', msg, { field: col.id }) }
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g
const cleanText = (s: string) => s.replace(CONTROL, '').trim()

// ---- ngày, giờ theo DEFAULT_TIMEZONE (phần đọc số, ngày dùng chung ở contracts) ----
export { parseVnDate, parseVnNumber, type ParsedDate }
const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?)?(Z|[+-]\d{2}:\d{2})?$/
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/
const zoneParts = (ms: number) => vnZoneParts(ms, DEFAULT_TIMEZONE)
const zonedToMs = (y: number, m: number, d: number, hh: number, mm: number) => vnZonedToMs(y, m, d, hh, mm, DEFAULT_TIMEZONE)

const round = (v: number, decimals: number) => { const k = 10 ** decimals; return Math.round(v * k) / k }

export const dayOfIso = (iso: string) => vnDayOfIso(iso, DEFAULT_TIMEZONE)
const dayText = (day: string) => `${day.slice(8, 10)}/${day.slice(5, 7)}/${day.slice(0, 4)}`
const dateText = (v: string, withTime: boolean) => {
  if (!withTime) return dayText(DAY_RE.test(v) ? v : dayOfIso(v))
  if (DAY_RE.test(v)) return `${dayText(v)} 00:00`
  const p = zoneParts(Date.parse(v))
  return `${pad(p.d)}/${pad(p.m)}/${p.y} ${pad(p.hh)}:${pad(p.mm)}`
}
export const toStored = (p: ParsedDate, withTime: boolean): string => {
  if (!withTime) return p.day
  const [y, m, d] = p.day.split('-').map(Number) as [number, number, number]
  return new Date(zonedToMs(y, m, d, p.time?.hh ?? 0, p.time?.mm ?? 0)).toISOString()
}

const uniq = <T>(a: T[]) => [...new Set(a)]
const isEmpty = (v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0)

// ---- chuẩn hoá một ô ----
export function normalizeValue(col: Column, raw: unknown, ctx: ValueCtx): unknown {
  if (raw === undefined || raw === null) return undefined
  switch (col.type) {
    case 'text': {
      if (typeof raw !== 'string' && typeof raw !== 'number' && typeof raw !== 'boolean') bad(col, `Cột "${col.name}" là chữ. "${short(raw)}" không hợp lệ.`)
      const s = cleanText(String(raw))
      if (!s) return undefined
      if (s.length > TABLE_LIMITS.textChars) bad(col, `Cột "${col.name}" tối đa ${TABLE_LIMITS.textChars} ký tự.`)
      return s
    }
    case 'number': {
      if (typeof raw !== 'number' || !Number.isFinite(raw)) bad(col, `Cột "${col.name}" là số. "${short(raw)}" không đọc được.`)
      return round(raw as number, col.number?.decimals ?? 0)
    }
    case 'date': {
      const withTime = col.date?.withTime ?? false
      const ok = typeof raw === 'string'
      if (!withTime) {
        const s = ok ? (raw as string).trim() : ''
        const ymd = DAY_RE.test(s) ? s.split('-').map(Number) as [number, number, number] : null
        if (!ymd || !validDay(...ymd)) bad(col, `Cột "${col.name}" là ngày. "${short(raw)}" không đọc được, cần dạng 2026-12-01.`)
        return (raw as string).trim()
      }
      const m = ok ? ISO_RE.exec((raw as string).trim()) : null
      let ms = NaN
      if (m) {
        const [y, mo, d, hh, mm] = [m[1], m[2], m[3], m[4] ?? '0', m[5] ?? '0'].map(Number) as [number, number, number, number, number]
        if (validDay(y, mo, d) && hh < 24 && mm < 60 && Number(m[6] ?? 0) < 60) {
          ms = m[8] === undefined
            ? zonedToMs(y, mo, d, hh, mm) + Number(m[6] ?? 0) * 1000 + Math.floor(Number(`0.${m[7] ?? 0}`) * 1000)
            : Date.parse((raw as string).trim())
        }
      }
      if (!Number.isFinite(ms)) bad(col, `Cột "${col.name}" là ngày giờ. "${short(raw)}" không đọc được.`)
      return new Date(ms).toISOString()
    }
    case 'select': {
      const options = col.select?.options ?? []
      const multi = col.select?.multi ?? false
      const ids = pickIds(col, raw, multi)
      for (const id of ids) if (!options.some((o) => o.id === id)) bad(col, `Cột "${col.name}" không có lựa chọn "${short(id)}".`)
      return shapeIds(ids, multi)
    }
    case 'person': {
      const multi = col.person?.multi ?? false
      const ids = pickIds(col, raw, multi)
      for (const id of ids) {
        if (id.startsWith('bot:') && !col.person?.bots) bad(col, `Cột "${col.name}" không cho chọn bot.`)
        if (!ctx.members.has(id)) bad(col, id.startsWith('bot:') ? `"${short(id)}" không phải bot đang hoạt động của space.` : `"${short(id)}" không phải thành viên space.`)
      }
      return shapeIds(ids, multi)
    }
    case 'file': {
      if (!Array.isArray(raw) || raw.some((x) => typeof x !== 'string')) bad(col, `Cột "${col.name}" cần danh sách mã tệp.`)
      const ids = uniq(raw as string[])
      if (ids.length > TABLE_LIMITS.filesPerCell) bad(col, `Cột "${col.name}" tối đa ${TABLE_LIMITS.filesPerCell} tệp.`)
      for (const id of ids) if (!ctx.files.has(id)) bad(col, `Cột "${col.name}" không có tệp "${short(id)}".`)
      return ids.length ? ids : undefined
    }
  }
}

function pickIds(col: Column, raw: unknown, multi: boolean): string[] {
  if (multi) {
    const arr = Array.isArray(raw) ? raw : [raw]
    if (arr.some((x) => typeof x !== 'string')) bad(col, col.type === 'person' ? `Cột "${col.name}" cần mã thành viên dạng chữ.` : `Cột "${col.name}" cần mã lựa chọn dạng chữ.`)
    return uniq((arr as string[]).filter((x) => x !== ''))
  }
  if (typeof raw !== 'string') bad(col, `Cột "${col.name}" chỉ chọn một. "${short(raw)}" không hợp lệ.`)
  return raw === '' ? [] : [raw as string]
}
const shapeIds = (ids: string[], multi: boolean): unknown => (ids.length === 0 ? undefined : multi ? ids : ids[0])

export function normalizePatch(columns: Column[], patch: Record<string, unknown>, ctx: ValueCtx): Record<string, unknown | null> {
  const byId = new Map(columns.filter((c) => !c.archived).map((c) => [c.id, c]))
  const out: Record<string, unknown | null> = {}
  for (const [id, raw] of Object.entries(patch)) {
    const col = byId.get(id)
    if (!col) throw new TableError('INVALID', `Bảng không có cột "${short(id)}".`, { field: id })
    out[id] = normalizeValue(col, raw, ctx) ?? null
  }
  return out
}

export function checkRequired(columns: Column[], values: Record<string, unknown>): void {
  for (const col of columns) {
    if (!col.required || col.archived) continue
    if (isEmpty(values[col.id])) throw new TableError('INVALID', `Cột "${col.name}" không được để trống.`, { field: col.id })
  }
}

// ---- đổi kiểu cột ----
type Conv = { ok: true; value: unknown } | { ok: false }
const ok = (value: unknown): Conv => ({ ok: true, value })
const FAIL: Conv = { ok: false }

const idsOf = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : typeof v === 'string' ? [v] : [])
const labelOf = (col: Column, id: string) => col.select?.options.find((o) => o.id === id)?.label ?? id

export function convertValue(from: Column, to: Column, v: unknown): Conv {
  if (isEmpty(v)) return ok(undefined)
  switch (to.type) {
    case 'text': {
      switch (from.type) {
        case 'text': return ok(v)
        case 'number': return typeof v === 'number' ? ok(String(v)) : FAIL
        case 'date': return typeof v === 'string' ? ok(dateText(v, from.date?.withTime ?? false)) : FAIL
        case 'select': return ok(idsOf(v).map((id) => labelOf(from, id)).join(', '))
        default: return FAIL
      }
    }
    case 'number': {
      const decimals = to.number?.decimals ?? 0
      if (from.type === 'number') return typeof v === 'number' ? ok(round(v, decimals)) : FAIL
      if (from.type !== 'text' || typeof v !== 'string') return FAIL
      const n = parseVnNumber(v)
      return n === null ? FAIL : ok(round(n, decimals))
    }
    case 'date': {
      const withTime = to.date?.withTime ?? false
      if (typeof v !== 'string') return FAIL
      if (from.type === 'date') {
        if (DAY_RE.test(v)) return ok(withTime ? toStored({ day: v }, true) : v)
        return ok(withTime ? v : dayOfIso(v))
      }
      if (from.type !== 'text') return FAIL
      const p = parseVnDate(v)
      return p ? ok(toStored(p, withTime)) : FAIL
    }
    case 'select': {
      const options = to.select?.options ?? []
      const multi = to.select?.multi ?? false
      let ids: string[]
      if (from.type === 'select') {
        ids = idsOf(v)
        if (ids.some((id) => !options.some((o) => o.id === id))) return FAIL
      } else if (from.type === 'text' && typeof v === 'string') {
        const labels = multi ? v.split(',').map((x) => x.trim()).filter(Boolean) : [v.trim()]
        ids = []
        for (const l of labels) {
          const o = options.find((x) => x.label.toLocaleLowerCase('vi') === l.toLocaleLowerCase('vi'))
          if (!o) return FAIL
          ids.push(o.id)
        }
      } else return FAIL
      ids = uniq(ids)
      if (!multi && ids.length > 1) return FAIL
      return ok(shapeIds(ids, multi))
    }
    case 'person': {
      if (from.type !== 'person') return FAIL
      const ids = uniq(idsOf(v))
      const multi = to.person?.multi ?? false
      if (!to.person?.bots && ids.some((id) => id.startsWith('bot:'))) return FAIL
      return !multi && ids.length > 1 ? FAIL : ok(shapeIds(ids, multi))
    }
    case 'file': return from.type === 'file' ? ok(v) : FAIL
  }
}

export const rowBytes = (values: Record<string, unknown>): number => Buffer.byteLength(JSON.stringify(values))
