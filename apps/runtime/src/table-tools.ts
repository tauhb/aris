// Tool bảng dữ liệu của bot (NC18): list_tables, describe_table, query_table, get_row, add_rows, update_row, delete_rows, create_table, change_table_columns.
// Bot gọi cột bằng tên, nhãn bằng chữ, người bằng tên hoặc email; lưu trữ dùng mã. Chạy bằng kết nối hệ thống, kiểm space của bot như AppTools.
import { and, eq, inArray, isNull } from 'drizzle-orm'
import {
  DEFAULT_TIMEZONE, MAX_FILE_BYTES, chainOfBotRun, hasRowUpdateListener, createRows, createTable, deleteRows, filtersFromNames, findTable, getRow, queryRows, saveColumns, schema,
  putFile, sortFromNames, spacePeople, TableError, todayIn, updateRow, valuesToNames, namesToPatch, type Db, type Tx,
} from '@aris/db'
import { SELECT_COLORS, TABLE_LIMITS, newColumnId, newOptionId, type Column, type Filter, type Sort } from '@aris/contracts/tables'
import type { Chain } from '@aris/contracts/workflow-chain'
import type { BridgeCall, BridgeResult } from './computers/bridge-calls.ts'

const TOOLS = ['table.list', 'table.describe', 'table.query', 'table.get', 'table.add', 'table.update', 'table.delete', 'table.create', 'table.columns'] as const
export type TableCall = Omit<BridgeCall, 'tool'> & { tool: (typeof TOOLS)[number] }
export const isTableCall = (tool: string): tool is TableCall['tool'] => (TOOLS as readonly string[]).includes(tool)

/** Lời gọi ghi bảng: phiên chạy thử bị từ chối (lớp thứ hai sau cửa duyệt). */
export const isTableWriteCall = (tool: string) => ['table.add', 'table.update', 'table.delete', 'table.create', 'table.columns'].includes(tool)

const DEFAULT_LIMIT = 20
const COLUMN_TYPES = ['text', 'number', 'date', 'select', 'person', 'file']

type Args = Record<string, unknown>
const obj = (v: unknown): v is Args => !!v && typeof v === 'object' && !Array.isArray(v)
const str = (v: unknown) => (typeof v === 'string' ? v : '')
const strList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
const bad = (msg: string): never => { throw new TableError('INVALID', msg) }
const live = (columns: Column[]) => columns.filter((c) => !c.archived)
const findCol = (columns: Column[], name: string) => { const k = name.trim().toLocaleLowerCase('vi'); return live(columns).find((x) => x.name.toLocaleLowerCase('vi') === k || x.id === name) }

/** Giá trị `{ file_path }` (hoặc mảng chứa nó) là tệp trên máy bot. */
const hasFileValue = (v: unknown): boolean => (Array.isArray(v) ? v.some(hasFileValue) : obj(v) && 'file_path' in v)
/** Đường dẫn trong ô tệp. Phần tử nào không phải `{ file_path: chuỗi }` (lẫn mã tệp, file_path không phải chuỗi) thì từ chối chứ không bỏ lặng lẽ. */
function filePaths(name: string, v: unknown): string[] {
  const one = (x: unknown): string => (obj(x) && typeof x.file_path === 'string' && x.file_path ? x.file_path : bad(`Ô "${name.slice(0, 48)}": mỗi tệp cần có dạng { "file_path": "đường dẫn" }, không lẫn kiểu khác.`))
  return Array.isArray(v) ? v.map(one) : [one(v)]
}
const MAX_CALL_FILES = 20
const MAX_CALL_BYTES = 50 * 1024 * 1024
const callLimit = () => new TableError('LIMIT', 'Mỗi lần tối đa 20 tệp, tổng 50 MB.')
type BotFile = { name: string; mime: string; data: Buffer }
type BotFiles = Map<string, BotFile>
type BotFileCtx = Pick<BridgeCall, 'botId' | 'runId' | 'session' | 'external'>

type Row = { id: string; revision: number; values: Record<string, unknown> }

export async function fileNamesOf(db: Db | Tx, tableId: string, columns: Column[], rows: Row[]) {
  const fileCols = live(columns).filter((c) => c.type === 'file')
  const ids = new Set<string>()
  for (const r of rows) for (const c of fileCols) {
    const v = r.values[c.id]
    for (const x of Array.isArray(v) ? v : v == null ? [] : [v]) ids.add(String(x))
  }
  if (!ids.size) return new Map<string, { name: string; size: number }>()
  const got = await (db as Db).select({ id: schema.file.id, name: schema.file.name, size: schema.file.size }).from(schema.file).where(and(eq(schema.file.tableId, tableId), inArray(schema.file.id, [...ids])))
  return new Map(got.map((f) => [f.id, { name: f.name, size: f.size }]))
}

