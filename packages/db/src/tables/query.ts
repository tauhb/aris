// NC18: dịch TableQuery sang SQL có tham số; rowMatches là bản trong bộ nhớ của cùng các toán tử.
import { and, or, sql, type SQL } from 'drizzle-orm'
import { OPS_BY_TYPE, TABLE_LIMITS, type Column, type Filter, type FilterOp, type Sort, type TableQuery } from '@aris/contracts/tables'
import type { Db } from '../client.ts'
import type { Tx } from '../tenant.ts'
import { DEFAULT_TIMEZONE } from '../schedule.ts'
import { bot, dataTableRow } from '../schema/app.ts'
import { user } from '../schema/auth.ts'
import { TableError, parseVnNumber } from './values.ts'

export type RowRecord = typeof dataTableRow.$inferSelect
export interface QueryCtx { viewerId: string | null; today: string /* YYYY-MM-DD theo DEFAULT_TIMEZONE */ }

const row = dataTableRow
const invalid = (msg: string, field?: string): never => { throw new TableError('INVALID', `Bộ lọc không hợp lệ: ${msg}`, field ? { field } : undefined) }

// ---- không dấu (khớp hàm SQL aris_unaccent trong migration 0093) ----
const ACCENT_FROM = 'àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđÀÁẠẢÃÂẦẤẬẨẪĂẰẮẶẲẴÈÉẸẺẼÊỀẾỆỂỄÌÍỊỈĨÒÓỌỎÕÔỒỐỘỔỖƠỜỚỢỞỠÙÚỤỦŨƯỪỨỰỬỮỲÝỴỶỸĐ'
const ACCENT_TO = 'aaaaaaaaaaaaaaaaaeeeeeeeeeeeiiiiiooooooooooooooooouuuuuuuuuuuyyyyydAAAAAAAAAAAAAAAAAEEEEEEEEEEEIIIIIOOOOOOOOOOOOOOOOOUUUUUUUUUUUYYYYYD'
const ACCENT_MAP = new Map([...ACCENT_FROM].map((c, i) => [c, ACCENT_TO[i]!]))
/** Bỏ dấu tiếng Việt và hạ chữ thường; giống aris_unaccent bên SQL. */
export function unaccent(s: string): string {
  let out = ''
  for (const c of s.normalize('NFC')) out += ACCENT_MAP.get(c) ?? c
  return out.toLowerCase()
}
const escLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`)

// ---- ngày ----
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/
const pad = (n: number) => String(n).padStart(2, '0')
const validDay = (y: number, m: number, d: number) => {
  const t = new Date(Date.UTC(y, m - 1, d))
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d
}
function dayInZone(ms: number, tz: string): string {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(ms))
  const g = (t: string) => parts.find((p) => p.type === t)!.value
  return `${g('year')}-${g('month')}-${g('day')}`
}
/** Ngày hôm nay (YYYY-MM-DD) theo múi giờ `tz`. */
export function todayIn(tz: string, now: Date = new Date()): string { return dayInZone(now.getTime(), tz) }
const addDays = (day: string, n: number) => {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number]
  const t = new Date(Date.UTC(y, m - 1, d + n))
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`
}
/** Ngày của một giá trị ô ngày: ngày thuần giữ nguyên, ngày giờ (ISO) đổi sang ngày theo DEFAULT_TIMEZONE. */
const cellDay = (v: string): string | undefined => {
  if (v.length === 10) return v
  const ms = Date.parse(v)
  return Number.isFinite(ms) ? dayInZone(ms, DEFAULT_TIMEZONE) : undefined // ô hỏng: coi như không khớp
}

// ---- chuẩn bị bộ lọc: kiểm cột, op, giá trị; sinh toán hạng dùng chung cho SQL và JS ----
type Operand = string | number | string[] | undefined
interface Prepared { col: Column; op: FilterOp; v: Operand }

