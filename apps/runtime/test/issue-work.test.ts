// GĐ 4 đợt 2: bộ chạy việc nền (trần, đóng việc, dừng), hạn một lượt và chạm trần, trên Postgres thật với supervisor giả.
import { randomBytes } from 'node:crypto'
import { and, eq, isNull } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import {
  createDb, createRows, createTable, getRow, getTable, issueWorkById, markReadPrivate, newWrappedSpaceKey, requestIssueWorkStop, runMigrations, schema,
  startIssueWork, TURN_LIMIT_MARK, updateRow, type Db, type IssueTable,
} from '@aris/db'
import { WORK_DENIED } from '../src/approvals/work-policy.ts'
import { handleMemoryCall } from '../src/memory.ts'
import { IssueWorkRunner } from '../src/issue-work.ts'
import { groupSession, personSession, privateSession } from '../src/session-key.ts'
import { Projector, TURN_TIMEOUT_ERROR } from '../src/projector.ts'
import type { PromptInput } from '../src/supervisor.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>, p: Projector, runner: IssueWorkRunner
let sent: PromptInput[] = [], cancelled: string[] = []
let tableId: string
let live = new Set<string>()
let onPrompt: (x: PromptInput) => Promise<void>

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values([{ id: 'u1', name: 'Lan', email: 'u1@x.vn' }, { id: 'u2', name: 'Minh', email: 'u2@x.vn' }])
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 's1', ownerId: 'u1' })
  await db.insert(schema.member).values(['u1', 'u2'].map((u) => ({ id: `m-${u}`, organizationId: 'o1', userId: u, role: 'member' })))
  await db.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }, { spaceId: 's1', userId: 'u2', orgId: 'o1', role: 'member' }])
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.bot).values(['b1', 'b2', 'b3', 'b4'].map((id) => ({ id, orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: id })))
  tableId = (await db.transaction((tx) => createTable(tx, { orgId: 'o1', spaceId: 's1', name: 'Issues', template: 'issues', actor: 'user:u1' }))).id
})
afterAll(async () => { await end(); await t.drop() })

beforeEach(async () => {
  await db.delete(schema.notification); await db.delete(schema.issueWork)
  await db.delete(schema.thread)
  sent = []; cancelled = []; live = new Set()
  onPrompt = async (x) => { sent.push(x) }
  p = new Projector(db, master)
  runner = newRunner()
  await runner.recover()
  p.onFinish((id, status, error) => runner.onRunEnd(id, status, error))
  p.onCard((id) => { void runner.onPark(id) })
})

/** Bộ chạy của một tiến trình mới, chưa khôi phục. */
function newRunner() {
  return new IssueWorkRunner({
    db, master, projector: { hasLiveSubagents: (id) => live.has(id), cancelRun: (id, n) => p.cancelRun(id, n), endParked: (id, n) => p.endParked(id, n), failRun: (id, n) => p.failRun(id, n) },
    supervisor: () => ({ prompt: (x) => onPrompt(x), cancel: async (s) => { cancelled.push(s); return { liveSubagents: 0, failedStale: 0 } }, memoryChanged: () => {} }),
    parking: { cancelParked: async () => {} }, budgetParking: { cancel: async () => false },
  })
}

const map = async () => ((await getTable(db, tableId)) as IssueTable).templateMap
async function start(botId = 'b1', userId = 'u1') {
  const m = await map()
  const [rowId] = await db.transaction((tx) => createRows(tx, { tableId, actor: 'user:u1', rows: [{ [m.columns.title]: 'việc' }] }))
  const w = await db.transaction((tx) => startIssueWork(tx, master, { issueId: rowId!, botId, userId, title: 'việc' }))
  return { ...w, rowId: rowId! }
}
type W = Awaited<ReturnType<typeof start>>
const statusOf = async (w: W) => { const m = await map(); const v = (await getRow(db, tableId, w.rowId))!.values[m.columns.status]; return Object.entries(m.statuses).find(([, id]) => id === v)?.[0] }
const work = async (w: W) => (await issueWorkById(db, w.id))!
const run = (w: W, set: Partial<typeof schema.run.$inferInsert>) => db.update(schema.run).set(set).where(eq(schema.run.id, w.runId))
const notes = () => db.select().from(schema.notification).where(eq(schema.notification.type, 'issue.work_done'))
const sentIds = () => sent.map((x) => x.runId)
/** Kết thúc lượt như projector: ghi trạng thái rồi gọi người nghe. */
async function finish(w: W, status: 'completed' | 'failed' | 'cancelled', error?: string) {
  await run(w, { status, error: error ? { message: error } : null, endedAt: new Date() })
  await runner.onRunEnd(w.runId, status, error)
}

