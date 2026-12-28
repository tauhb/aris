// NC19 Task 7: bộ quét, khôi phục khi khởi động, xếp hàng, huỷ, chạy lại, chạy thử, bỏ qua chờ.
import { randomBytes, randomUUID } from 'node:crypto'
import { and, asc, DrizzleQueryError, eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import {
  closeApproval, createApproval, createDb, finishStepRun, getWorkflow, insertRun, insertStepRun, newWrappedSpaceKey, notifyIn, parkStepRun, runMigrations,
  schema, stepRunsOf, type Db, type StepRunRow,
} from '@aris/db'
import type { Graph, StepKind } from '@aris/contracts/workflows'
import { WorkflowEngine } from '../src/workflows/engine.ts'
import { WorkflowSweeper } from '../src/workflows/sweeper.ts'
import { Limiter } from '../src/workflows/pool.ts'
import type { StepHandler, StepServices, WakeEvent } from '../src/workflows/types.ts'

const master = randomBytes(32)
const linkSecret = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>
let clock = new Date()
const DAY = 24 * 3600_000
const svc = { notify: notifyIn, publicUrl: 'https://aris.test', linkSecret } as unknown as StepServices
const engine = (handlers?: Partial<Record<StepKind, StepHandler>>) => new WorkflowEngine({ db, master, svc, now: () => clock, handlers })

const S = (id: string, kind: string, name: string, config: unknown) => ({ id, kind, name, config, pos: { x: 0, y: 0 } })
const TRIG = 's_trig0001', A = 's_stepa001', B = 's_stepb001', C = 's_stepc001', D = 's_stepd001', IF = 's_if000001', BOT = 's_bot00001', TBL = 's_tbl00001', APR = 's_apr00001'
const trig = S(TRIG, 'trigger.manual', 'Kích hoạt', { fields: [] })
const edge = (from: string, port: string, to: string) => ({ from, port, to })
const G = (steps: unknown[], edges: ReturnType<typeof edge>[]) => ({ steps, edges }) as Graph
const send = (id: string, name: string, text = 'Xin chào') => S(id, 'send.message', name, { to: 'member', userIds: ['u1'], text })
const handler = (kind: StepKind, run: StepHandler['run'], resume?: StepHandler['resume'], cancel?: StepHandler['cancel']): StepHandler => ({ kind, run, resume, cancel })
const ok = { port: 'done', output: { ok: 1 } }

let nWf = 0
let nSpace = 0
async function mkWorkflow(graph: Graph, spaceId = 's1') {
  const id = `w${++nWf}-${randomUUID().slice(0, 6)}`
  const versionId = `v-${id}`
  await db.insert(schema.workflow).values({ id, orgId: 'o1', spaceId, name: `Quy trình ${nWf}`, draft: graph, createdBy: 'u1', status: 'on', runAs: 'u1' })
  await db.insert(schema.workflowVersion).values({ id: versionId, orgId: 'o1', spaceId, workflowId: id, version: 1, graph, publishedBy: 'u1' })
  await db.update(schema.workflow).set({ currentVersionId: versionId }).where(eq(schema.workflow.id, id))
  return id
}
/** Xuất bản phiên bản mới với đồ mới. */
async function publish(workflowId: string, graph: Graph, version: number) {
  const id = `v${version}-${workflowId}`
  const [w] = await db.select().from(schema.workflow).where(eq(schema.workflow.id, workflowId))
  await db.insert(schema.workflowVersion).values({ id, orgId: 'o1', spaceId: w!.spaceId, workflowId, version, graph, publishedBy: 'u1' })
  await db.update(schema.workflow).set({ currentVersionId: id, draft: graph }).where(eq(schema.workflow.id, workflowId))
  return id
}
const freshSpace = async () => {
  const s = `r${++nSpace}`
  await db.insert(schema.space).values({ id: s, orgId: 'o1', name: s, ownerId: 'u1' })
  await db.insert(schema.spaceMember).values({ spaceId: s, userId: 'u1', orgId: 'o1', role: 'owner' })
  await db.insert(schema.spaceKey).values({ spaceId: s, orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, s) })
  return s
}
const startReal = (e: WorkflowEngine, workflowId: string, input: unknown = {}) => e.start({ workflowId, mode: 'real', trigger: 'manual', input, tainted: false, runAs: 'u1' })
const stepsOf = (runId: string) => db.select().from(schema.workflowStepRun).where(eq(schema.workflowStepRun.runId, runId)).orderBy(asc(schema.workflowStepRun.seq))
const runOf = async (runId: string) => (await db.select().from(schema.workflowRun).where(eq(schema.workflowRun.id, runId)))[0]!
const summary = async (runId: string) => (await stepsOf(runId)).map((s) => `${s.stepId}#${s.attempt}:${s.status}${s.port ? `:${s.port}` : ''}`)

type Seed = { id: string; status: 'succeeded' | 'running' | 'waiting' | 'failed' | 'skipped'; port?: string; output?: unknown; errorCode?: string; waitReason?: 'bot' | 'timer'; dueAt?: Date; botRunId?: string; attempt?: number }
/** Dựng lần chạy ở trạng thái dở dang như sau khi runtime chết giữa chừng. */
async function seed(graph: Graph, steps: Seed[], o: { spaceId?: string; status?: 'running' | 'queued' | 'waiting'; input?: unknown; createdAt?: Date } = {}) {
  const wid = await mkWorkflow(graph, o.spaceId)
  return db.transaction(async (tx) => {
    const w = await getWorkflow(tx, wid)
    const run = await insertRun(tx, master, { workflow: w, versionId: w.currentVersionId, graphSnapshot: null, mode: 'real', trigger: 'manual', input: o.input ?? {}, tainted: false, runAs: 'u1', status: 'running' })
    const rows: StepRunRow[] = []
    for (const s of steps) {
      const sr = await insertStepRun(tx, master, { run, stepId: s.id, attempt: s.attempt, input: null })
      if (s.status === 'succeeded' || s.status === 'failed' || s.status === 'skipped') {
        await finishStepRun(tx, master, { stepRun: sr, status: s.status, port: s.port, output: s.output, errorCode: s.errorCode, error: s.errorCode ? 'lỗi mẫu' : null, now: clock })
      } else if (s.status === 'waiting') {
        await parkStepRun(tx, master, { stepRun: sr, reason: s.waitReason ?? 'timer', dueAt: s.dueAt ?? null, botRunId: s.botRunId })
      }
      rows.push(sr)
    }
    const patch: Record<string, unknown> = {}
    if (o.status && o.status !== 'running') patch.status = o.status
    if (o.createdAt) patch.createdAt = o.createdAt
    if (Object.keys(patch).length) await tx.update(schema.workflowRun).set(patch).where(eq(schema.workflowRun.id, run.id))
    return { runId: run.id, workflowId: wid, rows }
  })
}

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values([{ id: 'u1', name: 'Lan', email: 'lan@x.vn' }])
  await db.insert(schema.organization).values({ id: 'o1', name: 'An Phát', slug: 'o1' })
  await db.insert(schema.member).values({ id: 'm-u1', organizationId: 'o1', userId: 'u1', role: 'member' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 's1', ownerId: 'u1' })
  await db.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris', modelProvider: 'c1', modelId: 'm' })
  await db.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1' })
})
afterAll(async () => { await end?.(); await t?.drop() })

// ---------- recover ----------

test('recover: table.write đang running (làm thật dở) → INTERRUPTED, lần chạy failed, không chạy lại', async () => {
  let ran = 0
  const g = G([trig, S(TBL, 'table.write', 'Ghi bảng', { tableId: 't1', mode: 'append', values: {} })], [edge(TRIG, 'next', TBL)])
  const s = await seed(g, [{ id: TRIG, status: 'succeeded', port: 'next', output: {} }, { id: TBL, status: 'running' }])
  await engine({ 'table.write': handler('table.write', async () => { ran++; return ok }) }).recover()
  expect(ran).toBe(0)
  expect((await stepsOf(s.runId))[1]).toMatchObject({ status: 'failed', errorCode: 'INTERRUPTED' })
  expect((await stepsOf(s.runId))[1]!.error).toContain('gián đoạn')
  expect((await runOf(s.runId)).status).toBe('failed')
})

test('NC24 I4: recover INTERRUPTED báo lỗi có tên bước và mã', async () => {
  const g = G([trig, S(TBL, 'table.write', 'Ghi bảng khách', { tableId: 't1', mode: 'append', values: {} })], [edge(TRIG, 'next', TBL)])
  const s = await seed(g, [{ id: TRIG, status: 'succeeded', port: 'next', output: {} }, { id: TBL, status: 'running' }])
  await engine().recover()
  const w = (await runOf(s.runId)).workflowId
  const n = await db.select().from(schema.notification).where(eq(schema.notification.dedupeKey, `workflow-failing:${w}`))
  expect(n).toHaveLength(1)
  expect(n[0]!.body).toContain('Ghi bảng khách')
  expect(n[0]!.body).toContain('INTERRUPTED')
})

