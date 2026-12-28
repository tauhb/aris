// Tool issue của bot (GĐ 4): list_issues, get_issue, create_issue, update_issue, claim_issue, start_issue_work. Lớp mỏng theo vai trên cùng hàm ghi của Bảng.
// Chạy bằng kết nối hệ thống, kiểm space của bot và gói lỗi như TableTools.
import { desc, eq } from 'drizzle-orm'
import {
  DEFAULT_TIMEZONE, createRows, filtersFromNames, findIssue, getRow, hasRowUpdateListener, issuePatch, issueView, lockTable, queryRows, resolveIssueTable,
  IssueWorkError, personOfTurn, schema, spacePeople, startIssueWork, TableError, todayIn, updateRow, type Db, type IssueFields, type IssueTable, type Tx,
} from '@aris/db'
import { ISSUE_STATUS_ROLES, TABLE_LIMITS, type Filter, type IssueColumnRole, type IssueStatusRole } from '@aris/contracts/tables'
import type { BridgeCall, BridgeResult } from './computers/bridge-calls.ts'
import { isGuestSession, privateSession } from './session-key.ts'
import { rejectWorkDone, tableWriteSource } from './table-tools.ts'

const TOOLS = ['issue.list', 'issue.get', 'issue.create', 'issue.update', 'issue.claim', 'issue.start_work'] as const
export type IssueCall = Omit<BridgeCall, 'tool'> & { tool: (typeof TOOLS)[number] }
export const isIssueCall = (tool: string): tool is IssueCall['tool'] => (TOOLS as readonly string[]).includes(tool)
/** Lời gọi ghi: phiên chạy thử bị từ chối (lớp thứ hai sau cửa duyệt). */
export const isIssueWriteCall = (tool: string) => ['issue.create', 'issue.update', 'issue.claim', 'issue.start_work'].includes(tool)

const DEFAULT_LIMIT = 20
type Args = Record<string, unknown>
const str = (v: unknown) => (typeof v === 'string' ? v : '')
const bad = (msg: string): never => { throw new TableError('INVALID', msg) }
class Denied extends Error {}
const gone = () => new TableError('NOT_FOUND', 'Không tìm thấy issue. Dùng list_issues để xem mã.')
type Ctx = { spaceId: string; botId: string; actor: string; runId?: string }

/** Kết quả của tool ghi: không kèm chữ người khác nhập, vì tool ghi không đánh dấu lượt. Muốn đọc thì gọi get_issue. */
function written(table: IssueTable, row: Parameters<typeof issueView>[1], members: Parameters<typeof issueView>[2]) {
  const { id, revision, statusRole } = issueView(table, row, members)
  return { id, revision, statusRole }
}

export class IssueTools {
  constructor(private d: { db: Db; master: Buffer; /** Gọi sau khi commit: việc nền vừa mở, hay trạng thái issue vừa đổi (dấu dừng cần xử lý). */ kick?: (spaceId: string) => void }) {}

  async handleCall(scope: string, m: IssueCall): Promise<BridgeResult> {
    const res = (ok: boolean, text: string): BridgeResult => ({ type: 'computer.result', callId: m.callId, ok, text })
    try {
      const [b] = await this.d.db.select({ spaceId: schema.bot.spaceId }).from(schema.bot).where(eq(schema.bot.id, m.botId))
      if (!b || `space:${b.spaceId}` !== scope) return res(false, '[DENIED] bot không thuộc runner này')
      const a: Args = m.args && typeof m.args === 'object' && !Array.isArray(m.args) ? m.args as Args : {}
      const c: Ctx = { spaceId: b.spaceId, botId: m.botId, actor: `bot:${m.botId}`, runId: m.runId }
      if (m.tool === 'issue.start_work') return res(true, JSON.stringify(await this.start(m, a, c)))
      const out = await this.d.db.transaction((tx) => this.run(tx, m.tool, a, c))
      if (m.tool === 'issue.update' && a.status !== undefined) this.d.kick?.(b.spaceId)
      return res(true, JSON.stringify(out))
    } catch (e) {
      if (e instanceof TableError || e instanceof IssueWorkError) return res(false, `[${e.code}] ${e.message}`)
      if (e instanceof Denied) return res(false, `[DENIED] ${e.message}`)
      console.warn(`[issue] ${m.tool} lỗi ${(e as Error).name}`)
      return res(false, '[INTERNAL] Thao tác issue lỗi, thử lại sau.')
    }
  }