test('việc thứ 4 của một bot và thứ 11 của một space phải chờ; một việc xong hoặc đỗ thì việc kế chạy', async () => {
  const b1: W[] = []
  for (let i = 0; i < 4; i++) b1.push(await start('b1'))
  await runner.kick('s1')
  expect(sentIds()).toEqual(b1.slice(0, 3).map((w) => w.runId))
  expect(sent[0]).toMatchObject({ mode: 'queue', botId: `b1+${b1[0]!.threadId}` })
  expect(sent[0]!.text).toContain('Việc nền')
  await run(b1[0]!, { status: 'parked' })
  await runner.kick('s1')
  expect(sentIds()).toEqual(b1.map((w) => w.runId))
  // 3 đang chạy của b1 (một đang đỗ), thêm b2, b3 cho đủ 10
  const more: W[] = []
  for (const bot of ['b2', 'b2', 'b2', 'b3', 'b3', 'b3', 'b4', 'b4']) more.push(await start(bot))
  await runner.kick('s1')
  expect(sent).toHaveLength(4 + 7)
  await finish(b1[1]!, 'completed')
  expect(sent).toHaveLength(4 + 8)
})

test('lượt đang chờ thẻ không chiếm chỗ: thẻ mở thì việc kế chạy ngay', async () => {
  const all: W[] = []
  for (let i = 0; i < 4; i++) all.push(await start('b1'))
  await runner.kick('s1')
  expect(sent).toHaveLength(3)
  await run(all[0]!, { status: 'running' })
  await p.postCard('b1', all[0]!.runId, { kind: 'tool-approval', id: 'card-1', botId: 'b1', tool: 'shell', summary: 'x', source: 'mode', state: 'waiting' })
  await vi.waitFor(() => expect(sentIds()).toEqual(all.map((w) => w.runId)))
})

test('đóng việc khoá bảng trước, không khoá chéo với đường ghi bảng', async () => {
  const w = await start()
  await runner.kick('s1')
  await run(w, { status: 'completed' })
  let closing!: Promise<void>
  const writer = db.transaction(async (tx) => {
    await tx.select({ id: schema.dataTable.id }).from(schema.dataTable).where(eq(schema.dataTable.id, tableId)).for('update')
    closing = runner.onRunEnd(w.runId, 'completed')
    closing.catch(() => {})
    await new Promise((r) => setTimeout(r, 300))
    await requestIssueWorkStop(tx, { workId: w.id, reason: 'issue_cancelled' })
  })
  await writer
  await closing
  expect((await work(w)).state).toBe('done')
})

test('xong thì Chờ xem, báo người bấm đúng một lần, tiêu đề không có tên issue', async () => {
  const w = await start('b1', 'u2')
  await runner.kick('s1')
  expect((await work(w)).startedAt).not.toBeNull()
  await run(w, { status: 'running' })
  await finish(w, 'completed')
  await runner.onRunEnd(w.runId, 'completed')
  expect(await work(w)).toMatchObject({ state: 'done', reason: null })
  expect(await statusOf(w)).toBe('in_review')
  const n = await notes()
  expect(n).toHaveLength(1)
  expect(n[0]).toMatchObject({ userId: 'u2', link: `/app/b1?work=${w.threadId}` })
  expect(n[0]!.title).not.toContain('việc nền của issue')
})

