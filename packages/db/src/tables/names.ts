// NC18: dịch tên ↔ mã. Bot và trang App gọi cột, nhãn, người bằng tên; lưu trữ và truy vấn dùng mã.
import type { Column, Filter, Member, Sort } from '@aris/contracts/tables'
import { TableError, dayOfIso, parseVnDate, parseVnNumber } from './values.ts'

export interface NameCtx { members: Member[] }
export const LEFT_PERSON = 'Người đã rời'
export const GONE_BOT = 'Bot đã xoá'

const key = (s: string) => s.trim().toLocaleLowerCase('vi')
const short = (x: unknown) => {
  const s = typeof x === 'string' ? x : JSON.stringify(x) ?? String(x)
  return s.length > 40 ? `${s.slice(0, 40)}…` : s
}
const invalid = (msg: string, field?: string): never => { throw new TableError('INVALID', msg, field ? { field } : undefined) }
const live = (columns: Column[]) => columns.filter((c) => !c.archived)
const isBlank = (v: unknown) => v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0)

/** Tìm cột chưa xoá theo tên (không phân biệt hoa thường) hoặc mã. */
export function colByName(columns: Column[], name: string): Column {
  const cols = live(columns)
  const k = key(name)
  const hit = cols.find((c) => key(c.name) === k) ?? cols.find((c) => c.id === name)
  return hit ?? invalid(`Cột "${short(name)}" không có. Các cột: ${cols.map((c) => c.name).join(', ')}.`)
}

function optionId(col: Column, label: unknown): string {
  const opts = col.select?.options ?? []
  const hit = typeof label === 'string' ? opts.find((o) => key(o.label) === key(label)) : undefined
  return hit?.id ?? invalid(`Cột "${col.name}" không có nhãn "${short(label)}". Các nhãn: ${opts.map((o) => o.label).join(', ')}.`, col.id)
}

function personId(col: Column, ref: unknown, members: Member[]): string {
  if (typeof ref !== 'string' || !ref.trim()) return invalid(`Cột "${col.name}" cần tên, email hoặc mã thành viên.`, col.id)
  const k = key(ref)
  const pool = col.person?.bots ? members : members.filter((m) => !m.id.startsWith('bot:'))
  const byId = pool.find((m) => m.id === ref.trim())
  if (byId) return byId.id
  const byEmail = pool.filter((m) => key(m.email) === k)
  if (byEmail.length === 1) return byEmail[0]!.id
  // bot lưu trữ không tranh tên với người và bot đang hoạt động
  const named = pool.filter((m) => key(m.name) === k)
  const byName = named.some((m) => !m.archived) ? named.filter((m) => !m.archived) : named
  if (byName.length === 1) return byName[0]!.id
  if (byName.length > 1) {
    const who = byName.some((m) => m.id.startsWith('bot:')) ? 'người hoặc bot' : 'người'
    return invalid(`Có ${byName.length} ${who} tên "${ref.trim()}", dùng email hoặc mã: ${byName.map((m) => m.id).join(', ')}.`, col.id)
  }
  return invalid(`Không có thành viên "${short(ref)}" trong space.`, col.id)
}

// ---- mã → tên ----
export function valuesToNames(
  columns: Column[], values: Record<string, unknown>,
  ctx: NameCtx & { fileNames?: Map<string, { name: string; size: number }> },
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  const people = new Map(ctx.members.map((m) => [m.id, m.name]))
  for (const col of live(columns)) {
    const v = values[col.id]
    if (isBlank(v)) continue
    const one = (id: unknown): unknown => {
      if (col.type === 'select') return col.select?.options.find((o) => o.id === id)?.label ?? String(id)
      if (col.type === 'person') return people.get(String(id)) ?? (String(id).startsWith('bot:') ? GONE_BOT : LEFT_PERSON)
      if (col.type === 'file') return ctx.fileNames?.get(String(id)) ?? { name: 'Tệp không còn', size: 0 }
      return id
    }
    if (col.type === 'select' || col.type === 'person' || col.type === 'file') out[col.name] = Array.isArray(v) ? v.map(one) : one(v)
    else out[col.name] = v
  }
  return out
}