  /** Chỉ lượt người nhắn trực tiếp mở được việc nền; kiểm lại ở đây dù cửa duyệt đã xét. Lượt mở ra đã nhiễm vì chữ lấy từ bảng, chưa ai đọc lại. */
  private async start(m: IssueCall, a: Args, c: Ctx) {
    const denied = () => new Denied('Chỉ mở việc nền được khi người dùng trực tiếp yêu cầu trong chat của Aris.')
    if (m.subagentId || !m.runId || (m.session && isGuestSession(m.session))) throw denied()
    const [run] = await this.d.db.select({ botId: schema.run.botId, trigger: schema.run.trigger, joined: schema.run.othersJoined, kind: schema.thread.kind })
      .from(schema.run).innerJoin(schema.thread, eq(schema.thread.id, schema.run.threadId)).where(eq(schema.run.id, m.runId))
    if (!run || run.botId !== m.botId || run.trigger !== 'user' || run.joined || !['bot', 'group', 'work'].includes(run.kind)) throw denied()
    const userId = await personOfTurn(this.d.db, { session: m.session ?? privateSession(m.botId), runId: m.runId })
    if (!userId) throw denied()
    const issueId = str(a.issue_id)
    const work = await this.d.db.transaction(async (tx) => {
      const found = await findIssue(tx, c.spaceId, issueId)
      if (!found) throw gone()
      const view = issueView(found.table, found.row, await spacePeople(tx, c.spaceId))
      return startIssueWork(tx, this.d.master, { issueId, botId: m.botId, userId, title: String(view.title ?? ''), description: String(view.description ?? ''), tainted: true })
    })
    this.d.kick?.(work.spaceId)
    return { issue_id: issueId, state: 'queued' }
  }

  /** Việc nền mới nhất của issue, không kèm kết quả. */
  private async backgroundWork(tx: Tx, rowId: string) {
    const [w] = await tx.select({ state: schema.issueWork.state, run: schema.run.status, parkReason: schema.run.parkReason, bot: schema.bot.name }).from(schema.issueWork)
      .innerJoin(schema.run, eq(schema.run.id, schema.issueWork.runId)).innerJoin(schema.bot, eq(schema.bot.id, schema.issueWork.botId))
      .where(eq(schema.issueWork.rowId, rowId)).orderBy(desc(schema.issueWork.createdAt)).limit(1)
    if (!w) return null
    return { state: w.state !== 'open' ? w.state : w.run === 'parked' && w.parkReason !== 'model_outage' ? 'waiting' : w.run === 'running' ? 'running' : 'queued', bot: w.bot }
  }