const liveColumns = (columns: Column[]) => new Map(columns.filter((c) => !c.archived).map((c) => [c.id, c]))
const stringList = (col: Column, v: unknown): string[] => {
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) invalid(`cột "${col.name}" cần danh sách giá trị dạng chữ.`, col.id)
  return v as string[]
}

function prepare(columns: Column[], filters: Filter[], ctx: QueryCtx): Prepared[] {
  const byId = liveColumns(columns)
  return filters.map((f): Prepared => {
    const col = byId.get(f.column)
    if (!col) return invalid(`bảng không có cột "${f.column.slice(0, 40)}".`, f.column)
    if (!(OPS_BY_TYPE[col.type] as readonly string[]).includes(f.op)) return invalid(`cột "${col.name}" không dùng được phép lọc "${f.op}".`, col.id)
    const multiSelect = col.type === 'select' && (col.select?.multi ?? false)
    if (col.type === 'select' && multiSelect !== f.op.startsWith('has_') && f.op !== 'empty' && f.op !== 'not_empty') {
      return invalid(`cột "${col.name}" ${multiSelect ? 'chọn nhiều, dùng has_any, has_all, has_none' : 'chọn một, không dùng has_*'}.`, col.id)
    }
    if (f.op === 'empty' || f.op === 'not_empty') return { col, op: f.op, v: undefined }
    const v = f.value
    switch (col.type) {
      case 'text':
        if (typeof v !== 'string') return invalid(`cột "${col.name}" cần giá trị chữ.`, col.id)
        return { col, op: f.op, v: f.op === 'eq' || f.op === 'neq' ? v.toLowerCase() : unaccent(v) }
      case 'number': {
        const n = typeof v === 'number' ? v : typeof v === 'string' ? parseVnNumber(v) : null
        if (n === null || !Number.isFinite(n)) return invalid(`cột "${col.name}" cần giá trị số.`, col.id)
        return { col, op: f.op, v: n }
      }
      case 'date': {
        const m = typeof v === 'string' ? /^today(?:([+-])(\d{1,5}))?$/.exec(v.trim()) : null
        let day: string | undefined
        if (m) day = m[1] ? addDays(ctx.today, (m[1] === '-' ? -1 : 1) * Number(m[2])) : ctx.today
        else if (typeof v === 'string' && DAY_RE.test(v.trim())) {
          const [y, mo, d] = v.trim().split('-').map(Number) as [number, number, number]
          if (validDay(y, mo, d)) day = v.trim()
        }
        if (!day) return invalid(`cột "${col.name}" cần ngày dạng 2026-12-01 hoặc today, today-7, today+30.`, col.id)
        return { col, op: f.op, v: day }
      }
      case 'select': case 'person': {
        const meId = (x: string) => {
          if (col.type !== 'person' || x !== 'me') return x
          if (!ctx.viewerId) return invalid('không dùng được "me" khi không có người xem.', col.id)
          return ctx.viewerId
        }
        if (f.op === 'is' || f.op === 'is_not') {
          if (typeof v !== 'string') return invalid(`cột "${col.name}" cần một giá trị.`, col.id)
          return { col, op: f.op, v: [meId(v)] }
        }
        return { col, op: f.op, v: stringList(col, v).map(meId) }
      }
      default: return invalid(`cột "${col.name}" không lọc được theo giá trị.`, col.id)
    }
  })
}

