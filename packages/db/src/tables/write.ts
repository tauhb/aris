// NC18: ghi bảng dữ liệu (bảng, cột, dòng, lịch sử, sự kiện). Mọi hàm nhận `tx`: chạy dưới withTenant (API) hoặc db.transaction hệ thống (runtime).
// Mã tổ chức và space luôn lấy từ dòng data_table đã khoá, không lấy từ người gọi, vì dòng, dạng xem, tệp không có khoá ngoại ràng buộc space.
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { and, eq, inArray, isNull, sql } from 'drizzle-orm'
import { issueMapProblems, newIssueTemplate } from '@aris/contracts/issues'
import { columnsCheck, newColumnId, newOptionId, SELECT_COLORS, TABLE_LIMITS, type Column, type IssueTemplateMap, type ViewConfig, type ViewKind } from '@aris/contracts/tables'
import type { Chain } from '@aris/contracts/workflow-chain'
import type { Tx } from '../tenant.ts'
import { dataTable, dataTableEvent, dataTableHistory, dataTableRow, dataTableView } from '../schema/app.ts'
import { emitRowUpdated } from './events.ts'
import { cleanQuery, type RowRecord } from './query.ts'
import { activeBotIds, columnUsage, kanbanViewsOf, spaceMemberIds, tableFileIdsAmong, type ColumnUsage, type TableRecord } from './read.ts'
import { TableError, checkRequired, convertValue, normalizePatch, normalizeValue, rowBytes, type ValueCtx } from './values.ts'

/** `user:<id>` | `bot:<id>` | `csv:<userId>` | `workflow:<id>` | `system`. */
export type Actor = string
export type { ColumnUsage }

const notFound = (what = 'bảng') => new TableError('NOT_FOUND', `Không tìm thấy ${what}.`)
const sameJson = (a: unknown, b: unknown) => isDeepStrictEqual(a ?? null, b ?? null)

/** Khoá bảng. Bảng đã lưu trữ coi như không tồn tại (NOT_FOUND) trừ khi `allowArchived` (lưu trữ, khôi phục). */
export async function lockTable(tx: Tx, tableId: string, allowArchived = false): Promise<TableRecord> {
  const [t] = await tx.select().from(dataTable).where(eq(dataTable.id, tableId)).for('update')
  if (!t || (t.archivedAt && !allowArchived)) throw notFound()
  return t
}