/**
 * Nguồn ghi của lượt bot, gắn vào sự kiện dòng tạo/sửa. NC25: chuỗi của lượt (bước Giao việc của workflow, hoặc routine thường đứng giữa);
 * không có thì sự kiện mở chuỗi mới. Routine của lượt (hoặc routine ẩn của workflow có bước Giao việc) để nó không tự kích hoạt lại chính nó.
 */
export async function tableWriteSource(tx: Tx, runId: string | undefined | null): Promise<{ chain: Chain | null; originRoutineId: string | null }> {
  if (!runId) return { chain: null, originRoutineId: null }
  const chain = await chainOfBotRun(tx, runId)
  const [rr] = await tx.select({ routineId: schema.routineRun.routineId }).from(schema.routineRun).where(eq(schema.routineRun.runId, runId))
  if (rr) return { chain, originRoutineId: rr.routineId }
  // Lượt bot của bước "Giao việc cho bot" (workflow): dòng bot ghi mang mã routine ẩn của workflow đó để không tự kích hoạt lại chính nó.
  const [h] = await tx.select({ id: schema.routine.id }).from(schema.workflowStepRun)
    .innerJoin(schema.workflowRun, eq(schema.workflowRun.id, schema.workflowStepRun.runId))
    .innerJoin(schema.routine, and(eq(schema.routine.workflowId, schema.workflowRun.workflowId), isNull(schema.routine.archivedAt)))
    .where(eq(schema.workflowStepRun.botRunId, runId)).limit(1)
  return { chain, originRoutineId: h?.id ?? null }
}

/** GĐ 4: lượt việc nền không đặt được trạng thái Xong trên bảng Issues; người giao xem rồi tự đặt. */
export async function rejectWorkDone(tx: Tx, runId: string | undefined, t: { template?: string | null; templateMap?: unknown }, patches: Array<Record<string, unknown>>): Promise<void> {
  if (!runId || t.template !== 'issues' || !t.templateMap) return
  const map = t.templateMap as { columns: { status: string }; statuses: { done: string } }
  if (!patches.some((p) => p[map.columns.status] === map.statuses.done)) return
  const [r] = await tx.select({ trigger: schema.run.trigger }).from(schema.run).where(eq(schema.run.id, runId))
  if (r?.trigger === 'work') throw new TableError('INVALID', 'Việc nền không đặt được trạng thái Xong. Để Chờ xem, người giao xem rồi đặt.')
}

export class TableTools {
  constructor(private d: { db: Db; master: Buffer; readBotFile?: (m: BotFileCtx, path: string) => Promise<BotFile>; /** Gọi sau khi commit một lần sửa hay xoá dòng: việc nền của dòng đó có thể phải dừng. */ changed?: (spaceId: string) => void }) {}

  async handleCall(scope: string, m: TableCall): Promise<BridgeResult> {
    const res = (ok: boolean, text: string): BridgeResult => ({ type: 'computer.result', callId: m.callId, ok, text })
    try {
      const [b] = await this.d.db.select({ spaceId: schema.bot.spaceId, orgId: schema.bot.orgId }).from(schema.bot).where(eq(schema.bot.id, m.botId))
      if (!b || `space:${b.spaceId}` !== scope) return res(false, '[DENIED] bot không thuộc runner này')
      const a: Args = obj(m.args) ? m.args : {}
      const actor = `bot:${m.botId}`
      const files = await this.readFiles(m, a, b.spaceId)
      const out = await this.d.db.transaction((tx) => this.run(tx, m.tool, a, { spaceId: b.spaceId, orgId: b.orgId, actor, runId: m.runId, botId: m.botId, files }))
      if (m.tool === 'table.update' || m.tool === 'table.delete') this.d.changed?.(b.spaceId)
      return res(true, JSON.stringify(out))
    } catch (e) {
      if (e instanceof TableError) return res(false, `[${e.code}] ${e.message}`)
      console.warn(`[bang] ${m.tool} lỗi ${(e as Error).name}`)
      return res(false, '[INTERNAL] Thao tác bảng lỗi, thử lại sau.')
    }
  }