test('recover: logic.if đang running (không SIDE_EFFECT) → xoá dòng, chạy lại và xong', async () => {
  const g = G([trig, S(IF, 'logic.if', 'Lớn hơn 5', { mode: 'all', conditions: [{ left: `{{${TRIG}.so}}`, op: 'gt', right: '5' }] })], [edge(TRIG, 'next', IF)])
  const s = await seed(g, [{ id: TRIG, status: 'succeeded', port: 'next', output: { so: 9 } }, { id: IF, status: 'running' }])
  await engine().recover()
  expect(await summary(s.runId)).toEqual([`${TRIG}#1:succeeded:next`, `${IF}#1:succeeded:true`])
  expect((await runOf(s.runId)).status).toBe('succeeded')
})

test('recover: bước bot waiting mà lượt bot đã completed → wake bot_done; lượt còn chạy thì để yên', async () => {
  const g = G([trig, S(BOT, 'bot.task', 'Giao bot', { botId: 'b1', instruction: 'x', fields: [] })], [edge(TRIG, 'next', BOT)])
  const mkBotRun = async (status: string) => {
    const id = randomUUID()
    await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', status })
    return id
  }
  const done = await mkBotRun('completed')
  const going = await mkBotRun('running')
  const events: WakeEvent[] = []
  const h = handler('bot.task', async () => ok, async (_ctx, ev) => { events.push(ev); return { port: 'done', output: { bot: 1 } } })
  const a = await seed(g, [{ id: TRIG, status: 'succeeded', port: 'next', output: {} }, { id: BOT, status: 'waiting', waitReason: 'bot', botRunId: done }], { status: 'waiting' })
  const b = await seed(g, [{ id: TRIG, status: 'succeeded', port: 'next', output: {} }, { id: BOT, status: 'waiting', waitReason: 'bot', botRunId: going }], { status: 'waiting' })
  await engine({ 'bot.task': h }).recover()
  expect(events).toEqual([{ kind: 'bot_done', status: 'completed' }])
  expect((await runOf(a.runId)).status).toBe('succeeded')
  expect((await runOf(b.runId)).status).toBe('waiting')
})

test('recover: lần chạy running không còn bước running/waiting → đi tiếp', async () => {
  const g = G([trig, send(A, 'Gửi A')], [edge(TRIG, 'next', A)])
  const s = await seed(g, [{ id: TRIG, status: 'succeeded', port: 'next', output: {} }])
  await engine({ 'send.message': handler('send.message', async () => ok) }).recover()
  expect(await summary(s.runId)).toEqual([`${TRIG}#1:succeeded:next`, `${A}#1:succeeded:done`])
  expect((await runOf(s.runId)).status).toBe('succeeded')
})

test('recover: lần chạy chạy lại dở (bước đã lỗi + attempt 2 đang running, không SIDE_EFFECT) vẫn đi hết, giữ lịch sử attempt 1', async () => {
  const g = G([trig, S(IF, 'logic.if', 'Nếu', { mode: 'all', conditions: [{ left: '1', op: 'gt', right: '0' }] })], [edge(TRIG, 'next', IF)])
  const s = await seed(g, [{ id: TRIG, status: 'succeeded', port: 'next', output: {} }, { id: IF, status: 'failed', errorCode: 'OTHER_ERROR' }, { id: IF, status: 'running', attempt: 2 }])
  await engine().recover()
  expect(await summary(s.runId)).toEqual([`${TRIG}#1:succeeded:next`, `${IF}#1:failed`, `${IF}#2:succeeded:true`])
  expect((await runOf(s.runId)).status).toBe('succeeded')
})

test('recover xong gọi promoteQueued: lần chạy queued lên khi có chỗ', async () => {
  const sp = await freshSpace()
  const g = G([trig], [])
  const q = await seed(g, [], { spaceId: sp, status: 'queued' })
  await engine().recover()
  expect((await runOf(q.runId)).status).toBe('succeeded')
})

// ---------- promoteQueued ----------

async function fillRunning(spaceId: string, n: number) {
  const g = G([trig, send(A, 'Chờ')], [edge(TRIG, 'next', A)])
  const wid = await mkWorkflow(g, spaceId)
  await db.transaction(async (tx) => {
    const w = await getWorkflow(tx, wid)
    for (let i = 0; i < n; i++) await insertRun(tx, master, { workflow: w, versionId: w.currentVersionId, graphSnapshot: null, mode: 'real', trigger: 'manual', input: {}, tainted: false, runAs: 'u1', status: 'running' })
  })
}
const countStatus = async (spaceId: string, status: string) => (await db.select().from(schema.workflowRun).where(eq(schema.workflowRun.spaceId, spaceId))).filter((r) => r.status === status).length

test('promoteQueued: chỉ đưa lên đúng số chỗ trống, theo created_at cũ trước; nhả chỗ thì lần kế được xếp tiếp', async () => {
  const sp = await freshSpace()
  await fillRunning(sp, 19)
  let release!: () => void
  const gate = new Promise<void>((res) => { release = res })
  const e = engine({ 'send.message': handler('send.message', async () => { await gate; return ok }) })
  const hold = G([trig, send(A, 'Giữ chỗ')], [edge(TRIG, 'next', A)])
  const base = Date.now() - 60_000
  const q2 = await seed(hold, [], { spaceId: sp, status: 'queued', createdAt: new Date(base + 1000) })
  const q1 = await seed(hold, [], { spaceId: sp, status: 'queued', createdAt: new Date(base) })
  const p = e.promoteQueued(sp)
  await vi.waitFor(async () => expect((await runOf(q1.runId)).status).toBe('running'), { timeout: 3000, interval: 20 })
  expect((await runOf(q2.runId)).status).toBe('queued') // chỉ còn đúng một chỗ trống: cũ nhất lên trước
  expect(await countStatus(sp, 'running')).toBe(20)
  release()
  await p
  await vi.waitFor(async () => expect((await runOf(q2.runId)).status).toBe('succeeded'), { timeout: 5000, interval: 25 }) // q1 xong nhả chỗ: q2 được xếp tiếp ở nền
  await e.idle()
  expect((await runOf(q1.runId)).status).toBe('succeeded')
})

test('promoteQueued song song với start: dùng cùng khoá nên không vượt trần 20 running', async () => {
  const sp = await freshSpace()
  await fillRunning(sp, 17)
  let release!: () => void
  const gate = new Promise<void>((res) => { release = res })
  const e = engine({ 'send.message': handler('send.message', async () => { await gate; return ok }) })
  const g = G([trig, send(A, 'Giữ chỗ')], [edge(TRIG, 'next', A)])
  const wid = await mkWorkflow(g, sp)
  for (let i = 0; i < 3; i++) await seed(g, [], { spaceId: sp, status: 'queued' })
  const all = Promise.all([e.promoteQueued(sp), e.promoteQueued(sp), ...[1, 2, 3, 4].map(() => startReal(e, wid))])
  await new Promise((r) => setTimeout(r, 500))
  expect(await countStatus(sp, 'running')).toBe(20)
  expect(await countStatus(sp, 'queued')).toBe(4)
  release()
  await all
  expect(await countStatus(sp, 'running')).toBeLessThanOrEqual(20)
})

test('I2: lần chạy kết thúc/chờ nhả chỗ thì lần queued được xếp ngay ở nền (không đợi bộ quét)', async () => {
  const sp = await freshSpace()
  await fillRunning(sp, 19)
  const wait = G([trig, S(A, 'wait.delay', 'Chờ', { mode: 'for', minutes: 60 })], [edge(TRIG, 'next', A)])
  const q = await seed(wait, [], { spaceId: sp, status: 'queued' })
  const e = engine()
  const wid = await mkWorkflow(G([trig], []), sp)
  const r = await e.start({ workflowId: wid, mode: 'real', trigger: 'manual', input: {}, tainted: false, runAs: 'u1' })
  expect(r.status).toBe('succeeded') // 19 running + lần này: chạy rồi xong, nhả chỗ
  await vi.waitFor(async () => expect((await runOf(q.runId)).status).toBe('waiting'), { timeout: 5000, interval: 25 })
  await e.idle()
  expect(await countStatus(sp, 'queued')).toBe(0)
})

test('N1: vòng đi bước của lần queued vừa lên (handler treo) không chặn lần xếp hàng kế của cùng space', async () => {
  const sp = await freshSpace()
  await fillRunning(sp, 19)
  let release!: () => void
  const gate = new Promise<void>((res) => { release = res })
  const e = engine({ 'send.message': handler('send.message', async () => { await gate; return ok }) })
  const q1 = await seed(G([trig, send(A, 'Treo')], [edge(TRIG, 'next', A)]), [], { spaceId: sp, status: 'queued' })
  const q2 = await seed(G([trig, S(A, 'wait.delay', 'Chờ', { mode: 'for', minutes: 60 })], [edge(TRIG, 'next', A)]), [], { spaceId: sp, status: 'queued' })
  await db.update(schema.workflowRun).set({ createdAt: new Date(Date.now() - 2000) }).where(eq(schema.workflowRun.id, q1.runId))
  await db.update(schema.workflowRun).set({ createdAt: new Date(Date.now() - 1000) }).where(eq(schema.workflowRun.id, q2.runId))
  const wid = await mkWorkflow(G([trig], []), sp)
  const quick = () => e.start({ workflowId: wid, mode: 'real', trigger: 'manual', input: {}, tainted: false, runAs: 'u1' })
  expect((await quick()).status).toBe('succeeded') // nhả chỗ: q1 lên và treo ở handler
  await vi.waitFor(async () => expect((await runOf(q1.runId)).status).toBe('running'), { timeout: 5000, interval: 25 })
  const [filler] = (await db.select().from(schema.workflowRun).where(eq(schema.workflowRun.spaceId, sp))).filter((r) => r.status === 'running' && r.id !== q1.runId)
  await db.update(schema.workflowRun).set({ status: 'succeeded', endedAt: new Date() }).where(eq(schema.workflowRun.id, filler!.id))
  expect((await quick()).status).toBe('succeeded') // lại nhả chỗ trong lúc q1 còn treo: q2 phải lên ngay
  await vi.waitFor(async () => expect((await runOf(q2.runId)).status).toBe('waiting'), { timeout: 5000, interval: 25 })
  release()
  await e.idle()
})