const lockSpaceTables = (tx: Tx, spaceId: string) => tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`data_table:${spaceId}`}))`)

/** Chỉ tải tệp khi giá trị nhập có đụng tới cột tệp, và chỉ các mã có mặt trong đó. */
async function valueCtx(tx: Tx, t: TableRecord, inputs: Array<Record<string, unknown>>): Promise<ValueCtx> {
  const fileCols = t.columns.filter((c) => c.type === 'file' && !c.archived)
  const ids = new Set<string>()
  for (const raw of inputs) for (const c of fileCols) {
    const v = raw[c.id]
    if (Array.isArray(v)) for (const x of v) if (typeof x === 'string') ids.add(x)
  }
  const members = await spaceMemberIds(tx, t.spaceId)
  if (t.columns.some((c) => c.person?.bots && !c.archived)) for (const id of await activeBotIds(tx, t.spaceId)) members.add(id)
  return { members, files: ids.size ? await tableFileIdsAmong(tx, t.id, [...ids]) : new Set<string>() }
}

type HistoryItem = { rowId: string | null; op: 'create' | 'update' | 'delete' | 'schema' | 'import'; actor: Actor; before?: Record<string, unknown> | null; after?: Record<string, unknown> | null }
async function history(tx: Tx, t: TableRecord, items: HistoryItem[]) {
  if (!items.length) return
  for (const part of chunks(items)) {
    await tx.insert(dataTableHistory).values(part.map((i) => ({
      orgId: t.orgId, spaceId: t.spaceId, tableId: t.id, rowId: i.rowId, op: i.op, actor: i.actor, before: i.before ?? null, after: i.after ?? null })))
  }
}

/** Postgres nhận tối đa 65.535 tham số mỗi câu lệnh: chèn nhiều dòng thì chia lô. */
const INSERT_BATCH = 1000
function* chunks<T>(a: T[]): Generator<T[]> { for (let i = 0; i < a.length; i += INSERT_BATCH) yield a.slice(i, i + INSERT_BATCH) }

/** Một mục lịch sử gộp cho lần nhập CSV (dùng cùng `createRows(..., { historyMode: 'none' })`). */
export async function recordImport(tx: Tx, p: { tableId: string; actor: Actor; file: string; rows: number }): Promise<void> {
  const t = await lockTable(tx, p.tableId)
  await history(tx, t, [{ rowId: null, op: 'import', actor: p.actor, after: { file: p.file, rows: p.rows } }])
}

const cleanName = (raw: string, max: number, what: string) => {
  const s = raw.trim()
  if (!s) throw new TableError('INVALID', `${what} không được trống.`, { field: 'name' })
  if (s.length > max) throw new TableError('INVALID', `${what} tối đa ${max} ký tự.`, { field: 'name' })
  return s
}
const cleanDescription = (raw: string | null | undefined): string | null => {
  const s = (raw ?? '').trim()
  if (s.length > TABLE_LIMITS.description) throw new TableError('INVALID', `Mô tả tối đa ${TABLE_LIMITS.description} ký tự.`, { field: 'description' })
  return s || null
}
async function assertNameFree(tx: Tx, spaceId: string, name: string, exceptId?: string) {
  const rows = await tx.select({ id: dataTable.id }).from(dataTable)
    .where(and(eq(dataTable.spaceId, spaceId), isNull(dataTable.archivedAt), sql`lower(${dataTable.name}) = lower(${name})`))
  if (rows.some((r) => r.id !== exceptId)) throw new TableError('CONFLICT', `Đã có bảng tên "${name}".`, { field: 'name' })
}

// ---- bảng ----
export async function createTable(tx: Tx, p: {
  orgId: string; spaceId: string; name: string; description?: string | null; columns?: Column[]; template?: 'issues'; actor: Actor
}): Promise<{ id: string; viewId: string }> {
  const name = cleanName(p.name, TABLE_LIMITS.tableName, 'Tên bảng')
  const description = cleanDescription(p.description)
  if (p.template && p.columns) throw new TableError('INVALID', 'Tạo từ mẫu thì không gửi kèm cột.')
  const tpl = p.template === 'issues' ? newIssueTemplate() : null
  const columns = tpl?.columns ?? p.columns ?? [{ id: newColumnId(), name: 'Tên', type: 'text' as const }]
  const bad = columnsCheck(columns)
  if (bad) throw new TableError('INVALID', bad)
  columns.forEach(checkOptionLimit)
  await lockSpaceTables(tx, p.spaceId)
  const [{ n } = { n: 0 }] = await tx.select({ n: sql<number>`count(*)::int` }).from(dataTable).where(eq(dataTable.spaceId, p.spaceId))
  if (n >= TABLE_LIMITS.tablesPerSpace) throw new TableError('LIMIT', `Mỗi space tối đa ${TABLE_LIMITS.tablesPerSpace} bảng (tính cả bảng đã lưu trữ).`)
  await assertNameFree(tx, p.spaceId, name)
  const [t] = await tx.insert(dataTable).values({
    orgId: p.orgId, spaceId: p.spaceId, name, description, columns, template: tpl ? 'issues' : null, templateMap: tpl?.map ?? null,
    createdBy: p.actor.startsWith('user:') || p.actor.startsWith('csv:') ? p.actor.slice(p.actor.indexOf(':') + 1) : null,
    createdByBot: p.actor.startsWith('bot:') ? p.actor.slice(4) : null,
  }).returning({ id: dataTable.id })
  const views: Array<{ name: string; kind: ViewKind; config: ViewConfig }> = tpl?.views
    ?? [{ name: 'Tất cả', kind: 'grid', config: { query: { filters: [], sort: [] }, hidden: [], order: columns.filter((c) => !c.archived).map((c) => c.id) } }]
  const [v] = await tx.insert(dataTableView).values(views.map((x, position) => ({ orgId: p.orgId, spaceId: p.spaceId, tableId: t!.id, position, ...x }))).returning({ id: dataTableView.id })
  return { id: t!.id, viewId: v!.id }
}

export async function updateTableMeta(tx: Tx, p: { tableId: string; name?: string; description?: string | null; actor: Actor }): Promise<void> {
  const t = await lockTable(tx, p.tableId)
  const set: Partial<typeof dataTable.$inferInsert> = { updatedAt: new Date() }
  if (p.name !== undefined) {
    const name = cleanName(p.name, TABLE_LIMITS.tableName, 'Tên bảng')
    await lockSpaceTables(tx, t.spaceId)
    await assertNameFree(tx, t.spaceId, name, t.id)
    set.name = name
  }
  if (p.description !== undefined) set.description = cleanDescription(p.description)
  await tx.update(dataTable).set(set).where(eq(dataTable.id, t.id))
}

/**
 * GĐ 4: việc nền của các dòng (null là cả bảng) phải dừng. Ghi dấu cùng giao dịch với lần ghi bảng; runtime xử lý sau.
 * Hàm SECURITY DEFINER vì aris_app không ghi được issue_work.
 */
async function stopIssueWork(tx: Tx, tableId: string, rowIds: string[] | null, reason: 'issue_cancelled' | 'issue_deleted' | 'table_archived') {
  const ids = rowIds ? sql`ARRAY[${sql.join(rowIds.map((id) => sql`${id}`), sql`, `)}]::text[]` : sql`NULL::text[]`
  await tx.execute(sql`select aris_issue_work_stop(${tableId}, ${ids}, ${reason})`)
}

export async function archiveTable(tx: Tx, p: { tableId: string; actor: Actor }): Promise<void> {
  const t = await lockTable(tx, p.tableId, true)
  if (t.archivedAt) return
  await stopIssueWork(tx, t.id, null, 'table_archived')
  await tx.update(dataTable).set({ archivedAt: new Date(), updatedAt: new Date() }).where(eq(dataTable.id, t.id))
}

export async function restoreTable(tx: Tx, p: { tableId: string; actor: Actor }): Promise<void> {
  const t = await lockTable(tx, p.tableId, true)
  if (!t.archivedAt) return
  await lockSpaceTables(tx, t.spaceId)
  await assertNameFree(tx, t.spaceId, t.name, t.id)
  await tx.update(dataTable).set({ archivedAt: null, updatedAt: new Date() }).where(eq(dataTable.id, t.id))
}

/** Chỉ xoá bảng đã lưu trữ. Người không đủ quyền bị RLS chặn nên nhận NOT_FOUND. Lịch sử và sự kiện xoá riêng bằng kết nối hệ thống. */
export async function deleteTable(tx: Tx, p: { tableId: string }): Promise<void> {
  const [t] = await tx.select({ archivedAt: dataTable.archivedAt }).from(dataTable).where(eq(dataTable.id, p.tableId))
  if (!t) throw notFound()
  if (!t.archivedAt) throw new TableError('INVALID', 'Cần lưu trữ bảng trước khi xoá hẳn.')
  await stopIssueWork(tx, p.tableId, null, 'table_archived')
  const gone = await tx.delete(dataTable).where(eq(dataTable.id, p.tableId)).returning({ id: dataTable.id })
  if (!gone.length) throw notFound()
}

// ---- cột ----
function checkOptionLimit(c: Column) {
  if (c.type === 'select' && (c.select?.options.length ?? 0) > TABLE_LIMITS.options)
    throw new TableError('LIMIT', `Cột "${c.name}" tối đa ${TABLE_LIMITS.options} lựa chọn.`, { field: c.id })
}
const idsOf = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : typeof v === 'string' ? [v] : [])
const asText = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : Array.isArray(v) ? v.join(', ') : '')
const optionIds = (c: Column) => (c.select?.options ?? []).map((o) => o.id)

function needsTransform(o: Column, c: Column): boolean {
  if (o.type !== c.type) return true
  switch (c.type) {
    case 'select': return (o.select?.multi ?? false) !== (c.select?.multi ?? false) || optionIds(o).some((id) => !optionIds(c).includes(id))
    case 'person': return (o.person?.multi ?? false) !== (c.person?.multi ?? false) || (!!o.person?.bots && !c.person?.bots)
    case 'date': return (o.date?.withTime ?? false) !== (c.date?.withTime ?? false)
    case 'number': return (o.number?.decimals ?? 0) !== (c.number?.decimals ?? 0)
    default: return false
  }
}

/** Chữ → chọn: giá trị chưa có nhãn thì thêm lựa chọn mới (màu xoay vòng). */
function withNewOptions(o: Column, c: Column, rows: Array<{ values: Record<string, unknown> }>): Column {
  const multi = c.select?.multi ?? false
  const options = [...(c.select?.options ?? [])]
  const key = (s: string) => s.toLocaleLowerCase('vi')
  for (const r of rows) {
    const v = r.values[o.id]
    if (typeof v !== 'string') continue
    for (const label of multi ? v.split(',').map((x) => x.trim()) : [v.trim()]) {
      if (!label || label.length > 60 || options.some((x) => key(x.label) === key(label))) continue
      if (options.length >= TABLE_LIMITS.options) throw new TableError('LIMIT', `Cột "${c.name}" tối đa ${TABLE_LIMITS.options} lựa chọn.`, { field: c.id })
      options.push({ id: newOptionId(), label, color: SELECT_COLORS[options.length % SELECT_COLORS.length]! })
    }
  }
  return { ...c, select: { multi, options } }
}

function convertCell(o: Column, c: Column, v: unknown): ReturnType<typeof convertValue> {
  if (o.type === 'select' && c.type === 'select') {
    const keep = idsOf(v).filter((id) => optionIds(c).includes(id))
    if (!keep.length) return { ok: true, value: undefined }
    const from: Column = { ...o, select: { multi: o.select?.multi ?? false, options: c.select?.options ?? [] } }
    return convertValue(from, c, o.select?.multi ? keep : keep[0])
  }
  return convertValue(o, c, v)
}

/** `templateMap`: bỏ trống thì giữ vai cũ, null thì bỏ mẫu Issues. */
export async function saveColumns(tx: Tx, p: { tableId: string; expectedRev: number; columns: Column[]; templateMap?: IssueTemplateMap | null; actor: Actor; usage?: ColumnUsage }): Promise<{ schemaRev: number; columns: Column[] }> {
  const t = await lockTable(tx, p.tableId)
  if (p.expectedRev !== t.schemaRev) throw new TableError('CONFLICT', 'Cấu trúc bảng vừa được người khác sửa. Hãy tải lại rồi sửa tiếp.', { schemaRev: t.schemaRev })
  const bad = columnsCheck(p.columns)
  if (bad) throw new TableError('INVALID', bad)
  p.columns.forEach(checkOptionLimit)

  const at = new Date()
  const oldCols = t.columns
  const oldById = new Map(oldCols.map((c) => [c.id, c]))
  const next: Column[] = p.columns.map((c) => {
    if (c.archived) return { ...c, archivedAt: oldById.get(c.id)?.archivedAt ?? at.toISOString() }
    const { archivedAt: _drop, ...rest } = c
    return rest
  })
  // cột mất khỏi danh sách coi như đã xoá (giữ lại để dọn sau 30 ngày)
  for (const o of oldCols) {
    if (!next.some((c) => c.id === o.id)) next.push(o.archived ? o : { ...o, archived: true, archivedAt: at.toISOString() })
  }
  const bad2 = columnsCheck(next)
  if (bad2) throw new TableError('INVALID', bad2)
  const nextById = new Map(next.map((c) => [c.id, c]))

  // cột vừa bị xoá hoặc đổi kiểu (kể cả một↔nhiều) mà còn nơi dùng
  const multiOf = (c: Column) => (c.type === 'select' ? c.select?.multi : c.type === 'person' ? c.person?.multi : false) ?? false
  const retypedCols = oldCols.filter((o) => {
    const c = nextById.get(o.id)
    return !o.archived && c && !c.archived && (o.type !== c.type || multiOf(o) !== multiOf(c))
  })
  const goneCols = oldCols.filter((o) => !o.archived && nextById.get(o.id)?.archived)
  if (goneCols.length || retypedCols.length) {
    const u = p.usage ?? await columnUsage(tx, t.id)
    const kanban = await kanbanViewsOf(tx, t.id)
    const check = (cols: Column[], verb: 'xoá' | 'đổi kiểu') => {
      const uses: string[] = []
      for (const g of cols) {
        for (const v of kanban) if (v.columnId === g.id) uses.push(`Dạng xem kanban "${v.name}" đang nhóm theo cột "${g.name}".`)
        for (const a of u.appPages) if (a.columnIds.includes(g.id)) uses.push(`Trang App "${a.title}" đang đọc cột "${g.name}".`)
        for (const r of u.routines) if (r.columnIds.includes(g.id)) uses.push(`Routine "${r.name}" đang lọc theo cột "${g.name}".`)
      }
      if (uses.length) throw new TableError('IN_USE', `Không ${verb} được cột vì đang được dùng. ${uses.join(' ')}`, { uses })
    }
    check(goneCols, 'xoá')
    check(retypedCols, 'đổi kiểu')
  }

  // bảng Issues phải còn đủ vai (kiểm sau IN_USE, trước khi viết lại dòng)
  if (p.templateMap && !t.templateMap) throw new TableError('INVALID', 'Bảng này không tạo từ mẫu Issues.')
  const templateMap = p.templateMap === undefined ? t.templateMap : p.templateMap
  if (templateMap) {
    const roles = issueMapProblems(next, templateMap)
    if (roles.length) throw new TableError('TEMPLATE_ROLE', 'Cột hoặc lựa chọn đang giữ vai trong mẫu Issues. Chọn cái thay hoặc bỏ mẫu.', { roles })
  }

  // cột đổi kiểu hoặc bị bớt lựa chọn: viết lại dòng
  const pairs = next.flatMap((c) => {
    const o = oldById.get(c.id)
    return o && !c.archived && needsTransform(o, c) ? [{ o, c }] : []
  })
  const changedRows: Array<{ id: string; values: Record<string, unknown> }> = []
  if (pairs.length) {
    const rows = await tx.select({ id: dataTableRow.id, values: dataTableRow.values }).from(dataTableRow).where(eq(dataTableRow.tableId, t.id))
    for (const pr of pairs) {
      if (pr.o.type === 'text' && pr.c.type === 'select') {
        pr.c = withNewOptions(pr.o, pr.c, rows)
        next[next.findIndex((x) => x.id === pr.c.id)] = pr.c
      }
    }
    const labelCol = oldCols.find((c) => !c.archived)
    const fails = new Map<string, { count: number; examples: Array<{ rowId: string; label: string; value: unknown }> }>()
    for (const r of rows) {
      const values = { ...r.values }
      let changed = false
      for (const { o, c } of pairs) {
        if (!(o.id in values)) continue
        const res = convertCell(o, c, values[o.id])
        if (!res.ok) {
          const f = fails.get(c.id) ?? { count: 0, examples: [] }
          f.count++
          if (f.examples.length < 3) f.examples.push({ rowId: r.id, label: labelCol ? asText(r.values[labelCol.id]) : '', value: r.values[o.id] })
          fails.set(c.id, f)
          continue
        }
        if (res.value === undefined) delete values[c.id]; else values[c.id] = res.value
        if (!sameJson(values[c.id], r.values[o.id])) changed = true
      }
      if (changed) {
        if (rowBytes(values) > TABLE_LIMITS.rowBytes) throw rowTooBig()
        changedRows.push({ id: r.id, values })
      }
    }
    const first = pairs.find((x) => fails.has(x.c.id))
    if (first) {
      const f = fails.get(first.c.id)!
      throw new TableError('CONVERT', `Không đổi được kiểu cột "${first.o.name}": ${f.count} dòng có giá trị không chuyển được.`, { column: first.o.name, count: f.count, examples: f.examples })
    }
  }

  if (sameJson(next, oldCols) && !changedRows.length && sameJson(templateMap, t.templateMap)) return { schemaRev: t.schemaRev, columns: oldCols }

  for (let i = 0; i < changedRows.length; i += 500) {
    const batch = changedRows.slice(i, i + 500)
    await tx.execute(sql`update data_table_row r set "values" = v."values", revision = r.revision + 1, updated_at = ${at.toISOString()}::timestamptz, updated_by = ${p.actor}
      from jsonb_to_recordset(${JSON.stringify(batch)}::jsonb) as v(id text, "values" jsonb) where r.id = v.id and r.table_id = ${t.id}`)
  }
  // điều kiện lọc, sắp xếp đã lưu trong dạng xem mà không còn hợp lệ với cột vừa đổi thì bỏ, cùng giao dịch
  if (retypedCols.length) {
    const retypedIds = new Set(retypedCols.map((c) => c.id))
    const views = await tx.select().from(dataTableView).where(eq(dataTableView.tableId, t.id))
    for (const v of views) {
      const cfg = v.config as ViewConfig
      // giá trị lọc cũ không còn nghĩa với kiểu mới nên bỏ hẳn điều kiện lọc của cột đổi kiểu
      const query = cleanQuery(next, { ...cfg.query, filters: cfg.query.filters.filter((f) => !retypedIds.has(f.column)) })
      if (sameJson(query, cfg.query)) continue
      await tx.update(dataTableView).set({ config: { ...cfg, query }, updatedAt: at }).where(eq(dataTableView.id, v.id))
    }
  }
  const added: string[] = [], removed: string[] = [], renamed: string[][] = [], retyped: string[][] = [], optionsChanged: string[] = []
  for (const c of next) {
    const o = oldById.get(c.id)
    if (c.archived) { if (o && !o.archived) removed.push(o.name); continue }
    if (!o || o.archived) { added.push(c.name); continue }
    if (o.name !== c.name) renamed.push([o.name, c.name])
    if (o.type !== c.type) retyped.push([c.name, o.type, c.type])
    else if (c.type === 'select' && !sameJson(o.select?.options, c.select?.options)) optionsChanged.push(c.name)
  }
  const schemaRev = t.schemaRev + 1
  await tx.update(dataTable).set({ columns: next, schemaRev, updatedAt: at, templateMap, template: templateMap ? 'issues' : null }).where(eq(dataTable.id, t.id))
  await history(tx, t, [{ rowId: null, op: 'schema', actor: p.actor, after: { added, removed, renamed, retyped, ...(optionsChanged.length ? { optionsChanged } : {}) } }])
  return { schemaRev, columns: next }
}

// ---- dòng ----
/** Khoảng cách nhỏ hơn mức này thì đánh lại position cả bảng. */
const MIN_GAP = 1e-9

async function renumber(tx: Tx, tableId: string) {
  await tx.execute(sql`update data_table_row r set position = s.rn from
    (select id, row_number() over (order by position, id)::double precision as rn from data_table_row where table_id = ${tableId}) s where r.id = s.id`)
}

/** `n` vị trí liên tiếp sau dòng `after` và/hoặc trước dòng `before`; không có mốc nào thì thêm cuối. `exclude` là dòng đang di chuyển. */
async function slots(tx: Tx, tableId: string, anchor: { after?: string | null; before?: string | null }, n: number, exclude?: string): Promise<number[]> {
  const R = dataTableRow
  const notSelf = exclude ? sql`${R.id} <> ${exclude}` : sql`true`
  const posOf = async (rowId: string) => {
    if (rowId === exclude) throw new TableError('INVALID', 'Không thể đặt dòng cạnh chính nó.')
    const [r] = await tx.select({ p: R.position }).from(R).where(and(eq(R.tableId, tableId), eq(R.id, rowId)))
    if (!r) throw notFound('dòng')
    return r.p
  }
  const extreme = async (fn: 'min' | 'max', cond: ReturnType<typeof sql>) => {
    const [r] = await tx.select({ p: fn === 'min' ? sql<number | null>`min(${R.position})` : sql<number | null>`max(${R.position})` }).from(R).where(and(eq(R.tableId, tableId), cond, notSelf))
    return r?.p ?? null
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    const after = anchor.after ? await posOf(anchor.after) : null
    const before = anchor.before ? await posOf(anchor.before) : null
    if (after !== null && before !== null && before <= after) throw new TableError('INVALID', 'Vị trí không hợp lệ: dòng "trước" phải đứng sau dòng "sau".')
    let lo: number, hi: number | null
    if (after !== null) {
      lo = after
      hi = before ?? await extreme('min', sql`${R.position} > ${after}`)
    } else if (before !== null) {
      hi = before
      lo = await extreme('max', sql`${R.position} < ${before}`) ?? before - (n + 1)
    } else {
      lo = await extreme('max', sql`true`) ?? 0
      hi = null
    }
    const step = hi === null ? 1 : (hi - lo) / (n + 1)
    if (step < MIN_GAP && attempt === 0) { await renumber(tx, tableId); continue }
    return Array.from({ length: n }, (_, i) => lo + step * (i + 1))
  }
  throw new TableError('INVALID', 'Không sắp xếp được vị trí dòng.')
}

const rowTooBig = () => new TableError('LIMIT', `Mỗi dòng tối đa ${TABLE_LIMITS.rowBytes / 1024} KB.`)

export async function createRows(tx: Tx, p: {
  tableId: string; rows: Array<Record<string, unknown>>; after?: string | null; actor: Actor; originRoutineId?: string | null; emitEvents?: boolean
  /** NC25: chuỗi gọi của lần chạy workflow (hoặc lượt bot do workflow khởi) ghi các dòng này; gắn vào sự kiện. Người sửa tay: bỏ trống. */
  chain?: Chain | null
  /** `'none'`: không ghi lịch sử từng dòng (nhập CSV tự ghi một mục gộp). */
  historyMode?: 'each' | 'none'
}): Promise<string[]> {
  const t = await lockTable(tx, p.tableId)
  if (!p.rows.length) return []
  if (t.rowCount + p.rows.length > TABLE_LIMITS.rows)
    throw new TableError('LIMIT', `Mỗi bảng tối đa ${TABLE_LIMITS.rows.toLocaleString('vi-VN')} dòng. Bảng "${t.name}" đang có ${t.rowCount.toLocaleString('vi-VN')} dòng.`)
  const ctx = await valueCtx(tx, t, p.rows)
  const clean = p.rows.map((raw) => {
    const values: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(normalizePatch(t.columns, raw, ctx))) if (v !== null) values[k] = v
    checkRequired(t.columns, values)
    if (rowBytes(values) > TABLE_LIMITS.rowBytes) throw rowTooBig()
    return values
  })
  const pos = await slots(tx, t.id, { after: p.after }, clean.length)
  const ids = clean.map(() => randomUUID())
  const at = new Date()
  const records = clean.map((values, i) => ({
    id: ids[i]!, orgId: t.orgId, spaceId: t.spaceId, tableId: t.id, values, position: pos[i]!,
    createdBy: p.actor, updatedBy: p.actor, originRoutineId: p.originRoutineId ?? null, createdAt: at, updatedAt: at }))
  for (const part of chunks(records)) await tx.insert(dataTableRow).values(part)
  if (p.historyMode !== 'none') await history(tx, t, clean.map((values, i) => ({ rowId: ids[i]!, op: 'create' as const, actor: p.actor, after: values })))
  if (p.emitEvents !== false) {
    for (const part of chunks(ids)) {
      await tx.insert(dataTableEvent).values(part.map((rowId) => ({
        orgId: t.orgId, spaceId: t.spaceId, tableId: t.id, rowId, kind: 'row_created' as const, originRoutineId: p.originRoutineId ?? null, chain: p.chain ?? null })))
    }
  }
  await tx.update(dataTable).set({ rowCount: t.rowCount + ids.length, updatedAt: at }).where(eq(dataTable.id, t.id))
  return ids
}

/** Áp `patch` đã chuẩn hoá (null = xoá ô) vào dòng; trả các khoá đổi cùng giá trị trước và sau. */
function diffPatch(row: RowRecord, patch: Record<string, unknown | null>) {
  const values = { ...row.values }
  const before: Record<string, unknown> = {}, after: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(patch)) {
    if (sameJson(values[k], v)) continue
    before[k] = values[k] ?? null; after[k] = v
    if (v === null) delete values[k]; else values[k] = v
  }
  return { values, before, after, changed: Object.keys(after).length > 0 }
}

/**
 * Nguồn của lần sửa, gắn vào sự kiện `row_updated` (chỉ ghi khi bảng có kích hoạt nghe dòng sửa).
 * `master`: khoá chủ để niêm giá trị cũ. `chain`: chuỗi gọi của lần chạy workflow hoặc lượt bot do workflow khởi;
 * người sửa tay bỏ trống. `originRoutineId`: routine (kể cả routine ẩn của workflow) đã ghi, để nó không tự kích hoạt lại.
 */
export type RowEditSource = { master: Buffer; chain: Chain | null; originRoutineId: string | null }

async function patchRow(tx: Tx, t: TableRecord, row: RowRecord, rawValues: Record<string, unknown | null>, actor: Actor, src: RowEditSource, position?: number): Promise<RowRecord> {
  const patch = normalizePatch(t.columns, rawValues, await valueCtx(tx, t, [rawValues]))
  const d = diffPatch(row, patch)
  if (d.changed) {
    checkRequired(t.columns.filter((c) => c.id in d.after), d.values)
    if (rowBytes(d.values) > TABLE_LIMITS.rowBytes) throw rowTooBig()
  }
  if (!d.changed && position === undefined) return row
  const at = new Date()
  const [out] = await tx.update(dataTableRow)
    .set({ values: d.values, revision: row.revision + 1, updatedBy: actor, updatedAt: at, ...(position === undefined ? {} : { position }) })
    .where(eq(dataTableRow.id, row.id)).returning()
  if (d.changed) {
    await history(tx, t, [{ rowId: row.id, op: 'update', actor, before: d.before, after: d.after }])
    await emitRowUpdated(tx, t, row.id, d.before, d.after, d.values, src)
    const map = t.templateMap
    if (map && d.after[map.columns.status] === map.statuses.cancelled) await stopIssueWork(tx, t.id, [row.id], 'issue_cancelled')
  }
  await tx.update(dataTable).set({ updatedAt: at }).where(eq(dataTable.id, t.id))
  return out!
}

async function loadRow(tx: Tx, t: TableRecord, rowId: string, expected: number | undefined): Promise<RowRecord> {
  const [row] = await tx.select().from(dataTableRow).where(and(eq(dataTableRow.tableId, t.id), eq(dataTableRow.id, rowId))).for('update')
  if (!row) throw notFound('dòng')
  if (expected !== undefined && expected !== row.revision)
    throw new TableError('CONFLICT', 'Dòng vừa được người khác sửa. Hãy xem bản mới nhất rồi sửa tiếp.', { row })
  return row
}

export async function updateRow(tx: Tx, p: { tableId: string; rowId: string; expectedRevision?: number; values: Record<string, unknown | null>; actor: Actor } & RowEditSource): Promise<RowRecord> {
  const t = await lockTable(tx, p.tableId)
  const row = await loadRow(tx, t, p.rowId, p.expectedRevision)
  return patchRow(tx, t, row, p.values, p.actor, p)
}

/** Đổi vị trí (kanban, kéo thả) và tuỳ chọn đổi giá trị ô (cột nhóm) trong một lần. Không có `before`/`after` thì giữ vị trí. */
export async function moveRow(tx: Tx, p: {
  tableId: string; rowId: string; expectedRevision: number; before?: string | null; after?: string | null; set?: Record<string, unknown | null>; actor: Actor
} & RowEditSource): Promise<RowRecord> {
  const t = await lockTable(tx, p.tableId)
  const row = await loadRow(tx, t, p.rowId, p.expectedRevision)
  const position = p.before || p.after ? (await slots(tx, t.id, { after: p.after, before: p.before }, 1, row.id))[0] : undefined
  return patchRow(tx, t, row, p.set ?? {}, p.actor, p, position)
}

export async function deleteRows(tx: Tx, p: { tableId: string; rowIds: string[]; actor: Actor }): Promise<number> {
  const ids = [...new Set(p.rowIds)]
  if (ids.length > TABLE_LIMITS.deleteRows) throw new TableError('LIMIT', `Mỗi lần xoá tối đa ${TABLE_LIMITS.deleteRows} dòng.`)
  const t = await lockTable(tx, p.tableId)
  if (!ids.length) return 0
  const gone = await tx.delete(dataTableRow).where(and(eq(dataTableRow.tableId, t.id), inArray(dataTableRow.id, ids))).returning()
  if (!gone.length) return 0
  await stopIssueWork(tx, t.id, gone.map((r) => r.id), 'issue_deleted')
  await history(tx, t, gone.map((r) => ({ rowId: r.id, op: 'delete' as const, actor: p.actor, before: r.values })))
  await tx.update(dataTable).set({ rowCount: Math.max(0, t.rowCount - gone.length), updatedAt: new Date() }).where(eq(dataTable.id, t.id))
  return gone.length
}

/** Tạo dòng mới từ `before` của mục `delete`; bỏ giá trị của cột đã xoá hoặc không còn hợp lệ. Không phát sự kiện row_created. */
export async function restoreRow(tx: Tx, p: { tableId: string; historyId: number; actor: Actor }): Promise<string> {
  const t = await lockTable(tx, p.tableId)
  const [h] = await tx.select().from(dataTableHistory).where(and(eq(dataTableHistory.id, p.historyId), eq(dataTableHistory.tableId, t.id)))
  if (!h) throw notFound('mục lịch sử')
  if (h.op !== 'delete' || !h.before) throw new TableError('INVALID', 'Chỉ khôi phục được dòng đã xoá.')
  const ctx = await valueCtx(tx, t, [h.before])
  const values: Record<string, unknown> = {}
  for (const col of t.columns) {
    if (col.archived || !(col.id in h.before)) continue
    try {
      const v = normalizeValue(col, h.before[col.id], ctx)
      if (v !== undefined) values[col.id] = v
    } catch (e) { if (!(e instanceof TableError)) throw e }
  }
  const [id] = await createRows(tx, { tableId: t.id, rows: [values], actor: p.actor, emitEvents: false })
  return id!
}
