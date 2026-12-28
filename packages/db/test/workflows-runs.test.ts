// NC19: DB lần chạy, bước chạy, thẻ duyệt, sự kiện kênh, dọn.
import { randomBytes } from 'node:crypto'
import { eq, isNull, sql } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import type { Graph } from '@aris/contracts/workflows'
import {
  approvalOfStep, channelListeners, decidedApprovalSteps, claimWorkflowEvents, closeApproval, countRealRunsLastHour, countRunning, createDb, createApproval, decideApproval,
  dropApprover, dueStepRuns, finishStepRun, graphOfRun, insertRun, insertStepRun, insertWorkflowEvent, lastTestOutputs, listRuns, lockRun, markWorkflowEvents,
  newWrappedSpaceKey, approvalBindings, openApprovalsFor, outputsOf, parkStepRun, purgeWorkflowData, readStepState, runInput, runMigrations, schema, setRunStatus, stepRunByBotRun,
  stepRunsOf, waitingStepOf, withTenant, writeStepState, WorkflowError, type Db,
} from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
const now = new Date('2026-12-01T10:00:00Z')
const ago = (ms: number) => new Date(now.getTime() - ms)
const DAY = 24 * 3600_000

const step = (id: string, kind: string, config: unknown, name = id) => ({ id, kind, name, config, pos: { x: 0, y: 0 } })
const graph: Graph = {
  steps: [step('s_aaaaaaa1', 'trigger.manual', { fields: [] }, 'Kích hoạt'), step('s_aaaaaaa2', 'approval.request', {}, 'Duyệt bài')] as Graph['steps'],
  edges: [{ from: 's_aaaaaaa1', port: 'next', to: 's_aaaaaaa2' }],
}
const chGraph = (channelId: string): Graph => ({
  steps: [step('s_aaaaaaa1', 'trigger.channel', { channelId, roomId: null, match: { mode: 'any', value: '' }, guestsOnly: true }, 'Tin kênh')] as Graph['steps'], edges: [],
})
type W = typeof schema.workflow.$inferSelect
const wf = async (id: string) => (await sys.select().from(schema.workflow).where(eq(schema.workflow.id, id)))[0]!
const tx = <T>(f: (x: Parameters<Parameters<Db['transaction']>[0]>[0]) => Promise<T>) => sys.transaction(f)
const newRun = async (w: W, o: Partial<Parameters<typeof insertRun>[2]> = {}) =>
  tx((x) => insertRun(x, master, { workflow: w, versionId: 'v1', graphSnapshot: null, mode: 'real', trigger: 'manual', input: { ten: 'Nguyễn Văn Đặc' }, tainted: false, runAs: 'u1', ...o }))