// ---- tên → mã ----
const ISO_DAY = /^(\d{4}-\d{2}-\d{2})(?:[T ].*)?$/
const ISO_FULL = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/

function dateToStored(col: Column, v: unknown): string {
  const withTime = col.date?.withTime ?? false
  const s = typeof v === 'string' ? v.trim() : ''
  const fail = () => invalid(`Cột "${col.name}" là ${withTime ? 'ngày giờ' : 'ngày'}. "${short(v)}" không đọc được, cần dạng 2026-12-01 hoặc 01/12/2026.`, col.id)
  if (!s) return fail()
  if (withTime && ISO_FULL.test(s)) return s
  const iso = ISO_DAY.exec(s)
  if (iso) {
    if (withTime) return s
    // Mốc có múi giờ (Z hoặc +07:00) đổi sang ngày theo DEFAULT_TIMEZONE; không có múi giờ thì giữ ngày đã viết.
    return /T\d{2}:\d{2}.*(?:Z|[+-]\d{2}:?\d{2})$/.test(s) && Number.isFinite(Date.parse(s)) ? dayOfIso(s) : iso[1]!
  }
  const p = parseVnDate(s) ?? fail()
  if (!withTime) return p!.day
  return p!.time ? `${p!.day}T${String(p!.time.hh).padStart(2, '0')}:${String(p!.time.mm).padStart(2, '0')}` : p!.day
}

function listOf(col: Column, v: unknown, multi: boolean): unknown[] {
  if (!Array.isArray(v)) return [v]
  if (!multi && v.length > 1) return invalid(`Cột "${col.name}" chỉ chọn một, nhận ${v.length} giá trị.`, col.id)
  return v
}

function patchValue(col: Column, v: unknown, ctx: NameCtx): unknown {
  if (isBlank(v)) return null
  switch (col.type) {
    case 'text': return v
    case 'number': {
      const n = typeof v === 'number' ? v : typeof v === 'string' ? parseVnNumber(v) : null
      if (n === null || !Number.isFinite(n)) return invalid(`Cột "${col.name}" là số. "${short(v)}" không đọc được.`, col.id)
      return n
    }
    case 'date': return dateToStored(col, v)
    case 'select': {
      const multi = col.select?.multi ?? false
      const ids = listOf(col, v, multi).map((l) => optionId(col, l))
      return multi ? ids : ids[0]
    }
    case 'person': {
      const multi = col.person?.multi ?? false
      const ids = listOf(col, v, multi).map((r) => personId(col, r, ctx.members))
      return multi ? ids : ids[0]
    }
    case 'file': return invalid(`Cột "${col.name}" là tệp, không điền được bằng giá trị. Hãy đính tệp riêng.`, col.id)
  }
}

export function namesToPatch(columns: Column[], byName: Record<string, unknown>, ctx: NameCtx): Record<string, unknown | null> {
  const out: Record<string, unknown | null> = {}
  for (const [name, v] of Object.entries(byName)) {
    const col = colByName(columns, name)
    out[col.id] = patchValue(col, v, ctx)
  }
  return out
}

export function filtersFromNames(columns: Column[], filters: Filter[], ctx: NameCtx): Filter[] {
  return filters.map((f) => {
    const col = colByName(columns, f.column)
    if (f.op === 'empty' || f.op === 'not_empty' || f.value === undefined) return { ...f, column: col.id }
    const tr = (x: unknown): unknown => {
      if (col.type === 'select') return optionId(col, x)
      if (col.type === 'person') return x === 'me' ? 'me' : personId(col, x, ctx.members)
      return x
    }
    const value = (col.type === 'select' || col.type === 'person') ? (Array.isArray(f.value) ? f.value.map(tr) : tr(f.value)) : f.value
    return { ...f, column: col.id, value }
  })
}

export function sortFromNames(columns: Column[], sort: Sort[]): Sort[] {
  return sort.map((s) => ({ ...s, column: colByName(columns, s.column).id }))
}