// ---------- retry ----------

const failOnce = () => {
  const state = { calls: 0, configs: [] as unknown[] }
  const h = handler('send.message', async (ctx) => {
    state.calls++; state.configs.push(ctx.config)
    return state.calls === 1 ? { error: { code: 'CHANNEL_ERROR', message: 'Kênh không gửi được' } } : { port: 'done', output: { lan: state.calls } }
  })
  return { state, h }
}
const sendGraph = (text = 'Xin chào') => G([trig, send(A, 'Gửi A', text), send(B, 'Gửi B')], [edge(TRIG, 'next', A), edge(A, 'done', B)])

test('retry sau lỗi: attempt 2 xong, lần chạy succeeded, lịch sử giữ attempt 1 failed', async () => {
  const { state, h } = failOnce()
  const e = engine({ 'send.message': h })
  const r = await startReal(e, await mkWorkflow(sendGraph()))
  expect(r.status).toBe('failed')
  await e.retry(r.runId, { useCurrentConfig: false })
  expect(await summary(r.runId)).toEqual([`${TRIG}#1:succeeded:next`, `${A}#1:failed`, `${A}#2:succeeded:done`, `${B}#1:succeeded:done`])
  const run = await runOf(r.runId)
  expect(run.status).toBe('succeeded')
  expect(run.error).toBeNull()
  expect(run.endedAt).not.toBeNull()
  expect(state.calls).toBe(3) // A lần 1, A lần 2, B
})

test('retry: bước sau lại lỗi thì lần chạy failed lần nữa và retry tiếp được (attempt 2 của bước đó)', async () => {
  let n = 0
  const h = handler('send.message', async (ctx) => (ctx.step.id === B && ++n < 3 ? { error: { code: 'CHANNEL_ERROR', message: 'lỗi B' } } : ok))
  const e = engine({ 'send.message': h })
  const r = await startReal(e, await mkWorkflow(sendGraph()))
  await e.retry(r.runId, { useCurrentConfig: false })
  expect((await runOf(r.runId)).status).toBe('failed')
  await e.retry(r.runId, { useCurrentConfig: false })
  expect(await summary(r.runId)).toEqual([`${TRIG}#1:succeeded:next`, `${A}#1:succeeded:done`, `${B}#1:failed`, `${B}#2:failed`, `${B}#3:succeeded:done`])
  expect((await runOf(r.runId)).status).toBe('succeeded')
})

test('retry useCurrentConfig lấy config của bước cùng id trong phiên bản hiện hành, ghi run.config_from_version; retryNeedsConfig phản ánh khác biệt', async () => {
  const { state, h } = failOnce()
  const e = engine({ 'send.message': h })
  const wid = await mkWorkflow(sendGraph('cũ'))
  const r = await startReal(e, wid)
  expect(await e.retryNeedsConfig(r.runId)).toBe(false)
  const v2 = await publish(wid, sendGraph('mới'), 2)
  expect(await e.retryNeedsConfig(r.runId)).toBe(true)
  await e.retry(r.runId, { useCurrentConfig: true })
  expect((state.configs[1] as { text: string }).text).toBe('mới')
  expect((await runOf(r.runId)).configFromVersion).toBe(2)
  void v2
  expect((await runOf(r.runId)).status).toBe('succeeded')
})

test('retry mặc định (không useCurrentConfig) giữ config của phiên bản lần chạy', async () => {
  const { state, h } = failOnce()
  const e = engine({ 'send.message': h })
  const wid = await mkWorkflow(sendGraph('cũ'))
  const r = await startReal(e, wid)
  await publish(wid, sendGraph('mới'), 2)
  await e.retry(r.runId, { useCurrentConfig: false })
  expect((state.configs[1] as { text: string }).text).toBe('cũ')
})

test('retry useCurrentConfig mà bước không còn trong phiên bản hiện hành → INVALID, lần chạy vẫn failed', async () => {
  const { h } = failOnce()
  const e = engine({ 'send.message': h })
  const wid = await mkWorkflow(sendGraph())
  const r = await startReal(e, wid)
  await publish(wid, G([trig, send(B, 'Gửi B')], [edge(TRIG, 'next', B)]), 2)
  expect(await e.retryNeedsConfig(r.runId)).toBe(false)
  await expect(e.retry(r.runId, { useCurrentConfig: true })).rejects.toMatchObject({ code: 'INVALID' })
  expect((await runOf(r.runId)).status).toBe('failed')
})

