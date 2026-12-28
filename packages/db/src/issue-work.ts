// GĐ 4 đợt 2: việc nền của issue. Ghi bằng kết nối hệ thống (RLS không cho aris_app ghi); đọc tình trạng qua hàm aris_issue_work_status.
import { and, asc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm'
import { ISSUE_WORK_LIMITS, type IssueWorkReason, type IssueWorkView } from '@aris/contracts/issues'
import { setRunTitle } from './activity.ts'
import { keyFor } from './approvals.ts'
import type { Db } from './client.ts'
import { open, seal } from './crypto.ts'
import { appendEvent } from './events.ts'
import { appendMessage } from './messages.ts'
import { replaceRunPrompt } from './run-prompts.ts'
import { bot, dataTable, dataTableRow, issueWork, run, thread } from './schema/app.ts'
import { user } from './schema/auth.ts'
import type { Tx } from './tenant.ts'
import { updateRow } from './tables/write.ts'
import { createWorkThread } from './threads.ts'

export type IssueWork = typeof issueWork.$inferSelect
export type IssueWorkErrorCode = 'NOT_FOUND' | 'ALREADY_OPEN' | 'BOT_UNAVAILABLE' | 'INVALID'
export class IssueWorkError extends Error {
  constructor(readonly code: IssueWorkErrorCode, message: string, readonly data: { by?: string } = {}) {
    super(message)
    this.name = 'IssueWorkError'
  }
}

export interface IssueSnapshot { title: string; description: string }
const snapshotAad = (id: string, spaceId: string) => `issue_work:${id}:${spaceId}`
const resultAad = (id: string, spaceId: string) => `issue_work:${id}:${spaceId}:result`

/** Nguồn nhiễm của lượt mở từ tool: nội dung lấy từ bảng, chưa ai đọc lại. */
const TABLE_TAINT = 'bảng dữ liệu'

/** null: người này còn trong space của bot và bot chạy nền được. */
export async function issueWorkBlocker(db: Db | Tx, p: { userId: string; botId: string }): Promise<'person_left' | 'bot_unavailable' | null> {
  const [b] = await (db as Db).select({ spaceId: bot.spaceId, engine: bot.engine, archivedAt: bot.archivedAt, deletedAt: bot.deletedAt }).from(bot).where(eq(bot.id, p.botId))
  if (!b || b.archivedAt || b.deletedAt || b.engine === 'agent') return 'bot_unavailable'
  const got = await (db as Db).execute(sql`SELECT 1 FROM space s JOIN member om ON om.organization_id = s.org_id AND om.user_id = ${p.userId} WHERE s.id = ${b.spaceId} AND (s.owner_id = ${p.userId} OR EXISTS (SELECT 1 FROM space_member m WHERE m.space_id = s.id AND m.user_id = ${p.userId}))`)
  return got.rows.length ? null : 'person_left'
}

function promptOf(p: { table: string; rowId: string } & IssueSnapshot): string {
  return [
    `Việc nền từ bảng "${p.table}", mã issue ${p.rowId}.`,
    `Tiêu đề: ${p.title}`,
    ...(p.description ? [`Mô tả:\n${p.description}`] : []),
    'Cách làm:',
    `- Làm việc trong thư mục work/${p.rowId}/ trên máy.`,
    '- Câu trả lời cuối của bạn là kết quả của việc này, viết đủ để đọc một mình.',
    '- Cả space có thể đọc kết quả: không chép ghi chú riêng của người giao.',
    '- Không tự đặt trạng thái Xong: người giao xem rồi đặt.',
  ].join('\n')
}

/** Mở việc nền: thread 'work' mới, lượt `waiting`, dòng issue_work; issue sang Đang làm. `tx` là kết nối hệ thống. */
export async function startIssueWork(tx: Tx, master: Buffer, p: {
  issueId: string; botId: string; userId: string; title: string; description?: string; tainted?: boolean
}): Promise<{ id: string; runId: string; threadId: string; spaceId: string; tableId: string }> {
  const title = p.title.trim(), description = (p.description ?? '').trim()
  if (!title) throw new IssueWorkError('INVALID', 'Tiêu đề không được trống.')
  if (title.length > ISSUE_WORK_LIMITS.titleChars || description.length > ISSUE_WORK_LIMITS.descriptionChars) throw new IssueWorkError('INVALID', 'Tiêu đề hoặc mô tả quá dài.')
  const gone = () => new IssueWorkError('NOT_FOUND', 'Không tìm thấy issue.')
  const [ref] = await tx.select({ tableId: dataTableRow.tableId }).from(dataTableRow).where(eq(dataTableRow.id, p.issueId))
  if (!ref) throw gone()
  // Khoá bảng rồi khoá dòng, cùng thứ tự với đường ghi bảng: hai người bấm cùng lúc thì người sau thấy việc đã mở.
  const [table] = await tx.select().from(dataTable).where(eq(dataTable.id, ref.tableId)).for('update')
  if (!table || table.archivedAt || table.template !== 'issues' || !table.templateMap) throw gone()
  const [row] = await tx.select().from(dataTableRow).where(eq(dataTableRow.id, p.issueId)).for('update')
  if (!row) throw gone()

  const [b] = await tx.select({ spaceId: bot.spaceId, orgId: bot.orgId, name: bot.name }).from(bot).where(eq(bot.id, p.botId))
  if (!b || b.spaceId !== table.spaceId) throw new IssueWorkError('BOT_UNAVAILABLE', 'Bot không thuộc space của issue.')
  const blocked = await issueWorkBlocker(tx, { userId: p.userId, botId: p.botId })
  if (blocked === 'person_left') throw gone()
  if (blocked) throw new IssueWorkError('BOT_UNAVAILABLE', 'Bot đã lưu trữ hoặc chạy bằng CLI trên máy nên không làm nền được.')
  const [busy] = await tx.select({ by: user.name }).from(issueWork).innerJoin(user, eq(user.id, issueWork.requestedBy))
    .where(and(eq(issueWork.rowId, p.issueId), isNull(issueWork.endedAt)))
  if (busy) throw new IssueWorkError('ALREADY_OPEN', `Đang có việc nền do ${busy.by} mở.`, { by: busy.by })

  const th = await createWorkThread(tx, { botId: p.botId, userId: p.userId })
  const [r] = await tx.insert(run).values({
    orgId: b.orgId, spaceId: b.spaceId, threadId: th.id, botId: p.botId, userId: p.userId, startedBy: p.userId,
    trigger: 'work', status: 'waiting', approvalFloor: 'risky', maxModelCalls: ISSUE_WORK_LIMITS.modelCalls,
    ...(p.tainted ? { tainted: true, taintSource: TABLE_TAINT } : {}),
  }).returning({ id: run.id })
  const id = crypto.randomUUID()
  const key = await keyFor(tx, master, b.spaceId)
  await tx.insert(issueWork).values({
    id, orgId: b.orgId, spaceId: b.spaceId, tableId: table.id, rowId: p.issueId, botId: p.botId, threadId: th.id, runId: r!.id, requestedBy: p.userId,
    snapshot: seal(key, JSON.stringify({ title, description } satisfies IssueSnapshot), snapshotAad(id, b.spaceId)),
  })
  const msg = await appendMessage(tx, master, { threadId: th.id, role: 'user', blocks: [{ type: 'text', text: description ? `${title}\n\n${description}` : title }], runId: r!.id, authorId: p.userId })
  await appendEvent(tx, master, { threadId: th.id, runId: r!.id, event: { type: 'thread.message.created', message: msg } })
  await replaceRunPrompt(tx, master, { runId: r!.id, orgId: b.orgId, spaceId: b.spaceId, prompt: { text: promptOf({ table: table.name, rowId: p.issueId, title, description }) } })
  await setRunTitle(tx, master, { runId: r!.id, title: title.slice(0, 120) })

  // Vai trạng thái hay cột Người nhận hỏng thì việc vẫn mở, dòng giữ nguyên phần đó.
  const map = table.templateMap
  const col = (cid: string) => table.columns.find((c) => c.id === cid && !c.archived)
  const values: Record<string, unknown> = {}
  if (col(map.columns.status)?.select?.options.some((o) => o.id === map.statuses.in_progress)) values[map.columns.status] = map.statuses.in_progress
  const assignee = col(map.columns.assignee)
  if (assignee?.person?.bots && !assignee.person.multi && !row.values[assignee.id]) values[assignee.id] = `bot:${p.botId}`
  if (Object.keys(values).length) await updateRow(tx, { tableId: table.id, rowId: row.id, values, actor: `user:${p.userId}`, master, chain: null, originRoutineId: null })
  return { id, runId: r!.id, threadId: th.id, spaceId: b.spaceId, tableId: table.id }
}

export async function readIssueSnapshot(db: Db | Tx, master: Buffer, workId: string): Promise<IssueSnapshot | null> {
  const [w] = await (db as Db).select({ snapshot: issueWork.snapshot, spaceId: issueWork.spaceId }).from(issueWork).where(eq(issueWork.id, workId))
  if (!w) return null
  return JSON.parse(open(await keyFor(db as Tx, master, w.spaceId), w.snapshot, snapshotAad(workId, w.spaceId))) as IssueSnapshot
}

export async function issueWorkById(db: Db | Tx, id: string): Promise<IssueWork | null> {
  const [w] = await (db as Db).select().from(issueWork).where(eq(issueWork.id, id))
  return w ?? null
}

export async function issueWorkOfRun(db: Db | Tx, runId: string): Promise<IssueWork | null> {
  const [w] = await (db as Db).select().from(issueWork).where(eq(issueWork.runId, runId))
  return w ?? null
}

/** Việc còn mở, cũ nhất trước, kèm lượt và thread của nó. */
export async function listOpenIssueWork(db: Db | Tx, p: { spaceId?: string; botId?: string } = {}) {
  return (db as Db).select({
    work: issueWork, runStatus: run.status, runStartedAt: run.startedAt, runError: run.error, runEndReason: run.endReason,
    threadKind: thread.kind, threadUserId: thread.userId, ownerId: bot.ownerId, botName: bot.name,
  }).from(issueWork)
    .innerJoin(run, eq(run.id, issueWork.runId)).innerJoin(thread, eq(thread.id, issueWork.threadId)).innerJoin(bot, eq(bot.id, issueWork.botId))
    .where(and(isNull(issueWork.endedAt), p.spaceId ? eq(issueWork.spaceId, p.spaceId) : undefined, p.botId ? eq(issueWork.botId, p.botId) : undefined))
    .orderBy(asc(issueWork.createdAt), asc(issueWork.id))
}

export async function requestIssueWorkStop(db: Db | Tx, p: { workId: string; reason: IssueWorkReason }): Promise<boolean> {
  const got = await (db as Db).update(issueWork)
    .set({ stopRequestedAt: sql`coalesce(${issueWork.stopRequestedAt}, now())`, stopReason: sql`coalesce(${issueWork.stopReason}, ${p.reason})` })
    .where(and(eq(issueWork.id, p.workId), isNull(issueWork.endedAt))).returning({ id: issueWork.id })
  return got.length > 0
}

/** Đóng đúng một lần. false: việc đã đóng. */
export async function closeIssueWork(tx: Tx, master: Buffer, p: { id: string; state: 'done' | 'failed' | 'cancelled'; reason?: IssueWorkReason | null; result?: string | null }): Promise<boolean> {
  const [w] = await tx.select({ spaceId: issueWork.spaceId, runId: issueWork.runId }).from(issueWork).where(and(eq(issueWork.id, p.id), isNull(issueWork.endedAt))).for('update')
  if (!w) return false
  const [r] = await tx.select({ readPrivate: run.readPrivate }).from(run).where(eq(run.id, w.runId))
  const result = p.result?.slice(0, ISSUE_WORK_LIMITS.resultChars)
  await tx.update(issueWork).set({
    state: p.state, reason: p.reason ?? null, endedAt: new Date(), resultPrivate: r?.readPrivate ?? true,
    result: result ? seal(await keyFor(tx, master, w.spaceId), result, resultAad(p.id, w.spaceId)) : null,
  }).where(eq(issueWork.id, p.id))
  return true
}

/** Chỉ người bấm đăng được kết quả đang riêng tư. */
export async function publishIssueWork(db: Db | Tx, p: { workId: string; userId: string }): Promise<boolean> {
  const got = await (db as Db).update(issueWork).set({ publishedAt: new Date() })
    .where(and(eq(issueWork.id, p.workId), eq(issueWork.requestedBy, p.userId), isNull(issueWork.publishedAt), isNotNull(issueWork.result)))
    .returning({ id: issueWork.id })
  return got.length > 0
}

export async function markReadPrivate(db: Db | Tx, runIds: string[]): Promise<void> {
  if (runIds.length) await (db as Db).update(run).set({ readPrivate: true }).where(inArray(run.id, runIds))
}

interface StatusRow {
  id: string; space_id: string; row_id: string; bot_id: string; bot_name: string; requested_by: string; requested_by_name: string
  state: IssueWorkView['state']; reason: IssueWorkView['reason']; result_private: boolean; published: boolean; result: string | null
  created_at: Date | string; started_at: Date | string | null; ended_at: Date | string | null
}
const iso = (v: Date | string | null) => (v === null ? null : new Date(v).toISOString())

/** Tình trạng việc nền của các dòng, mới nhất trước. `tx` chạy dưới RLS của người xem; runtime (không có người xem) chỉ thấy phần không riêng tư. */
export async function issueWorkStatus(tx: Tx, master: Buffer, p: { tableId: string; rowIds?: string[] }): Promise<IssueWorkView[]> {
  if (p.rowIds && !p.rowIds.length) return []
  const rowIds = p.rowIds ? sql`ARRAY[${sql.join(p.rowIds.map((id) => sql`${id}`), sql`, `)}]::text[]` : sql`NULL::text[]`
  const got = await tx.execute(sql`select * from aris_issue_work_status(${p.tableId}, ${rowIds})`)
  const rows = got.rows as unknown as StatusRow[]
  if (!rows.length) return []
  // RLS chỉ trả dòng của chính người gọi.
  const own = new Map((await tx.select({ id: issueWork.id, threadId: issueWork.threadId }).from(issueWork).where(eq(issueWork.tableId, p.tableId))).map((r) => [r.id, r.threadId]))
  const keys = new Map<string, Buffer>()
  const out: IssueWorkView[] = []
  for (const r of rows) {
    let result: string | null = null
    if (r.result) {
      const key = keys.get(r.space_id) ?? await keyFor(tx, master, r.space_id)
      keys.set(r.space_id, key)
      result = open(key, r.result, resultAad(r.id, r.space_id))
    }
    out.push({
      id: r.id, rowId: r.row_id, botId: r.bot_id, botName: r.bot_name, requestedBy: r.requested_by, requestedByName: r.requested_by_name,
      state: r.state, reason: r.reason, resultPrivate: r.result_private, published: r.published, result,
      createdAt: iso(r.created_at)!, startedAt: iso(r.started_at), endedAt: iso(r.ended_at),
      ...(own.has(r.id) ? { threadId: own.get(r.id)! } : {}),
    })
  }
  return out
}