// ---- toán tử trong bộ nhớ ----
const idsOfCell = (v: unknown): string[] => (typeof v === 'string' ? [v] : Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
const isNull = (v: unknown) => v === undefined || v === null

function matchPrepared(p: Prepared, values: Record<string, unknown>): boolean {
  const cell = values[p.col.id]
  if (p.op === 'empty') return isNull(cell)
  if (p.op === 'not_empty') return !isNull(cell)
  switch (p.col.type) {
    case 'text': {
      const s = typeof cell === 'string' ? cell : undefined, q = p.v as string
      switch (p.op) {
        case 'contains': return s !== undefined && unaccent(s).includes(q)
        case 'not_contains': return s === undefined || !unaccent(s).includes(q)
        case 'starts_with': return s !== undefined && unaccent(s).startsWith(q)
        case 'eq': return s !== undefined && s.toLowerCase() === q
        default: return s === undefined || s.toLowerCase() !== q // neq
      }
    }
    case 'number': {
      const n = typeof cell === 'number' ? cell : undefined, q = p.v as number
      if (p.op === 'neq') return n !== q
      if (n === undefined) return false
      return p.op === 'eq' ? n === q : p.op === 'lt' ? n < q : p.op === 'lte' ? n <= q : p.op === 'gt' ? n > q : n >= q
    }
    case 'date': {
      if (typeof cell !== 'string') return false
      const d = cellDay(cell), q = p.v as string
      if (d === undefined) return false
      return p.op === 'eq' ? d === q : p.op === 'before' ? d < q : p.op === 'after' ? d > q : p.op === 'on_or_before' ? d <= q : d >= q
    }
    case 'select': case 'person': {
      const have = idsOfCell(cell), want = p.v as string[]
      switch (p.op) {
        case 'is': case 'any_of': case 'has_any': return want.some((x) => have.includes(x))
        case 'is_not': case 'none_of': case 'has_none': return !want.some((x) => have.includes(x))
        default: return want.every((x) => have.includes(x)) // has_all
      }
    }
    default: return false
  }
}

/** Dòng có thoả mọi bộ lọc (`match: 'any'`: thoả ít nhất một; không có bộ lọc thì thoả) không (cùng nghĩa với SQL). Bộ lọc sai (cột lạ, op sai kiểu, `me` khi không có người xem) → TableError INVALID. */
export function rowMatches(columns: Column[], filters: Filter[], values: Record<string, unknown>, ctx: QueryCtx, match: 'all' | 'any' = 'all'): boolean {
  const ps = prepare(columns, filters, ctx)
  return match === 'any' && ps.length ? ps.some((p) => matchPrepared(p, values)) : ps.every((p) => matchPrepared(p, values))
}

// ---- SQL ----
const cell = (id: string) => sql`(${row.values} -> ${id}::text)`
const cellText = (id: string) => sql`(${row.values} ->> ${id}::text)`
const numCell = (id: string) => sql`(CASE WHEN jsonb_typeof(${row.values} -> ${id}::text) = 'number' THEN (${row.values} ->> ${id}::text)::numeric END)`
const dayCell = (id: string) => sql`(CASE WHEN ${cellText(id)} IS NULL THEN NULL WHEN length(${cellText(id)}) = 10 THEN ${cellText(id)} ELSE to_char((${cellText(id)})::timestamptz AT TIME ZONE ${DEFAULT_TIMEZONE}::text, 'YYYY-MM-DD') END)`
const textArray = (a: string[]) => sql`array[${sql.join(a.map((x) => sql`${x}`), sql`, `)}]::text[]`

function filterSql(p: Prepared): SQL {
  const id = p.col.id
  if (p.op === 'empty') return sql`${cell(id)} IS NULL`
  if (p.op === 'not_empty') return sql`${cell(id)} IS NOT NULL`
  switch (p.col.type) {
    case 'text': {
      const u = sql`aris_unaccent(${cellText(id)})`, q = p.v as string
      switch (p.op) {
        case 'contains': return sql`${u} LIKE ${`%${escLike(q)}%`}`
        case 'not_contains': return sql`(${cellText(id)} IS NULL OR ${u} NOT LIKE ${`%${escLike(q)}%`})`
        case 'starts_with': return sql`${u} LIKE ${`${escLike(q)}%`}`
        case 'eq': return sql`lower(${cellText(id)}) = lower(${q}::text)`
        default: return sql`lower(${cellText(id)}) IS DISTINCT FROM lower(${q}::text)`
      }
    }
    case 'number': {
      const n = numCell(id), q = sql`${String(p.v)}::numeric`
      switch (p.op) {
        case 'eq': return sql`${n} = ${q}`
        case 'neq': return sql`${n} IS DISTINCT FROM ${q}`
        case 'lt': return sql`${n} < ${q}`
        case 'lte': return sql`${n} <= ${q}`
        case 'gt': return sql`${n} > ${q}`
        default: return sql`${n} >= ${q}`
      }
    }
    case 'date': {
      const d = dayCell(id), q = sql`${p.v as string}::text`
      switch (p.op) {
        case 'eq': return sql`${d} = ${q}`
        case 'before': return sql`${d} < ${q}`
        case 'after': return sql`${d} > ${q}`
        case 'on_or_before': return sql`${d} <= ${q}`
        default: return sql`${d} >= ${q}`
      }
    }
    default: { // select, person: jsonb `?`, `?|`, `?&` đúng cho cả giá trị chuỗi lẫn mảng
      const want = p.v as string[]
      switch (p.op) {
        case 'is': return sql`COALESCE(${cell(id)} ? ${want[0]!}::text, false)`
        case 'is_not': return sql`NOT COALESCE(${cell(id)} ? ${want[0]!}::text, false)`
        case 'any_of': case 'has_any': return sql`COALESCE(${cell(id)} ?| ${textArray(want)}, false)`
        case 'none_of': case 'has_none': return sql`NOT COALESCE(${cell(id)} ?| ${textArray(want)}, false)`
        default: return want.length ? sql`COALESCE(${cell(id)} ?& ${textArray(want)}, false)` : sql`true` // has_all; danh sách rỗng khớp mọi dòng
      }
    }
  }
}

function searchSql(columns: Column[], search: string): SQL | undefined {
  const s = unaccent(search.trim())
  if (!s) return undefined
  const like = `%${escLike(s)}%`
  const parts: SQL[] = []
  for (const col of columns) {
    if (col.archived) continue
    if (col.type === 'text') parts.push(sql`aris_unaccent(${cellText(col.id)}) LIKE ${like}`)
    else if (col.type === 'select') {
      const codes = (col.select?.options ?? []).filter((o) => unaccent(o.label).includes(s)).map((o) => o.id)
      if (codes.length) parts.push(sql`COALESCE(${cell(col.id)} ?| ${textArray(codes)}, false)`)
    }
  }
  return parts.length ? or(...parts)! : sql`false`
}

// ---- khoá sắp xếp và con trỏ ----
type KeyCast = 'text' | 'numeric' | 'timestamptz' | 'integer' | 'float8'
export interface SortKey { expr: SQL; cast: KeyCast; dir: 'asc' | 'desc'; nullable: boolean }

function sortKeys(columns: Column[], sort: Sort[]): SortKey[] {
  const byId = liveColumns(columns)
  const keys = sort.map((s): SortKey => {
    if (s.column === '_created') return { expr: sql`${row.createdAt}`, cast: 'timestamptz', dir: s.dir, nullable: false }
    if (s.column === '_updated') return { expr: sql`${row.updatedAt}`, cast: 'timestamptz', dir: s.dir, nullable: false }
    const col = byId.get(s.column)
    if (!col) return invalid(`không sắp xếp được theo cột "${s.column.slice(0, 40)}".`, s.column)
    switch (col.type) {
      case 'text': return { expr: cellText(col.id), cast: 'text', dir: s.dir, nullable: true }
      case 'number': return { expr: numCell(col.id), cast: 'numeric', dir: s.dir, nullable: true }
      case 'date': return { expr: cellText(col.id), cast: 'text', dir: s.dir, nullable: true }
      case 'select': { // theo thứ tự lựa chọn; chọn nhiều thì theo lựa chọn đầu tiên
        const order = (col.select?.options ?? []).map((o) => o.id)
        const first = sql`COALESCE(${cell(col.id)} #>> '{0}', ${cellText(col.id)})`
        return { expr: sql`array_position(${textArray(order)}, ${first})`, cast: 'integer', dir: s.dir, nullable: true }
      }
      case 'person': {
        if (col.person?.multi) return invalid(`cột "${col.name}" cho chọn nhiều người nên không sắp xếp được.`, col.id)
        const person = sql`(SELECT ${user.name} FROM ${user} WHERE ${user.id} = ${cellText(col.id)})`
        // Giá trị bot là "bot:<mã>": cắt tiền tố để tra theo khoá chính.
        const expr = col.person?.bots ? sql`COALESCE(${person}, (SELECT ${bot.name} FROM ${bot} WHERE ${bot.id} = substr(${cellText(col.id)}, 5) AND starts_with(${cellText(col.id)}, 'bot:')))` : person
        return { expr, cast: 'text', dir: s.dir, nullable: true }
      }
      default: return invalid(`cột "${col.name}" không sắp xếp được.`, col.id)
    }
  })
  if (!keys.length) keys.push({ expr: sql`${row.position}`, cast: 'float8', dir: 'asc', nullable: false })
  return keys
}

/** Phép lọc còn dùng được với cột (kiểu, chọn một/nhiều). Không kiểm giá trị. */
export function filterFits(col: Column | undefined, f: Filter): boolean {
  if (!col || col.archived) return false
  if (!(OPS_BY_TYPE[col.type] as readonly string[]).includes(f.op)) return false
  if (col.type === 'select' && f.op !== 'empty' && f.op !== 'not_empty') return (col.select?.multi ?? false) === f.op.startsWith('has_')
  return true
}

/** Cột còn sắp xếp được: tệp và người chọn nhiều thì không; hai cột hệ thống luôn được. */
export function sortFits(col: Column | undefined, s: Sort): boolean {
  if (s.column === '_created' || s.column === '_updated') return true
  return !!col && !col.archived && col.type !== 'file' && !(col.type === 'person' && col.person?.multi)
}

/** Bỏ điều kiện lọc và sắp xếp không còn hợp lệ với cấu trúc bảng (cột đã xoá, đổi kiểu). Giữ nguyên phần còn lại. */
export function cleanQuery<Q extends { filters: Filter[]; sort: Sort[] }>(columns: Column[], q: Q): Q {
  const byId = new Map(columns.map((c) => [c.id, c]))
  return { ...q, filters: q.filters.filter((f) => filterFits(byId.get(f.column), f)), sort: q.sort.filter((s) => sortFits(byId.get(s.column), s)) }
}

const orderBy = (keys: SortKey[]): SQL => sql.join([
  ...keys.flatMap((k) => [...(k.nullable ? [sql`(${k.expr} IS NULL) ASC`] : []), k.dir === 'asc' ? sql`${k.expr} ASC` : sql`${k.expr} DESC`]),
  sql`${row.id} ASC`,
], sql`, `)

interface Cursor { k: Array<string | null>; id: string; s: string }
const encodeCursor = (c: Cursor) => Buffer.from(JSON.stringify(c)).toString('base64url')
const CAST_RE: Record<KeyCast, RegExp> = {
  text: /^[\s\S]*$/, numeric: /^-?\d+(\.\d+)?$/, integer: /^-?\d{1,9}$/, float8: /^-?\d+(\.\d+)?([eE][+-]?\d+)?$/,
  timestamptz: /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d+)?([+-]\d{2}(:\d{2})?)?$/,
}
/** Chữ ký cách sắp xếp, nhét vào con trỏ để từ chối con trỏ của cách sắp xếp khác. */
const sortSig = (sort: Sort[]) => JSON.stringify(sort.map((x) => [x.column, x.dir]))
function decodeCursor(raw: string, keys: SortKey[], sig: string): Cursor {
  try {
    const c = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as Cursor
    if (c && Array.isArray(c.k) && c.k.length === keys.length && c.s === sig && typeof c.id === 'string'
      && c.k.every((x, i) => x === null || (typeof x === 'string' && CAST_RE[keys[i]!.cast].test(x)))) return c
  } catch { /* rơi xuống lỗi chung */ }
  return invalid('con trỏ không đúng hoặc không khớp cách sắp xếp.')
}