test('retry lần chạy không failed (succeeded, waiting, không tồn tại) → INVALID / NOT_FOUND', async () => {
  const e = engine({ 'send.message': handler('send.message', async () => ok) })
  const r = await startReal(e, await mkWorkflow(sendGraph()))
  expect((await runOf(r.runId)).status).toBe('succeeded')
  await expect(e.retry(r.runId, { useCurrentConfig: false })).rejects.toMatchObject({ code: 'INVALID' })
  await expect(e.retry('khong-co', { useCurrentConfig: false })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('retry useCurrentConfig khi space đầy: lần chạy queued giữ config mới và config_from_version, promoteQueued chạy lại bước lỗi bằng config mới', async () => {
  const sp = await freshSpace()
  const { state, h } = failOnce()
  const e = engine({ 'send.message': h })
  const wid = await mkWorkflow(sendGraph('cũ'), sp)
  const r = await startReal(e, wid)
  await publish(wid, sendGraph('mới'), 2)
  await fillRunning(sp, 20)
  await e.retry(r.runId, { useCurrentConfig: true })
  expect(await runOf(r.runId)).toMatchObject({ status: 'queued', configFromVersion: 2 })
  expect(state.calls).toBe(1)
  await e.promoteQueued(sp)
  expect((await runOf(r.runId)).status).toBe('queued') // vẫn đầy
  await db.update(schema.workflowRun).set({ status: 'cancelled' }).where(and(eq(schema.workflowRun.spaceId, sp), eq(schema.workflowRun.status, 'running')))
  await e.promoteQueued(sp)
  expect(await summary(r.runId)).toEqual([`${TRIG}#1:succeeded:next`, `${A}#1:failed`, `${A}#2:succeeded:done`, `${B}#1:succeeded:done`])
  expect((state.configs[1] as { text: string }).text).toBe('mới')
  expect(await runOf(r.runId)).toMatchObject({ status: 'succeeded', configFromVersion: 2 })
})

test('retry không useCurrentConfig giữ nguyên config_from_version; retry đôi song song chỉ chạy lại một lần', async () => {
  const { state, h } = failOnce()
  const e = engine({ 'send.message': h })
  const r = await startReal(e, await mkWorkflow(sendGraph()))
  await db.update(schema.workflowRun).set({ configFromVersion: 7 }).where(eq(schema.workflowRun.id, r.runId))
  const res = await Promise.allSettled([e.retry(r.runId, { useCurrentConfig: false }), e.retry(r.runId, { useCurrentConfig: false })])
  expect(res.map((x) => x.status).sort()).toEqual(['fulfilled', 'rejected'])
  expect((res.find((x) => x.status === 'rejected') as PromiseRejectedResult).reason).toMatchObject({ code: 'INVALID' })
  expect(await summary(r.runId)).toEqual([`${TRIG}#1:succeeded:next`, `${A}#1:failed`, `${A}#2:succeeded:done`, `${B}#1:succeeded:done`])
  expect(state.calls).toBe(3)
  expect((await runOf(r.runId)).configFromVersion).toBe(7)
})

test('retry lần chạy thử (mode test) cũng được', async () => {
  const { h } = failOnce()
  const e = engine({ 'send.message': h })
  const wid = await mkWorkflow(sendGraph())
  const r = await e.start({ workflowId: wid, mode: 'test', trigger: 'manual', input: {}, tainted: false, runAs: 'u1' })
  expect(r.status).toBe('failed')
  await e.retry(r.runId, { useCurrentConfig: false })
  expect((await runOf(r.runId)).status).toBe('succeeded')
  expect((await db.select().from(schema.workflow).where(eq(schema.workflow.id, wid)))[0]!.failStreak).toBe(0)
})

// ---------- cancel ----------

test('cancel lần chạy đang chờ duyệt: thẻ closed_reason cancelled, bước cancelled, run cancelled, handler.cancel chạy', async () => {
  let cancelled = 0
  const h = handler('wait.approval', async (ctx) => {
    await createApproval(ctx.tx, master, { stepRun: ctx.stepRun, workflowId: ctx.workflow.id, approvers: ['u1'], proposal: 'Duyệt không?', choices: [{ key: 'ok', name: 'Duyệt' }], expiresAt: new Date(clock.getTime() + DAY) })
    return { wait: { reason: 'approval', dueAt: new Date(clock.getTime() + DAY) } }
  }, async () => ok, async (ctx) => { cancelled++; await closeApproval(ctx.tx, { stepRunId: ctx.stepRun.id, reason: 'cancelled' }) })
  const g = G([trig, S(APR, 'wait.approval', 'Duyệt', { proposal: 'x', approvers: ['u1'], choices: [{ key: 'ok', name: 'Duyệt' }] }), send(A, 'Sau')], [edge(TRIG, 'next', APR), edge(APR, 'ok', A)])
  const e = engine({ 'wait.approval': h })
  const r = await startReal(e, await mkWorkflow(g))
  expect(r.status).toBe('waiting')
  await e.cancel(r.runId, 'u1')
  expect(cancelled).toBe(1)
  expect(await summary(r.runId)).toEqual([`${TRIG}#1:succeeded:next`, `${APR}#1:cancelled`])
  const run = await runOf(r.runId)
  expect(run.status).toBe('cancelled')
  expect(run.endedAt).not.toBeNull()
  const [card] = await db.select().from(schema.workflowApproval).where(eq(schema.workflowApproval.workflowId, run.workflowId))
  expect(card!.closedReason).toBe('cancelled')
  // wake muộn bị bỏ, huỷ lần hai không lỗi
  await e.wake((await stepsOf(r.runId))[1]!.id, { kind: 'due' })
  await e.cancel(r.runId, 'u1')
  expect((await runOf(r.runId)).status).toBe('cancelled')
})

test('cancel: handler.cancel ném lỗi thì vẫn huỷ; loại bước không có handler.cancel thì chỉ đóng bước; lần chạy queued và đã kết thúc', async () => {
  const spy = vi.spyOn(console, 'error').mockImplementation(() => {}) // handler.cancel ném có chủ đích
  const bad = handler('wait.approval', async () => ({ wait: { reason: 'approval', dueAt: null } }), async () => ok, async () => { throw new Error('hỏng') })
  const g = G([trig, S(APR, 'wait.approval', 'Duyệt', { proposal: 'x', approvers: ['u1'], choices: [{ key: 'ok', name: 'Duyệt' }] })], [edge(TRIG, 'next', APR)])
  const e = engine({ 'wait.approval': bad })
  const r = await startReal(e, await mkWorkflow(g))
  await e.cancel(r.runId, null)
  expect((await runOf(r.runId)).status).toBe('cancelled')
  expect((await stepsOf(r.runId))[1]!.status).toBe('cancelled')

  const plain = engine({ 'send.message': handler('send.message', async () => ({ wait: { reason: 'timer', dueAt: null } })) })
  const r2 = await startReal(plain, await mkWorkflow(sendGraph()))
  await plain.cancel(r2.runId, 'u1')
  expect(await summary(r2.runId)).toEqual([`${TRIG}#1:succeeded:next`, `${A}#1:cancelled`])

  const sp = await freshSpace()
  const q = await seed(G([trig], []), [], { spaceId: sp, status: 'queued' })
  await e.cancel(q.runId, 'u1')
  expect((await runOf(q.runId)).status).toBe('cancelled')

  const done = await startReal(engine({ 'send.message': handler('send.message', async () => ok) }), await mkWorkflow(sendGraph()))
  await e.cancel(done.runId, 'u1')
  expect((await runOf(done.runId)).status).toBe('succeeded')
  spy.mockRestore()
})

test('cancel bước running dở (chưa ai làm): bước và run cancelled', async () => {
  const s = await seed(sendGraph(), [{ id: TRIG, status: 'succeeded', port: 'next', output: {} }, { id: A, status: 'running' }])
  await engine().cancel(s.runId, 'u1')
  expect(await summary(s.runId)).toEqual([`${TRIG}#1:succeeded:next`, `${A}#1:cancelled`])
  expect((await runOf(s.runId)).status).toBe('cancelled')
})

test('cancel khi handler đang chạy (giữ khoá run): chờ khoá, bước đã làm thật giữ succeeded rồi run cancelled, bước sau không chạy', async () => {
  const log: string[] = []
  let release!: () => void
  const gate = new Promise<void>((res) => { release = res })
  let started!: () => void
  const inside = new Promise<void>((res) => { started = res })
  const h = handler('send.message', async (ctx) => {
    log.push(`run:${ctx.step.id}`)
    if (ctx.step.id === A) { started(); await gate }
    return ok
  })
  const e = engine({ 'send.message': h })
  const wid = await mkWorkflow(sendGraph())
  const p = startReal(e, wid)
  await inside
  const c = e.cancel((await db.select().from(schema.workflowRun).where(eq(schema.workflowRun.workflowId, wid)))[0]!.id, 'u1')
  await new Promise((r) => setTimeout(r, 100))
  release()
  await Promise.all([p, c])
  const run = (await db.select().from(schema.workflowRun).where(eq(schema.workflowRun.workflowId, wid)))[0]!
  expect(run.status).toBe('cancelled')
  expect(log).toEqual([`run:${A}`])
  expect(await summary(run.id)).toEqual([`${TRIG}#1:succeeded:next`, `${A}#1:succeeded:done`])
})

// ---------- skipWait ----------

test('skipWait: lần chạy thật không làm gì; lần chạy thử chờ 30 ngày thì đi tiếp ngay', async () => {
  clock = new Date()
  const g = G([trig, S(A, 'wait.delay', 'Chờ', { mode: 'for', minutes: 43_200 }), send(B, 'Sau')], [edge(TRIG, 'next', A), edge(A, 'next', B)])
  const wid = await mkWorkflow(g)
  const e = engine({ 'send.message': handler('send.message', async () => ok) })
  const real = await startReal(e, wid)
  expect(real.status).toBe('waiting')
  await e.skipWait(real.runId)
  expect((await runOf(real.runId)).status).toBe('waiting')
  const tst = await e.start({ workflowId: wid, mode: 'test', trigger: 'manual', input: {}, tainted: false, runAs: 'u1' })
  expect(tst.status).toBe('waiting')
  await e.skipWait(tst.runId)
  expect(await summary(tst.runId)).toEqual([`${TRIG}#1:succeeded:next`, `${A}#1:succeeded:next`, `${B}#1:succeeded:done`])
  await e.skipWait(tst.runId) // đã xong: không lỗi
  await e.skipWait('khong-co')
})

test('W4: skipWait với stepRunId chỉ bỏ qua đúng bước người dùng thấy; bước khác → CONFLICT và giữ nguyên chờ', async () => {
  clock = new Date()
  const g = G([trig, S(A, 'wait.delay', 'Chờ', { mode: 'for', minutes: 43_200 }), send(B, 'Sau')], [edge(TRIG, 'next', A), edge(A, 'next', B)])
  const e = engine({ 'send.message': handler('send.message', async () => ok) })
  const tst = await e.start({ workflowId: await mkWorkflow(g), mode: 'test', trigger: 'manual', input: {}, tainted: false, runAs: 'u1' })
  const waiting = (await stepsOf(tst.runId)).find((s) => s.status === 'waiting')!
  await expect(e.skipWait(tst.runId, { stepRunId: 'buoc-khac' })).rejects.toMatchObject({ code: 'CONFLICT' })
  expect((await runOf(tst.runId)).status).toBe('waiting')
  await e.skipWait(tst.runId, { stepRunId: waiting.id })
  expect((await runOf(tst.runId)).status).toBe('succeeded')
  // bước đã xong rồi mà bấm lại bằng mã cũ: CONFLICT chứ không chạm bước kế tiếp
  await expect(e.skipWait(tst.runId, { stepRunId: waiting.id })).rejects.toMatchObject({ code: 'CONFLICT' })
})

test('B1: chạy lại bị INVALID khi người chạy (run_as) trống hoặc đã rời space', async () => {
  const { h } = failOnce()
  const e = engine({ 'send.message': h })
  const wid = await mkWorkflow(sendGraph())
  const r = await startReal(e, wid)
  expect((await runOf(r.runId)).status).toBe('failed')
  await db.update(schema.workflowRun).set({ runAs: null }).where(eq(schema.workflowRun.id, r.runId))
  await expect(e.retry(r.runId, { useCurrentConfig: false })).rejects.toMatchObject({ code: 'INVALID', message: expect.stringContaining('người chạy') })
  await db.insert(schema.user).values({ id: 'u8', name: 'Rời', email: 'u8@x.vn' }).onConflictDoNothing()
  await db.update(schema.workflowRun).set({ runAs: 'u8' }).where(eq(schema.workflowRun.id, r.runId))
  await expect(e.retry(r.runId, { useCurrentConfig: false })).rejects.toMatchObject({ code: 'INVALID' })
  expect((await runOf(r.runId)).status).toBe('failed')
  await db.update(schema.workflowRun).set({ runAs: 'u1' }).where(eq(schema.workflowRun.id, r.runId))
  await e.retry(r.runId, { useCurrentConfig: false })
  expect((await runOf(r.runId)).status).toBe('succeeded')
})

// ---------- testStep ----------

const tsGraph = () => G(
  [trig, S(A, 'logic.switch', 'Phân loại', { value: `{{${TRIG}.loai}}`, cases: [{ key: 'a', equals: 'x' }] }), send(B, 'Gửi B', `Loại {{${A}.ten}} và {{${TRIG}.loai}}`), send(C, 'Gửi C')],
  [edge(TRIG, 'next', A), edge(A, 'a', B), edge(A, 'other', B), edge(B, 'done', C)],
)
const testStepOf = (e: WorkflowEngine, wid: string, g: Graph, o: { stepId?: string; pins?: Record<string, unknown>; last?: Array<[string, unknown]> } = {}) =>
  e.testStep({ workflowId: wid, stepId: o.stepId ?? B, runAs: 'u1', pins: o.pins ?? {}, lastOutputs: new Map(o.last ?? []), graph: g })

test('testStep có ghim: chỉ bước được thử chạy, các bước trước skipped mang đầu ra ghim, bước sau không chạy', async () => {
  const ran: string[] = []
  const e = engine({ 'send.message': handler('send.message', async (ctx) => { ran.push(`${ctx.step.id}:${(ctx.config as { text: string }).text}`); return ok }) })
  const g = tsGraph()
  const wid = await mkWorkflow(g)
  const { runId } = await testStepOf(e, wid, g, { pins: { [TRIG]: { loai: 'x' } }, last: [[A, { ten: 'Cũ' }], [TRIG, { loai: 'bị ghim đè' }]] })
  expect(ran).toEqual([`${B}:Loại Cũ và x`])
  const run = await runOf(runId)
  expect(run).toMatchObject({ mode: 'test', trigger: 'test_step', testedStepId: B, status: 'succeeded' })
  expect(run.graphSnapshot).toEqual(g)
  expect(await summary(runId)).toEqual([`${TRIG}#1:skipped`, `${A}#1:skipped`, `${B}#1:succeeded:done`])
  const rows = await db.transaction(async (tx) => { const [r] = await tx.select().from(schema.workflowRun).where(eq(schema.workflowRun.id, runId)); return stepRunsOf(tx, master, r!) })
  expect(rows[0]!.outputData).toEqual({ loai: 'x' })
  expect(rows[1]!.outputData).toEqual({ ten: 'Cũ' })
})

test('testStep thiếu dữ liệu cho bước mà biến dùng tới → INVALID nêu tên bước, không tạo lần chạy; bước trước không dùng biến thì không cần', async () => {
  const e = engine({ 'send.message': handler('send.message', async () => ok) })
  const g = tsGraph()
  const wid = await mkWorkflow(g)
  await expect(testStepOf(e, wid, g, { pins: { [TRIG]: { loai: 'x' } } })).rejects.toMatchObject({ code: 'INVALID', message: 'Thiếu dữ liệu thử cho bước "Phân loại"' })
  expect(await db.select().from(schema.workflowRun).where(eq(schema.workflowRun.workflowId, wid))).toHaveLength(0)
  // C không dùng biến nào: chạy được dù không có ghim
  const r = await testStepOf(e, wid, g, { stepId: C })
  expect(await summary(r.runId)).toEqual([`${C}#1:succeeded:done`])
  await expect(testStepOf(e, wid, g, { stepId: 's_khongco1' })).rejects.toMatchObject({ code: 'INVALID' })
})

test('testStep với bước chờ: chờ như thường, skipWait xong bước thì lần chạy kết thúc, không đi tiếp; lỗi/cổng error cũng không đi tiếp', async () => {
  clock = new Date()
  const ran: string[] = []
  const e = engine({ 'send.message': handler('send.message', async (ctx) => { ran.push(ctx.step.id); return ctx.step.id === C ? { error: { code: 'CHANNEL_ERROR', message: 'hỏng' } } : ok }) })
  const g = G([trig, S(A, 'wait.delay', 'Chờ', { mode: 'for', minutes: 43_200 }), send(B, 'Sau'), send(C, 'Lỗi'), send(D, 'Xử lý lỗi')],
    [edge(TRIG, 'next', A), edge(A, 'next', B), edge(TRIG, 'next', C), edge(C, 'error', D)])
  const wid = await mkWorkflow(g)
  const r = await testStepOf(e, wid, g, { stepId: A, pins: { [TRIG]: {} } })
  expect((await runOf(r.runId)).status).toBe('waiting')
  await e.skipWait(r.runId)
  expect(await summary(r.runId)).toEqual([`${TRIG}#1:skipped`, `${A}#1:succeeded:next`])
  expect((await runOf(r.runId)).status).toBe('succeeded')
  const r2 = await testStepOf(e, wid, g, { stepId: C, pins: { [TRIG]: {} } })
  expect(await summary(r2.runId)).toEqual([`${TRIG}#1:skipped`, `${C}#1:succeeded:error`])
  expect((await runOf(r2.runId)).status).toBe('succeeded')
  expect(ran).toEqual([C])
})

test('testStep khi space đầy: lần chạy queued rồi promoteQueued chạy đúng một bước', async () => {
  const sp = await freshSpace()
  const e = engine({ 'send.message': handler('send.message', async () => ok) })
  const g = G([trig, send(A, 'A'), send(B, 'B')], [edge(TRIG, 'next', A), edge(A, 'done', B)])
  const wid = await mkWorkflow(g, sp)
  await fillRunning(sp, 20)
  const r = await testStepOf(e, wid, g, { stepId: A, pins: { [TRIG]: {} } })
  expect((await runOf(r.runId)).status).toBe('queued')
  await db.update(schema.workflowRun).set({ status: 'cancelled' }).where(and(eq(schema.workflowRun.spaceId, sp), eq(schema.workflowRun.status, 'running')))
  await e.promoteQueued(sp)
  expect(await summary(r.runId)).toEqual([`${TRIG}#1:skipped`, `${A}#1:succeeded:done`])
  expect((await runOf(r.runId)).status).toBe('succeeded')
})

test('chạy thử cả workflow: đồ không hợp lệ → INVALID; hợp lệ chạy bình thường, không tính failStreak', async () => {
  const e = engine({ 'send.message': handler('send.message', async () => ({ error: { code: 'CHANNEL_ERROR', message: 'hỏng' } })) })
  const good = tsGraph()
  const wid = await mkWorkflow(good)
  const bad = G([trig, send(A, 'A')], []) // A không tới được
  await expect(e.start({ workflowId: wid, mode: 'test', trigger: 'manual', input: {}, tainted: false, runAs: 'u1', graph: bad })).rejects.toMatchObject({ code: 'INVALID' })
  const ok_ = G([trig, send(A, 'A')], [edge(TRIG, 'next', A)])
  const r = await e.start({ workflowId: wid, mode: 'test', trigger: 'manual', input: {}, tainted: false, runAs: 'u1', graph: ok_ })
  expect(r.status).toBe('failed')
  expect((await db.select().from(schema.workflow).where(eq(schema.workflow.id, wid)))[0]!.failStreak).toBe(0)
})

// ---------- Sweeper ----------

test('Sweeper.tick đánh thức đúng bước tới hạn, bỏ bước chưa tới hạn', async () => {
  clock = new Date()
  const g = G([trig, S(A, 'wait.delay', 'Chờ', { mode: 'for', minutes: 60 }), send(B, 'Sau')], [edge(TRIG, 'next', A), edge(A, 'next', B)])
  const g2 = G([trig, S(A, 'wait.delay', 'Chờ', { mode: 'for', minutes: 600 }), send(B, 'Sau')], [edge(TRIG, 'next', A), edge(A, 'next', B)])
  const e = engine({ 'send.message': handler('send.message', async () => ok) })
  const due = await startReal(e, await mkWorkflow(g, await freshSpace()))
  const later = await startReal(e, await mkWorkflow(g2, await freshSpace()))
  const sweeper = new WorkflowSweeper({ db, engine: e, now: () => clock })
  expect(await sweeper.tick()).toBe(0)
  expect((await runOf(due.runId)).status).toBe('waiting') // chưa tới hạn thì không đụng
  clock = new Date(clock.getTime() + 61 * 60_000)
  // các lần chạy chờ 60 phút của test khác trong cùng DB cũng tới hạn nên chỉ kiểm tối thiểu 1 bước được giao
  expect(await sweeper.tick()).toBeGreaterThanOrEqual(1)
  expect((await runOf(due.runId)).status).toBe('succeeded')
  expect((await runOf(later.runId)).status).toBe('waiting')
  expect(await sweeper.tick()).toBe(0)
})

/** Dựng n bước waiting với dueAt rất xa trong quá khứ (xếp đầu hàng quét), trả id; dọn bằng cleanSteps. */
async function seedDue(n: number) {
  const g = G([trig, S(A, 'wait.delay', 'Chờ', { mode: 'for', minutes: 60 })], [edge(TRIG, 'next', A)])
  const ids: string[] = []
  for (let i = 1; i <= n; i++) {
    const s = await seed(g, [{ id: TRIG, status: 'succeeded', port: 'next', output: {} }, { id: A, status: 'waiting', dueAt: new Date(i) }], { status: 'waiting' })
    ids.push(s.rows[1]!.id)
  }
  return ids
}
const cleanSteps = (ids: string[]) => db.delete(schema.workflowStepRun).where(inArray(schema.workflowStepRun.id, ids))
const fake = (o: Partial<Record<'wake' | 'promoteQueued' | 'recoverOrphans' | 'recoverStaleSteps' | 'cancelStrays', (...a: any[]) => Promise<unknown>>>) =>
  ({ wake: async () => {}, promoteQueued: async () => {}, recoverOrphans: async () => 0, recoverStaleSteps: async () => 0, cancelStrays: async () => 0, ...o }) as unknown as WorkflowEngine
const future = () => new Date(Date.now() + 365 * DAY)

test('I3: một call treo không chặn bước tới hạn khác; tick sau vẫn đi tiếp; stop() chờ có hạn', async () => {
  clock = new Date()
  let release!: () => void
  const gate = new Promise<void>((res) => { release = res })
  let entered = 0
  const hang = handler('send.message', async () => ({ wait: { reason: 'email', dueAt: new Date(clock.getTime() + 60_000) } }), async () => ({ call: async () => { entered++; await gate; return async () => ({ port: 'done', output: {} }) } }))
  const e = engine({ 'send.message': hang })
  const slow = await startReal(e, await mkWorkflow(sendGraph(), await freshSpace()))
  const fastGraph = G([trig, S(A, 'wait.delay', 'Chờ', { mode: 'for', minutes: 1 })], [edge(TRIG, 'next', A)])
  const fast = await startReal(e, await mkWorkflow(fastGraph, await freshSpace()))
  clock = new Date(clock.getTime() + 2 * 60_000)
  const sweeper = new WorkflowSweeper({ db, engine: e, now: () => clock, graceMs: 200, stopWaitMs: 100 })
  const t0 = Date.now()
  await sweeper.tick()
  expect(Date.now() - t0).toBeLessThan(2000)
  expect(entered).toBe(1)
  await vi.waitFor(async () => { expect((await runOf(fast.runId)).status).toBe('succeeded') }, { timeout: 5000 }) // nhạy tải máy
  expect((await runOf(slow.runId)).status).toBe('waiting')
  await sweeper.tick() // bước chậm đang giữ: không bị gọi lại, tick không treo
  expect(entered).toBe(1)
  await sweeper.stop() // có việc treo nhưng stop trả về sau hạn
  release()
  await new Promise((r) => setTimeout(r, 100))
})

test('I3: 50 bước luôn ném không chặn các bước sau; bước đang đánh thức không bị gọi lặp', async () => {
  const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
  const ids = await seedDue(55)
  try {
    const bad = new Set(ids.slice(0, 50))
    const calls: string[] = []
    const sweeper = new WorkflowSweeper({ db, engine: fake({ wake: async (id: string) => { calls.push(id); if (bad.has(id)) throw new Error('luôn ném') } }), now: future, graceMs: 2000 })
    expect(await sweeper.tick()).toBe(50)
    expect(calls.filter((c) => bad.has(c))).toHaveLength(50)
    await sweeper.tick()
    for (const id of ids.slice(50)) expect(calls).toContain(id) // 5 bước sau được lấy ở tick 2
    expect(calls.filter((c) => bad.has(c))).toHaveLength(50) // bước lỗi không bị gọi lại ngay

    const hungCalls: string[] = []
    const hung = new WorkflowSweeper({ db, engine: fake({ wake: (id: string) => { hungCalls.push(id); return new Promise<void>(() => {}) } }), now: future, graceMs: 20, stopWaitMs: 30 })
    await hung.tick(); await hung.tick()
    expect(new Set(hungCalls).size).toBe(hungCalls.length) // không id nào bị gọi hai lần
    await hung.stop()
  } finally { spy.mockRestore(); await cleanSteps(ids) }
})

test('I3: wake chạy song song tối đa 5', async () => {
  const ids = await seedDue(12)
  try {
    let cur = 0, peak = 0
    const sweeper = new WorkflowSweeper({ db, engine: fake({ wake: async () => { cur++; peak = Math.max(peak, cur); await new Promise((r) => setTimeout(r, 40)); cur-- } }), now: future, graceMs: 5000 })
    await sweeper.tick()
    expect(peak).toBe(5)
  } finally { await cleanSteps(ids) }
})

test('N3: housekeeping gọi cancelStrays trước hết, cancelStrays treo hay lỗi không làm mất các bước còn lại', async () => {
  const order: string[] = []
  const sweeper = new WorkflowSweeper({ db, engine: fake({
    cancelStrays: async () => { order.push('strays'); throw new Error('lỗi') }, promoteQueued: async () => { order.push('promote') },
    recoverStaleSteps: async () => { order.push('stale'); return 0 }, recoverOrphans: async () => { order.push('orphans'); return 0 },
  }), now: () => new Date(0), graceMs: 20, stopWaitMs: 30 })
  for (let i = 0; i < 20; i++) await sweeper.tick()
  await sweeper.stop()
  expect(order).toEqual(['strays', 'promote', 'stale', 'orphans'])
})

test('Sweeper: cứ 20 lượt chạy nền promoteQueued và recoverOrphans, không chặn tick', async () => {
  let promoted = 0, orphans = 0
  let gate!: () => void
  const hold = new Promise<void>((res) => { gate = res })
  const sweeper = new WorkflowSweeper({ db, engine: fake({ promoteQueued: async () => { promoted++; await hold }, recoverOrphans: async () => { orphans++; return 0 } }), now: () => new Date(0), graceMs: 20, stopWaitMs: 30 })
  for (let i = 0; i < 19; i++) await sweeper.tick()
  expect(promoted).toBe(0)
  await sweeper.tick()
  expect(promoted).toBe(1)
  for (let i = 0; i < 20; i++) await sweeper.tick() // promote còn treo: không chồng thêm
  expect(promoted).toBe(1)
  gate()
  await sweeper.stop()
  expect(orphans).toBe(1)
})

test('Sweeper: queued được xếp lại sau 20 lượt (engine thật); lỗi wake chỉ ghi log; start/stop', async () => {
  const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    clock = new Date()
    const sp = await freshSpace()
    const q = await seed(G([trig], []), [], { spaceId: sp, status: 'queued' })
    const e = engine()
    const sweeper = new WorkflowSweeper({ db, engine: e, now: () => clock })
    for (let i = 0; i < 19; i++) await sweeper.tick()
    expect((await runOf(q.runId)).status).toBe('queued')
    await sweeper.tick()
    await sweeper.stop() // chờ việc nền xong
    expect((await runOf(q.runId)).status).toBe('succeeded')

    const g = G([trig, S(A, 'wait.delay', 'Chờ', { mode: 'for', minutes: 1 })], [edge(TRIG, 'next', A)])
    await startReal(e, await mkWorkflow(g, await freshSpace()))
    clock = new Date(clock.getTime() + 2 * 60_000)
    const failing = new WorkflowSweeper({ db, engine: fake({ wake: async () => { throw new Error('hỏng') } }), now: () => clock })
    await expect(failing.tick()).resolves.toBeGreaterThanOrEqual(1)

    const live = new WorkflowSweeper({ db, engine: e, now: () => clock })
    live.start(10)
    await new Promise((r) => setTimeout(r, 80))
    await live.stop()
  } finally { spy.mockRestore() }
})

// ---------- vòng sửa 1 ----------

test('I1: recover khi call đang chạy (bước SIDE_EFFECT và không): không đụng bước và lần chạy đang sống', async () => {
  for (const kind of ['send.message', 'logic.if'] as const) {
    let release!: () => void
    const gate = new Promise<void>((res) => { release = res })
    let inCall!: () => void
    const entered = new Promise<void>((res) => { inCall = res })
    const g = kind === 'send.message' ? sendGraph() : G([trig, S(IF, 'logic.if', 'Nếu', { mode: 'all', conditions: [{ left: '1', op: 'gt', right: '0' }] })], [edge(TRIG, 'next', IF)])
    const port = kind === 'send.message' ? 'done' : 'true'
    const wid = await mkWorkflow(g, await freshSpace())
    // chỉ lần chạy của test này bị giữ; lần chạy mồ côi của test khác (recover cũng đón) đi thẳng
    const h = handler(kind, async (ctx) => (ctx.workflow.id === wid && (ctx.step.id === A || ctx.step.id === IF) ? { call: async () => { inCall(); await gate; return async () => ({ port, output: { ok: 1 } }) } } : ok))
    const e = engine({ [kind]: h })
    const p = startReal(e, wid)
    await entered
    await e.recover()
    release()
    const r = await p
    expect(r.status).toBe('succeeded')
    const rows = await stepsOf(r.runId)
    expect(rows[1]).toMatchObject({ status: 'succeeded', errorCode: null })
    expect(rows.filter((x) => x.errorCode === 'INTERRUPTED')).toHaveLength(0)
  }
})

test('I1: recover đôi song song trên cùng engine: chạy lại đúng một lần, không trùng bước', async () => {
  const g = G([trig, S(IF, 'logic.if', 'Nếu', { mode: 'all', conditions: [{ left: '1', op: 'gt', right: '0' }] })], [edge(TRIG, 'next', IF)])
  const s = await seed(g, [{ id: TRIG, status: 'succeeded', port: 'next', output: {} }, { id: IF, status: 'running' }])
  const e = engine()
  await Promise.all([e.recover(), e.recover()])
  expect(await summary(s.runId)).toEqual([`${TRIG}#1:succeeded:next`, `${IF}#1:succeeded:true`])
})

test('I2: handler.cancel ném lỗi SQL thì cancel ném và rollback (lần chạy vẫn waiting); lỗi thường thì huỷ nhưng bỏ afterCommit của handler', async () => {
  const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    const g = G([trig, S(APR, 'wait.approval', 'Duyệt', { proposal: 'x', approvers: ['u1'], choices: [{ key: 'ok', name: 'Duyệt' }] })], [edge(TRIG, 'next', APR)])
    const wait = async () => ({ wait: { reason: 'approval' as const, dueAt: null } })
    const log: string[] = []
    const sqlBad = handler('wait.approval', wait, async () => ok, async () => { throw new DrizzleQueryError('update x', [], new Error('mạng đứt')) })
    const e1 = engine({ 'wait.approval': sqlBad })
    const r1 = await startReal(e1, await mkWorkflow(g))
    await expect(e1.cancel(r1.runId, 'u1')).rejects.toBeInstanceOf(DrizzleQueryError)
    expect((await runOf(r1.runId)).status).toBe('waiting')
    expect((await stepsOf(r1.runId))[1]!.status).toBe('waiting')

    const plainBad = handler('wait.approval', wait, async () => ok, async (ctx) => { ctx.afterCommit(async () => { log.push('after-bad') }); throw new Error('hỏng thường') })
    const e2 = engine({ 'wait.approval': plainBad })
    const r2 = await startReal(e2, await mkWorkflow(g))
    await e2.cancel(r2.runId, 'u1')
    expect((await runOf(r2.runId)).status).toBe('cancelled')
    expect(log).toEqual([])

    const good = handler('wait.approval', wait, async () => ok, async (ctx) => { ctx.afterCommit(async () => { log.push('after-good') }) })
    const e3 = engine({ 'wait.approval': good })
    const r3 = await startReal(e3, await mkWorkflow(g))
    await e3.cancel(r3.runId, 'u1')
    expect((await runOf(r3.runId)).status).toBe('cancelled')
    expect(log).toEqual(['after-good'])
  } finally { spy.mockRestore() }
})

test('cancel khi call đang chạy ngoài giao dịch: bước và lần chạy cancelled, kết quả call bị bỏ', async () => {
  let release!: () => void
  const gate = new Promise<void>((res) => { release = res })
  let inCall!: () => void
  const entered = new Promise<void>((res) => { inCall = res })
  let applied = 0
  const h = handler('send.message', async (ctx) => (ctx.step.id === A ? { call: async () => { inCall(); await gate; return async () => { applied++; return ok } } } : ok))
  const e = engine({ 'send.message': h })
  const wid = await mkWorkflow(sendGraph())
  const p = startReal(e, wid)
  await entered
  const [run] = await db.select().from(schema.workflowRun).where(eq(schema.workflowRun.workflowId, wid))
  await e.cancel(run!.id, 'u1')
  expect(await summary(run!.id)).toEqual([`${TRIG}#1:succeeded:next`, `${A}#1:cancelled`])
  release()
  await p
  expect(applied).toBe(0)
  expect((await runOf(run!.id)).status).toBe('cancelled')
  expect(await summary(run!.id)).toEqual([`${TRIG}#1:succeeded:next`, `${A}#1:cancelled`])
})

test('sweeper/engine: lần chạy running mồ côi (không bước dở, không live) quá 1 phút được đi tiếp; chưa quá 1 phút hoặc còn live thì để yên', async () => {
  const g = G([trig, send(A, 'Gửi A')], [edge(TRIG, 'next', A)])
  const t0 = Date.now()
  clock = new Date(t0)
  const old = await seed(g, [{ id: TRIG, status: 'succeeded', port: 'next', output: {} }])
  const e = new WorkflowEngine({ db, master, svc, now: () => new Date(t0 + 30_000), handlers: { 'send.message': handler('send.message', async () => ok) } })
  await e.recoverOrphans()
  expect((await runOf(old.runId)).status).toBe('running') // mới 30 giây (tính từ lúc bước kết thúc)
  const e2 = new WorkflowEngine({ db, master, svc, now: () => new Date(t0 + 120_000), handlers: { 'send.message': handler('send.message', async () => ok) } })
  expect(await e2.recoverOrphans()).toBeGreaterThanOrEqual(1)
  expect((await runOf(old.runId)).status).toBe('succeeded')
})

test('testStep: dữ liệu ghim có nhưng thiếu trường mà bước dùng → INVALID nêu bước và trường', async () => {
  const e = engine({ 'send.message': handler('send.message', async () => ok) })
  const g = tsGraph()
  const wid = await mkWorkflow(g)
  await expect(testStepOf(e, wid, g, { pins: { [TRIG]: { khac: 1 }, [A]: { ten: 'x' } } })).rejects.toMatchObject({ code: 'INVALID', message: expect.stringContaining('Kích hoạt.loai') })
  expect(await db.select().from(schema.workflowRun).where(eq(schema.workflowRun.workflowId, wid))).toHaveLength(0)
})

test('R21: lần chạy thử tainted khi kích hoạt nhận dữ liệu ngoài hoặc có bước chờ thư/link đứng trước; ngược lại theo tham số', async () => {
  const e = engine({ 'send.message': handler('send.message', async () => ok) })
  const taintedOf = async (r: { runId: string }) => (await runOf(r.runId)).tainted
  const via = (kind: string) => G([S(TRIG, kind, 'Kích hoạt', {}), send(A, 'A')], [edge(TRIG, 'next', A)])
  for (const kind of ['trigger.webhook', 'trigger.form', 'trigger.channel', 'trigger.table_row']) {
    const g = via(kind)
    expect(await taintedOf(await testStepOf(e, await mkWorkflow(g), g, { stepId: A, pins: { [TRIG]: {} } }))).toBe(true)
  }
  const manual = G([trig, send(A, 'A')], [edge(TRIG, 'next', A)])
  expect(await taintedOf(await testStepOf(e, await mkWorkflow(manual), manual, { stepId: A, pins: { [TRIG]: {} } }))).toBe(false)
  const mail = G([trig, S(B, 'wait.email', 'Chờ thư', { to: 'a@x.vn', subject: 's', body: 'b' }), send(A, 'A')], [edge(TRIG, 'next', B), edge(B, 'tra_loi', A)])
  expect(await taintedOf(await testStepOf(e, await mkWorkflow(mail), mail, { stepId: A, pins: { [TRIG]: {} } }))).toBe(true)
  const link = G([trig, S(B, 'wait.link', 'Chờ link', { hours: 1 }), send(A, 'A')], [edge(TRIG, 'next', B), edge(B, 'clicked', A)])
  expect(await taintedOf(await testStepOf(e, await mkWorkflow(link), link, { stepId: A, pins: { [TRIG]: {} } }))).toBe(true)
  // bước chờ nằm SAU bước được thử thì không tính
  expect(await taintedOf(await testStepOf(e, await mkWorkflow(link), link, { stepId: B, pins: { [TRIG]: {} } }))).toBe(false)
  // chạy thử cả workflow: có wait.link trong đồ thì tainted; tham số true luôn giữ true
  const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    const r = await e.start({ workflowId: await mkWorkflow(link), mode: 'test', trigger: 'manual', input: {}, tainted: false, runAs: 'u1' })
    expect(await taintedOf(r)).toBe(true)
    const r2 = await e.start({ workflowId: await mkWorkflow(manual), mode: 'test', trigger: 'manual', input: {}, tainted: true, runAs: 'u1' })
    expect(await taintedOf(r2)).toBe(true)
    const r3 = await e.start({ workflowId: await mkWorkflow(manual), mode: 'test', trigger: 'manual', input: {}, tainted: false, runAs: 'u1' })
    expect(await taintedOf(r3)).toBe(false)
  } finally { spy.mockRestore() }
})