  /**
   * Đọc trước (ngoài giao dịch, để không giữ kết nối khi chờ máy bot) mọi tệp `{ file_path }` trong add_rows/update_row.
   * Kiểm trước khi đụng máy bot: bảng, cột có và là cột tệp, tối đa 10 tệp/ô, 20 tệp và 50 MB mỗi lần gọi.
   * Lỗi đọc hay quá 10 MB: [INVALID], chưa ghi gì. Ghi dòng và tạo tệp cùng một giao dịch nên lỗi thì hoàn tác cả hai;
   * tệp mồ côi (folder 'table', không ô nào giữ) chỉ sinh ra khi update_row thay tệp cũ: job dọn 7 ngày xoá.
   */
  private async readFiles(m: TableCall, a: Args, spaceId: string): Promise<BotFiles> {
    const files: BotFiles = new Map()
    const values = m.tool === 'table.add' ? (Array.isArray(a.rows) ? a.rows : []).map((r) => (obj(r) ? r.values : null)) : m.tool === 'table.update' ? [a.values] : []
    const cells = values.flatMap((v) => (obj(v) ? Object.entries(v).filter(([, x]) => hasFileValue(x)) : []))
    if (!cells.length) return files
    const t = await findTable(this.d.db, spaceId, str(a.table))
    if (!t) return files // run() báo không có bảng
    const paths: string[] = []
    for (const [name, v] of cells) {
      const col = findCol(t.columns, name)
      if (!col) bad(`Cột "${name.slice(0, 48)}" không có. Các cột: ${live(t.columns).map((x) => x.name).join(', ')}.`)
      if (col!.type !== 'file') bad(`Cột "${col!.name}" không phải kiểu tệp.`)
      const ps = filePaths(name, v)
      if (ps.length > TABLE_LIMITS.filesPerCell) throw new TableError('LIMIT', `Cột "${col!.name}" tối đa ${TABLE_LIMITS.filesPerCell} tệp.`)
      paths.push(...ps)
    }
    if (paths.length > MAX_CALL_FILES) throw callLimit()
    let total = 0
    for (const path of new Set(paths)) {
      if (!this.d.readBotFile) bad(`Không đọc được tệp ${path}: máy của bot không hỗ trợ.`)
      try {
        const f = await this.d.readBotFile!(m, path)
        if (f.data.length > MAX_FILE_BYTES) throw new Error('tệp vượt 10 MB')
        total += f.data.length
        if (total > MAX_CALL_BYTES) throw callLimit()
        files.set(path, f)
      } catch (e) {
        if (e instanceof TableError) throw e
        bad(`Không đọc được tệp ${path}: ${(e as Error).message}`)
      }
    }
    // Cùng một đường dẫn dùng nhiều ô vẫn tạo từng tệp: tính theo số lần dùng.
    total = paths.reduce((n, p) => n + (files.get(p)?.data.length ?? 0), 0)
    if (total > MAX_CALL_BYTES) throw callLimit()
    return files
  }

  /** Tách ô tệp (`{ file_path }`) khỏi values: tạo tệp của bảng, trả mã theo id cột; phần còn lại đi qua namesToPatch. */
  private async fileCells(tx: Tx, t: { id: string; columns: Column[] }, values: Args, c: { botId: string; files: BotFiles }): Promise<{ rest: Args; cells: Record<string, string[]> }> {
    const rest: Args = {}
    const cells: Record<string, string[]> = {}
    for (const [name, v] of Object.entries(values)) {
      if (!hasFileValue(v)) { rest[name] = v; continue }
      const col = findCol(t.columns, name)
      if (!col) { rest[name] = v; continue } // namesToPatch báo cột không có
      if (col.type !== 'file') bad(`Cột "${col.name}" không phải kiểu tệp.`)
      const ids: string[] = []
      for (const path of filePaths(name, v)) {
        const f = c.files.get(path)!
        ids.push((await putFile(tx, this.d.master, { botId: c.botId, tableId: t.id, name: f.name, mime: f.mime, data: f.data, createdBy: null, folder: 'table' })).id)
      }
      cells[col.id] = ids
    }
    return { rest, cells }
  }