/** Điều kiện "đứng sau con trỏ" theo thứ tự (khoá 1, khoá 2, …, id), trống xếp cuối. */
export function afterCursor(keys: SortKey[], cur: Cursor): SQL {
  const bound = (k: SortKey, v: string) => sql`${v}::text::${sql.raw(k.cast)}`
  const eq = (k: SortKey, v: string | null) => (v === null ? sql`${k.expr} IS NULL` : sql`${k.expr} = ${bound(k, v)}`)
  const after = (k: SortKey, v: string | null) => (v === null ? sql`false`
    : sql`(${k.expr} ${k.dir === 'asc' ? sql.raw('>') : sql.raw('<')} ${bound(k, v)} OR ${k.expr} IS NULL)`)
  const branches: SQL[] = []
  keys.forEach((k, i) => branches.push(and(...keys.slice(0, i).map((p, j) => eq(p, cur.k[j]!)), after(k, cur.k[i]!))!))
  branches.push(and(...keys.map((k, j) => eq(k, cur.k[j]!)), sql`${row.id} > ${cur.id}::text`)!)
  return or(...branches)!
}

/** Chạy một truy vấn bảng. `table.columns` gồm cả cột đã xoá (lọc, sắp xếp chỉ nhận cột chưa xoá).
 * `match: 'any'` (NC24, chỉ nơi gọi trong máy chủ; không có trong TableQueryZ) hợp các bộ lọc bằng "hoặc"; tìm kiếm và bảng vẫn là "và".
 * `withTotal: false` bỏ truy vấn đếm (total = 0) cho nơi gọi không cần tổng. */
