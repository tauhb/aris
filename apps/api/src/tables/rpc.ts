// oRPC của Bảng dữ liệu (NC18). Mọi thủ tục chạy dưới withTenant: RLS giới hạn trong space của người gọi, bảng không thấy được trả NOT_FOUND.
import { ORPCError } from '@orpc/server'
import { and, asc, eq, inArray } from 'drizzle-orm'
import type { Column, ActorView, HistoryItem, IssueTemplateMap, Member, Row, RowPage, TableDetail, TableQuery, TableSummary, ViewConfig, ViewKind } from '@aris/contracts/tables'
import { newColumnId, newOptionId, SELECT_COLORS, TABLE_LIMITS } from '@aris/contracts/tables'
import {
  csvCell, decimalsOf, decodeCsv, distinctLabels, inferColumns, isCsvError, labelsOf, newOption, OPTION_LABEL_MAX, parseCsv, recordImport, rowBytes, toCsv,
  archiveTable, cleanQuery, createRows, createTable, createView, DEFAULT_TIMEZONE, deleteRows, deleteTable, deleteView, getRow, getTable, listHistory, listTables,
  moveRow, queryRows, recordAudit, reorderViews, restoreRow, restoreTable, saveColumns, schema, spaceMemberIds, spacePeople, TableError, tableFileMeta, todayIn,
  updateRow, updateTableMeta, updateView, withTenant, type AuditAction, type RowRecord, type TableRecord, type Tx,
} from '@aris/db'
import { kickStopped } from '../issue-work.ts'
import type { AppDeps } from '../app.ts'
import { rpcFail } from '../bot-version-common.ts'

type Tenant = Parameters<typeof withTenant>[1]
type Ctx = { deps: AppDeps; tenant: Tenant; user: { id: string }; orgId: string }
type Names = { users: Map<string, string>; bots: Map<string, string>; workflows: Map<string, string> }

const GONE = 'Không tìm thấy bảng.'
const gone = (what = GONE) => new ORPCError('NOT_FOUND', { message: what })
const actorOf = (c: Ctx) => `user:${c.user.id}`
/** Nhật ký quản trị: aris_app không ghi được audit_event nên ghi bằng db hệ thống, sau khi thao tác đã thành công. */
const audit = (c: Ctx, action: AuditAction, targetId: string, detail?: Record<string, unknown>) =>
  c.deps.systemDb.transaction((tx) => recordAudit(tx, { orgId: c.orgId, actorUserId: c.user.id, action, targetKind: 'data_table', targetId, detail }))
const tx_ = <T>(c: Ctx, fn: (tx: Tx) => Promise<T>) => withTenant(c.deps.appDb, c.tenant, fn)

/** Bot thấy tool issue hay không tuỳ space có bảng Issues: tạo, lưu trữ, khôi phục, bỏ mẫu thì báo runtime nạp lại bộ tool. */
const noteIssueTables = (c: Ctx) => c.deps.runtime.modulesChanged(c.orgId).catch((e: Error) => console.error('[bang] không báo được runtime:', e.message))

/** Tên người (thành viên hiện tại của space) và bot để dịch `createdBy`/`updatedBy`. Đọc bằng db hệ thống sau khi quyền đã được kiểm. */
async function namesOf(c: Ctx, spaceId: string, actors: Iterable<string>): Promise<Names> {
  const sys = c.deps.systemDb
  const botIds = [...new Set([...actors].filter((a) => a.startsWith('bot:')).map((a) => a.slice(4)))]
  const members = await sys.select({ id: schema.user.id, name: schema.user.name }).from(schema.spaceMember)
    .innerJoin(schema.user, eq(schema.user.id, schema.spaceMember.userId)).where(eq(schema.spaceMember.spaceId, spaceId))
  const bots = botIds.length ? await sys.select({ id: schema.bot.id, name: schema.bot.name }).from(schema.bot).where(inArray(schema.bot.id, botIds)) : []
  const workflowIds = [...new Set([...actors].filter((a) => a.startsWith('workflow:')).map((a) => a.slice(9)))]
  const workflows = workflowIds.length ? await sys.select({ id: schema.workflow.id, name: schema.workflow.name }).from(schema.workflow)
    .where(and(inArray(schema.workflow.id, workflowIds), eq(schema.workflow.spaceId, spaceId))) : []
  return { users: new Map(members.map((m) => [m.id, m.name])), bots: new Map(bots.map((b) => [b.id, b.name])), workflows: new Map(workflows.map((w) => [w.id, w.name])) }
}