  private async run(tx: Tx, tool: TableCall['tool'], a: Args, c: { spaceId: string; orgId: string; actor: string; runId?: string; botId: string; files: BotFiles }): Promise<unknown> {
    if (tool === 'table.list') {
      const q = str(a.search).trim().toLocaleLowerCase('vi')
      const all = await tx.select().from(schema.dataTable).where(eq(schema.dataTable.spaceId, c.spaceId))
      return all.filter((t) => !t.archivedAt && (!q || `${t.name} ${t.description ?? ''}`.toLocaleLowerCase('vi').includes(q)))
        .sort((x, y) => x.name.localeCompare(y.name, 'vi'))
        .map((t) => ({ id: t.id, name: t.name, description: t.description, rows: t.rowCount, columns: live(t.columns).map((x) => x.name) }))
    }
    if (tool === 'table.create') return this.create(tx, a, c)

    const t = await findTable(tx, c.spaceId, str(a.table))
    if (!t) throw new TableError('NOT_FOUND', `Không có bảng "${str(a.table).slice(0, 64)}". Dùng list_tables để xem các bảng.`)
    const members = await spacePeople(tx, c.spaceId)
    const names = async (rows: Array<{ id: string; revision: number; values: Record<string, unknown> }>) => {
      const fileNames = await fileNamesOf(tx, t.id, t.columns, rows)
      return rows.map((r) => ({ id: r.id, revision: r.revision, values: valuesToNames(t.columns, r.values, { members, fileNames }) }))
    }

    switch (tool) {
      case 'table.describe': {
        const views = await tx.select({ name: schema.dataTableView.name, kind: schema.dataTableView.kind }).from(schema.dataTableView)
          .where(eq(schema.dataTableView.tableId, t.id)).orderBy(schema.dataTableView.position, schema.dataTableView.id)
        return {
          name: t.name, description: t.description, rows: t.rowCount,
          columns: live(t.columns).map((x) => ({
            name: x.name, type: x.type,
            ...(x.type === 'select' ? { multi: x.select?.multi ?? false, options: (x.select?.options ?? []).map((o) => o.label) } : {}),
            ...(x.type === 'person' ? { multi: x.person?.multi ?? false } : {}),
            ...(x.type === 'date' ? { withTime: x.date?.withTime ?? false } : {}),
            ...(x.type === 'number' ? { decimals: x.number?.decimals ?? 0 } : {}),
          })),
          views,
        }
      }
      case 'table.query': {
        const filters = filtersFromNames(t.columns, Array.isArray(a.filters) ? (a.filters as Filter[]) : [], { members })
        const sort = sortFromNames(t.columns, Array.isArray(a.sort) ? (a.sort as Sort[]) : [])
        const limit = typeof a.limit === 'number' ? a.limit : DEFAULT_LIMIT
        const page = await queryRows(tx, t, { filters, sort, search: str(a.search) || undefined, limit, cursor: str(a.cursor) || undefined }, { viewerId: null, today: todayIn(DEFAULT_TIMEZONE) }, TABLE_LIMITS.pageBot)
        return { rows: await names(page.rows), total: page.total, nextCursor: page.nextCursor }
      }
      case 'table.get': {
        const r = await getRow(tx, t.id, str(a.row_id))
        if (!r) throw new TableError('NOT_FOUND', 'Không tìm thấy dòng.')
        return (await names([r]))[0]
      }
      case 'table.add': {
        const rows = Array.isArray(a.rows) ? a.rows : []
        if (!rows.length) bad('Cần ít nhất một dòng trong rows.')
        if (rows.length > TABLE_LIMITS.botAddRows) throw new TableError('LIMIT', `Mỗi lần thêm tối đa ${TABLE_LIMITS.botAddRows} dòng, chia nhỏ ra.`)
        const patches: Array<Record<string, unknown>> = []
        for (const [i, r] of rows.entries()) {
          if (!obj(r) || !obj(r.values)) return bad(`Dòng ${i + 1} cần có "values" là đối tượng tên cột → giá trị.`)
          const { rest, cells } = await this.fileCells(tx, t, r.values, c)
          patches.push({ ...namesToPatch(t.columns, rest, { members }), ...cells })
        }
        await rejectWorkDone(tx, c.runId, t, patches)
        const { chain, originRoutineId } = await tableWriteSource(tx, c.runId)
        const ids = await createRows(tx, { tableId: t.id, rows: patches, actor: c.actor, originRoutineId, chain })
        return { ids }
      }
      case 'table.update': {
        if (!obj(a.values)) bad('Cần "values" là đối tượng tên cột → giá trị.')
        const { rest, cells } = await this.fileCells(tx, t, a.values as Args, c)
        const patch = { ...namesToPatch(t.columns, rest, { members }), ...cells }
        await rejectWorkDone(tx, c.runId, t, [patch])
        const expectedRevision = typeof a.expected_revision === 'number' ? a.expected_revision : undefined
        // Chuỗi/routine của lượt chỉ cần khi bảng có kích hoạt nghe dòng sửa (không ai nghe thì sự kiện không được ghi).
        const src = await hasRowUpdateListener(tx, t) ? await tableWriteSource(tx, c.runId) : { chain: null, originRoutineId: null }
        const r = await updateRow(tx, { tableId: t.id, rowId: str(a.row_id), expectedRevision, values: patch, actor: c.actor, master: this.d.master, ...src })
        // Chỉ trả mã và số bản: dòng còn chữ người khác nhập, mà ghi thì không đánh nhiễm lượt. Cần nội dung thì get_row.
        return { id: r.id, revision: r.revision }
      }
      case 'table.delete': {
        const ids = strList(a.row_ids)
        if (!ids.length) bad('Cần ít nhất một mã dòng trong row_ids.')
        if (ids.length > TABLE_LIMITS.botAddRows) throw new TableError('LIMIT', `Mỗi lần xoá tối đa ${TABLE_LIMITS.botAddRows} dòng.`)
        return { deleted: await deleteRows(tx, { tableId: t.id, rowIds: ids, actor: c.actor }) }
      }
      case 'table.columns': return this.changeColumns(tx, t, a, c.actor)
    }
    return bad('Công cụ bảng không có.')
  }