// ---------- R22 ----------

test('R22.1 retry useCurrentConfig rồi retry thường: config_from_version và graph_snapshot giữ nguyên (không quay về config cũ)', async () => {
  let calls = 0
  const texts: string[] = []
  const h = handler('send.message', async (ctx) => { calls++; texts.push((ctx.config as { text: string }).text); return calls <= 2 ? { error: { code: 'CHANNEL_ERROR', message: 'lỗi' } } : ok })
  const e = engine({ 'send.message': h })
  const wid = await mkWorkflow(sendGraph('cũ'))
  const r = await startReal(e, wid)
  await publish(wid, sendGraph('mới'), 2)
  await e.retry(r.runId, { useCurrentConfig: true }) // lần 2: config mới, lỗi tiếp
  expect(await runOf(r.runId)).toMatchObject({ status: 'failed', configFromVersion: 2 })
  await e.retry(r.runId, { useCurrentConfig: false }) // lần 3: không chọn config mới, nhưng cột giữ vì snapshot vẫn mang config mới
  expect(texts.slice(0, 3)).toEqual(['cũ', 'mới', 'mới'])
  expect(await runOf(r.runId)).toMatchObject({ status: 'succeeded', configFromVersion: 2 })
})

test('R22.2 Sweeper.stop(): việc trong hàng Limiter và tick dở không giao thêm; tick sau stop không giao gì', async () => {
  const ids = await seedDue(12)
  try {
    const started: string[] = []
    let release!: () => void
    const gate = new Promise<void>((res) => { release = res })
    const sweeper = new WorkflowSweeper({ db, engine: fake({ wake: async (id: string) => { started.push(id); await gate } }), now: future, graceMs: 50, stopWaitMs: 50 })
    await sweeper.tick() // 12 việc: 5 chạy, 7 nằm trong hàng
    expect(started).toHaveLength(5)
    await sweeper.stop()
    release()
    await new Promise((r) => setTimeout(r, 100))
    expect(started).toHaveLength(5) // 7 việc trong hàng bị bỏ
    expect(await sweeper.tick()).toBe(0)
    expect(started).toHaveLength(5)
  } finally { await cleanSteps(ids) }
})