const LEFT = 'Người đã rời'
/** `user:<id>` | `bot:<id>` | `csv:<userId>` | `workflow:<id>` | `system` → ActorView. */
export function actorView(actor: string, n: Names): ActorView {
  if (actor === 'system') return { kind: 'system', id: null, name: 'Hệ thống' }
  const i = actor.indexOf(':')
  const kind = actor.slice(0, i), id = actor.slice(i + 1)
  if (kind === 'bot') return { kind: 'bot', id, name: n.bots.get(id) ?? 'Bot đã xoá' }
  if (kind === 'workflow') return { kind: 'workflow', id, name: n.workflows.get(id) ?? 'đã xoá' }
  if (kind === 'csv') return { kind: 'csv', id, name: `Nhập CSV · ${n.users.get(id) ?? LEFT}` }
  return { kind: 'user', id, name: n.users.get(id) ?? LEFT }
}

/** Dòng bảng → Row của hợp đồng, dịch người tạo, người sửa. */
export function rowView(r: RowRecord, n: Names): Row {
  return {
    id: r.id, values: r.values, position: r.position, revision: r.revision,
    createdBy: actorView(r.createdBy, n), updatedBy: actorView(r.updatedBy, n), createdAt: r.createdAt, updatedAt: r.updatedAt,
  }
}

const rowOut = async (c: Ctx, r: RowRecord): Promise<Row> => rowView(r, await namesOf(c, r.spaceId, [r.createdBy, r.updatedBy]))

async function fail(c: Ctx, e: unknown): Promise<never> {
  if (e instanceof TableError && e.code === 'CONFLICT' && e.data?.row) {
    const row = await rowOut(c, e.data.row as RowRecord)
    return rpcFail(new TableError('CONFLICT', e.message, { ...e.data, row }))
  }
  return rpcFail(e)
}
const guard = <T>(c: Ctx, p: Promise<T>): Promise<T> => p.catch((e) => fail(c, e))

/** Bảng thấy được (RLS) hoặc NOT_FOUND. */
async function visible(tx: Tx, id: string): Promise<TableRecord> {
  const t = await getTable(tx, id)
  if (!t) throw gone()
  return t
}

async function adminOf(tx: Tx, c: Ctx, spaceIds: string[]): Promise<Set<string>> {
  if (!spaceIds.length) return new Set()
  const mine = await tx.select({ spaceId: schema.spaceMember.spaceId, role: schema.spaceMember.role }).from(schema.spaceMember)
    .where(eq(schema.spaceMember.userId, c.user.id))
  return new Set(mine.filter((m) => (m.role === 'owner' || m.role === 'admin') && spaceIds.includes(m.spaceId)).map((m) => m.spaceId))
}

function summary(t: TableRecord, admins: Set<string>, c: Ctx, n: Names): TableSummary {
  const by = t.createdByBot ? `bot:${t.createdByBot}` : t.createdBy ? `user:${t.createdBy}` : 'system'
  return {
    id: t.id, spaceId: t.spaceId, name: t.name, description: t.description, rowCount: t.rowCount, columnCount: t.columns.filter((x) => !x.archived).length,
    updatedAt: t.updatedAt, createdBy: actorView(by, n), archivedAt: t.archivedAt, canDelete: t.createdBy === c.user.id || admins.has(t.spaceId),
  }
}
const creatorOf = (t: TableRecord) => (t.createdByBot ? `bot:${t.createdByBot}` : t.createdBy ? `user:${t.createdBy}` : 'system')

