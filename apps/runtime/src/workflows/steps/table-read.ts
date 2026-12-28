// NC24: bước "Tìm dòng" (spec 4): đọc dòng bảng bằng danh nghĩa workflow, đầu ra {count, hasMore, first, rows} theo mã cột.
// Đọc trong giao dịch của bước. Dữ liệu bảng có thể là của khách nên lần chạy thành nhiễm (taintRun).
import { DEFAULT_TIMEZONE, dayOfIso, filtersFromNames, getTable, parseVnDate, queryRows, sortFromNames, spacePeople, TableError, tableFileMeta, todayIn, valuesToNames } from '@aris/db'
import type { Column, Filter, Sort } from '@aris/contracts/tables'
import type { StepHandler, StepResult } from '../types.ts'
import { BLANK_VAR, taintRun } from '../vars.ts'

type Cfg = { tableId: string; match: 'all' | 'any'; filters: Filter[]; sort: Sort[]; limit: number; columns: string[] }
type Failure = Extract<StepResult, { error: unknown }>
type Row = { id: string; values: Record<string, unknown> }

const MAX_OUT = 64 * 1024
const META_SORT = ['_created', '_updated']
const DAY = /^\d{4}-\d{2}-\d{2}$/
const ISO_DAY = /^(\d{4}-\d{2}-\d{2})(?:[T ].*)?$/
const ZONED = /T\d{2}:\d{2}.*(?:Z|[+-]\d{2}:?\d{2})$/
const TODAY = /^today(?:[+-]\d{1,5})?$/

const fail = (code: Failure['error']['code'], message: string): Failure => ({ error: { code, message } })
const gone = (what: string) => fail('TABLE_CHANGED', `Bảng hoặc cột không còn: ${what}`)
const bytes = (x: unknown) => Buffer.byteLength(JSON.stringify(x))
const blank = (v: unknown) => v === undefined || v === null || v === BLANK_VAR || (typeof v === 'string' && !v.trim())
const flat = (v: unknown): unknown[] => (Array.isArray(v) ? v.flatMap(flat) : [v])

/** Cột chưa xoá theo mã (hoặc tên). */
const liveCol = (cols: Column[], ref: string) => cols.find((c) => !c.archived && c.id === ref) ?? cols.find((c) => !c.archived && c.name === ref)
const isList = (c: Column) => c.type === 'file' || (c.type === 'select' && !!c.select?.multi) || (c.type === 'person' && !!c.person?.multi)

/** Ngày của bộ lọc: ISO (có giờ thì đổi theo múi giờ mặc định) hoặc dd/mm/yyyy. Không đọc được thì giữ nguyên để truy vấn báo lỗi. */
function dayOf(s: string): string {
  const t = s.trim()
  if (DAY.test(t)) return t
  const iso = ISO_DAY.exec(t)
  if (iso) return ZONED.test(t) && Number.isFinite(Date.parse(t)) ? dayOfIso(t) : iso[1]!
  return parseVnDate(t)?.day ?? s
}

/**
 * Giá trị lọc đã giải biến → dạng đưa cho truy vấn. Rỗng, đối tượng, ký tự NUL → INVALID_VALUE (lời lỗi chỉ nêu tên cột, không nêu giá trị).
 * `me`, `today…` chỉ có nghĩa khi viết thẳng trong cấu hình gốc (`literal`), từ biến thì là giá trị sai.
 */
function cleanValue(col: Column, v: unknown, literal: Set<unknown>): unknown | Failure {
  const bad = fail('INVALID_VALUE', `Bộ lọc cột ${col.name}: giá trị trống hoặc không hợp lệ`)
  const list = flat(v)
  if (!list.length) return bad
  const one = (x: unknown): unknown | Failure => {
    if (blank(x) || typeof x === 'object' || typeof x === 'boolean') return bad
    if (typeof x === 'string' && x.includes('\u0000')) return bad
    if (col.type === 'number') return x
    let s = String(x)
    if (!literal.has(x) && ((col.type === 'person' && s === 'me') || (col.type === 'date' && TODAY.test(s.trim())))) return bad
    if (col.type === 'select') s = col.select?.options.find((o) => o.id === s)?.label ?? s // mã nhãn được ưu tiên, rồi tới nhãn
    return col.type === 'date' && !(literal.has(x) && TODAY.test(s.trim())) ? dayOf(s) : s
  }
  const out = list.map(one)
  const err = out.find((x): x is Failure => typeof x === 'object' && x !== null && 'error' in x)
  if (err) return err
  return Array.isArray(v) ? out : out[0]
}