test('R22.3 promoteQueued: space chậm không làm trễ space khác; tối đa 5 space cùng lúc', async () => {
  const slow = await freshSpace(), quick = await freshSpace()
  let release!: () => void
  const gate = new Promise<void>((res) => { release = res })
  const hold = handler('send.message', async (ctx) => { if (ctx.run.spaceId === slow) await gate; return ok })
  const g = G([trig, send(A, 'Gửi')], [edge(TRIG, 'next', A)])
  const a = await seed(g, [], { spaceId: slow, status: 'queued' })
  const b = await seed(g, [], { spaceId: quick, status: 'queued' })
  const all = engine({ 'send.message': hold }).promoteQueued()
  await new Promise((r) => setTimeout(r, 400))
  expect((await runOf(b.runId)).status).toBe('succeeded') // space nhanh xong dù space chậm còn giữ
  expect((await runOf(a.runId)).status).toBe('running')
  release()
  await all
  expect((await runOf(a.runId)).status).toBe('succeeded')

  const spaces: string[] = []
  for (let i = 0; i < 8; i++) { const sp = await freshSpace(); spaces.push(sp); await seed(g, [], { spaceId: sp, status: 'queued' }) }
  let cur = 0, peak = 0
  const spy = handler('send.message', async () => { cur++; peak = Math.max(peak, cur); await new Promise((r) => setTimeout(r, 60)); cur--; return ok })
  await engine({ 'send.message': spy }).promoteQueued()
  expect(peak).toBeLessThanOrEqual(5)
  expect(peak).toBeGreaterThan(1)
})