export async function listT(c: Ctx, input: { spaceId: string; archived?: boolean }): Promise<TableSummary[]> {
  return guard(c, (async () => {
    const { rows, admins } = await tx_(c, async (tx) => {
      const rows = await listTables(tx, input.spaceId, { archived: input.archived ?? false })
      return { rows, admins: await adminOf(tx, c, [input.spaceId]) }
    })
    if (!rows.length) return []
    const n = await namesOf(c, input.spaceId, rows.map(creatorOf))
    return rows.map((t) => summary(t, admins, c, n))
  })())
}

export async function getT(c: Ctx, input: { tableId: string }): Promise<TableDetail> {
  return guard(c, (async () => {
    const { t, views, admins } = await tx_(c, async (tx) => {
      const t = await visible(tx, input.tableId)
      const views = await tx.select().from(schema.dataTableView).where(eq(schema.dataTableView.tableId, t.id)).orderBy(asc(schema.dataTableView.position), asc(schema.dataTableView.id))
      return { t, views, admins: await adminOf(tx, c, [t.spaceId]) }
    })
    const n = await namesOf(c, t.spaceId, [creatorOf(t)])
    return {
      ...summary(t, admins, c, n), columns: t.columns, schemaRev: t.schemaRev,
      views: views.map((v) => ({ id: v.id, name: v.name, kind: v.kind, config: v.config, position: v.position })),
      ...(t.templateMap ? { issues: t.templateMap } : {}),
    }
  })())
}

export async function createT(c: Ctx, input: { spaceId: string; name: string; description?: string | null; columns?: Column[]; template?: 'issues' }): Promise<{ id: string; viewId: string }> {
  return guard(c, (async () => {
    const r = await tx_(c, async (tx) => {
      if (!(await spaceMemberIds(tx, input.spaceId)).has(c.user.id)) throw gone('Không tìm thấy space.')
      return createTable(tx, { orgId: c.orgId, spaceId: input.spaceId, name: input.name, description: input.description, columns: input.columns, template: input.template, actor: actorOf(c) })
    })
    await audit(c, 'tables.create', r.id, { spaceId: input.spaceId, name: input.name.trim() })
    if (input.template) await noteIssueTables(c)
    return r
  })())
}

export async function updateT(c: Ctx, input: { tableId: string; name?: string; description?: string | null }): Promise<{ ok: true }> {
  await guard(c, tx_(c, (tx) => updateTableMeta(tx, { ...input, actor: actorOf(c) })))
  return { ok: true }
}

/** Lưu trữ, khôi phục: đọc `template` cùng giao dịch để chỉ báo runtime khi là bảng Issues. */
async function setArchived(c: Ctx, tableId: string, op: typeof archiveTable): Promise<boolean> {
  return guard(c, tx_(c, async (tx) => {
    await op(tx, { tableId, actor: actorOf(c) })
    return !!(await getTable(tx, tableId))?.template
  }))
}

export async function archiveT(c: Ctx, input: { tableId: string }): Promise<{ ok: true }> {
  const issues = await setArchived(c, input.tableId, archiveTable)
  await audit(c, 'tables.archive', input.tableId)
  if (issues) await noteIssueTables(c)
  await kickStopped(c, input.tableId)
  return { ok: true }
}

export async function restoreT(c: Ctx, input: { tableId: string }): Promise<{ ok: true }> {
  const issues = await setArchived(c, input.tableId, restoreTable)
  await audit(c, 'tables.restore', input.tableId)
  if (issues) await noteIssueTables(c)
  return { ok: true }
}