test.each([
  ['chạm 150 lần gọi', 'completed', `lỗi ${TURN_LIMIT_MARK}`, 'done', 'turn_limit', 'in_review'],
  ['quá 60 phút', 'failed', TURN_TIMEOUT_ERROR, 'done', 'timeout', 'in_review'],
  ['lỗi', 'failed', 'model hỏng', 'failed', 'error', 'todo'],
  ['runtime mất', 'failed', 'runtime đã khởi động lại giữa lượt', 'failed', 'runtime_lost', 'todo'],
  ['dừng', 'cancelled', undefined, 'cancelled', 'stopped', 'todo'],
  ['thẻ bị từ chối hết', 'cancelled', 'Thao tác chờ duyệt không được duyệt nên chưa chạy.', 'cancelled', 'denied', 'todo'],
  ['hết hạn ngân sách', 'cancelled', 'Đã huỷ vì chờ ngân sách quá 7 ngày.', 'failed', 'budget_expired', 'todo'],
] as const)('lượt kết thúc: %s', async (_name, status, error, state, reason, issue) => {
  const w = await start()
  await runner.kick('s1')
  await finish(w, status, error)
  expect(await work(w)).toMatchObject({ state, reason })
  expect(await statusOf(w)).toBe(issue)
  expect(await notes()).toHaveLength(1)
})

test('người tự đổi trạng thái trước khi xong thì không bị ghi đè; kết quả riêng tư theo cờ của lượt', async () => {
  const w = await start()
  await runner.kick('s1')
  const m = await map()
  await db.transaction((tx) => updateRow(tx, { tableId, rowId: w.rowId, values: { [m.columns.status]: m.statuses.done }, actor: 'user:u1', master, chain: null, originRoutineId: null }))
  await markReadPrivate(db, [w.runId])
  await finish(w, 'completed')
  expect(await statusOf(w)).toBe('done')
  expect(await work(w)).toMatchObject({ state: 'done', resultPrivate: true })
})

test('còn agent con thì chưa đóng', async () => {
  const w = await start()
  await runner.kick('s1')
  live.add(w.runId)
  await finish(w, 'completed')
  expect((await work(w)).state).toBe('open')
  live.delete(w.runId)
  await runner.onRunEnd(w.runId, 'completed')
  expect((await work(w)).state).toBe('done')
})