  private async create(tx: Tx, a: Args, c: { spaceId: string; orgId: string; actor: string }) {
    const specs = Array.isArray(a.columns) ? a.columns : []
    if (!specs.length) bad('Cần ít nhất một cột trong columns.')
    const columns = specs.map((s): Column => buildColumn(s))
    const r = await createTable(tx, { orgId: c.orgId, spaceId: c.spaceId, name: str(a.name), description: typeof a.description === 'string' ? a.description : null, columns, actor: c.actor })
    return { id: r.id, name: str(a.name).trim(), columns: columns.map((x) => x.name) }
  }

  private async changeColumns(tx: Tx, t: { id: string; schemaRev: number; columns: Column[] }, a: Args, actor: string) {
    let cols: Column[] = live(t.columns).map((x) => structuredClone(x))
    const find = (name: string) => {
      const k = name.trim().toLocaleLowerCase('vi')
      return cols.find((x) => x.name.toLocaleLowerCase('vi') === k) ?? bad(`Cột "${name.slice(0, 48)}" không có. Các cột: ${cols.map((x) => x.name).join(', ')}.`)
    }
    for (const r of Array.isArray(a.rename) ? a.rename : []) {
      if (!obj(r)) continue
      find(str(r.from)).name = str(r.to).trim()
    }
    for (const n of strList(a.remove)) { const col = find(n); cols = cols.filter((x) => x !== col) }
    for (const s of Array.isArray(a.add) ? a.add : []) cols.push(buildColumn(s))
    for (const o of Array.isArray(a.options) ? a.options : []) {
      if (!obj(o)) continue
      const col = find(str(o.column))
      if (col.type !== 'select' || !col.select) bad(`Cột "${col.name}" không phải kiểu chọn.`)
      const sel = col.select!
      for (const label of strList(o.remove)) {
        const k = label.trim().toLocaleLowerCase('vi')
        const hit = sel.options.find((x) => x.label.toLocaleLowerCase('vi') === k)
        if (!hit) bad(`Cột "${col.name}" không có nhãn "${label.slice(0, 60)}". Các nhãn: ${sel.options.map((x) => x.label).join(', ')}.`)
        sel.options = sel.options.filter((x) => x !== hit)
      }
      for (const label of strList(o.add)) sel.options.push({ id: newOptionId(), label: label.trim(), color: SELECT_COLORS[sel.options.length % SELECT_COLORS.length]! })
    }
    const r = await saveColumns(tx, { tableId: t.id, expectedRev: t.schemaRev, columns: cols, actor })
    return { columns: live(r.columns).map((x) => x.name) }
  }
}

function buildColumn(s: unknown): Column {
  if (!obj(s)) return bad('Mỗi cột cần là đối tượng có name và type.')
  const name = str(s.name).trim()
  const type = str(s.type)
  if (!name) bad('Cột cần có name.')
  if (!COLUMN_TYPES.includes(type)) bad(`Kiểu cột "${type.slice(0, 20)}" không có. Các kiểu: ${COLUMN_TYPES.join(', ')}.`)
  const col: Column = { id: newColumnId(), name, type: type as Column['type'] }
  if (type === 'number') col.number = { decimals: ([0, 1, 2, 3, 4].includes(s.decimals as number) ? s.decimals : 0) as 0 | 1 | 2 | 3 | 4 }
  if (type === 'date') col.date = { withTime: s.withTime === true }
  if (type === 'person') col.person = { multi: s.multi === true }
  if (type === 'select') {
    col.select = { multi: s.multi === true, options: strList(s.options).map((label, i) => ({ id: newOptionId(), label: label.trim(), color: SELECT_COLORS[i % SELECT_COLORS.length]! })) }
  }
  return col
}