/** Xoá hẳn bảng đã lưu trữ: db thường (RLS chặn người không tạo, không quản trị), rồi lịch sử và sự kiện bằng db hệ thống. */
export async function deleteT(c: Ctx, input: { tableId: string; confirmName: string }): Promise<{ ok: true }> {
  const t = await guard(c, tx_(c, async (tx) => {
    const t = await visible(tx, input.tableId)
    if (t.name.trim().toLocaleLowerCase('vi') !== input.confirmName.trim().toLocaleLowerCase('vi'))
      throw new TableError('INVALID', 'Tên xác nhận không khớp với tên bảng.', { field: 'confirmName' })
    await deleteTable(tx, { tableId: t.id })
    return t
  }))
  await c.deps.systemDb.transaction(async (sys) => {
    await sys.delete(schema.dataTableHistory).where(eq(schema.dataTableHistory.tableId, input.tableId))
    await sys.delete(schema.dataTableEvent).where(eq(schema.dataTableEvent.tableId, input.tableId))
  })
  await audit(c, 'tables.delete', input.tableId, { spaceId: t.spaceId, name: t.name })
  await kickStopped(c, input.tableId)
  return { ok: true }
}

export async function membersT(c: Ctx, input: { spaceId: string }): Promise<Member[]> {
  return guard(c, tx_(c, async (tx) => {
    if (!(await spaceMemberIds(tx, input.spaceId)).has(c.user.id)) throw gone('Không tìm thấy space.')
    return spacePeople(tx, input.spaceId)
  }))
}

export async function filesT(c: Ctx, input: { tableId: string; ids: string[] }): Promise<Array<{ id: string; name: string; mime: string; size: number }>> {
  return guard(c, tx_(c, async (tx) => {
    const t = await visible(tx, input.tableId)
    return tableFileMeta(tx, t.id, input.ids)
  }))
}

export async function saveColumnsT(c: Ctx, input: { tableId: string; expectedRev: number; columns: Column[]; templateMap?: IssueTemplateMap | null }): Promise<{ schemaRev: number; columns: Column[] }> {
  return guard(c, (async () => {
    const { before, r } = await tx_(c, async (tx) => {
      const before = await visible(tx, input.tableId)
      return { before, r: await saveColumns(tx, { ...input, actor: actorOf(c) }) }
    })
    if (r.schemaRev !== before.schemaRev) await audit(c, 'tables.columns_save', input.tableId, { schemaRev: r.schemaRev })
    if (before.template && input.templateMap === null) await noteIssueTables(c)
    return r
  })())
}

export async function queryT(c: Ctx, input: { tableId: string; query: TableQuery }): Promise<RowPage> {
  return guard(c, (async () => {
    const { t, page } = await tx_(c, async (tx) => {
      const t = await visible(tx, input.tableId)
      return { t, page: await queryRows(tx, t, input.query, { viewerId: c.user.id, today: todayIn(DEFAULT_TIMEZONE) }, TABLE_LIMITS.pageWeb) }
    })
    const n = await namesOf(c, t.spaceId, page.rows.flatMap((r) => [r.createdBy, r.updatedBy]))
    return { rows: page.rows.map((r) => rowView(r, n)), nextCursor: page.nextCursor, total: page.total }
  })())
}

export async function getRowT(c: Ctx, input: { tableId: string; rowId: string }): Promise<Row> {
  return guard(c, (async () => {
    const r = await tx_(c, async (tx) => {
      await visible(tx, input.tableId)
      return getRow(tx, input.tableId, input.rowId)
    })
    if (!r) throw gone('Không tìm thấy dòng.')
    return rowOut(c, r)
  })())
}

export async function createRowT(c: Ctx, input: { tableId: string; values: Record<string, unknown>; after?: string | null }): Promise<Row> {
  return guard(c, (async () => {
    const r = await tx_(c, async (tx) => {
      const [id] = await createRows(tx, { tableId: input.tableId, rows: [input.values], after: input.after, actor: actorOf(c) })
      return (await getRow(tx, input.tableId, id!))!
    })
    return rowOut(c, r)
  })())
}

/** Người sửa tay trên giao diện: không chuỗi, không routine; khoá chủ để niêm giá trị cũ vào sự kiện row_updated. */
const handEdit = (c: Ctx) => ({ actor: actorOf(c), master: c.deps.env.masterKey, chain: null, originRoutineId: null })

