// GĐ 4: thủ tục tables.work.*. Quyền kiểm ở đây, ghi bằng kết nối hệ thống (aris_app không ghi được issue_work), rồi mới gọi runtime.
// Runtime vắng thì vẫn thành công: vòng quét của nó nhặt phần còn lại.
import { ORPCError } from '@orpc/server'
import { and, desc, eq, isNotNull, isNull } from 'drizzle-orm'
import {
  getRow, getTable, IssueWorkError, issueWorkById, issueWorkStatus, publishIssueWork, readIssueSnapshot, requestIssueWorkStop, schema, startIssueWork,
  withTenant, type IssueWork, type Tx,
} from '@aris/db'
import type { IssueWorkReason, IssueWorkView } from '@aris/contracts/issues'
import { spaceOf } from './approvals.ts'
import { sendableBot, type UserCtx } from './send.ts'

type Ctx = UserCtx & { orgId: string }
const gone = () => new ORPCError('NOT_FOUND', { message: 'Không tìm thấy việc nền.' })
const forbidden = (message: string) => new ORPCError('FORBIDDEN', { message })
const inTenant = <T>(c: Ctx, fn: (tx: Tx) => Promise<T>) => withTenant(c.deps.appDb, c.tenant, fn)

/** Bảng Issues người này thấy (RLS), chưa lưu trữ. */
async function issuesTable(tx: Tx, tableId: string) {
  const t = await getTable(tx, tableId)
  if (t?.template !== 'issues') throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy bảng.' })
  return t
}

/** Việc nền của space người gọi đang ở; ngoài space thì NOT_FOUND. */
async function ownSpaceWork(c: Ctx, workId: string): Promise<{ work: IssueWork; admin: boolean }> {
  const work = await issueWorkById(c.deps.systemDb, workId)
  if (!work) throw gone()
  const { admin } = await spaceOf(c, work.spaceId).catch(() => { throw gone() })
  return { work, admin }
}

const tell = (c: Ctx, path: 'kick' | 'stop', body: unknown) =>
  c.deps.runtime.internal(`issue-work/${path}`, body).catch((e: Error) => console.error(`[issue-work] chưa gọi được runtime (${path}):`, e.message))

async function open(c: Ctx, p: { issueId: string; botId: string; title: string; description: string; tainted?: boolean }) {
  await inTenant(c, (tx) => sendableBot(tx, c, p.botId))
  const w = await c.deps.systemDb.transaction((tx) => startIssueWork(tx, c.deps.env.masterKey, { ...p, userId: c.user.id }))
    .catch((e: unknown) => {
      if (!(e instanceof IssueWorkError)) throw e
      const code = e.code === 'ALREADY_OPEN' ? 'CONFLICT' : e.code === 'BOT_UNAVAILABLE' ? 'PRECONDITION_FAILED' : e.code === 'INVALID' ? 'BAD_REQUEST' : 'NOT_FOUND'
      throw new ORPCError(code, { message: e.message })
    })
  await tell(c, 'kick', { spaceId: w.spaceId })
  return { id: w.id, threadId: w.threadId }
}

export async function startWork(c: Ctx, input: { tableId: string; rowId: string; botId: string; title: string; description: string }) {
  await inTenant(c, async (tx) => {
    await issuesTable(tx, input.tableId)
    if (!(await getRow(tx, input.tableId, input.rowId))) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy issue.' })
  })
  return open(c, { issueId: input.rowId, botId: input.botId, title: input.title, description: input.description })
}

export async function listWork(c: Ctx, input: { tableId: string; rowIds?: string[] }): Promise<IssueWorkView[]> {
  return inTenant(c, async (tx) => {
    await issuesTable(tx, input.tableId)
    const got = await issueWorkStatus(tx, c.deps.env.masterKey, input)
    // Cả bảng (thẻ Kanban) chỉ cần tình trạng: chữ kết quả chỉ đi theo lời hỏi từng dòng (ngăn dòng).
    return input.rowIds ? got : got.map((w) => ({ ...w, result: null }))
  })
}

export async function stopWork(c: Ctx, input: { workId: string }): Promise<{ ok: true }> {
  const { work, admin } = await ownSpaceWork(c, input.workId)
  const self = work.requestedBy === c.user.id
  if (!self && !admin) {
    const [b] = await c.deps.systemDb.select({ ownerId: schema.bot.ownerId }).from(schema.bot).where(eq(schema.bot.id, work.botId))
    if (b?.ownerId !== c.user.id) throw forbidden('Chỉ người giao việc, chủ bot hoặc quản trị space dừng được.')
  }
  // Người giao tự dừng thì không cần báo lại cho chính họ (runtime đọc 'self_stopped' rồi ghi 'stopped').
  await requestIssueWorkStop(c.deps.systemDb, { workId: work.id, reason: (self ? 'self_stopped' : 'stopped') as IssueWorkReason })
  await tell(c, 'stop', { workId: work.id })
  return { ok: true }
}

export async function rerunWork(c: Ctx, input: { workId: string }) {
  const { work } = await ownSpaceWork(c, input.workId)
  if (work.requestedBy !== c.user.id) throw forbidden('Chỉ người giao việc chạy lại được.')
  const snapshot = await readIssueSnapshot(c.deps.systemDb, c.deps.env.masterKey, work.id)
  if (!snapshot) throw gone()
  // Lượt cũ đã nhiễm (bot mở từ chat, chữ chưa ai đọc lại) thì lượt chạy lại cũng vậy.
  const [old] = await c.deps.systemDb.select({ tainted: schema.run.tainted }).from(schema.run).where(eq(schema.run.id, work.runId))
  return open(c, { issueId: work.rowId, botId: work.botId, ...snapshot, tainted: !!old?.tainted })
}

export async function publishWork(c: Ctx, input: { workId: string }): Promise<{ ok: true }> {
  const { work } = await ownSpaceWork(c, input.workId)
  if (work.requestedBy !== c.user.id) throw forbidden('Chỉ người giao việc đăng được kết quả.')
  await publishIssueWork(c.deps.systemDb, { workId: work.id, userId: c.user.id })
  return { ok: true }
}

/** Sau một lần ghi bảng: có việc vừa bị đặt dấu dừng thì gọi runtime xử lý ngay. */
export async function kickStopped(c: Ctx, tableId: string): Promise<void> {
  const [w] = await c.deps.systemDb.select({ spaceId: schema.issueWork.spaceId }).from(schema.issueWork)
    .where(and(eq(schema.issueWork.tableId, tableId), isNull(schema.issueWork.endedAt), isNotNull(schema.issueWork.stopRequestedAt))).limit(1)
  if (w) await tell(c, 'kick', { spaceId: w.spaceId })
}

/** Issue của một cuộc việc nền, cho đầu trang chat. Người gọi đã kiểm cuộc này là của mình. */
export async function workOfThread(c: UserCtx, threadId: string) {
  const W = schema.issueWork
  const [w] = await c.deps.systemDb.select({ id: W.id, tableId: W.tableId, rowId: W.rowId }).from(W).where(eq(W.threadId, threadId)).orderBy(desc(W.createdAt)).limit(1)
  if (!w) return undefined
  const snap = await readIssueSnapshot(c.deps.systemDb, c.deps.env.masterKey, w.id)
  return { tableId: w.tableId, rowId: w.rowId, title: snap?.title ?? '' }
}