export async function queryRows(
  tx: Db | Tx, table: { id: string; columns: Column[] }, q: TableQuery & { match?: 'all' | 'any'; withTotal?: boolean }, ctx: QueryCtx, maxLimit: number,
): Promise<{ rows: RowRecord[]; nextCursor: string | null; total: number }> {
  const db = tx as Db
  const prepared = prepare(table.columns, q.filters, ctx)
  const keys = sortKeys(table.columns, q.sort)
  const conds = prepared.map(filterSql)
  // `or` của drizzle bọc ngoặc, nên nhóm "hoặc" không tràn sang điều kiện bảng và tìm kiếm.
  const where = [sql`${row.tableId} = ${table.id}`, ...(q.match === 'any' && conds.length ? [or(...conds)!] : conds)]
  const search = q.search ? searchSql(table.columns, q.search) : undefined
  if (search) where.push(search)
  const base = and(...where)!
  const page = q.cursor ? and(base, afterCursor(keys, decodeCursor(q.cursor, keys, sortSig(q.sort)))) : base
  const limit = Math.max(1, Math.min(q.limit ?? 50, maxLimit))

  const keyCols = Object.fromEntries(keys.map((k, i) => [`k${i}`, sql<string | null>`${k.expr}::text`.as(`k${i}`)]))
  const fetched = await db.select({ row, ...keyCols }).from(row).where(page).orderBy(orderBy(keys)).limit(limit + 1) as unknown as Array<{ row: RowRecord } & Record<string, string | null>>
  const more = fetched.length > limit
  const slice = fetched.slice(0, limit)
  const last = slice[slice.length - 1]
  const nextCursor = more && last ? encodeCursor({ k: keys.map((_, i) => last[`k${i}`] ?? null), id: last.row.id, s: sortSig(q.sort) }) : null

  if (q.withTotal === false) return { rows: slice.map((x) => x.row), nextCursor, total: 0 }
  const [{ n } = { n: 0 }] = await db.select({ n: sql<number>`count(*)::int` }).from(row).where(base)
  return { rows: slice.map((x) => x.row), nextCursor, total: Math.min(n, TABLE_LIMITS.rows) }
}