export async function updateRowT(c: Ctx, input: { tableId: string; rowId: string; expectedRevision: number; values: Record<string, unknown> }): Promise<Row> {
  const row = await guard(c, (async () => rowOut(c, await tx_(c, (tx) => updateRow(tx, { ...input, ...handEdit(c) }))))())
  await kickStopped(c, input.tableId)
  return row
}

export async function moveRowT(c: Ctx, input: { tableId: string; rowId: string; expectedRevision: number; before?: string | null; after?: string | null; set?: Record<string, unknown> }): Promise<Row> {
  const row = await guard(c, (async () => rowOut(c, await tx_(c, (tx) => moveRow(tx, { ...input, ...handEdit(c) }))))())
  await kickStopped(c, input.tableId)
  return row
}

export async function deleteRowsT(c: Ctx, input: { tableId: string; rowIds: string[] }): Promise<{ deleted: number }> {
  const out = await guard(c, tx_(c, async (tx) => ({ deleted: await deleteRows(tx, { ...input, actor: actorOf(c) }) })))
  await kickStopped(c, input.tableId)
  return out
}

/** Mã lịch sử là chuỗi (bigserial). Không phải số nguyên dương an toàn thì coi như không có mục đó. */
const historyKey = (s: string): number | null => (/^\d{1,16}$/.test(s) && Number.isSafeInteger(Number(s)) ? Number(s) : null)

export async function restoreRowT(c: Ctx, input: { tableId: string; historyId: string }): Promise<{ rowId: string }> {
  const historyId = historyKey(input.historyId)
  if (historyId === null) throw gone('Không tìm thấy mục lịch sử.')
  return guard(c, tx_(c, async (tx) => ({ rowId: await restoreRow(tx, { tableId: input.tableId, historyId, actor: actorOf(c) }) })))
}

const HISTORY_PAGE = 50
export async function historyT(c: Ctx, input: { tableId: string; rowId?: string; before?: string }): Promise<{ items: HistoryItem[]; next: string | null }> {
  let before: number | undefined
  if (input.before !== undefined) {
    const k = historyKey(input.before)
    if (k === null) throw new ORPCError('BAD_REQUEST', { message: 'Mốc lịch sử không hợp lệ.', data: { code: 'INVALID' } })
    before = k
  }
  return guard(c, (async () => {
    const { t, rows } = await tx_(c, async (tx) => {
      const t = await visible(tx, input.tableId)
      return { t, rows: await listHistory(tx, { tableId: t.id, rowId: input.rowId, before, limit: HISTORY_PAGE + 1 }) }
    })
    const more = rows.length > HISTORY_PAGE
    const page = rows.slice(0, HISTORY_PAGE)
    const n = await namesOf(c, t.spaceId, page.map((h) => h.actor))
    return {
      items: page.map((h) => ({ id: String(h.id), rowId: h.rowId, op: h.op, actor: actorView(h.actor, n), before: h.before, after: h.after, at: h.at, restorable: h.op === 'delete' })),
      next: more ? String(page[page.length - 1]!.id) : null,
    }
  })())
}

export async function createViewT(c: Ctx, input: { tableId: string; name: string; kind: ViewKind; config: ViewConfig }): Promise<{ id: string }> {
  return guard(c, tx_(c, async (tx) => ({ id: await createView(tx, input) })))
}
export async function updateViewT(c: Ctx, input: { viewId: string; name?: string; config?: ViewConfig }): Promise<{ ok: true }> {
  await guard(c, tx_(c, (tx) => updateView(tx, input)))
  return { ok: true }
}
export async function deleteViewT(c: Ctx, input: { viewId: string }): Promise<{ ok: true }> {
  await guard(c, tx_(c, (tx) => deleteView(tx, input)))
  return { ok: true }
}
export async function reorderViewsT(c: Ctx, input: { tableId: string; ids: string[] }): Promise<{ ok: true }> {
  await guard(c, tx_(c, (tx) => reorderViews(tx, input)))
  return { ok: true }
}