test('R22.4 recoverStaleSteps: bước running không live quá 5 phút được xử lý (SIDE_EFFECT gián đoạn, bước khác chạy lại); chưa quá 5 phút thì để yên', async () => {
  const gT = G([trig, S(TBL, 'table.write', 'Ghi bảng', { tableId: 't1', mode: 'append', values: {} })], [edge(TRIG, 'next', TBL)])
  const gI = G([trig, S(IF, 'logic.if', 'Lớn hơn 5', { mode: 'all', conditions: [{ left: `{{${TRIG}.so}}`, op: 'gt', right: '5' }] })], [edge(TRIG, 'next', IF)])
  const old = await seed(gT, [{ id: TRIG, status: 'succeeded', port: 'next', output: {} }, { id: TBL, status: 'running' }])
  const oldIf = await seed(gI, [{ id: TRIG, status: 'succeeded', port: 'next', output: { so: 9 } }, { id: IF, status: 'running' }])
  const young = await seed(gT, [{ id: TRIG, status: 'succeeded', port: 'next', output: {} }, { id: TBL, status: 'running' }])
  const aged = new Date(Date.now() - 6 * 60_000)
  await db.update(schema.workflowStepRun).set({ startedAt: aged }).where(inArray(schema.workflowStepRun.id, [old.rows[1]!.id, oldIf.rows[1]!.id]))
  clock = new Date()
  const e = engine({ 'table.write': handler('table.write', async () => ok) })
  const n = await e.recoverStaleSteps()
  expect(n).toBeGreaterThanOrEqual(2)
  expect((await stepsOf(old.runId))[1]).toMatchObject({ status: 'failed', errorCode: 'INTERRUPTED' })
  expect(await summary(oldIf.runId)).toEqual([`${TRIG}#1:succeeded:next`]) // dòng bước dở bị xoá; bộ đón lần chạy mồ côi (housekeeping ngay sau) đi lại
  await e.recoverOrphans(0)
  expect(await summary(oldIf.runId)).toEqual([`${TRIG}#1:succeeded:next`, `${IF}#1:succeeded:true`])
  expect((await stepsOf(young.runId))[1]).toMatchObject({ status: 'running' })
  expect((await runOf(young.runId)).status).toBe('running')
})