export const tableRead: StepHandler = {
  kind: 'table.read',

  async run(ctx) {
    const c = ctx.config as Cfg
    const t = await getTable(ctx.tx, c.tableId, { includeArchived: false })
    if (!t || t.spaceId !== ctx.workflow.spaceId) return gone('bảng đã lưu trữ, bị xoá hoặc không thuộc space của workflow')
    const cols = t.columns

    // Cột lọc, sắp xếp, cần trả về phải còn dùng được.
    const missing = [...c.filters.map((f) => f.column), ...c.sort.map((s) => s.column).filter((x) => !META_SORT.includes(x)), ...c.columns].find((ref) => !liveCol(cols, ref))
    if (missing !== undefined) return gone(`cột ${cols.find((x) => x.id === missing)?.name ?? missing.slice(0, 40)}`)

    // Giá trị lọc rỗng thì bước lỗi: bỏ điều kiện sẽ trả nhầm mọi dòng.
    const rawFilters = (ctx.step.config as { filters?: Array<{ value?: unknown }> }).filters ?? []
    const filters: Filter[] = []
    for (const [i, f] of c.filters.entries()) {
      if (f.op === 'empty' || f.op === 'not_empty') { filters.push(f); continue }
      const col = liveCol(cols, f.column)!
      const literal = new Set(flat(rawFilters[i]?.value).filter((x) => typeof x === 'string' && !x.includes('{{')))
      const value = cleanValue(col, f.value, literal)
      if (typeof value === 'object' && value !== null && 'error' in value) return value as Failure
      filters.push({ ...f, value })
    }

    const members = await spacePeople(ctx.tx, t.spaceId)
    let result
    try {
      const sort = c.sort.map((s) => (META_SORT.includes(s.column) ? s : sortFromNames(cols, [s])[0]!))
      result = await queryRows(ctx.tx, t, { filters: filtersFromNames(cols, filters, { members }), sort, limit: c.limit, match: c.match, withTotal: false },
        { viewerId: ctx.run.runAs ?? null, today: todayIn(DEFAULT_TIMEZONE, ctx.now) }, 100)
    } catch (e) {
      if (!(e instanceof TableError) || e.code !== 'INVALID') throw e
      // Lời lỗi của NC18 chép giá trị người dùng/khách điền: lên bước (lưu 90 ngày) chỉ nêu tên cột.
      const col = typeof e.data?.field === 'string' ? cols.find((x) => x.id === e.data!.field) : undefined
      return fail('INVALID_VALUE', col ? `Bộ lọc cột ${col.name}: giá trị không hợp lệ` : 'Bộ lọc không hợp lệ')
    }

    // Cột trả về (trống là mọi cột còn dùng), khoá là mã cột. Ô trống: '' (cột danh sách []), tệp chỉ trả tên tệp.
    const want = new Set(c.columns.map((r) => liveCol(cols, r)!.id))
    const shown = cols.filter((x) => !x.archived && (!want.size || want.has(x.id)))
    const fileIds = shown.filter((x) => x.type === 'file').flatMap((x) => result.rows.flatMap((r) => flat((r.values as Record<string, unknown>)[x.id]).filter((v): v is string => typeof v === 'string')))
    const fileNames = new Map((await tableFileMeta(ctx.tx, t.id, fileIds)).map((f) => [f.id, { name: f.name, size: f.size }]))
    const rows: Row[] = result.rows.map((r) => {
      const values: Record<string, unknown> = {}
      for (const col of shown) {
        // Từng cột một: tên cột trùng nhau cũng không đè khoá của nhau.
        const v = valuesToNames([col], r.values as Record<string, unknown>, { members, fileNames })[col.name]
        const shownV = col.type === 'file' && v !== undefined ? flat(v).map((f) => (f as { name: string }).name) : v
        values[col.id] = shownV === undefined ? (isList(col) ? [] : '') : shownV
      }
      return { id: r.id, values }
    })

    // Trần 64 KB: bớt dòng ở cuối. Phong bì đo với hasMore false và count 3 chữ số (dài nhất); `first` lặp lại dòng đầu nên tính hai lần.
    let size = bytes({ count: 100, hasMore: false, first: null, rows: [] })
    const kept: Row[] = []
    for (const r of rows) {
      const own = bytes(r)
      const next = size + own + (kept.length ? 1 : own - 4) // dấu phẩy giữa dòng; dòng đầu thay chữ null của first
      if (next > MAX_OUT) break
      size = next
      kept.push(r)
    }
    if (rows.length && !kept.length) return fail('OTHER_ERROR', 'Dòng tìm được quá lớn (tối đa khoảng 32 KB), hãy chọn bớt cột trong ô Cột trả về')
    await taintRun(ctx) // dữ liệu bảng có thể do khách nhập
    return { port: kept.length ? 'found' : 'not_found', output: { count: kept.length, hasMore: result.nextCursor !== null || kept.length < rows.length, first: kept[0] ?? null, rows: kept } }
  },
}