// ---- CSV ----
const SAMPLE_ROWS = 20
const MAX_IMPORT_ERRORS = 20
const invalid = (m: string) => new TableError('INVALID', m)

function readCsv(fileBase64: string) {
  const buf = Buffer.from(fileBase64, 'base64')
  if (buf.length > TABLE_LIMITS.csvBytes) throw new TableError('LIMIT', 'Tệp CSV tối đa 5 MB.')
  const { text, encoding } = decodeCsv(buf)
  return { encoding, ...parseCsv(text) }
}

export async function csvPreviewT(c: Ctx, input: { fileBase64: string }) {
  return guard(c, (async () => {
    const f = readCsv(input.fileBase64)
    const guesses = inferColumns(f.header, f.rows).map((g) => ({ name: g.name, type: g.type, ...(g.type === 'date' ? { withTime: g.withTime ?? false } : {}) }))
    return { encoding: f.encoding, delimiter: f.delimiter, header: f.header, sample: f.rows.slice(0, SAMPLE_ROWS), rowCount: f.rows.length, guesses }
  })())
}

type Mapping = { source: number; skip?: boolean; type?: 'text' | 'number' | 'date' | 'select'; withTime?: boolean; columnId?: string }
type ImportTarget = { kind: 'new'; spaceId: string; name: string } | { kind: 'existing'; tableId: string }
type ImportOut = { ok: true; tableId: string; rows: number } | { ok: false; errors: Array<{ line: number; column: string; message: string }> }
type Plan = { col: Column; source: number }

/** Cột mới theo cách đã chọn (hoặc đoán) cho từng cột của tệp. */
function newColumns(header: string[], rows: string[][], active: Mapping[]): Plan[] {
  return active.map((m) => {
    const cells = rows.map((r) => r[m.source] ?? '')
    const g = inferColumns([header[m.source]!], cells.map((x) => [x]))[0]!
    const base = { id: newColumnId(), name: header[m.source]!.slice(0, TABLE_LIMITS.columnName).trim() }
    const type = m.type ?? g.type
    let col: Column
    if (type === 'number') col = { ...base, type, number: { decimals: Math.min(4, decimalsOf(cells)) as 0 | 1 | 2 | 3 | 4 } }
    else if (type === 'date') col = { ...base, type, date: { withTime: m.withTime ?? g.withTime ?? false } }
    else if (type === 'select') {
      const labels = distinctLabels(cells).filter((l) => l.length <= OPTION_LABEL_MAX)
      if (labels.length > TABLE_LIMITS.options) throw new TableError('LIMIT', `Cột "${base.name}" có hơn ${TABLE_LIMITS.options} giá trị khác nhau, không dùng làm cột chọn được.`)
      col = { ...base, type, select: { multi: false, options: labels.map((label, i) => ({ id: newOptionId(), label, color: SELECT_COLORS[i % SELECT_COLORS.length]! })) } }
    } else col = { ...base, type: 'text' }
    return { col, source: m.source }
  })
}