test('R22.4 recoverStaleSteps không đụng bước đang live; Sweeper housekeeping gọi nó', async () => {
  let release!: () => void
  const gate = new Promise<void>((res) => { release = res })
  let inCall!: () => void
  const entered = new Promise<void>((res) => { inCall = res })
  const e = engine({ 'send.message': handler('send.message', async () => { inCall(); await gate; return ok }) })
  const wid = await mkWorkflow(G([trig, send(A, 'Gửi')], [edge(TRIG, 'next', A)]), await freshSpace())
  const going = startReal(e, wid)
  await entered
  await db.update(schema.workflowStepRun).set({ startedAt: new Date(Date.now() - 10 * 60_000) }).where(and(eq(schema.workflowStepRun.stepId, A), eq(schema.workflowStepRun.status, 'running')))
  await e.recoverStaleSteps()
  release()
  const r = await going
  expect(r.status).toBe('succeeded')

  let stale = 0
  const sweeper = new WorkflowSweeper({ db, engine: fake({ recoverStaleSteps: async () => { stale++; return 0 } }), now: () => new Date(0), graceMs: 20, stopWaitMs: 200 })
  for (let i = 0; i < 20; i++) await sweeper.tick()
  await sweeper.stop()
  expect(stale).toBe(1)
})

test('B2: cancelStrays huỷ bù lần chạy dở của workflow đã lưu trữ hoặc người chạy đã rời space; lần chạy bình thường và đã kết thúc giữ nguyên; sweeper housekeeping gọi nó', async () => {
  const sp = await freshSpace()
  const wait = G([trig, S(A, 'wait.delay', 'Chờ', { mode: 'for', minutes: 60 })], [edge(TRIG, 'next', A)])
  const mk = async (status: 'running' | 'waiting' | 'queued') => seed(wait, [], { spaceId: sp, status })
  const archived = await mk('waiting'); const left = await mk('queued'); const nobody = await mk('running'); const fine = await mk('waiting'); const done = await mk('waiting')
  await db.update(schema.workflow).set({ archivedAt: new Date() }).where(eq(schema.workflow.id, archived.workflowId))
  await db.insert(schema.user).values({ id: 'u7', name: 'Rời', email: 'u7@x.vn' }).onConflictDoNothing()
  await db.update(schema.workflowRun).set({ runAs: 'u7' }).where(eq(schema.workflowRun.id, left.runId)) // u7 không ở space
  await db.update(schema.workflowRun).set({ runAs: null }).where(eq(schema.workflowRun.id, nobody.runId))
  await db.update(schema.workflowRun).set({ status: 'succeeded', endedAt: new Date() }).where(eq(schema.workflowRun.id, done.runId))
  await db.update(schema.workflowRun).set({ runAs: 'u7' }).where(eq(schema.workflowRun.id, done.runId))
  expect(await engine().cancelStrays()).toBe(3)
  for (const x of [archived, left, nobody]) expect((await runOf(x.runId)).status).toBe('cancelled')
  expect((await runOf(fine.runId)).status).toBe('waiting')
  expect((await runOf(done.runId)).status).toBe('succeeded')
  expect(await engine().cancelStrays()).toBe(0)
  let n = 0
  const sweeper = new WorkflowSweeper({ db, engine: fake({ cancelStrays: async () => { n++; return 0 } }), now: () => new Date(0), graceMs: 20, stopWaitMs: 200 })
  for (let i = 0; i < 20; i++) await sweeper.tick()
  await sweeper.stop()
  expect(n).toBe(1)
})

test('M8: promoteQueued giới hạn 5 vòng loop đồng thời trên toàn hệ, không nhân theo số space', async () => {
  const g = G([trig, send(A, 'Gửi')], [edge(TRIG, 'next', A)])
  for (let i = 0; i < 4; i++) { const sp = await freshSpace(); for (let j = 0; j < 4; j++) await seed(g, [], { spaceId: sp, status: 'queued' }) }
  let cur = 0, peak = 0
  const spy = handler('send.message', async () => { cur++; peak = Math.max(peak, cur); await new Promise((r) => setTimeout(r, 40)); cur--; return ok })
  await engine({ 'send.message': spy }).promoteQueued()
  expect(peak).toBeLessThanOrEqual(5)
  expect(peak).toBeGreaterThan(1)
})

test('R2.3 Limiter chuyển suất trực tiếp cho người chờ: một run() chen vào giữa lúc nhả không làm vượt trần', async () => {
  const l = new Limiter(1)
  let cur = 0, peak = 0
  const job = async () => { cur++; peak = Math.max(peak, cur); await new Promise((r) => setTimeout(r, 5)); cur-- }
  let c: Promise<void> = Promise.resolve()
  const a = l.run(async () => {
    await new Promise((r) => setTimeout(r, 5))
    // chạy đúng giữa lúc a nhả suất và người chờ b được đánh thức
    queueMicrotask(() => queueMicrotask(() => { c = l.run(job) }))
  })
  const b = l.run(job)
  await Promise.all([a, b])
  await c
  expect(peak).toBe(1)
})