  private async run(tx: Tx, tool: IssueCall['tool'], a: Args, c: Ctx): Promise<unknown> {
    const members = await spacePeople(tx, c.spaceId)
    if (tool === 'issue.list') return this.list(tx, a, c, await resolveIssueTable(tx, c.spaceId, str(a.table)))
    if (tool === 'issue.create') {
      const table = await resolveIssueTable(tx, c.spaceId, str(a.table))
      if (!str(a.title).trim()) bad('Cần "title".')
      const patch = issuePatch(table, { ...this.fields(a, c), status: a.status ?? 'backlog' }, members)
      await rejectWorkDone(tx, c.runId, table, [patch])
      const { chain, originRoutineId } = await tableWriteSource(tx, c.runId)
      const [id] = await createRows(tx, { tableId: table.id, rows: [patch], actor: c.actor, chain, originRoutineId })
      return written(table, (await getRow(tx, table.id, id!))!, members)
    }

    const found = await findIssue(tx, c.spaceId, str(a.issue_id))
    if (!found) throw gone()
    const { table, row } = found
    if (tool === 'issue.get') {
      const work = await this.backgroundWork(tx, row.id)
      return { ...issueView(table, row, members), ...(work ? { backgroundWork: work } : {}) }
    }
    if (tool === 'issue.update') {
      const patch = issuePatch(table, this.fields(a, c), members)
      if (!Object.keys(patch).length) bad('Cần ít nhất một trường để đổi.')
      await rejectWorkDone(tx, c.runId, table, [patch])
      const expectedRevision = typeof a.expected_revision === 'number' ? a.expected_revision : undefined
      return written(table, await this.write(tx, c, table, row.id, patch, expectedRevision), members)
    }
    // Nhận việc: khoá bảng trước rồi mới đọc người nhận, hai bot nhận cùng lúc thì một bên thấy bên kia.
    const locked = await lockTable(tx, table.id)
    const now = await getRow(tx, locked.id, row.id)
    if (!now) throw gone()
    const column = table.templateMap.columns.assignee
    const holder = now.values[column]
    if (holder === c.actor) return written(table, now, members)
    if (holder) {
      const name = issueView(table, now, members).assignee
      throw new TableError('CONFLICT', `Issue đang có người nhận: ${String(name)}.`)
    }
    return written(table, await this.write(tx, c, table, row.id, { [column]: c.actor }), members)
  }

  private async write(tx: Tx, c: Ctx, table: IssueTable, rowId: string, values: Record<string, unknown>, expectedRevision?: number) {
    // Chuỗi/routine của lượt chỉ cần khi bảng có kích hoạt nghe dòng sửa.
    const src = await hasRowUpdateListener(tx, table) ? await tableWriteSource(tx, c.runId) : { chain: null, originRoutineId: null }
    return updateRow(tx, { tableId: table.id, rowId, expectedRevision, values, actor: c.actor, master: this.d.master, ...src })
  }

  /** Tham số tool → trường theo vai; "me" là chính bot. */
  private fields(a: Args, c: Ctx): IssueFields {
    return { title: a.title, description: a.description, status: a.status, assignee: a.assignee === 'me' ? c.actor : a.assignee, priority: a.priority, due: a.due }
  }

  private async list(tx: Tx, a: Args, c: Ctx, table: IssueTable) {
    const members = await spacePeople(tx, c.spaceId)
    const map = table.templateMap
    const colName = (role: IssueColumnRole) => table.columns.find((x) => x.id === map.columns[role])!.name
    const byName: Filter[] = []
    if (str(a.assignee)) byName.push({ column: colName('assignee'), op: 'is', value: str(a.assignee) })
    if (str(a.priority)) byName.push({ column: colName('priority'), op: 'is', value: str(a.priority) })
    const filters = filtersFromNames(table.columns, byName, { members })
    const roles = Array.isArray(a.status) ? a.status : []
    if (roles.some((r) => !ISSUE_STATUS_ROLES.includes(r as IssueStatusRole))) bad(`status chỉ nhận: ${ISSUE_STATUS_ROLES.join(', ')}.`)
    if (roles.length) filters.push({ column: map.columns.status, op: 'any_of', value: roles.map((r) => map.statuses[r as IssueStatusRole]) })
    const page = await queryRows(tx, table, {
      filters, sort: [], search: str(a.search) || undefined, cursor: str(a.cursor) || undefined, limit: typeof a.limit === 'number' ? a.limit : DEFAULT_LIMIT,
    }, { viewerId: c.actor, today: todayIn(DEFAULT_TIMEZONE) }, TABLE_LIMITS.pageBot)
    // Mô tả chỉ đọc qua get_issue.
    const issues = page.rows.map((r) => { const { description: _omit, table: _table, ...rest } = issueView(table, r, members); return rest })
    return { table: table.name, issues, total: page.total, nextCursor: page.nextCursor }
  }
}