/** Cột đích của bảng có sẵn; cột chọn được thêm lựa chọn cho nhãn lạ. `changed` khi có lựa chọn mới. */
function existingColumns(t: TableRecord, rows: string[][], active: Mapping[]): { plan: Plan[]; next: Column[]; changed: boolean } {
  const used = new Set<string>()
  let next = t.columns
  let changed = false
  const plan = active.map((m) => {
    if (!m.columnId) throw invalid(`Chưa chọn cột đích cho một cột trong tệp.`)
    const col = next.find((x) => x.id === m.columnId && !x.archived)
    if (!col) throw invalid('Cột đích không có trong bảng.')
    if (used.has(col.id)) throw invalid(`Cột "${col.name}" được ghép hai lần.`)
    used.add(col.id)
    if (col.type === 'file') throw invalid(`Không nhập được vào cột tệp "${col.name}".`)
    let out = col
    if (col.type === 'select') {
      const options = [...(col.select?.options ?? [])]
      const known = new Set(options.map((o) => o.label.toLocaleLowerCase('vi')))
      for (const r of rows) {
        for (const label of labelsOf(col, r[m.source] ?? '')) {
          if (known.has(label.toLocaleLowerCase('vi')) || label.length > OPTION_LABEL_MAX) continue
          if (options.length >= TABLE_LIMITS.options) throw new TableError('LIMIT', `Cột "${col.name}" tối đa ${TABLE_LIMITS.options} lựa chọn.`, { field: col.id })
          options.push(newOption(options.length, label)); known.add(label.toLocaleLowerCase('vi')); changed = true
        }
      }
      out = { ...col, select: { multi: col.select?.multi ?? false, options } }
      next = next.map((x) => (x.id === col.id ? out : x))
    }
    return { col: out, source: m.source }
  })
  const missing = t.columns.find((x) => x.required && !x.archived && !used.has(x.id))
  if (missing) throw invalid(`Cột bắt buộc "${missing.name}" chưa được ghép với cột nào trong tệp.`)
  return { plan, next, changed }
}

export async function csvImportT(c: Ctx, input: { fileBase64: string; fileName: string; target: ImportTarget; mapping: Mapping[] }): Promise<ImportOut> {
  return guard(c, (async () => {
    const f = readCsv(input.fileBase64)
    if (!f.rows.length) throw invalid('Tệp không có dòng dữ liệu.')
    const sources = new Set<number>()
    for (const m of input.mapping) {
      if (m.source < 0 || m.source >= f.header.length) throw invalid('Cột trong tệp không tồn tại.')
      if (sources.has(m.source)) throw invalid('Một cột của tệp được ghép hai lần.')
      sources.add(m.source)
    }
    const active = input.mapping.filter((m) => !m.skip)
    if (!active.length) throw invalid('Chưa chọn cột nào để nhập.')
    const actor = `csv:${c.user.id}`
    const r = await tx_(c, async (tx): Promise<ImportOut & { created?: boolean }> => {
      const target = input.target
      let spaceId: string, existing: TableRecord | null = null
      if (target.kind === 'new') {
        spaceId = target.spaceId
        if (!(await spaceMemberIds(tx, spaceId)).has(c.user.id)) throw gone('Không tìm thấy space.')
      } else {
        existing = await visible(tx, target.tableId)
        spaceId = existing.spaceId
      }
      const members = await spacePeople(tx, spaceId)
      const cols = existing ? existingColumns(existing, f.rows, active) : (() => { const p = newColumns(f.header, f.rows, active); return { plan: p, next: p.map((x) => x.col), changed: true } })()
      const { plan, next, changed } = cols

      const errors: Array<{ line: number; column: string; message: string }> = []
      const records: Array<Record<string, unknown>> = []
      for (let i = 0; i < f.rows.length && errors.length < MAX_IMPORT_ERRORS; i++) {
        const line = i + 2
        const values: Record<string, unknown> = {}
        const before = errors.length
        for (const p of plan) {
          const v = csvCell(p.col, f.rows[i]![p.source] ?? '', { members })
          if (isCsvError(v)) errors.push({ line, column: p.col.name, message: v.error })
          else if (v !== undefined) values[p.col.id] = v
        }
        if (errors.length === before) {
          if (!Object.keys(values).length) continue
          const empty = plan.find((p) => p.col.required && values[p.col.id] === undefined)
          if (empty) errors.push({ line, column: empty.col.name, message: `Cột "${empty.col.name}" không được để trống.` })
          else if (rowBytes(values) > TABLE_LIMITS.rowBytes) errors.push({ line, column: plan[0]!.col.name, message: `Dòng quá lớn, tối đa ${TABLE_LIMITS.rowBytes / 1024} KB.` })
          else records.push(values)
        }
      }
      if (errors.length) return { ok: false, errors: errors.slice(0, MAX_IMPORT_ERRORS) }
      if (!records.length) throw invalid('Tệp không có dòng nào có dữ liệu.')
      const total = (existing?.rowCount ?? 0) + records.length
      if (total > TABLE_LIMITS.rows) throw new TableError('LIMIT', `Mỗi bảng tối đa ${TABLE_LIMITS.rows.toLocaleString('vi-VN')} dòng. Sau khi nhập sẽ có ${total.toLocaleString('vi-VN')} dòng.`)

      // Từ đây mới ghi: mọi lỗi dữ liệu đã được báo ở trên.
      let tableId: string
      if (target.kind === 'new') tableId = (await createTable(tx, { orgId: c.orgId, spaceId, name: target.name, columns: next, actor })).id
      else {
        tableId = target.tableId
        if (changed) await saveColumns(tx, { tableId, expectedRev: existing!.schemaRev, columns: next, actor })
      }
      await createRows(tx, { tableId, rows: records, actor, emitEvents: false, historyMode: 'none' })
      await recordImport(tx, { tableId, actor, file: input.fileName, rows: records.length })
      return { ok: true, tableId, rows: records.length, created: target.kind === 'new' }
    })
    if (!r.ok) return r
    if (r.created) await audit(c, 'tables.create', r.tableId, { spaceId: (input.target as { spaceId: string }).spaceId, name: (input.target as { name: string }).name.trim(), via: 'csv' })
    return { ok: true, tableId: r.tableId, rows: r.rows }
  })())
}