test('người rời space khi đang xếp hàng thì không chạy, việc bị huỷ', async () => {
  const w = await start('b1', 'u2')
  await db.delete(schema.spaceMember).where(and(eq(schema.spaceMember.spaceId, 's1'), eq(schema.spaceMember.userId, 'u2')))
  try {
    await runner.kick('s1')
    expect(sent).toEqual([])
    expect(await work(w)).toMatchObject({ state: 'cancelled', reason: 'person_left' })
    expect(await statusOf(w)).toBe('todo')
  } finally { await db.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u2', orgId: 'o1', role: 'member' }) }
})

test('dừng: đang xếp hàng thì huỷ ngay; đang chạy thì huỷ phiên; người bấm tự dừng không nhận báo', async () => {
  const a = await start(), b = await start()
  await runner.kick('s1')
  await run(b, { status: 'running' })
  await runner.stop(a.id, 'self_stopped')
  expect(await work(a)).toMatchObject({ state: 'cancelled', reason: 'stopped' })
  expect(await notes()).toHaveLength(0)
  await requestIssueWorkStop(db, { workId: b.id, reason: 'issue_cancelled' })
  await runner.sweep()
  expect(cancelled).toEqual([`b1+${b.threadId}`])
  await finish(b, 'cancelled')
  expect(await work(b)).toMatchObject({ state: 'cancelled', reason: 'issue_cancelled' })
  expect(await notes()).toHaveLength(1)
})

test('sweep đóng việc mà lượt đã kết thúc ngoài projector; recover gửi lại đúng lượt chưa chạy', async () => {
  const a = await start(), b = await start()
  await runner.kick('s1')
  await run(a, { status: 'cancelled' })
  await run(b, { status: 'queued' })
  sent = []
  await runner.recover()
  expect(sentIds()).toEqual([b.runId])
  await runner.sweep()
  expect((await work(a)).state).toBe('cancelled')
  expect((await db.select().from(schema.issueWork).where(isNull(schema.issueWork.endedAt)))).toHaveLength(1)
})

test('hạn một lượt: việc nền 59 phút không cắt, 61 cắt, 80 phút có 30 phút chờ thẻ không cắt; lượt thường vẫn 10 phút', async () => {
  const w = await start()
  const ago = (min: number) => new Date(Date.now() - min * 60_000)
  const late = async () => (await p.runningLongerThan(10 * 60_000)).map((r) => r.id)
  await run(w, { status: 'running', startedAt: ago(59) }); expect(await late()).not.toContain(w.runId)
  await run(w, { startedAt: ago(61) }); expect(await late()).toContain(w.runId)
  await run(w, { startedAt: ago(80) })
  const [m] = await db.select().from(schema.message).where(eq(schema.message.runId, w.runId))
  await db.insert(schema.waitingCard).values({ messageId: m!.id, orgId: 'o1', spaceId: 's1', threadId: w.threadId, botId: 'b1', runId: w.runId, assigneeUserId: 'u1', kind: 'tool-approval', createdAt: ago(60), closedAt: ago(30), expiresAt: ago(-60) })
  expect(await late()).not.toContain(w.runId)
  await run(w, { trigger: 'user', startedAt: ago(11) }); expect(await late()).toContain(w.runId)
})

test('chạm trần lượt gọi: việc nền completed, không skipped, giữ dấu; lượt Theo dõi vẫn lặng lẽ', async () => {
  const w = await start()
  await runner.kick('s1')
  await run(w, { status: 'running' })
  await p.failRun(w.runId, `x ${TURN_LIMIT_MARK}`)
  const [r] = await db.select().from(schema.run).where(eq(schema.run.id, w.runId))
  expect(r).toMatchObject({ status: 'completed', skipped: false })
  expect(JSON.stringify(r!.error)).toContain(TURN_LIMIT_MARK)
  expect(await work(w)).toMatchObject({ state: 'done', reason: 'turn_limit' })
  const other = await start()
  await run(other, { status: 'running', trigger: 'routine' })
  await p.failRun(other.runId, `x ${TURN_LIMIT_MARK}`)
  expect((await db.select().from(schema.run).where(eq(schema.run.id, other.runId)))[0]).toMatchObject({ status: 'completed', skipped: true, error: null })
})

// ── Trí nhớ: dòng "Việc nền đang chạy" và việc nền không ghi trí nhớ ───────

const memory = async (session: ReturnType<typeof privateSession>, tool = 'memory.durable', args: Record<string, unknown> = {}, runId?: string) =>
  handleMemoryCall({ db, master }, 'space:s1', { type: 'computer.call', callId: 'c', botId: 'b1', session, tool, args, runId } as never)
const durable = async (session: ReturnType<typeof privateSession>) => JSON.parse((await memory(session)).text) as { text: string; key: string; empty: boolean }

test('phiên riêng của người giao thấy việc đang chạy; người khác, nhóm, phiên việc nền thì không; hết việc thì khối như cũ', async () => {
  const [mine] = await db.insert(schema.thread).values({ orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u1', kind: 'bot' }).returning()
  const [theirs] = await db.insert(schema.thread).values({ orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u2', kind: 'bot' }).returning()
  const before = await durable(privateSession('b1'))
  const beforeOther = await durable(personSession('b1', theirs!.id))
  const w = await start('b1', 'u1')
  const own = await durable(privateSession('b1'))
  expect(own.text).toContain('Việc nền đang chạy: "việc"')
  expect(own.empty).toBe(false)
  expect(own.key).not.toBe(before.key)
  expect(await durable(personSession('b1', theirs!.id))).toEqual(beforeOther)
  expect((await durable(groupSession('b1', mine!.id))).text).not.toContain('Việc nền')
  expect((await durable(personSession('b1', w.threadId))).text).not.toContain('Việc nền')
  await finish(w, 'completed')
  expect(await durable(privateSession('b1'))).toEqual(before)
})

test('lượt việc nền không ghi, không quên trí nhớ, kể cả khi cửa duyệt bị đi vòng', async () => {
  const w = await start('b1', 'u1')
  for (const tool of ['memory.remember', 'memory.save_shared_memory', 'memory.forget_memory', 'memory.forget_topic', 'memory.open_work_update']) {
    const r = await memory(personSession('b1', w.threadId), tool, { text: 'x', topic: 'x', id: 'x' }, w.runId)
    expect(r).toMatchObject({ ok: false })
    expect(r.text).toBe(`[DENIED] ${WORK_DENIED}`)
  }
})

// ── Tin nhắn thêm không chạy trước việc chưa gửi ──────────────────────────
async function follow(w: W, id: string): Promise<PromptInput> {
  await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: w.threadId, botId: 'b1', userId: 'u1', status: 'waiting' })
  return { botId: personSession('b1', w.threadId), runId: id, text: id, mode: 'queue' }
}
const statusRun = async (id: string) => (await db.select().from(schema.run).where(eq(schema.run.id, id)))[0]!.status

test('tin nhắn thêm khi việc còn xếp hàng: giữ lại, gửi ngay sau việc; việc đã gửi thì không giữ', async () => {
  const w = await start()
  const f = await follow(w, 'f1')
  expect(await runner.hold(f)).toBe(true)
  expect(sent).toEqual([])
  await runner.kick('s1')
  await vi.waitFor(() => expect(sentIds()).toEqual([w.runId, 'f1']))
  expect(await runner.hold(await follow(w, 'f2'))).toBe(false)
  await finish(w, 'completed')
  expect(sentIds()).toEqual([w.runId, 'f1'])
})

test('dừng việc chưa gửi: tin đang giữ bị huỷ, không chạy', async () => {
  const w = await start()
  expect(await runner.hold(await follow(w, 'f3'))).toBe(true)
  await runner.stop(w.id, 'stopped')
  expect(await statusRun('f3')).toBe('cancelled')
  expect(sent).toEqual([])
})

test('khởi động lại: tin chờ của việc chưa chạy không được xếp trước việc', async () => {
  const w = await start()
  await runner.kick('s1')
  await run(w, { status: 'queued' })
  const f = await follow(w, 'f4'), other = { ...f, runId: 'khac' }
  sent = []
  expect(await runner.recover([f, other])).toEqual([other])
  await vi.waitFor(() => expect(sentIds()).toEqual([w.runId, 'f4']))
})

test('gửi tin đang giữ bị lỗi: chỉ tin đó lỗi, việc vẫn tính là đã gửi và tin sau vẫn đi', async () => {
  const w = await start()
  expect(await runner.hold(await follow(w, 'loi'))).toBe(true)
  expect(await runner.hold(await follow(w, 'sau'))).toBe(true)
  onPrompt = async (x) => { if (x.runId === 'loi') throw new Error('runner hỏng'); sent.push(x) }
  await runner.kick('s1')
  await vi.waitFor(() => expect(sentIds()).toEqual([w.runId, 'sau']))
  expect((await work(w)).startedAt).not.toBeNull()
  expect(await statusRun('loi')).toBe('failed')
})

test('việc đang trên đường gửi: tin mới vẫn được giữ, giữ đúng thứ tự', async () => {
  const w = await start()
  expect(await runner.hold(await follow(w, 't1'))).toBe(true)
  let release!: () => void
  const gate = new Promise<void>((r) => { release = r })
  onPrompt = async (x) => { sent.push(x); if (x.runId === w.runId) await gate }
  await runner.kick('s1')
  expect(await runner.hold(await follow(w, 't2'))).toBe(true)
  release()
  await vi.waitFor(() => expect(sentIds()).toEqual([w.runId, 't1', 't2']))
  expect(await runner.hold(await follow(w, 't3'))).toBe(false)
})

test('khởi động lại: việc cũ bị đánh lỗi làm việc kế được gửi trước `recover`; việc đó chỉ được gửi một lần', async () => {
  const ws: W[] = []
  for (let i = 0; i < 4; i++) ws.push(await start('b1'))
  // Tiến trình trước: ba việc đang chạy, việc thứ tư chờ chỗ.
  for (const w of ws.slice(0, 3)) {
    await db.update(schema.issueWork).set({ startedAt: new Date() }).where(eq(schema.issueWork.id, w.id))
    await run(w, { status: 'running', startedAt: new Date() })
  }
  runner = newRunner()
  await p.failRunningAfterRestart('runtime đã khởi động lại giữa lượt')
  await runner.recover()
  expect(sentIds()).toEqual([ws[3]!.runId])
})