beforeAll(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {}) // log cô lập sự kiện hỏng có chủ đích
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl), a = createDb(t.appUrl); sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values([{ id: 'u1', name: 'Lan', email: 'u1@x.vn' }, { id: 'u2', name: 'Minh', email: 'u2@x.vn' }, { id: 'u3', name: 'Hà', email: 'u3@x.vn' }])
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values([{ id: 's1', orgId: 'o1', name: 'A', ownerId: 'u1' }, { id: 's2', orgId: 'o1', name: 'B', ownerId: 'u1' }])
  await sys.insert(schema.spaceMember).values([
    { spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }, { spaceId: 's1', userId: 'u2', orgId: 'o1', role: 'member' }, { spaceId: 's1', userId: 'u3', orgId: 'o1', role: 'member' }, { spaceId: 's2', userId: 'u1', orgId: 'o1', role: 'owner' }])
  await sys.insert(schema.spaceKey).values([{ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') }, { spaceId: 's2', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's2') }])
  await sys.insert(schema.workflow).values([
    { id: 'w1', orgId: 'o1', spaceId: 's1', name: 'Duyệt bài', draft: graph, createdBy: 'u1' },
    { id: 'w2', orgId: 'o1', spaceId: 's2', name: 'Khác space', draft: graph, createdBy: 'u1' },
    { id: 'w3', orgId: 'o1', spaceId: 's1', name: 'Nghe kênh', draft: graph, createdBy: 'u1', status: 'on', currentVersionId: null },
    { id: 'w4', orgId: 'o1', spaceId: 's1', name: 'Nghe kênh tắt', draft: graph, createdBy: 'u1', status: 'off' }])
  await sys.insert(schema.workflowVersion).values([
    { id: 'v1', orgId: 'o1', spaceId: 's1', workflowId: 'w1', version: 1, graph },
    { id: 'v3', orgId: 'o1', spaceId: 's1', workflowId: 'w3', version: 1, graph: chGraph('ch1') },
    { id: 'v4', orgId: 'o1', spaceId: 's1', workflowId: 'w4', version: 1, graph: chGraph('ch1') }])
  await sys.update(schema.workflow).set({ currentVersionId: 'v3' }).where(eq(schema.workflow.id, 'w3'))
  await sys.update(schema.workflow).set({ currentVersionId: 'v4' }).where(eq(schema.workflow.id, 'w4'))
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

test('insertRun lấy space/org từ workflow, mã hoá input; runInput đọc lại đúng; graphOfRun lấy snapshot hoặc phiên bản', async () => {
  const w = await wf('w2')
  const r = await newRun(w, { versionId: null, graphSnapshot: graph })
  expect(r).toMatchObject({ spaceId: 's2', orgId: 'o1', workflowId: 'w2', status: 'queued', mode: 'real', tainted: false, runAs: 'u1' })
  const [raw] = await sys.select({ i: schema.workflowRun.input }).from(schema.workflowRun).where(eq(schema.workflowRun.id, r.id))
  expect(raw!.i).toBeTruthy(); expect(raw!.i).not.toContain('Nguyễn')
  expect(await tx((x) => runInput(x, master, r))).toEqual({ ten: 'Nguyễn Văn Đặc' })
  expect(await tx((x) => graphOfRun(x, r))).toEqual(graph)
  const r2 = await newRun(await wf('w1'))
  expect(await tx((x) => graphOfRun(x, r2))).toEqual(graph)
  const running = await newRun(w, { status: 'running' })
  expect(running.status).toBe('running'); expect(running.startedAt).not.toBeNull()
})

test('insertRun: dữ liệu quá 64 KB thì LIMIT', async () => {
  const w = await wf('w2')
  await expect(newRun(w, { input: { x: 'a'.repeat(70 * 1024) } })).rejects.toMatchObject({ code: 'LIMIT' })
  expect(await newRun(w).then(() => 'ok').catch((e) => e instanceof WorkflowError)).toBe('ok')
})

test('lockRun: dòng đang bị khoá thì giao dịch khác nhận null (SKIP LOCKED)', async () => {
  const r = await newRun(await wf('w2'))
  let release!: () => void; const hold = new Promise<void>((res) => { release = res })
  let locked!: () => void; const gotLock = new Promise<void>((res) => { locked = res })
  const a = tx(async (x) => { const got = await lockRun(x, r.id); expect(got?.id).toBe(r.id); locked(); await hold })
  await gotLock
  expect(await tx((x) => lockRun(x, r.id))).toBeNull()
  release(); await a
  expect((await tx((x) => lockRun(x, r.id)))?.id).toBe(r.id)
  expect(await tx((x) => lockRun(x, 'khong-co'))).toBeNull()
})

test('insertStepRun tăng seq 1, 2, 3; finishStepRun mã hoá đầu ra; stepRunsOf theo seq', async () => {
  const r = await newRun(await wf('w1'))
  const a = await tx((x) => insertStepRun(x, master, { run: r, stepId: 's_aaaaaaa1', input: { a: 1 } }))
  const b = await tx((x) => insertStepRun(x, master, { run: r, stepId: 's_aaaaaaa2', input: { b: 'đầu vào' } }))
  const c = await tx((x) => insertStepRun(x, master, { run: r, stepId: 's_aaaaaaa2', attempt: 2, input: null }))
  expect([a.seq, b.seq, c.seq]).toEqual([1, 2, 3])
  expect(a).toMatchObject({ status: 'running', attempt: 1, spaceId: 's1', orgId: 'o1' })
  await tx((x) => finishStepRun(x, master, { stepRun: a, status: 'succeeded', port: 'next', output: { kq: 'Đã xong' }, now }))
  const [raw] = await sys.select().from(schema.workflowStepRun).where(eq(schema.workflowStepRun.id, a.id))
  expect(raw).toMatchObject({ status: 'succeeded', port: 'next', endedAt: now }); expect(raw!.output).not.toContain('Đã xong'); expect(raw!.input).not.toContain('"a"')
  const rows = await tx((x) => stepRunsOf(x, master, r))
  expect(rows.map((s) => s.seq)).toEqual([1, 2, 3])
  expect(rows[0]).toMatchObject({ inputData: { a: 1 }, outputData: { kq: 'Đã xong' } })
  expect(rows[1]!.inputData).toEqual({ b: 'đầu vào' }); expect(rows[1]!.outputData).toBeNull()
  await tx((x) => finishStepRun(x, master, { stepRun: b, status: 'failed', errorCode: 'BOT_ERROR', error: 'Bot lỗi', now }))
  expect(await sys.select().from(schema.workflowStepRun).where(eq(schema.workflowStepRun.id, b.id))).toMatchObject([{ status: 'failed', errorCode: 'BOT_ERROR', error: 'Bot lỗi' }])
})

test('parkStepRun rồi dueStepRuns(now) chỉ trả bước tới hạn; hai giao dịch song song không lấy trùng', async () => {
  const r = await newRun(await wf('w1'))
  const mk = async (due: Date | null, reason: 'timer' | 'approval' = 'timer') => {
    const s = await tx((x) => insertStepRun(x, master, { run: r, stepId: 's_aaaaaaa2', input: null }))
    await tx((x) => parkStepRun(x, master, { stepRun: s, reason, dueAt: due, state: { chờ: 'đến giờ' } }))
    return s
  }
  const due1 = await mk(ago(1000)); const due2 = await mk(ago(500)); const later = await mk(new Date(now.getTime() + 60_000)); const noDue = await mk(null, 'approval')
  const got = await tx((x) => dueStepRuns(x, { now, limit: 10 }))
  const ids = got.map((s) => s.id)
  expect(ids).toContain(due1.id); expect(ids).toContain(due2.id); expect(ids).not.toContain(later.id); expect(ids).not.toContain(noDue.id)
  expect(await tx((x) => readStepState(x, master, got.find((s) => s.id === due1.id)!))).toEqual({ chờ: 'đến giờ' })
  // song song: A giữ khoá, B không thấy hai bước ấy
  let release!: () => void; const hold = new Promise<void>((res) => { release = res })
  let first!: (v: string[]) => void; const firstGot = new Promise<string[]>((res) => { first = res })
  const a = tx(async (x) => { first((await dueStepRuns(x, { now, limit: 100 })).map((s) => s.id)); await hold })
  const mine = await firstGot
  const other = await tx((x) => dueStepRuns(x, { now, limit: 100 }))
  expect(mine).toEqual(expect.arrayContaining([due1.id, due2.id]))
  expect(other.filter((s) => mine.includes(s.id))).toEqual([])
  release(); await a
  // finish xoá trạng thái chờ khỏi dueStepRuns
  await tx((x) => finishStepRun(x, master, { stepRun: due1, status: 'succeeded', now }))
  expect((await tx((x) => dueStepRuns(x, { now, limit: 100 }))).map((s) => s.id)).not.toContain(due1.id)
})

test('writeStepState, waitingStepOf, stepRunByBotRun', async () => {
  const r = await newRun(await wf('w1'))
  await sys.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris' })
  await sys.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u1' })
  await sys.insert(schema.run).values({ id: 'br1', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', userId: 'u1' })
  const s = await tx((x) => insertStepRun(x, master, { run: r, stepId: 's_aaaaaaa2', input: null }))
  expect(await tx((x) => waitingStepOf(x, r.id))).toBeNull()
  await tx((x) => parkStepRun(x, master, { stepRun: s, reason: 'bot', dueAt: null, botRunId: 'br1' }))
  await tx((x) => writeStepState(x, master, s, { lần: 2 }))
  const w = await tx((x) => waitingStepOf(x, r.id))
  expect(w).toMatchObject({ id: s.id, waitReason: 'bot' })
  expect(await tx((x) => waitingStepOf(x, r.id, 'bot'))).not.toBeNull()
  expect(await tx((x) => waitingStepOf(x, r.id, 'timer'))).toBeNull()
  expect(await tx((x) => readStepState(x, master, w!))).toEqual({ lần: 2 })
  expect((await tx((x) => stepRunByBotRun(x, 'br1')))?.id).toBe(s.id)
  expect(await tx((x) => stepRunByBotRun(x, 'khong-co'))).toBeNull()
})

test('outputsOf lấy lần thử mới nhất: attempt 1 lỗi, attempt 2 xong', async () => {
  const r = await newRun(await wf('w1'))
  const a1 = await tx((x) => insertStepRun(x, master, { run: r, stepId: 's_aaaaaaa2', input: null }))
  await tx((x) => finishStepRun(x, master, { stepRun: a1, status: 'failed', errorCode: 'OTHER_ERROR', error: 'x', now }))
  const a2 = await tx((x) => insertStepRun(x, master, { run: r, stepId: 's_aaaaaaa2', attempt: 2, input: null }))
  await tx((x) => finishStepRun(x, master, { stepRun: a2, status: 'succeeded', port: 'next', output: { lan: 2 }, now }))
  const t1 = await tx((x) => insertStepRun(x, master, { run: r, stepId: 's_aaaaaaa1', input: null }))
  await tx((x) => finishStepRun(x, master, { stepRun: t1, status: 'succeeded', output: { lan: 1 }, now }))
  const m = await tx((x) => outputsOf(x, master, r))
  expect(Object.fromEntries(m)).toEqual({ s_aaaaaaa2: { lan: 2 }, s_aaaaaaa1: { lan: 1 } })
  // bước chỉ có lần lỗi thì không có đầu ra
  const r2 = await newRun(await wf('w1'))
  const f = await tx((x) => insertStepRun(x, master, { run: r2, stepId: 's_aaaaaaa2', input: null }))
  await tx((x) => finishStepRun(x, master, { stepRun: f, status: 'failed', errorCode: 'OTHER_ERROR', error: 'x', now }))
  expect((await tx((x) => outputsOf(x, master, r2))).size).toBe(0)
})

test('setRunStatus: kết thúc thì đặt endedAt; listRuns lọc và trả bước đang chờ/lỗi', async () => {
  const w = await wf('w1')
  const r1 = await newRun(w); const r2 = await newRun(w); const r3 = await newRun(w, { mode: 'test' })
  const s = await tx((x) => insertStepRun(x, master, { run: r1, stepId: 's_aaaaaaa2', input: null }))
  await tx((x) => parkStepRun(x, master, { stepRun: s, reason: 'approval', dueAt: null }))
  await tx((x) => setRunStatus(x, { runId: r1.id, status: 'waiting', now }))
  await tx((x) => setRunStatus(x, { runId: r2.id, status: 'failed', error: 'Hỏng', now }))
  const [row1] = await sys.select().from(schema.workflowRun).where(eq(schema.workflowRun.id, r1.id))
  const [row2] = await sys.select().from(schema.workflowRun).where(eq(schema.workflowRun.id, r2.id))
  expect(row1).toMatchObject({ status: 'waiting', endedAt: null }); expect(row2).toMatchObject({ status: 'failed', error: 'Hỏng', endedAt: now })
  const all = await tx((x) => listRuns(x, { workflowId: 'w1', limit: 50 }))
  expect(all.find((r) => r.id === r1.id)!.at).toEqual({ stepId: 's_aaaaaaa2', status: 'waiting' })
  expect(all.find((r) => r.id === r2.id)!.at).toBeNull()
  const onlyWaiting = await tx((x) => listRuns(x, { workflowId: 'w1', status: ['waiting'], limit: 50 }))
  expect(onlyWaiting.map((r) => r.id)).toEqual([r1.id])
  const tests = await tx((x) => listRuns(x, { workflowId: 'w1', mode: 'test', limit: 50 }))
  expect(tests.map((r) => r.id)).toEqual([r3.id])
  const page = await tx((x) => listRuns(x, { workflowId: 'w1', limit: 1 }))
  expect(page).toHaveLength(1)
  const older = await tx((x) => listRuns(x, { workflowId: 'w1', before: page[0]!.createdAt, limit: 50 }))
  expect(older.map((r) => r.id)).not.toContain(page[0]!.id)
})

test('countRealRunsLastHour không đếm lần chạy thử; countRunning chỉ đếm running (không queued, waiting)', async () => {
  const w = await wf('w2')
  const real = new Date()
  const base = { real: await tx((x) => countRealRunsLastHour(x, 'w2', real)), run: await tx((x) => countRunning(x, 's2')) }
  await newRun(w); await newRun(w, { mode: 'test' }); await newRun(w, { mode: 'test' })
  await newRun(w, { status: 'running' })
  const old = await newRun(w)
  await sys.update(schema.workflowRun).set({ createdAt: ago(2 * 3600_000) }).where(eq(schema.workflowRun.id, old.id))
  expect(await tx((x) => countRealRunsLastHour(x, 'w2', real))).toBe(base.real + 2)
  // queued (5 lần vừa tạo trừ 1 running) không tính; chỉ 1 running
  expect(await tx((x) => countRunning(x, 's2'))).toBe(base.run + 1)
  const waiting = await newRun(w); await tx((x) => setRunStatus(x, { runId: waiting.id, status: 'waiting', now }))
  const done = await newRun(w); await tx((x) => setRunStatus(x, { runId: done.id, status: 'succeeded', now }))
  expect(await tx((x) => countRunning(x, 's2'))).toBe(base.run + 1)
  const go = await newRun(w); await tx((x) => setRunStatus(x, { runId: go.id, status: 'running', now }))
  expect(await tx((x) => countRunning(x, 's2'))).toBe(base.run + 2)
  expect(await tx((x) => countRunning(x, 'khong-co'))).toBe(0)
})

test('setRunStatus: failed → running xoá endedAt và lỗi cũ', async () => {
  const r = await newRun(await wf('w1'))
  await tx((x) => setRunStatus(x, { runId: r.id, status: 'failed', error: 'Hỏng', now }))
  await tx((x) => setRunStatus(x, { runId: r.id, status: 'running', now }))
  const [row] = await sys.select().from(schema.workflowRun).where(eq(schema.workflowRun.id, r.id))
  expect(row).toMatchObject({ status: 'running', endedAt: null, error: null }); expect(row!.startedAt).not.toBeNull()
})

test('listRuns.at: chạy lại bước lỗi (attempt 1 lỗi, attempt 2 xong) thì at null; running thì null', async () => {
  const w = await wf('w1')
  const r = await newRun(w)
  const a1 = await tx((x) => insertStepRun(x, master, { run: r, stepId: 's_aaaaaaa2', input: null }))
  await tx((x) => finishStepRun(x, master, { stepRun: a1, status: 'failed', errorCode: 'OTHER_ERROR', error: 'x', now }))
  await tx((x) => setRunStatus(x, { runId: r.id, status: 'failed', error: 'x', now }))
  expect((await tx((x) => listRuns(x, { workflowId: 'w1', status: ['failed'], limit: 100 }))).find((v) => v.id === r.id)!.at).toEqual({ stepId: 's_aaaaaaa2', status: 'failed' })
  await tx((x) => setRunStatus(x, { runId: r.id, status: 'running', now }))
  const a2 = await tx((x) => insertStepRun(x, master, { run: r, stepId: 's_aaaaaaa2', attempt: 2, input: null }))
  expect((await tx((x) => listRuns(x, { workflowId: 'w1', status: ['running'], limit: 100 }))).find((v) => v.id === r.id)!.at).toBeNull()
  await tx((x) => finishStepRun(x, master, { stepRun: a2, status: 'succeeded', now }))
  await tx((x) => setRunStatus(x, { runId: r.id, status: 'succeeded', now }))
  expect((await tx((x) => listRuns(x, { workflowId: 'w1', status: ['succeeded'], limit: 100 }))).find((v) => v.id === r.id)!.at).toBeNull()
})

test('listRuns: phân trang bằng con trỏ (before, beforeId) không trùng không sót, kể cả cùng mili giây', async () => {
  await sys.insert(schema.workflow).values({ id: 'wp', orgId: 'o1', spaceId: 's1', name: 'Trang', draft: graph, createdBy: 'u1' })
  const w = await wf('wp')
  const ids: string[] = []
  for (let i = 0; i < 7; i++) ids.push((await newRun(w)).id)
  // ép 4 dòng cùng mili giây, khác micro giây
  await sys.execute(sql`update workflow_run set created_at = '2026-01-01T00:00:00.123456Z'::timestamptz + (random() * 400 || ' microseconds')::interval where id in (${sql.join(ids.slice(0, 4).map((i) => sql`${i}`), sql`, `)})`)
  const seen: string[] = []
  let cur: { before?: Date; beforeId?: string } = {}
  for (let i = 0; i < 10; i++) {
    const page = await tx((x) => listRuns(x, { workflowId: 'wp', limit: 2, ...cur }))
    if (!page.length) break
    seen.push(...page.map((r) => r.id)); const last = page[page.length - 1]!; cur = { before: last.createdAt, beforeId: last.id }
  }
  expect(seen.sort()).toEqual([...ids].sort()); expect(new Set(seen).size).toBe(7)
})

test('lastTestOutputs: đầu ra mới nhất theo bước từ các lần chạy thử, bỏ lần chạy thật', async () => {
  const w = await wf('w1')
  const mk = async (mode: 'real' | 'test', out: unknown) => {
    const r = await newRun(w, { mode }); const s = await tx((x) => insertStepRun(x, master, { run: r, stepId: 's_lasttest', input: null }))
    await tx((x) => finishStepRun(x, master, { stepRun: s, status: 'succeeded', output: out, now })); return r
  }
  await mk('test', { v: 1 }); await new Promise((r) => setTimeout(r, 5)); await mk('test', { v: 2 }); await new Promise((r) => setTimeout(r, 5)); await mk('real', { v: 3 })
  const other = await newRun(w, { mode: 'test' }); const o = await tx((x) => insertStepRun(x, master, { run: other, stepId: 's_lastother', input: null }))
  await tx((x) => finishStepRun(x, master, { stepRun: o, status: 'succeeded', output: { v: 9 }, now }))
  const m = await tx((x) => lastTestOutputs(x, master, 'w1'))
  expect(m.get('s_lasttest')).toEqual({ v: 2 }); expect(m.get('s_lastother')).toEqual({ v: 9 })
})

// ---------- thẻ duyệt ----------
async function approvalFor(approvers: string[], o: { expiresAt?: Date; wfId?: string; bindings?: unknown[] } = {}) {
  const w = await wf(o.wfId ?? 'w1')
  const r = await newRun(w)
  const s = await tx((x) => insertStepRun(x, master, { run: r, stepId: 's_aaaaaaa2', input: null }))
  await tx((x) => parkStepRun(x, master, { stepRun: s, reason: 'approval', dueAt: null }))
  const a = await tx((x) => createApproval(x, master, { stepRun: s, workflowId: w.id, approvers, proposal: 'Đăng bài "Khuyến mãi tháng 12"?', choices: [{ key: 'approve', name: 'Duyệt' }, { key: 'tuchoi', name: 'Từ chối' }], expiresAt: o.expiresAt ?? new Date(Date.now() + DAY), bindings: o.bindings }))
  return { a, s, r }
}

test('decideApproval: người trong danh sách thắng, người thứ hai null, người ngoài danh sách null, thẻ đã đóng null', async () => {
  const { a, s } = await approvalFor(['u1', 'u2'])
  const [raw] = await sys.select().from(schema.workflowApproval).where(eq(schema.workflowApproval.id, a.id))
  expect(raw!.proposal).not.toContain('Khuyến mãi')
  expect(await tx((x) => decideApproval(x, master, { id: a.id, userId: 'u3', choice: 'approve', proposal: null, now }))).toBeNull()
  expect(await tx((x) => decideApproval(x, master, { id: a.id, userId: 'u1', choice: 'khong-co-lua-chon', proposal: null, now }))).toBeNull()
  expect(await tx((x) => decideApproval(x, master, { id: a.id, userId: 'u1', choice: 'approve', proposal: 'Đăng bài "Khuyến mãi" sửa', now }))).toEqual({ stepRunId: s.id })
  expect(await tx((x) => decideApproval(x, master, { id: a.id, userId: 'u2', choice: 'tuchoi', proposal: null, now }))).toBeNull()
  const got = await tx((x) => approvalOfStep(x, master, s.id))
  expect(got).toMatchObject({ decision: 'approve', decidedBy: 'u1', proposalText: 'Đăng bài "Khuyến mãi tháng 12"?', editedText: 'Đăng bài "Khuyến mãi" sửa' })
  expect(got!.decidedAt).toEqual(now)
  // thẻ đã đóng
  const c = await approvalFor(['u1'])
  expect(await tx((x) => closeApproval(x, { stepRunId: c.s.id, reason: 'expired' }))).toBe(true)
  expect(await tx((x) => closeApproval(x, { stepRunId: c.s.id, reason: 'expired' }))).toBe(false) // đã đóng: không đóng lại
  expect(await tx((x) => decideApproval(x, master, { id: c.a.id, userId: 'u1', choice: 'approve', proposal: null, now }))).toBeNull()
  expect((await tx((x) => approvalOfStep(x, master, c.s.id)))!).toMatchObject({ closedReason: 'expired', decision: null, editedText: null })
  expect(await tx((x) => approvalOfStep(x, master, 'khong-co'))).toBeNull()
})

test('hai người quyết cùng lúc: đúng một người thắng', async () => {
  const { a } = await approvalFor(['u1', 'u2'])
  const rs = await Promise.all(['u1', 'u2'].map((u) => tx((x) => decideApproval(x, master, { id: a.id, userId: u, choice: 'approve', proposal: null, now }))))
  expect(rs.filter((r) => r !== null)).toHaveLength(1)
})

test('openApprovalsFor chỉ trả thẻ có userId trong approvers, giải mã đề xuất, kèm thẻ vừa quyết 24 giờ', async () => {
  const one = await approvalFor(['u3']); const other = await approvalFor(['u2'])
  const decided = await approvalFor(['u3'])
  await tx((x) => decideApproval(x, master, { id: decided.a.id, userId: 'u3', choice: 'tuchoi', proposal: null, now: new Date() }))
  const old = await approvalFor(['u3'])
  await tx((x) => decideApproval(x, master, { id: old.a.id, userId: 'u3', choice: 'approve', proposal: null, now: ago(3 * DAY) }))
  const byOther = await approvalFor(['u1', 'u3'])
  await tx((x) => decideApproval(x, master, { id: byOther.a.id, userId: 'u1', choice: 'approve', proposal: 'Bản sửa của Lan', now: new Date() }))
  const closed = await approvalFor(['u3']); await tx((x) => closeApproval(x, { stepRunId: closed.s.id, reason: 'cancelled' }))
  const list = await withTenant(app, { userId: 'u3', orgId: 'o1' }, (x) => openApprovalsFor(x, master, { orgId: 'o1', userId: 'u3' }))
  const ids = list.map((v) => v.id)
  expect(ids).toContain(one.a.id); expect(ids).toContain(decided.a.id)
  expect(ids).not.toContain(other.a.id); expect(ids).not.toContain(old.a.id); expect(ids).not.toContain(closed.a.id)
  const v = list.find((x) => x.id === one.a.id)!
  expect(v).toMatchObject({ workflowId: 'w1', workflowName: 'Duyệt bài', stepName: 'Duyệt bài', runId: one.r.id, proposal: 'Đăng bài "Khuyến mãi tháng 12"?', decision: null, decidedBy: null, decidedAt: null })
  expect(v.choices).toEqual([{ key: 'approve', name: 'Duyệt' }, { key: 'tuchoi', name: 'Từ chối' }])
  expect(list.find((x) => x.id === byOther.a.id)).toMatchObject({ decision: 'approve', decidedBy: { id: 'u1', name: 'Lan' }, proposal: 'Bản sửa của Lan' })
  expect(list.find((x) => x.id === decided.a.id)).toMatchObject({ decision: 'tuchoi', decidedBy: { id: 'u3', name: 'Hà' } })
  // dùng được cả với Db thường (hệ thống)
  expect((await openApprovalsFor(sys, master, { orgId: 'o1', userId: 'u3' })).map((x) => x.id)).toContain(one.a.id)
})

test('openApprovalsFor: tối đa 20 thẻ đã quyết', async () => {
  await sys.delete(schema.workflowApproval)
  for (let i = 0; i < 22; i++) {
    const c = await approvalFor(['u2'])
    await tx((x) => decideApproval(x, master, { id: c.a.id, userId: 'u2', choice: 'approve', proposal: null, now: new Date() }))
  }
  const open = await approvalFor(['u2'])
  const list = await openApprovalsFor(sys, master, { orgId: 'o1', userId: 'u2' })
  expect(list.filter((x) => x.decision !== null)).toHaveLength(20)
  expect(list.map((x) => x.id)).toContain(open.a.id)
})

test('dropApprover bỏ người khỏi thẻ còn mở và trả stepRunId của thẻ hết người duyệt', async () => {
  await sys.delete(schema.workflowApproval)
  const both = await approvalFor(['u1', 'u3']); const solo = await approvalFor(['u3']); const done = await approvalFor(['u3'])
  await tx((x) => decideApproval(x, master, { id: done.a.id, userId: 'u3', choice: 'approve', proposal: null, now }))
  const elsewhere = await approvalFor(['u3'], { wfId: 'w2' })
  const empty = await tx((x) => dropApprover(x, { spaceId: 's1', userId: 'u3' }))
  expect(empty).toEqual([solo.s.id])
  const rows = await sys.select().from(schema.workflowApproval)
  const by = (id: string) => rows.find((r) => r.id === id)!
  expect(by(both.a.id).approvers).toEqual(['u1']); expect(by(solo.a.id).approvers).toEqual([])
  expect(by(done.a.id).approvers).toEqual(['u3']); expect(by(elsewhere.a.id).approvers).toEqual(['u3'])
})

// ---------- sự kiện kênh ----------
test('insertWorkflowEvent mã hoá; claim rồi mark: lần sau không lấy lại', async () => {
  await sys.delete(schema.workflowEvent)
  await tx((x) => insertWorkflowEvent(x, master, { orgId: 'o1', spaceId: 's1', workflowId: 'w1', payload: { text: 'Chào shop' } }))
  await tx((x) => insertWorkflowEvent(x, master, { orgId: 'o1', spaceId: 's1', workflowId: 'w1', payload: { text: 'Giá bao nhiêu?' } }))
  const [raw] = await sys.select().from(schema.workflowEvent)
  expect(raw!.payload).not.toContain('Chào')
  const got = await tx((x) => claimWorkflowEvents(x, master, 10))
  expect(got.map((e) => e.payload)).toEqual([{ text: 'Chào shop' }, { text: 'Giá bao nhiêu?' }])
  expect(got[0]).toMatchObject({ workflowId: 'w1', spaceId: 's1' }); expect(got[0]!.createdAt).toBeInstanceOf(Date)
  expect(await tx((x) => claimWorkflowEvents(x, master, 1))).toHaveLength(1)
  await tx((x) => markWorkflowEvents(x, got.map((e) => e.id), now))
  expect(await tx((x) => claimWorkflowEvents(x, master, 10))).toEqual([])
  await tx((x) => markWorkflowEvents(x, [], now))
})

test('insertWorkflowEvent với sourceKey: cùng (workflow, khoá) chỉ một dòng kể cả đã phát; khoá null không chống trùng; workflow khác vẫn ghi', async () => {
  await sys.delete(schema.workflowEvent)
  const ins = (workflowId: string, sourceKey?: string | null) => tx((x) => insertWorkflowEvent(x, master, { orgId: 'o1', spaceId: 's1', workflowId, payload: { k: sourceKey }, sourceKey }))
  const a = await ins('w1', 'c1:m1')
  expect(typeof a).toBe('number')
  expect(await ins('w1', 'c1:m1')).toBeNull()
  await tx((x) => markWorkflowEvents(x, [a!], now))
  expect(await ins('w1', 'c1:m1')).toBeNull() // đã phát vẫn chặn
  expect(typeof await ins('w2', 'c1:m1')).toBe('number')
  expect(typeof await ins('w1', null)).toBe('number'); expect(typeof await ins('w1', null)).toBe('number')
  expect(await sys.select().from(schema.workflowEvent)).toHaveLength(4)
})

test('claimWorkflowEvents: loại trừ theo id và workflowId, đi tiếp sang sự kiện của workflow khác', async () => {
  await sys.delete(schema.workflowEvent)
  const ids: number[] = []
  for (let i = 0; i < 5; i++) ids.push(await tx((x) => insertWorkflowEvent(x, master, { orgId: 'o1', spaceId: 's1', workflowId: 'w1', payload: { i } }) as Promise<number>))
  const other = await tx((x) => insertWorkflowEvent(x, master, { orgId: 'o1', spaceId: 's1', workflowId: 'w2', payload: { i: 9 } }))
  expect((await tx((x) => claimWorkflowEvents(x, master, 2, { workflowIds: ['w1'] }))).map((e) => e.id)).toEqual([other])
  expect((await tx((x) => claimWorkflowEvents(x, master, 10, { ids: ids.slice(0, 3) }))).map((e) => e.id)).toEqual([ids[3], ids[4], other])
})

test('claimWorkflowEvents: dòng không giải mã được bị cô lập và đánh dấu đã xử lý, không ném cả lô', async () => {
  await sys.delete(schema.workflowEvent)
  await tx((x) => insertWorkflowEvent(x, master, { orgId: 'o1', spaceId: 's1', workflowId: 'w1', payload: { ok: 1 } }))
  await sys.insert(schema.workflowEvent).values({ orgId: 'o1', spaceId: 's1', workflowId: 'w1', payload: 'khong-phai-ban-ma' })
  await tx((x) => insertWorkflowEvent(x, master, { orgId: 'o1', spaceId: 's1', workflowId: 'w1', payload: { ok: 2 } }))
  const got = await tx((x) => claimWorkflowEvents(x, master, 10))
  expect(got.map((e) => e.payload)).toEqual([{ ok: 1 }, { ok: 2 }])
  expect(await sys.select().from(schema.workflowEvent).where(isNull(schema.workflowEvent.dispatchedAt))).toHaveLength(2)
  expect(await tx((x) => claimWorkflowEvents(x, master, 10))).toHaveLength(2) // dòng hỏng đã đánh dấu, không lấy lại; hai dòng tốt chưa mark
})

test('claimWorkflowEvents: lỗi khoá space thì bỏ qua dòng đó, KHÔNG đánh dấu đã xử lý (khôi phục khoá thì lấy lại được)', async () => {
  await sys.delete(schema.workflowEvent)
  await tx((x) => insertWorkflowEvent(x, master, { orgId: 'o1', spaceId: 's2', workflowId: 'w2', payload: { cho: 'khoa' } }))
  await tx((x) => insertWorkflowEvent(x, master, { orgId: 'o1', spaceId: 's1', workflowId: 'w1', payload: { ok: 1 } }))
  const [k] = await sys.select().from(schema.spaceKey).where(eq(schema.spaceKey.spaceId, 's2'))
  await sys.delete(schema.spaceKey).where(eq(schema.spaceKey.spaceId, 's2'))
  try {
    const got = await tx((x) => claimWorkflowEvents(x, master, 10))
    expect(got.map((e) => e.payload)).toEqual([{ ok: 1 }])
    expect(await sys.select().from(schema.workflowEvent).where(isNull(schema.workflowEvent.dispatchedAt))).toHaveLength(2)
  } finally { await sys.insert(schema.spaceKey).values(k!) }
  const again = await tx((x) => claimWorkflowEvents(x, master, 10))
  expect(again.map((e) => e.payload)).toEqual([{ cho: 'khoa' }, { ok: 1 }])
})

test('claimWorkflowEvents: space mất khoá không chặn hàng đợi của space khác (kể cả khi limit nhỏ); lọc tối đa vài vòng', async () => {
  await sys.delete(schema.workflowEvent)
  for (let i = 0; i < 4; i++) await tx((x) => insertWorkflowEvent(x, master, { orgId: 'o1', spaceId: 's2', workflowId: 'w2', payload: { hong: i } }))
  await tx((x) => insertWorkflowEvent(x, master, { orgId: 'o1', spaceId: 's1', workflowId: 'w1', payload: { ok: 1 } }))
  await tx((x) => insertWorkflowEvent(x, master, { orgId: 'o1', spaceId: 's1', workflowId: 'w1', payload: { ok: 2 } }))
  const [k] = await sys.select().from(schema.spaceKey).where(eq(schema.spaceKey.spaceId, 's2'))
  await sys.delete(schema.spaceKey).where(eq(schema.spaceKey.spaceId, 's2'))
  try {
    expect((await tx((x) => claimWorkflowEvents(x, master, 1))).map((e) => e.payload)).toEqual([{ ok: 1 }])
    expect((await tx((x) => claimWorkflowEvents(x, master, 5))).map((e) => e.payload)).toEqual([{ ok: 1 }, { ok: 2 }])
    expect(await sys.select().from(schema.workflowEvent).where(isNull(schema.workflowEvent.dispatchedAt))).toHaveLength(6) // không đánh dấu dòng nào
  } finally { await sys.insert(schema.spaceKey).values(k!) }
})

test('claimWorkflowEvents: lỗi SQL không bị nuốt như lỗi khoá', async () => {
  await sys.delete(schema.workflowEvent)
  await tx((x) => insertWorkflowEvent(x, master, { orgId: 'o1', spaceId: 's1', workflowId: 'w1', payload: { ok: 1 } }))
  await expect(tx(async (x) => {
    await x.execute(sql`select 1/0`).catch(() => {}) // giao dịch hỏng: mọi câu SQL sau đó ném
    return claimWorkflowEvents(x, master, 5)
  })).rejects.toThrow(/Failed query/)
})

test('claimWorkflowEvents: giao dịch song song không lấy trùng', async () => {
  await sys.delete(schema.workflowEvent)
  for (let i = 0; i < 3; i++) await tx((x) => insertWorkflowEvent(x, master, { orgId: 'o1', spaceId: 's1', workflowId: 'w1', payload: { i } }))
  let release!: () => void; const hold = new Promise<void>((res) => { release = res })
  let first!: (v: number[]) => void; const firstGot = new Promise<number[]>((res) => { first = res })
  const a = tx(async (x) => { first((await claimWorkflowEvents(x, master, 2)).map((e) => e.id)); await hold })
  const mine = await firstGot
  const other = (await tx((x) => claimWorkflowEvents(x, master, 10))).map((e) => e.id)
  expect(mine).toHaveLength(2); expect(other).toHaveLength(1); expect(other.some((i) => mine.includes(i))).toBe(false)
  release(); await a
})

test('channelListeners: chỉ workflow đang bật có kích hoạt kênh đúng channelId', async () => {
  const l = await channelListeners(sys, 'ch1')
  expect(l).toHaveLength(1)
  expect(l[0]).toMatchObject({ workflowId: 'w3', orgId: 'o1', spaceId: 's1', config: { channelId: 'ch1', roomId: null, match: { mode: 'any', value: '' }, guestsOnly: true } })
  expect(await channelListeners(sys, 'ch-khac')).toEqual([])
  expect(await tx((x) => channelListeners(x, 'ch1'))).toHaveLength(1)
  await sys.update(schema.workflow).set({ archivedAt: new Date() }).where(eq(schema.workflow.id, 'w3'))
  expect(await channelListeners(sys, 'ch1')).toEqual([])
  await sys.update(schema.workflow).set({ archivedAt: null }).where(eq(schema.workflow.id, 'w3'))
})

// ---------- dọn ----------
test('purgeWorkflowData xoá lần chạy kết thúc 91 ngày trước, giữ lần chạy đang chờ dù tạo 100 ngày trước; sự kiện đã xử lý quá 7 ngày', async () => {
  const w = await wf('w1')
  const mk = async (status: 'succeeded' | 'waiting' | 'failed', createdAgo: number, endedAgo: number | null) => {
    const r = await newRun(w)
    await sys.update(schema.workflowRun).set({ status, createdAt: ago(createdAgo), endedAt: endedAgo == null ? null : ago(endedAgo) }).where(eq(schema.workflowRun.id, r.id))
    await tx((x) => insertStepRun(x, master, { run: r, stepId: 's_aaaaaaa1', input: null }))
    return r.id
  }
  const oldDone = await mk('succeeded', 92 * DAY, 91 * DAY); const oldFail = await mk('failed', 95 * DAY, 91 * DAY)
  const oldWaiting = await mk('waiting', 100 * DAY, null); const recent = await mk('succeeded', 10 * DAY, 10 * DAY)
  const edge = await mk('succeeded', 95 * DAY, 89 * DAY)
  const stepOfOld = (await sys.select().from(schema.workflowStepRun).where(eq(schema.workflowStepRun.runId, oldDone)))[0]!
  await tx((x) => createApproval(x, master, { stepRun: stepOfOld, workflowId: 'w1', approvers: ['u1'], proposal: 'Cũ', choices: [{ key: 'approve', name: 'Duyệt' }], expiresAt: now }))
  await sys.delete(schema.workflowEvent)
  const ev = async (dispatchedAgo: number | null) => {
    await tx((x) => insertWorkflowEvent(x, master, { orgId: 'o1', spaceId: 's1', workflowId: 'w1', payload: {} }))
    const rows = await sys.select().from(schema.workflowEvent).orderBy(schema.workflowEvent.id)
    const last = rows[rows.length - 1]!
    if (dispatchedAgo != null) await sys.update(schema.workflowEvent).set({ dispatchedAt: ago(dispatchedAgo) }).where(eq(schema.workflowEvent.id, last.id))
    return last.id
  }
  const eOld = await ev(8 * DAY); const eNew = await ev(1 * DAY); const ePending = await ev(null)
  const r = await purgeWorkflowData(sys, now)
  expect(r.runs).toBeGreaterThanOrEqual(2); expect(r.events).toBe(1)
  const left = (await sys.select({ id: schema.workflowRun.id }).from(schema.workflowRun)).map((x) => x.id)
  expect(left).not.toContain(oldDone); expect(left).not.toContain(oldFail); expect(left).toContain(oldWaiting); expect(left).toContain(recent); expect(left).toContain(edge)
  expect(await sys.select().from(schema.workflowApproval).where(eq(schema.workflowApproval.stepRunId, stepOfOld.id))).toEqual([])
  expect(await sys.select().from(schema.workflowStepRun).where(eq(schema.workflowStepRun.runId, oldDone))).toEqual([])
  const evLeft = (await sys.select({ id: schema.workflowEvent.id }).from(schema.workflowEvent)).map((x) => x.id)
  expect(evLeft).not.toContain(eOld); expect(evLeft).toContain(eNew); expect(evLeft).toContain(ePending)
})

test('decideApproval: thẻ đã quá expires_at (bộ quét chưa kịp đóng) không quyết được; còn hạn thì được; decidedApprovalSteps nhặt bước còn chờ sau độ trễ', async () => {
  const expired = await approvalFor(['u1'], { expiresAt: new Date(Date.now() - 1000) })
  expect(await tx((x) => decideApproval(x, master, { id: expired.a.id, userId: 'u1', choice: 'approve', proposal: null, now: new Date() }))).toBeNull()
  const live = await approvalFor(['u1'])
  expect(await tx((x) => decideApproval(x, master, { id: live.a.id, userId: 'u1', choice: 'approve', proposal: null, now: new Date() }))).toEqual({ stepRunId: live.s.id })
  const none = await tx((x) => decidedApprovalSteps(x, { before: new Date(Date.now() - 60_000), limit: 50 }))
  expect(none.map((r) => r.stepRunId)).not.toContain(live.s.id)
  const got = await tx((x) => decidedApprovalSteps(x, { before: new Date(Date.now() + 60_000), limit: 500 }))
  expect(got.find((r) => r.stepRunId === live.s.id)).toMatchObject({ choice: 'approve', by: 'u1' })
  expect(got.map((r) => r.stepRunId)).not.toContain(expired.s.id)
  // bước đã xong thì không nhặt nữa
  await tx((x) => finishStepRun(x, master, { stepRun: live.s, status: 'succeeded', port: 'approve', output: {}, now: new Date() }))
  expect((await tx((x) => decidedApprovalSteps(x, { before: new Date(Date.now() + 60_000), limit: 500 }))).map((r) => r.stepRunId)).not.toContain(live.s.id)
})

test('M3: decidedApprovalSteps lọc exclude trong truy vấn trước limit', async () => {
  const x1 = await approvalFor(['u1']); const x2 = await approvalFor(['u1'])
  for (const x of [x1, x2]) await tx((y) => decideApproval(y, master, { id: x.a.id, userId: 'u1', choice: 'approve', proposal: null, now: new Date() }))
  const before = new Date(Date.now() + 60_000)
  const all = (await tx((y) => decidedApprovalSteps(y, { before, limit: 500 }))).map((r) => r.stepRunId)
  expect(all).toEqual(expect.arrayContaining([x1.s.id, x2.s.id]))
  const only = await tx((y) => decidedApprovalSteps(y, { before, limit: 1, exclude: all.slice(0, -1) }))
  expect(only.map((r) => r.stepRunId)).toEqual([all[all.length - 1]])
})

test('M10: openApprovalsFor bỏ qua thẻ giải mã hỏng thay vì ném', async () => {
  const bad = await approvalFor(['u3']); const good = await approvalFor(['u3'])
  await sys.update(schema.workflowApproval).set({ proposal: 'khong-phai-ban-ma' }).where(eq(schema.workflowApproval.id, bad.a.id))
  const ids = (await withTenant(app, { userId: 'u3', orgId: 'o1' }, (x) => openApprovalsFor(x, master, { orgId: 'o1', userId: 'u3' }))).map((v) => v.id)
  expect(ids).toContain(good.a.id); expect(ids).not.toContain(bad.a.id)
})

test('M4: openApprovalsFor không trả thẻ mở mà bước không còn chờ duyệt', async () => {
  const w = await approvalFor(['u3'])
  await sys.update(schema.workflowStepRun).set({ status: 'cancelled', waitReason: null }).where(eq(schema.workflowStepRun.id, w.s.id))
  const ids = (await withTenant(app, { userId: 'u3', orgId: 'o1' }, (x) => openApprovalsFor(x, master, { orgId: 'o1', userId: 'u3' }))).map((v) => v.id)
  expect(ids).not.toContain(w.a.id)
})

test('NC24: thẻ lưu bindings đã niêm phong, openApprovalsFor trả writes đủ giá trị (không rút gọn), thẻ không bindings thì writes rỗng', async () => {
  const long = 'x'.repeat(2000)
  const b = { stepId: 's_wr000001', hash: 'h', usesSelf: false, view: { step: 'Gửi báo giá', source: 'conn1', op: 'gui_thu', args: [{ name: 'noi_dung', value: long }, { name: 'chua_co', value: null }] } }
  const withB = await approvalFor(['u3'], { bindings: [b] }); const without = await approvalFor(['u3'])
  const [raw] = await sys.select().from(schema.workflowApproval).where(eq(schema.workflowApproval.id, withB.a.id))
  expect(raw!.bindings).toBeTruthy(); expect(raw!.bindings).not.toContain('xxxx')
  expect(await tx((x) => approvalBindings(x, master, withB.s.id))).toEqual([b])
  expect(await tx((x) => approvalBindings(x, master, without.s.id))).toBeNull()
  const list = await openApprovalsFor(sys, master, { orgId: 'o1', userId: 'u3' })
  expect(list.find((x) => x.id === withB.a.id)!.writes).toEqual([b.view])
  expect(list.find((x) => x.id === withB.a.id)!.writes[0]!.args[0]!.value).toHaveLength(2000)
  expect(list.find((x) => x.id === without.a.id)!.writes).toEqual([])
})