const EXPORT_PAGE = 200
const fileSafe = (s: string) => s.replace(/[\\/:*?"<>|\r\n]+/g, '-').trim() || 'bang'

export async function csvExportT(c: Ctx, input: { tableId: string; viewId: string }): Promise<{ fileName: string; csv: string }> {
  return guard(c, (async () => {
    const out = await tx_(c, async (tx) => {
      const t = await visible(tx, input.tableId)
      const [view] = await tx.select().from(schema.dataTableView).where(and(eq(schema.dataTableView.id, input.viewId), eq(schema.dataTableView.tableId, t.id)))
      if (!view) throw gone('Không tìm thấy dạng xem.')
      const cfg = view.config as ViewConfig
      const active = t.columns.filter((x) => !x.archived)
      const hidden = new Set(cfg.hidden)
      const order = [...new Set([...cfg.order, ...active.map((x) => x.id)])]
      const columns = order.flatMap((id) => { const col = active.find((x) => x.id === id); return col && !hidden.has(id) ? [col] : [] })
      if (!columns.length) throw invalid('Dạng xem đang ẩn hết các cột.')
      const rows: RowRecord[] = []
      let cursor: string | undefined
      const qctx = { viewerId: c.user.id, today: todayIn(DEFAULT_TIMEZONE) }
      do {
        const page = await queryRows(tx, t, { ...cleanQuery(t.columns, cfg.query), limit: EXPORT_PAGE, cursor }, qctx, EXPORT_PAGE)
        rows.push(...page.rows)
        cursor = page.nextCursor ?? undefined
      } while (cursor && rows.length < TABLE_LIMITS.rows)
      const files = columns.some((x) => x.type === 'file')
        ? await tx.select({ id: schema.file.id, name: schema.file.name }).from(schema.file).where(and(eq(schema.file.tableId, t.id), eq(schema.file.folder, 'table')))
        : []
      return { t, columns, rows: rows.slice(0, TABLE_LIMITS.rows), members: await spacePeople(tx, t.spaceId), files }
    })
    const csv = toCsv(out.columns, out.rows, { members: out.members, fileNames: new Map(out.files.map((f) => [f.id, f.name])), tz: DEFAULT_TIMEZONE })
    return { fileName: `${fileSafe(out.t.name)}-${todayIn(DEFAULT_TIMEZONE)}.csv`, csv }
  })())
}
