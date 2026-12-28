// NC19: bộ chạy workflow lõi: rẽ nhánh, chờ, lỗi, hạn mức, đua, bước có tác dụng ngoài.
import { randomBytes, randomUUID } from 'node:crypto'
import { and, asc, DrizzleQueryError, eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, insertRun, readStepState, stepRunsOf, insertStepRun, finishStepRun, newWrappedSpaceKey, notifyIn, runMigrations, schema, WorkflowError, type Db } from '@aris/db'
import type { Graph, StepKind } from '@aris/contracts/workflows'
import { isSqlError, testTaint, WorkflowEngine, runVarsOf } from '../src/workflows/engine.ts'
import type { StepHandler, StepServices, WakeEvent } from '../src/workflows/types.ts'

const master = randomBytes(32)
const linkSecret = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>
let clock = new Date()
const DAY = 24 * 3600_000
const svc = { notify: notifyIn, publicUrl: 'https://aris.test', linkSecret } as unknown as StepServices
const engine = (handlers?: Partial<Record<StepKind, StepHandler>>) => new WorkflowEngine({ db, master, svc, now: () => clock, handlers })

const S = (id: string, kind: string, name: string, config: unknown) => ({ id, kind, name, config, pos: { x: 0, y: 0 } })
const TRIG = 's_trig0001', IF = 's_if000001', DELAY = 's_delay001', SW = 's_sw000001', SEND = 's_send0001', SEND2 = 's_send0002'
const trig = S(TRIG, 'trigger.manual', 'Kích hoạt', { fields: [] })
const edge = (from: string, port: string, to: string) => ({ from, port, to })
const G = (steps: unknown[], edges: ReturnType<typeof edge>[]) => ({ steps, edges }) as Graph
const send = (id = SEND, name = 'Gửi tin') => S(id, 'send.message', name, { to: 'member', userIds: ['u1'], text: 'Xin chào' })
const delayFor = (minutes: number) => S(DELAY, 'wait.delay', 'Chờ', { mode: 'for', minutes })

const handler = (kind: StepKind, run: StepHandler['run'], resume?: StepHandler['resume']): StepHandler => ({ kind, run, resume })
const ok = { port: 'done', output: { ok: 1 } }

let nWf = 0
async function mkWorkflow(graph: Graph, o: { spaceId?: string; published?: boolean; archived?: boolean } = {}) {
  const id = `w${++nWf}-${randomUUID().slice(0, 6)}`
  const spaceId = o.spaceId ?? 's1'
  const versionId = `v-${id}`
  await db.insert(schema.workflow).values({ id, orgId: 'o1', spaceId, name: `Quy trình ${nWf}`, draft: graph, createdBy: 'u1', status: 'on', runAs: 'u1', archivedAt: o.archived ? clock : null })
  if (o.published !== false) {
    await db.insert(schema.workflowVersion).values({ id: versionId, orgId: 'o1', spaceId, workflowId: id, version: 1, graph, publishedBy: 'u1' })
    await db.update(schema.workflow).set({ currentVersionId: versionId }).where(eq(schema.workflow.id, id))
  }
  return id
}
const startReal = (e: WorkflowEngine, workflowId: string, input: unknown = {}) => e.start({ workflowId, mode: 'real', trigger: 'manual', input, tainted: false, runAs: 'u1' })
const stepsOf = (runId: string) => db.select().from(schema.workflowStepRun).where(eq(schema.workflowStepRun.runId, runId)).orderBy(asc(schema.workflowStepRun.seq))
const runOf = async (runId: string) => (await db.select().from(schema.workflowRun).where(eq(schema.workflowRun.id, runId)))[0]!
const wfOf = async (id: string) => (await db.select().from(schema.workflow).where(eq(schema.workflow.id, id)))[0]!
const summary = async (runId: string) => (await stepsOf(runId)).map((s) => `${s.stepId}:${s.status}${s.port ? `:${s.port}` : ''}`)

beforeAll(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {}) // engine log lỗi bất ngờ có chủ đích; giữ đầu ra test sạch
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values([{ id: 'u1', name: 'Lan', email: 'lan@x.vn' }])
  await db.insert(schema.organization).values({ id: 'o1', name: 'An Phát', slug: 'o1' })
  for (const s of ['s1', 's2', 's3', 's4', 's5', 's6']) {
    await db.insert(schema.space).values({ id: s, orgId: 'o1', name: s, ownerId: 'u1' })
    await db.insert(schema.spaceMember).values({ spaceId: s, userId: 'u1', orgId: 'o1', role: 'owner' })
    await db.insert(schema.spaceKey).values({ spaceId: s, orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, s) })
  }
  // Bẫy DB: chèn bước có mã BAD thì ném lỗi tầng DB (mô phỏng lỗi ngoài savepoint của handler).
  await db.execute(sql.raw(`create function wf_test_boom() returns trigger language plpgsql as $$ begin if new.step_id = 's_bad00001' then raise exception 'boom DB'; end if; return new; end $$`))
  await db.execute(sql.raw('create trigger wf_test_boom before insert on workflow_step_run for each row execute function wf_test_boom()'))
})
afterAll(async () => { vi.restoreAllMocks(); await end?.(); await t?.drop() })

// ---------- rẽ nhánh và chờ ----------

const ifDelayGraph = () => G(
  [trig, S(IF, 'logic.if', 'Lớn hơn 5', { mode: 'all', conditions: [{ left: `{{${TRIG}.so}}`, op: 'gt', right: '5' }] }), delayFor(2 * 24 * 60)],
  [edge(TRIG, 'next', IF), edge(IF, 'true', DELAY)],
)

test('manual → if Đúng → delay 2 ngày: chờ tới +2 ngày, wake due thì xong', async () => {
  clock = new Date()
  const e = engine()
  const w = await mkWorkflow(ifDelayGraph())
  const r = await startReal(e, w, { so: 9 })
  expect(r.status).toBe('waiting')
  const steps = await stepsOf(r.runId)
  expect(steps.map((s) => s.stepId)).toEqual([TRIG, IF, DELAY])
  expect(steps[2]).toMatchObject({ status: 'waiting', waitReason: 'timer' })
  expect(steps[2]!.dueAt!.getTime()).toBe(clock.getTime() + 2 * DAY)
  expect(steps[1]).toMatchObject({ status: 'succeeded', port: 'true' })

  clock = new Date(clock.getTime() + 2 * DAY)
  await e.wake(steps[2]!.id, { kind: 'due' })
  expect(await summary(r.runId)).toEqual([`${TRIG}:succeeded:next`, `${IF}:succeeded:true`, `${DELAY}:succeeded:next`])
  const run = await runOf(r.runId)
  expect(run.status).toBe('succeeded')
  expect(run.endedAt).not.toBeNull()
})

test('cùng đồ với so: 1 → đi Sai, không có cạnh → xong sau 2 bước', async () => {
  const w = await mkWorkflow(ifDelayGraph())
  const r = await startReal(engine(), w, { so: 1 })
  expect(r.status).toBe('succeeded')
  expect(await summary(r.runId)).toEqual([`${TRIG}:succeeded:next`, `${IF}:succeeded:false`])
})

test('logic.switch: khớp case (không phân biệt hoa thường, bỏ khoảng trắng), không khớp thì cổng other', async () => {
  const g = G([trig, S(SW, 'logic.switch', 'Loại', { value: `{{${TRIG}.loai}}`, cases: [{ key: 'a', equals: 'Đơn lẻ' }, { key: 'b', equals: ' SỈ ' }] })], [edge(TRIG, 'next', SW)])
  const w = await mkWorkflow(g)
  for (const [loai, port] of [['  sỉ', 'b'], ['đơn lẻ', 'a'], ['linh tinh', 'other']] as const) {
    const r = await startReal(engine(), w, { loai })
    expect((await stepsOf(r.runId))[1]).toMatchObject({ stepId: SW, port })
  }
})

test('wait.delay until: quá khứ đi tiếp ngay, tương lai chờ đúng giờ, sai định dạng hoặc xa hơn 30 ngày là INVALID_VALUE', async () => {
  clock = new Date()
  const mk = (at: string) => mkWorkflow(G([trig, S(DELAY, 'wait.delay', 'Chờ', { mode: 'until', at })], [edge(TRIG, 'next', DELAY)]))
  const past = await startReal(engine(), await mk(new Date(clock.getTime() - 1000).toISOString()))
  expect(past.status).toBe('succeeded')
  const future = new Date(clock.getTime() + 3 * DAY)
  const f = await startReal(engine(), await mk(future.toISOString()))
  expect(f.status).toBe('waiting')
  expect((await stepsOf(f.runId))[1]!.dueAt!.getTime()).toBe(future.getTime())
  for (const at of ['không phải ngày', new Date(clock.getTime() + 31 * DAY).toISOString()]) {
    const r = await startReal(engine(), await mk(at))
    expect(r.status).toBe('failed')
    expect((await stepsOf(r.runId))[1]).toMatchObject({ status: 'failed', errorCode: 'INVALID_VALUE' })
  }
})

test('wake: skip chỉ có tác dụng với lần chạy thử; hai wake song song chỉ đi một lần', async () => {
  clock = new Date()
  const g = G([trig, delayFor(60), S(SW, 'logic.switch', 'Sau chờ', { value: 'x', cases: [{ key: 'a', equals: 'x' }] })], [edge(TRIG, 'next', DELAY), edge(DELAY, 'next', SW)])
  const w = await mkWorkflow(g)
  const real = await startReal(engine(), w)
  const waiting = (await stepsOf(real.runId))[1]!
  await engine().wake(waiting.id, { kind: 'skip' })
  expect((await stepsOf(real.runId))[1]!.status).toBe('waiting')
  expect((await runOf(real.runId)).status).toBe('waiting')

  const test_ = await engine().start({ workflowId: w, mode: 'test', trigger: 'manual', input: {}, tainted: false, runAs: 'u1' })
  expect(test_.status).toBe('waiting')
  const tw = (await stepsOf(test_.runId))[1]!
  await engine().wake(tw.id, { kind: 'skip' })
  expect(await summary(test_.runId)).toEqual([`${TRIG}:succeeded:next`, `${DELAY}:succeeded:next`, `${SW}:succeeded:a`])

  const run2 = await startReal(engine(), w)
  const w2 = (await stepsOf(run2.runId))[1]!
  clock = new Date(clock.getTime() + 2 * 3600_000)
  await Promise.all([engine().wake(w2.id, { kind: 'due' }), engine().wake(w2.id, { kind: 'due' })])
  expect(await summary(run2.runId)).toEqual([`${TRIG}:succeeded:next`, `${DELAY}:succeeded:next`, `${SW}:succeeded:a`])
})

test('wake bước không còn waiting, hoặc không tồn tại: bỏ qua, không lỗi', async () => {
  const w = await mkWorkflow(G([trig], []))
  const r = await startReal(engine(), w)
  const [s] = await stepsOf(r.runId)
  await engine().wake(s!.id, { kind: 'due' })
  await engine().wake('khong-co', { kind: 'due' })
  expect(await summary(r.runId)).toEqual([`${TRIG}:succeeded:next`])
})

// ---------- lỗi ----------

const failGraph = (connectError: boolean) => G(
  [trig, send(SEND, 'Gửi A'), send(SEND2, 'Gửi B')],
  [edge(TRIG, 'next', SEND), ...(connectError ? [edge(SEND, 'error', SEND2)] : [])],
)
const failing = handler('send.message', async () => ({ error: { code: 'CHANNEL_ERROR', message: 'Kênh không gửi được' } }))

test('bước trả lỗi và cổng error đã nối: đi tiếp theo cổng lỗi với đầu ra {error_code, error}', async () => {
  const seen: unknown[] = []
  const e = engine({ 'send.message': handler('send.message', async (ctx) => {
    if (ctx.step.id === SEND) return { error: { code: 'CHANNEL_ERROR', message: 'Kênh không gửi được' } }
    seen.push(ctx.outputs.get(SEND))
    return ok
  }) })
  const w = await mkWorkflow(failGraph(true))
  const r = await startReal(e, w)
  expect(r.status).toBe('succeeded')
  expect(await summary(r.runId)).toEqual([`${TRIG}:succeeded:next`, `${SEND}:succeeded:error`, `${SEND2}:succeeded:done`])
  expect(seen).toEqual([{ error_code: 'CHANNEL_ERROR', error: 'Kênh không gửi được' }])
  expect((await wfOf(w)).failStreak).toBe(0)
})

test('cổng error chưa nối: bước và lần chạy failed, failStreak +1, lời lỗi chép vào lần chạy', async () => {
  const w = await mkWorkflow(failGraph(false))
  const r = await startReal(engine({ 'send.message': failing }), w)
  expect(r.status).toBe('failed')
  expect((await stepsOf(r.runId))[1]).toMatchObject({ status: 'failed', errorCode: 'CHANNEL_ERROR', error: 'Kênh không gửi được' })
  expect(await runOf(r.runId)).toMatchObject({ status: 'failed', error: 'Kênh không gửi được' })
  expect((await wfOf(w)).failStreak).toBe(1)
})

test('lỗi liên tiếp (NC24: báo ở lỗi 1 và 5, cùng một dòng): một thông báo workflow.failing cho run_as; thành công thì đặt lại 0; lần chạy thử không tính', async () => {
  const g = G([trig, S(IF, 'logic.if', 'Có?', { mode: 'all', conditions: [{ left: `{{${TRIG}.ok}}`, op: 'eq', right: 'co' }] }), send()], [edge(TRIG, 'next', IF), edge(IF, 'false', SEND)])
  const w = await mkWorkflow(g)
  const e = engine({ 'send.message': failing })
  const notices = () => db.select().from(schema.notification).where(and(eq(schema.notification.type, 'workflow.failing'), eq(schema.notification.userId, 'u1'), eq(schema.notification.dedupeKey, `workflow-failing:${w}`)))
  const before = 1 // chuỗi lỗi mới mở thông báo ở lỗi 1; lỗi 5 mở lại đúng dòng đó
  for (let i = 0; i < 3; i++) await startReal(e, w, { ok: 'khong' })
  expect((await wfOf(w)).failStreak).toBe(3)
  expect((await startReal(e, w, { ok: 'co' })).status).toBe('succeeded')
  expect((await wfOf(w)).failStreak).toBe(0)
  for (let i = 0; i < 4; i++) await startReal(e, w, { ok: 'khong' })
  expect((await notices()).length).toBe(before)
  await e.start({ workflowId: w, mode: 'test', trigger: 'manual', input: { ok: 'khong' }, tainted: false, runAs: 'u1' })
  expect((await wfOf(w)).failStreak).toBe(4)
  expect((await notices()).length).toBe(before)
  await startReal(e, w, { ok: 'khong' })
  expect((await wfOf(w)).failStreak).toBe(5)
  const n = await notices()
  expect(n.length).toBe(before)
  expect(n.at(-1)).toMatchObject({ type: 'workflow.failing' })
  expect(n.at(-1)!.body).toContain('5')
  await startReal(e, w, { ok: 'khong' })
  expect((await notices()).length).toBe(before)
})

test('biến thiếu → lỗi VAR_MISSING nêu tên bước, bước kế không chạy', async () => {
  const g = G([trig, S(SW, 'logic.switch', 'Loại', { value: `{{${TRIG}.khong_co}}`, cases: [{ key: 'a', equals: 'x' }] })], [edge(TRIG, 'next', SW)])
  const r = await startReal(engine(), await mkWorkflow(g), { co: 1 })
  expect(r.status).toBe('failed')
  expect((await stepsOf(r.runId))[1]).toMatchObject({ status: 'failed', errorCode: 'VAR_MISSING' })
  expect((await stepsOf(r.runId))[1]!.error).toContain('Kích hoạt.khong_co')
})

test('loại bước chưa có bộ xử lý: bước lỗi OTHER_ERROR, không treo', async () => {
  const g = G([trig, S('s_bot00001', 'bot.task', 'Bot', { botId: 'b', instruction: 'x' })], [edge(TRIG, 'next', 's_bot00001')])
  // bot.task đã có bộ xử lý thật (Task 8): gỡ nó để dựng loại bước không có bộ xử lý
  const r = await startReal(engine({ 'bot.task': undefined }), await mkWorkflow(g))
  expect(r.status).toBe('failed')
  expect((await stepsOf(r.runId))[1]).toMatchObject({ status: 'failed', errorCode: 'OTHER_ERROR' })
})

test('bộ xử lý ném lỗi bất ngờ: bước failed OTHER_ERROR, giao dịch còn dùng được, đầu ra bước trước còn nguyên', async () => {
  const boom = handler('send.message', async (ctx) => {
    try { await ctx.tx.execute(sql`select 1/0`) } catch { /* giao dịch đã hỏng, savepoint phải cứu được */ }
    throw new Error('hỏng bí mật nội bộ')
  })
  const w = await mkWorkflow(failGraph(false))
  const r = await startReal(engine({ 'send.message': boom }), w)
  expect(r.status).toBe('failed')
  const [a, b] = await stepsOf(r.runId)
  expect(a).toMatchObject({ status: 'succeeded' })
  expect(b).toMatchObject({ status: 'failed', errorCode: 'OTHER_ERROR' })
  expect(b!.error).not.toContain('bí mật')
  expect(await runOf(r.runId)).toMatchObject({ status: 'failed' })
})

test('đầu ra > 64 KB: bước thành lỗi (không kẹt running); có cổng error thì đi cổng lỗi', async () => {
  const big = handler('send.message', async (ctx) => (ctx.step.id === SEND ? { port: 'done', output: { big: 'x'.repeat(70_000) } } : ok))
  const r1 = await startReal(engine({ 'send.message': big }), await mkWorkflow(failGraph(false)))
  expect(r1.status).toBe('failed')
  expect((await stepsOf(r1.runId))[1]).toMatchObject({ status: 'failed', errorCode: 'OTHER_ERROR' })
  expect((await stepsOf(r1.runId))[1]!.error).toContain('64 KB')
  const r2 = await startReal(engine({ 'send.message': big }), await mkWorkflow(failGraph(true)))
  expect(r2.status).toBe('succeeded')
  expect(await summary(r2.runId)).toEqual([`${TRIG}:succeeded:next`, `${SEND}:succeeded:error`, `${SEND2}:succeeded:done`])
})

test('trạng thái chờ có state quá lớn cũng thành lỗi bước', async () => {
  const w = await mkWorkflow(failGraph(false))
  const e = engine({ 'send.message': handler('send.message', async () => ({ wait: { reason: 'link', dueAt: null, state: 'x'.repeat(70_000) } })) })
  const r = await startReal(e, w)
  expect(r.status).toBe('failed')
  expect((await stepsOf(r.runId))[1]).toMatchObject({ status: 'failed', errorCode: 'OTHER_ERROR' })
})

// ---------- đồng thời ----------

test('advance hai lần song song: không tạo bước trùng', async () => {
  const w = await mkWorkflow(ifDelayGraph())
  const wf = (await db.select().from(schema.workflow).where(eq(schema.workflow.id, w)))[0]!
  const run = await db.transaction((tx) => insertRun(tx, master, { workflow: wf, versionId: wf.currentVersionId, graphSnapshot: null, mode: 'real', trigger: 'manual', input: { so: 9 }, tainted: false, runAs: 'u1', status: 'running' }))
  const e = engine()
  await Promise.all([e.advance(run.id), e.advance(run.id), e.advance(run.id)])
  expect((await stepsOf(run.id)).map((s) => s.seq)).toEqual([1, 2, 3])
  expect((await runOf(run.id)).status).toBe('waiting')
})

// ---------- hạn mức ----------

const bulkRuns = async (workflowId: string, spaceId: string, n: number, o: { status: string; mode?: 'real' | 'test' }) => {
  await db.insert(schema.workflowRun).values(Array.from({ length: n }, () => ({
    id: randomUUID(), orgId: 'o1', spaceId, workflowId, mode: o.mode ?? 'real', trigger: 'manual', status: o.status, runAs: 'u1', input: null, tainted: false,
  })))
}

test('20 lần chạy running trong space thì lần thứ 21 là queued và chưa đi bước; chờ/xong không tính', async () => {
  const w = await mkWorkflow(ifDelayGraph(), { spaceId: 's2' })
  await bulkRuns(w, 's2', 19, { status: 'running' })
  await bulkRuns(w, 's2', 5, { status: 'waiting' })
  const r20 = await startReal(engine(), w, { so: 9 })
  expect(r20.status).toBe('waiting') // lần thứ 20 được chạy; rồi chờ thì nhả chỗ
  await bulkRuns(w, 's2', 1, { status: 'running' })
  const r21 = await startReal(engine(), w, { so: 9 })
  expect(r21.status).toBe('queued')
  expect(await stepsOf(r21.runId)).toEqual([])
  expect((await runOf(r21.runId)).status).toBe('queued')
})

test('trần 20 running không đua: 5 start song song khi còn 1 chỗ thì đúng 1 chạy, 4 queued', async () => {
  const w = await mkWorkflow(G([trig], []), { spaceId: 's4' })
  await bulkRuns(w, 's4', 19, { status: 'running' })
  let release!: () => void
  const gate = new Promise<void>((res) => { release = res })
  const e = engine({ 'trigger.manual': handler('trigger.manual', async (ctx) => { await gate; return { port: 'next', output: ctx.input } }) })
  setTimeout(() => release(), 400)
  const rs = await Promise.all(Array.from({ length: 5 }, () => startReal(e, w)))
  expect(rs.filter((r) => r.status === 'queued')).toHaveLength(4)
  expect(rs.filter((r) => r.status === 'succeeded')).toHaveLength(1)
})

test('lần chạy thật thứ 201 trong giờ: LIMIT; lần chạy thử không bị chặn; quá giờ thì không tính', async () => {
  clock = new Date()
  const w = await mkWorkflow(G([trig], []), { spaceId: 's3' })
  await bulkRuns(w, 's3', 199, { status: 'succeeded' })
  await bulkRuns(w, 's3', 50, { status: 'succeeded', mode: 'test' })
  expect((await startReal(engine(), w)).status).toBe('succeeded') // thứ 200
  await expect(startReal(engine(), w)).rejects.toMatchObject({ code: 'LIMIT' })
  await expect(startReal(engine(), w)).rejects.toBeInstanceOf(WorkflowError)
  expect((await engine().start({ workflowId: w, mode: 'test', trigger: 'manual', input: {}, tainted: false, runAs: 'u1' })).status).toBe('succeeded')
  clock = new Date(Date.now() + 2 * 3600_000)
  expect((await startReal(engine(), w)).status).toBe('succeeded')
  clock = new Date()
})

test('trần 200/giờ không đua: còn 1 chỗ, 5 start song song thì đúng 1 qua, 4 LIMIT', async () => {
  clock = new Date()
  const w = await mkWorkflow(G([trig], []), { spaceId: 's5' })
  await bulkRuns(w, 's5', 199, { status: 'succeeded' })
  const e = engine()
  const rs = await Promise.allSettled(Array.from({ length: 5 }, () => startReal(e, w)))
  expect(rs.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
  const rej = rs.filter((r) => r.status === 'rejected') as PromiseRejectedResult[]
  expect(rej).toHaveLength(4)
  for (const r of rej) expect(r.reason).toMatchObject({ code: 'LIMIT' })
})

test('start: workflow lưu trữ, chưa xuất bản (real), không tồn tại bị từ chối; test dùng đồ truyền vào', async () => {
  await expect(startReal(engine(), await mkWorkflow(G([trig], []), { archived: true }))).rejects.toMatchObject({ code: 'INVALID' })
  const draft = await mkWorkflow(G([trig], []), { published: false })
  await expect(startReal(engine(), draft)).rejects.toMatchObject({ code: 'INVALID' })
  await expect(startReal(engine(), 'khong-co')).rejects.toMatchObject({ code: 'NOT_FOUND' })
  const own = G([trig, delayFor(5)], [edge(TRIG, 'next', DELAY)])
  const r = await engine().start({ workflowId: draft, mode: 'test', trigger: 'manual', input: { a: 1 }, tainted: true, runAs: 'u1', graph: own })
  expect(r.status).toBe('waiting')
  expect(await runOf(r.runId)).toMatchObject({ mode: 'test', versionId: null, tainted: true })
  expect((await runOf(r.runId)).graphSnapshot).toEqual(own)
})

// ---------- bước có tác dụng ngoài (R14) ----------

test('bước SIDE_EFFECT commit running riêng trước khi làm thật (thấy được từ kết nối khác), chạy đúng một lần', async () => {
  let calls = 0
  let seen: string | undefined
  const h = handler('send.message', async (ctx) => {
    calls++
    const [s] = await db.select().from(schema.workflowStepRun).where(eq(schema.workflowStepRun.id, ctx.stepRun.id)) // kết nối khác của pool
    seen = s?.status
    return ok
  })
  const r = await startReal(engine({ 'send.message': h }), await mkWorkflow(failGraph(false)))
  expect(r.status).toBe('succeeded')
  expect(calls).toBe(1)
  expect(seen).toBe('running')
})

test('advance song song khi bước SIDE_EFFECT đang làm: không gửi trùng', async () => {
  let calls = 0
  let release!: () => void
  const gate = new Promise<void>((res) => { release = res })
  const h = handler('send.message', async () => { calls++; await gate; return ok })
  const w = await mkWorkflow(failGraph(false))
  const wf = await wfOf(w)
  const run = await db.transaction((tx) => insertRun(tx, master, { workflow: wf, versionId: wf.currentVersionId, graphSnapshot: null, mode: 'real', trigger: 'manual', input: {}, tainted: false, runAs: 'u1', status: 'running' }))
  const e = engine({ 'send.message': h })
  const first = e.advance(run.id)
  await vi.waitFor(async () => { expect(calls).toBe(1) })
  await Promise.all([e.advance(run.id), e.advance(run.id)])
  release()
  await first
  expect(calls).toBe(1)
  expect(await summary(run.id)).toEqual([`${TRIG}:succeeded:next`, `${SEND}:succeeded:done`])
})

test('advance thấy bước cuối đang running (đã commit, chưa xong): return, không chạy lại', async () => {
  let calls = 0
  const h = handler('send.message', async () => { calls++; return ok })
  const w = await mkWorkflow(failGraph(false))
  const wf = await wfOf(w)
  const run = await db.transaction(async (tx) => {
    const r = await insertRun(tx, master, { workflow: wf, versionId: wf.currentVersionId, graphSnapshot: null, mode: 'real', trigger: 'manual', input: {}, tainted: false, runAs: 'u1', status: 'running' })
    const a = await insertStepRun(tx, master, { run: r, stepId: TRIG, input: null })
    await finishStepRun(tx, master, { stepRun: a, status: 'succeeded', port: 'next', output: {}, now: clock })
    await insertStepRun(tx, master, { run: r, stepId: SEND, input: null })
    return r
  })
  await engine({ 'send.message': h }).advance(run.id)
  expect(calls).toBe(0)
  expect((await stepsOf(run.id))[1]).toMatchObject({ stepId: SEND, status: 'running' })
  expect((await runOf(run.id)).status).toBe('running')
})

test('lần chạy bị huỷ giữa hai đoạn của bước SIDE_EFFECT: không làm thật, bước chuyển cancelled', async () => {
  let calls = 0
  const w = await mkWorkflow(failGraph(false))
  const e = engine({
    'trigger.manual': handler('trigger.manual', async (ctx) => {
      ctx.afterCommit(async () => { await db.update(schema.workflowRun).set({ status: 'cancelled' }).where(eq(schema.workflowRun.id, ctx.run.id)) })
      return { port: 'next', output: ctx.input }
    }),
    'send.message': handler('send.message', async () => { calls++; return ok }),
  })
  const r = await startReal(e, w)
  expect(r.status).toBe('cancelled')
  expect(calls).toBe(0)
  expect(await summary(r.runId)).toEqual([`${TRIG}:succeeded:next`, `${SEND}:cancelled`])
})

// ---------- afterCommit và biến của lần chạy ----------

test('afterCommit chạy sau commit theo thứ tự; bước lỗi thì bỏ afterCommit của nó; runVars có link ký', async () => {
  const log: string[] = []
  let vars: unknown
  const w = await mkWorkflow(G([trig, send(SEND, 'A'), send(SEND2, 'B')], [edge(TRIG, 'next', SEND), edge(SEND, 'done', SEND2)]))
  const e = engine({
    'trigger.manual': handler('trigger.manual', async (ctx) => { ctx.afterCommit(async () => { log.push('trig') }); return { port: 'next', output: {} } }),
    'send.message': handler('send.message', async (ctx) => {
      vars = ctx.runVars
      ctx.afterCommit(async () => { log.push(ctx.step.id === SEND ? 'a' : 'b'); const [s] = await db.select().from(schema.workflowStepRun).where(eq(schema.workflowStepRun.id, ctx.stepRun.id)); log.push(`seen:${s!.status}`) })
      return ctx.step.id === SEND2 ? { error: { code: 'OTHER_ERROR', message: 'x' } } : ok
    }),
  })
  const r = await startReal(e, w)
  expect(r.status).toBe('failed')
  expect(log).toEqual(['trig', 'a', 'seen:succeeded']) // afterCommit của bước B (lỗi) bị bỏ
  expect(vars).toEqual(runVarsOf(r.runId, svc))
  expect((vars as { resume_link: string }).resume_link).toMatch(/^https:\/\/aris\.test\/w\/resume\/.+\..+$/)
})

test('wake gọi resume của bộ xử lý; bộ xử lý không có resume thì bước lỗi', async () => {
  const events: WakeEvent[] = []
  const waitFor = (resume?: StepHandler['resume']) => handler('send.message', async () => ({ wait: { reason: 'approval', dueAt: null } }), resume)
  const g = G([trig, send(), S(SW, 'logic.switch', 'Sau', { value: 'x', cases: [{ key: 'a', equals: 'x' }] })], [edge(TRIG, 'next', SEND), edge(SEND, 'done', SW)])
  const w = await mkWorkflow(g)
  const e1 = engine({ 'send.message': waitFor(async (_c, ev) => { events.push(ev); return { port: 'done', output: { duyet: true } } }) })
  const r = await startReal(e1, w)
  expect(r.status).toBe('waiting')
  const s = (await stepsOf(r.runId))[1]!
  expect(s).toMatchObject({ status: 'waiting', waitReason: 'approval' })
  await e1.wake(s.id, { kind: 'approval', choice: 'approve', proposal: 'p', by: 'u1' })
  expect(events).toEqual([{ kind: 'approval', choice: 'approve', proposal: 'p', by: 'u1' }])
  expect(await summary(r.runId)).toEqual([`${TRIG}:succeeded:next`, `${SEND}:succeeded:done`, `${SW}:succeeded:a`])

  const e2 = engine({ 'send.message': waitFor() })
  const r2 = await startReal(e2, w)
  await e2.wake((await stepsOf(r2.runId))[1]!.id, { kind: 'due' })
  expect(await runOf(r2.runId)).toMatchObject({ status: 'failed' })
  expect((await stepsOf(r2.runId))[1]).toMatchObject({ status: 'failed', errorCode: 'OTHER_ERROR' })

  const e3 = engine({ 'send.message': waitFor(async () => ({ wait: { reason: 'approval', dueAt: null, state: { lan: 2 } } })) })
  const r3 = await startReal(e3, w)
  await e3.wake((await stepsOf(r3.runId))[1]!.id, { kind: 'due' })
  expect(await runOf(r3.runId)).toMatchObject({ status: 'waiting' })
  expect((await stepsOf(r3.runId))[1]).toMatchObject({ status: 'waiting' })
})

// ---------- vòng sửa 1 ----------

const BAD = 's_bad00001'
const badStep = S(BAD, 'wait.delay', 'Bước hỏng DB', { mode: 'for', minutes: 5 })
const insertRunning = async (w: string, input: unknown = {}) => {
  const wf = await wfOf(w)
  return db.transaction((tx) => insertRun(tx, master, { workflow: wf, versionId: wf.currentVersionId, graphSnapshot: null, mode: 'real', trigger: 'manual', input, tainted: false, runAs: 'u1', status: 'running' }))
}

test('I1: kết quả bước SIDE_EFFECT commit ngay (kèm afterCommit); bước sau ném ở tầng DB thì bước side vẫn succeeded; start vẫn trả runId', async () => {
  const log: string[] = []
  const h = handler('send.message', async (ctx) => { ctx.afterCommit(async () => { log.push('after') }); return ok })
  const g = G([trig, send(), badStep], [edge(TRIG, 'next', SEND), edge(SEND, 'done', BAD)])
  const w = await mkWorkflow(g)
  const run = await insertRunning(w)
  await expect(engine({ 'send.message': h }).advance(run.id)).rejects.toThrow(/Failed query: insert into "workflow_step_run"/)
  expect(await summary(run.id)).toEqual([`${TRIG}:succeeded:next`, `${SEND}:succeeded:done`])
  expect(log).toEqual(['after'])
  const r = await startReal(engine({ 'send.message': h }), w)
  expect(r.runId).toBeTruthy()
  expect(r.status).toBe('running')
  expect(await summary(r.runId)).toEqual([`${TRIG}:succeeded:next`, `${SEND}:succeeded:done`])
})

test('I1: kết quả resume (wake) commit ngay; bước sau ném ở tầng DB thì bước vừa tiếp tục vẫn succeeded', async () => {
  const log: string[] = []
  const h = handler('send.message', async () => ({ wait: { reason: 'approval', dueAt: null } }), async (ctx) => { ctx.afterCommit(async () => { log.push('after') }); return ok })
  const g = G([trig, send(), badStep], [edge(TRIG, 'next', SEND), edge(SEND, 'done', BAD)])
  const e = engine({ 'send.message': h })
  const r = await startReal(e, await mkWorkflow(g))
  expect(r.status).toBe('waiting')
  await expect(e.wake((await stepsOf(r.runId))[1]!.id, { kind: 'due' })).rejects.toThrow(/Failed query: insert into "workflow_step_run"/)
  expect(await summary(r.runId)).toEqual([`${TRIG}:succeeded:next`, `${SEND}:succeeded:done`])
  expect(log).toEqual(['after'])
})

test('I2: handler trả undefined, đầu ra vòng tham chiếu/BigInt, state vòng tham chiếu: bước lỗi, lần chạy failed, không kẹt', async () => {
  const circ: Record<string, unknown> = {}; circ.self = circ
  const cases: Array<[string, StepHandler['run']]> = [
    ['undefined', async () => undefined as never],
    ['vòng tham chiếu', async () => ({ port: 'done', output: circ })],
    ['BigInt', async () => ({ port: 'done', output: { n: 10n } })],
    ['state vòng', async () => ({ wait: { reason: 'link', dueAt: null, state: circ } })],
    ['kết quả lạ', async () => ({ gi: 1 }) as never],
  ]
  for (const [name, run] of cases) {
    const r = await startReal(engine({ 'send.message': handler('send.message', run) }), await mkWorkflow(failGraph(false)))
    expect(r.status, name).toBe('failed')
    expect((await stepsOf(r.runId))[1], name).toMatchObject({ status: 'failed', errorCode: 'OTHER_ERROR' })
  }
})

test('I2: handler trả đầu ra undefined thì lưu null, bước kế đọc được; output chuẩn hoá qua JSON trong cùng lượt (M4)', async () => {
  const seen: unknown[] = []
  const g = G([trig, send(SEND, 'A'), send(SEND2, 'B')], [edge(TRIG, 'next', SEND), edge(SEND, 'done', SEND2)])
  const e = engine({ 'send.message': handler('send.message', async (ctx) => {
    if (ctx.step.id === SEND) return { port: 'done', output: { a: undefined, d: new Date('2026-01-02T00:00:00Z'), b: 1 } }
    seen.push(ctx.outputs.get(SEND))
    return ok
  }) })
  await startReal(e, await mkWorkflow(g))
  expect(seen).toEqual([{ d: '2026-01-02T00:00:00.000Z', b: 1 }])
})

test('I2: bản mã đầu vào hỏng: advance đặt lần chạy failed (không kẹt running); wake thì bước và lần chạy failed', async () => {
  const w = await mkWorkflow(ifDelayGraph())
  const run = await insertRunning(w, { so: 9 })
  await db.update(schema.workflowRun).set({ input: 'khong-phai-ban-ma' }).where(eq(schema.workflowRun.id, run.id))
  await engine().advance(run.id)
  expect(await runOf(run.id)).toMatchObject({ status: 'failed', error: 'Không đọc được dữ liệu của lần chạy' })

  const e = engine()
  const r = await startReal(e, w, { so: 9 })
  expect(r.status).toBe('waiting')
  await db.update(schema.workflowRun).set({ input: 'hong' }).where(eq(schema.workflowRun.id, r.runId))
  clock = new Date(clock.getTime() + 3 * DAY) // tới hạn chờ
  await e.wake((await stepsOf(r.runId))[2]!.id, { kind: 'due' })
  expect(await runOf(r.runId)).toMatchObject({ status: 'failed' })
  expect((await stepsOf(r.runId))[2]).toMatchObject({ status: 'failed', errorCode: 'OTHER_ERROR' })
})

test('I3: giá trị biến chứa {{...}} không bị thay lần hai', async () => {
  const g = G([trig, S(SW, 'logic.switch', 'Loại', { value: `{{${TRIG}.a}}|{{${TRIG}.b}}`, cases: [{ key: 'a', equals: '{{run.id}}|B' }] })], [edge(TRIG, 'next', SW)])
  const r = await startReal(engine(), await mkWorkflow(g), { a: '{{run.id}}', b: 'B' })
  expect(r.status).toBe('succeeded')
  // Thay đệ quy thì vế trái thành "<mã run>|B" và khớp case (cũng đã giải thành "<mã run>|B") → port 'a'.
  expect((await stepsOf(r.runId))[1]).toMatchObject({ port: 'other' })
  const rows = await db.transaction(async (tx) => stepRunsOf(tx, master, await runOf(r.runId)))
  expect(rows[1]!.outputData).toEqual({ value: '{{run.id}}|B' })
})

test('I4: run thật thành công khi failStreak>0 thì đóng thông báo workflow-failing:<id> (khớp đúng khoá); chuỗi lỗi sau mở lại', async () => {
  const g = G([trig, S(IF, 'logic.if', 'Có?', { mode: 'all', conditions: [{ left: `{{${TRIG}.ok}}`, op: 'eq', right: 'co' }] }), send()], [edge(TRIG, 'next', IF), edge(IF, 'false', SEND)])
  const w = await mkWorkflow(g)
  const e = engine({ 'send.message': failing })
  const key = `workflow-failing:${w}`
  // thông báo của workflow khác có id bắt đầu bằng id này: không được đụng
  await db.insert(schema.notification).values({ orgId: 'o1', userId: 'u1', type: 'workflow.failing', severity: 'warning', title: 'khác', body: 'x', dedupeKey: `${key}x` })
  const mine = () => db.select().from(schema.notification).where(eq(schema.notification.dedupeKey, key))
  const other = async () => (await db.select().from(schema.notification).where(eq(schema.notification.dedupeKey, `${key}x`)))[0]!
  for (let i = 0; i < 5; i++) await startReal(e, w, { ok: 'khong' })
  expect((await mine())[0]!.resolvedAt).toBeNull()
  await startReal(e, w, { ok: 'co' })
  expect((await mine())[0]!.resolvedAt).not.toBeNull()
  expect((await other()).resolvedAt).toBeNull()
  for (let i = 0; i < 5; i++) await startReal(e, w, { ok: 'khong' })
  const again = await mine()
  expect(again).toHaveLength(1)
  expect(again[0]!.resolvedAt).toBeNull() // mở lại: người dùng được báo lần nữa
})

// ---------- call (R17) ----------

const lockFree = (runId: string) => db.transaction((tx) => tx.select().from(schema.workflowRun).where(eq(schema.workflowRun.id, runId)).for('update', { noWait: true }))

test('I6: run trả call: bước running đã commit, call chạy NGOÀI giao dịch (khoá run còn trống), rồi hàm trả về được áp', async () => {
  const log: string[] = []
  let during: { step?: string; locked?: boolean } = {}
  const h = handler('send.message', async (ctx) => {
    ctx.afterCommit(async () => { log.push('after-run') })
    return { call: async () => {
      log.push('call')
      const [s] = await db.select().from(schema.workflowStepRun).where(eq(schema.workflowStepRun.id, ctx.stepRun.id))
      during.step = s!.status
      during.locked = (await lockFree(ctx.run.id)).length === 1
      return async (c) => { log.push('apply'); c.afterCommit(async () => { log.push('after-apply') }); return { port: 'done', output: { x: 1 } } }
    } }
  })
  const r = await startReal(engine({ 'send.message': h }), await mkWorkflow(failGraph(false)))
  expect(r.status).toBe('succeeded')
  expect(during).toEqual({ step: 'running', locked: true })
  expect(log).toEqual(['after-run', 'call', 'apply', 'after-apply'])
  expect(await summary(r.runId)).toEqual([`${TRIG}:succeeded:next`, `${SEND}:succeeded:done`])
})

test('I6: bước không SIDE_EFFECT cũng dùng được call; call ném thì OTHER_ERROR (đi cổng error nếu nối)', async () => {
  const viaTrigger = handler('trigger.manual', async (ctx) => ({ call: async () => async () => ({ port: 'next', output: ctx.input }) }))
  const r = await startReal(engine({ 'trigger.manual': viaTrigger, 'send.message': handler('send.message', async () => ok) }), await mkWorkflow(failGraph(false)))
  expect(await summary(r.runId)).toEqual([`${TRIG}:succeeded:next`, `${SEND}:succeeded:done`])
  const boom = handler('send.message', async (ctx) => (ctx.step.id === SEND ? { call: async () => { throw new Error('mạng đứt') } } : ok))
  const r2 = await startReal(engine({ 'send.message': boom }), await mkWorkflow(failGraph(false)))
  expect(r2.status).toBe('failed')
  expect((await stepsOf(r2.runId))[1]).toMatchObject({ status: 'failed', errorCode: 'OTHER_ERROR' })
  const r3 = await startReal(engine({ 'send.message': boom }), await mkWorkflow(failGraph(true)))
  expect(await summary(r3.runId)).toEqual([`${TRIG}:succeeded:next`, `${SEND}:succeeded:error`, `${SEND2}:succeeded:done`])
})

test('I6: huỷ trong lúc call chạy: kết quả bị bỏ (hàm áp không chạy), bước cancelled', async () => {
  let applied = 0
  const h = handler('send.message', async (ctx) => ({ call: async () => {
    await db.update(schema.workflowRun).set({ status: 'cancelled' }).where(eq(schema.workflowRun.id, ctx.run.id)) // khoá trống nên huỷ không phải chờ
    return async () => { applied++; return ok }
  } }))
  const r = await startReal(engine({ 'send.message': h }), await mkWorkflow(failGraph(false)))
  expect(applied).toBe(0)
  expect(r.status).toBe('cancelled')
  expect(await summary(r.runId)).toEqual([`${TRIG}:succeeded:next`, `${SEND}:cancelled`])
})

test('I6: resume trả call: bước vẫn waiting, hạn dời +5 phút, call chạy ngoài giao dịch rồi mới áp và đi tiếp', async () => {
  clock = new Date()
  const during: { status?: string; due?: number; runStatus?: string; locked?: boolean } = {}
  let stepId = ''
  const h = handler('send.message', async () => ({ wait: { reason: 'email', dueAt: new Date(clock.getTime() + DAY) } }), async (ctx) => ({ call: async () => {
    stepId = ctx.stepRun.id
    const [s] = await db.select().from(schema.workflowStepRun).where(eq(schema.workflowStepRun.id, ctx.stepRun.id))
    during.status = s!.status; during.due = s!.dueAt!.getTime()
    during.runStatus = (await runOf(ctx.run.id)).status
    during.locked = (await lockFree(ctx.run.id)).length === 1
    return async () => ({ port: 'done', output: { reply: 'có' } })
  } }))
  const g = G([trig, send(), S(SW, 'logic.switch', 'Sau', { value: 'x', cases: [{ key: 'a', equals: 'x' }] })], [edge(TRIG, 'next', SEND), edge(SEND, 'done', SW)])
  const e = engine({ 'send.message': h })
  const r = await startReal(e, await mkWorkflow(g))
  clock = new Date(clock.getTime() + DAY + 1000) // tới hạn gốc
  await e.wake((await stepsOf(r.runId))[1]!.id, { kind: 'due' })
  expect(during).toEqual({ status: 'waiting', due: clock.getTime() + 5 * 60_000, runStatus: 'waiting', locked: true })
  expect(stepId).toBeTruthy()
  expect(await summary(r.runId)).toEqual([`${TRIG}:succeeded:next`, `${SEND}:succeeded:done`, `${SW}:succeeded:a`])
  expect((await runOf(r.runId)).status).toBe('succeeded')
})

test('I6: huỷ trong lúc call của resume: kết quả bị bỏ', async () => {
  let applied = 0
  const h = handler('send.message', async () => ({ wait: { reason: 'email', dueAt: null } }), async (ctx) => ({ call: async () => {
    await db.update(schema.workflowStepRun).set({ status: 'cancelled' }).where(eq(schema.workflowStepRun.id, ctx.stepRun.id))
    await db.update(schema.workflowRun).set({ status: 'cancelled' }).where(eq(schema.workflowRun.id, ctx.run.id))
    return async () => { applied++; return ok }
  } }))
  const e = engine({ 'send.message': h })
  const r = await startReal(e, await mkWorkflow(failGraph(false)))
  await e.wake((await stepsOf(r.runId))[1]!.id, { kind: 'due' })
  expect(applied).toBe(0)
  expect(await summary(r.runId)).toEqual([`${TRIG}:succeeded:next`, `${SEND}:cancelled`])
  expect((await runOf(r.runId)).status).toBe('cancelled')
})

// ---------- M6: song song và huỷ khi handler SIDE_EFFECT đang chạy ----------

test('M6: hai wake song song với handler SIDE_EFFECT: resume chạy đúng một lần', async () => {
  let resumes = 0
  const h = handler('send.message', async () => ({ wait: { reason: 'approval', dueAt: null } }), async () => { resumes++; await new Promise((r) => setTimeout(r, 80)); return ok })
  const e = engine({ 'send.message': h })
  const r = await startReal(e, await mkWorkflow(failGraph(false)))
  const sid = (await stepsOf(r.runId))[1]!.id
  await Promise.all([e.wake(sid, { kind: 'due' }), e.wake(sid, { kind: 'due' })])
  expect(resumes).toBe(1)
  expect(await summary(r.runId)).toEqual([`${TRIG}:succeeded:next`, `${SEND}:succeeded:done`])
})

test('M6: huỷ trong lúc handler SIDE_EFFECT đang chạy (huỷ phải chờ khoá): bước đã làm thật giữ succeeded, bước sau không chạy', async () => {
  let calls2 = 0
  let cancel: Promise<unknown> | undefined
  const h = handler('send.message', async (ctx) => {
    if (ctx.step.id === SEND2) { calls2++; return ok }
    cancel = Promise.resolve(db.update(schema.workflowRun).set({ status: 'cancelled' }).where(eq(schema.workflowRun.id, ctx.run.id))) // chờ khoá của giao dịch này
    await new Promise((r) => setTimeout(r, 100))
    return ok
  })
  const g = G([trig, send(SEND, 'A'), send(SEND2, 'B')], [edge(TRIG, 'next', SEND), edge(SEND, 'done', SEND2)])
  const r = await startReal(engine({ 'send.message': h }), await mkWorkflow(g))
  await cancel
  expect(calls2).toBe(0)
  expect(await summary(r.runId)).toEqual([`${TRIG}:succeeded:next`, `${SEND}:succeeded:done`])
  expect((await runOf(r.runId)).status).toBe('cancelled')
})

test('M2: handler và ghi kết quả chung một savepoint: park hỏng (state > 64 KB) thì việc handler đã ghi trong giao dịch cũng rollback', async () => {
  const w = await mkWorkflow(failGraph(false))
  const h = handler('send.message', async (ctx) => {
    await ctx.tx.update(schema.workflow).set({ description: 'đã ghi bởi handler' }).where(eq(schema.workflow.id, ctx.workflow.id))
    return { wait: { reason: 'link', dueAt: null, state: 'x'.repeat(70_000) } }
  })
  const r = await startReal(engine({ 'send.message': h }), w)
  expect(r.status).toBe('failed')
  expect((await wfOf(w)).description).toBeNull()
})


// ---------- vòng sửa 2 ----------

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

test('N1: hai wake due song song với resume trả call: call chỉ gọi một lần, kết quả áp một lần', async () => {
  let calls = 0, applied = 0
  const h = handler('send.message', async () => ({ wait: { reason: 'email', dueAt: null } }), async () => ({ call: async () => { calls++; await sleep(120); return async () => { applied++; return ok } } }))
  const e = engine({ 'send.message': h })
  const r = await startReal(e, await mkWorkflow(failGraph(false)))
  const sid = (await stepsOf(r.runId))[1]!.id
  await Promise.all([e.wake(sid, { kind: 'due' }), e.wake(sid, { kind: 'due' }), e.wake(sid, { kind: 'due' })])
  expect(calls).toBe(1)
  expect(applied).toBe(1)
  expect(await summary(r.runId)).toEqual([`${TRIG}:succeeded:next`, `${SEND}:succeeded:done`])
})

test('N1: wake due khi hạn chưa tới (hạn đã dời bởi call đang chạy ở tiến trình khác) thì bỏ qua', async () => {
  clock = new Date()
  let resumes = 0
  const h = handler('send.message', async () => ({ wait: { reason: 'email', dueAt: new Date(clock.getTime() + DAY) } }), async () => { resumes++; return ok })
  const e = engine({ 'send.message': h })
  const r = await startReal(e, await mkWorkflow(failGraph(false)))
  await e.wake((await stepsOf(r.runId))[1]!.id, { kind: 'due' }) // sớm hơn hạn
  expect(resumes).toBe(0)
  expect((await stepsOf(r.runId))[1]!.status).toBe('waiting')
})

test('N1: skip lúc call chạy bị bỏ; link lúc call chạy được xử lý sau khi call xong (không rơi)', async () => {
  const order: string[] = []
  let e!: WorkflowEngine
  let other: Promise<unknown>[] = []
  let sid = ''
  const h = handler('send.message', async () => ({ wait: { reason: 'email', dueAt: null } }), async (ctx, ev) => {
    if (ev.kind === 'link') { order.push('link'); return ok }
    return { call: async () => {
      order.push('call')
      other = [e.wake(sid, { kind: 'skip' }), e.wake(sid, { kind: 'link', data: { a: 1 } })]
      await sleep(120)
      return async () => { order.push('apply'); return { wait: { reason: 'email', dueAt: null } } } // chưa có trả lời: vẫn chờ
    } }
  })
  e = engine({ 'send.message': h })
  const g = failGraph(true) // chạy thử kiểm đồ như khi xuất bản: B phải nối được
  const w = await mkWorkflow(g)
  const r = await e.start({ workflowId: w, mode: 'test', trigger: 'manual', input: {}, tainted: false, runAs: 'u1' })
  sid = (await stepsOf(r.runId))[1]!.id
  await e.wake(sid, { kind: 'due' })
  await Promise.all(other)
  expect(order).toEqual(['call', 'apply', 'link'])
  expect(await summary(r.runId)).toEqual([`${TRIG}:succeeded:next`, `${SEND}:succeeded:done`])
})

test('N1: có ai park lại bước giữa chừng (hạn khác hạn đã đặt): kết quả cũ bị bỏ', async () => {
  let applied = 0
  let sid = ''
  const h = handler('send.message', async () => ({ wait: { reason: 'email', dueAt: null } }), async () => ({ call: async () => {
    // tiến trình khác park lại với hạn mới
    await db.update(schema.workflowStepRun).set({ dueAt: new Date(Date.now() + 7 * DAY) }).where(eq(schema.workflowStepRun.id, sid))
    return async () => { applied++; return ok }
  } }))
  const e = engine({ 'send.message': h })
  const r = await startReal(e, await mkWorkflow(failGraph(false)))
  sid = (await stepsOf(r.runId))[1]!.id
  await e.wake(sid, { kind: 'due' })
  expect(applied).toBe(0)
  expect((await stepsOf(r.runId))[1]).toMatchObject({ status: 'waiting' })
  expect((await runOf(r.runId)).status).toBe('waiting')
})

test('N2: lời lỗi có NUL và quá dài được làm sạch (không làm hỏng giao dịch), kể cả đi cổng error', async () => {
  const bad = `Lỗi\0 ${'x'.repeat(5000)}`
  const h = handler('send.message', async (ctx) => (ctx.step.id === SEND ? { error: { code: 'OTHER_ERROR', message: bad } } : ok))
  const r1 = await startReal(engine({ 'send.message': h }), await mkWorkflow(failGraph(false)))
  expect(r1.status).toBe('failed')
  const s = (await stepsOf(r1.runId))[1]!
  expect(s.error).not.toContain('\0')
  expect(s.error!.length).toBe(2000)
  expect((await runOf(r1.runId)).error!.length).toBe(2000)
  const r2 = await startReal(engine({ 'send.message': h }), await mkWorkflow(failGraph(true)))
  expect(await summary(r2.runId)).toEqual([`${TRIG}:succeeded:next`, `${SEND}:succeeded:error`, `${SEND2}:succeeded:done`])
})

test('N3: dữ liệu hỏng với run thật đi qua failRun (failStreak +1); thiếu khoá space thì ném và run còn nguyên để thử lại', async () => {
  const w = await mkWorkflow(ifDelayGraph())
  const run = await insertRunning(w, { so: 9 })
  await db.update(schema.workflowRun).set({ input: 'khong-phai-ban-ma' }).where(eq(schema.workflowRun.id, run.id))
  await engine().advance(run.id)
  expect(await runOf(run.id)).toMatchObject({ status: 'failed' })
  expect((await wfOf(w)).failStreak).toBe(1)

  const w6 = await mkWorkflow(ifDelayGraph(), { spaceId: 's6' })
  const r6 = await insertRunning(w6, { so: 9 })
  const [k] = await db.select().from(schema.spaceKey).where(eq(schema.spaceKey.spaceId, 's6'))
  await db.delete(schema.spaceKey).where(eq(schema.spaceKey.spaceId, 's6'))
  try {
    await expect(engine().advance(r6.id)).rejects.toThrow(/data key/)
    expect((await runOf(r6.id)).status).toBe('running')
  } finally { await db.insert(schema.spaceKey).values(k!) }
  await engine().advance(r6.id)
  expect((await runOf(r6.id)).status).toBe('waiting')
})

test('N4: start đọc trạng thái cuối hỏng thì vẫn trả runId và trạng thái lúc tạo', async () => {
  const w = await mkWorkflow(G([trig], []))
  const e = engine()
  const holder = db as unknown as { select: unknown }
  const real = holder.select
  holder.select = () => { throw new Error('mất kết nối') } // giao dịch dùng tx.select nên chỉ câu đọc cuối của start bị ảnh hưởng
  try {
    const r = await startReal(e, w)
    expect(r.runId).toBeTruthy()
    expect(r.status).toBe('running')
  } finally { holder.select = real }
})

test('N5: call mang state: run ghi state khi running; resume ghi state cùng lúc dời hạn; state quá lớn thì bước lỗi', async () => {
  clock = new Date()
  let stateDuring: unknown, stateDuringResume: unknown, sid = ''
  const read = async (id: string) => db.transaction(async (tx) => { const [sr] = await tx.select().from(schema.workflowStepRun).where(eq(schema.workflowStepRun.id, id)); return readStepState(tx, master, sr!) })
  const h = handler('send.message', async (ctx) => ({
    call: async () => { stateDuring = await read(ctx.stepRun.id); return async () => ({ wait: { reason: 'email', dueAt: new Date(clock.getTime() + DAY) } }) },
    state: { goc: 'run' },
  }), async (ctx, ev) => ({
    call: async () => { stateDuringResume = await read(ctx.stepRun.id); return async () => ok },
    state: { event: ev.kind, originalDueAt: ctx.stepRun.dueAt?.toISOString() },
  }))
  const e = engine({ 'send.message': h })
  const r = await startReal(e, await mkWorkflow(failGraph(false)))
  sid = (await stepsOf(r.runId))[1]!.id
  expect(stateDuring).toEqual({ goc: 'run' })
  const due = (await stepsOf(r.runId))[1]!.dueAt!
  clock = new Date(clock.getTime() + DAY + 1000)
  await e.wake(sid, { kind: 'due' })
  expect(stateDuringResume).toEqual({ event: 'due', originalDueAt: due.toISOString() })
  expect((await runOf(r.runId)).status).toBe('succeeded')

  const big = handler('send.message', async () => ({ call: async () => async () => ok, state: 'x'.repeat(70_000) }))
  const r2 = await startReal(engine({ 'send.message': big }), await mkWorkflow(failGraph(false)))
  expect(r2.status).toBe('failed')
  expect((await stepsOf(r2.runId))[1]).toMatchObject({ status: 'failed', errorCode: 'OTHER_ERROR' })
})

// ---------- R19: nhả inFlight sớm, hạn 120 giây của call, isSqlError, ----------

const engineT = (handlers: Partial<Record<StepKind, StepHandler>>, callTimeoutMs: number) => new WorkflowEngine({ db, master, svc, now: () => clock, handlers, callTimeoutMs })
const hang = () => new Promise<never>(() => {})

test('R19: afterCommit của đoạn áp call (resume) await wake của chính bước đó thì không kẹt (inFlight nhả ngay sau commit)', async () => {
  clock = new Date()
  let stuck = false
  let sid = ''
  let eng!: WorkflowEngine
  const h = handler('send.message', async () => ({ wait: { reason: 'email', dueAt: new Date(clock.getTime() + DAY) } }), async () => ({ call: async () => async (c) => {
    c.afterCommit(async () => {
      const timer = new Promise<'timeout'>((res) => setTimeout(() => res('timeout'), 1500))
      if (await Promise.race([eng.wake(sid, { kind: 'link', data: {} }).then(() => 'ok' as const), timer]) === 'timeout') stuck = true
    })
    return ok
  } }))
  eng = engine({ 'send.message': h })
  const r = await startReal(eng, await mkWorkflow(failGraph(false)))
  sid = (await stepsOf(r.runId))[1]!.id
  clock = new Date(clock.getTime() + DAY + 1000)
  await eng.wake(sid, { kind: 'due' })
  expect(stuck).toBe(false)
  expect((await runOf(r.runId)).status).toBe('succeeded')
})

test('R19: call quá hạn: bước SIDE_EFFECT lỗi INTERRUPTED, bước khác lỗi OTHER_ERROR; call chậm hơn hạn không được áp', async () => {
  let applied = 0
  const side = handler('send.message', async () => ({ call: async () => { await new Promise((r) => setTimeout(r, 300)); return async () => { applied++; return ok } } }))
  const r = await startReal(engineT({ 'send.message': side }, 50), await mkWorkflow(failGraph(false)))
  expect(r.status).toBe('failed')
  expect((await stepsOf(r.runId))[1]).toMatchObject({ status: 'failed', errorCode: 'INTERRUPTED' })
  const other = handler('trigger.manual', async () => ({ call: hang }))
  const r2 = await startReal(engineT({ 'trigger.manual': other }, 50), await mkWorkflow(failGraph(false)))
  expect(r2.status).toBe('failed')
  expect((await stepsOf(r2.runId))[0]).toMatchObject({ status: 'failed', errorCode: 'OTHER_ERROR' })
  await new Promise((r3) => setTimeout(r3, 400))
  expect(applied).toBe(0)
})

test('R19: call của resume quá hạn: bước giữ waiting (hạn dời), lần chờ sau thử lại được', async () => {
  clock = new Date()
  let tries = 0
  const h = handler('send.message', async () => ({ wait: { reason: 'email', dueAt: new Date(clock.getTime() + DAY) } }), async () => ({
    call: async () => { tries++; if (tries === 1) return hang(); return async () => ({ port: 'done', output: { lan: tries } }) },
  }))
  const e = engineT({ 'send.message': h }, 50)
  const r = await startReal(e, await mkWorkflow(failGraph(false)))
  const sid = (await stepsOf(r.runId))[1]!.id
  clock = new Date(clock.getTime() + DAY + 1000)
  await e.wake(sid, { kind: 'due' })
  expect(tries).toBe(1)
  const [s] = await stepsOf(r.runId).then((x) => x.slice(1))
  expect(s).toMatchObject({ status: 'waiting' })
  expect(s!.dueAt!.getTime()).toBe(clock.getTime() + 5 * 60_000)
  expect((await runOf(r.runId)).status).toBe('waiting')
  clock = new Date(clock.getTime() + 6 * 60_000)
  await e.wake(sid, { kind: 'due' })
  expect(tries).toBe(2)
  expect((await runOf(r.runId)).status).toBe('succeeded')
})

test('R19: isSqlError nhận lỗi truy vấn và mã SQLSTATE, không nhận LIMIT/STALE của WorkflowError', () => {
  expect(isSqlError(new WorkflowError('LIMIT', 'x'))).toBe(false)
  expect(isSqlError(new WorkflowError('STALE', 'x'))).toBe(false)
  expect(isSqlError(Object.assign(new Error('x'), { code: 'LIMIT' }))).toBe(false)
  expect(isSqlError(new DrizzleQueryError('select 1', [], new Error('mạng đứt')))).toBe(true)
  expect(isSqlError(Object.assign(new Error('khoá'), { code: '40P01' }))).toBe(true)
  expect(isSqlError(new Error('lỗi thường'))).toBe(false)
})

test('R19: call SIDE_EFFECT quá hạn mà bước có cổng error: INTERRUPTED đi cổng lỗi, lần chạy tiếp tục', async () => {
  const h = handler('send.message', async (ctx) => (ctx.step.id === SEND ? { call: hang } : ok))
  const r = await startReal(engineT({ 'send.message': h }, 50), await mkWorkflow(failGraph(true)))
  expect(await summary(r.runId)).toEqual([`${TRIG}:succeeded:next`, `${SEND}:succeeded:error`, `${SEND2}:succeeded:done`])
  const out = (await db.transaction(async (tx) => stepRunsOf(tx, master, await runOf(r.runId))))[1]!.outputData as { error_code: string }
  expect(out.error_code).toBe('INTERRUPTED')
})

// ---------- I1: đang đóng tiến trình (EngineDeps.closing) ----------

const CLS_STEP = S('s_cls00001', 'ai.classify', 'Phân loại', { text: 'x', labels: [{ key: 'a', name: 'A', description: '' }, { key: 'b', name: 'B', description: '' }], minConfidence: 0.7 })
const closingGraph = (mid: ReturnType<typeof S>) => G([trig, mid, S('s_after001', 'logic.switch', 'Sau', { value: 'x', cases: [{ key: 'a', equals: 'x' }] })],
  [edge(TRIG, 'next', mid.id), edge(mid.id, mid.kind === 'ai.classify' ? 'a' : 'done', 's_after001')])

test('I1: signal đóng huỷ giữa call (bước không SIDE_EFFECT): kết quả bỏ, bước không failed, không tăng failStreak; engine mới recover chạy lại xong', async () => {
  clock = new Date()
  const closing = new AbortController()
  const wid = await mkWorkflow(closingGraph(CLS_STEP))
  const dying = new WorkflowEngine({ db, master, svc, now: () => clock, closing: closing.signal, handlers: { 'ai.classify': handler('ai.classify', async () => ({ call: async () => { closing.abort(); throw new Error('bị huỷ lúc đóng') } })) } })
  const r = await startReal(dying, wid)
  expect(await summary(r.runId)).toEqual([`${TRIG}:succeeded:next`, 's_cls00001:running'])
  expect((await runOf(r.runId)).status).toBe('running')
  expect((await wfOf(wid)).failStreak).toBe(0)
  const fresh = new WorkflowEngine({ db, master, svc, now: () => clock, handlers: { 'ai.classify': handler('ai.classify', async () => ({ call: async () => async () => ({ port: 'a', output: { label: 'a' } }) })) } })
  await fresh.recover()
  expect((await runOf(r.runId)).status).toBe('succeeded')
  expect((await wfOf(wid)).failStreak).toBe(0)
})

test('I1: signal đóng huỷ giữa call của bước SIDE_EFFECT: kết quả đã làm thật vẫn được ghi', async () => {
  clock = new Date()
  const closing = new AbortController()
  const wid = await mkWorkflow(closingGraph(send()))
  const eng = new WorkflowEngine({ db, master, svc, now: () => clock, closing: closing.signal, handlers: { 'send.message': handler('send.message', async () => ({ call: async () => { closing.abort(); return async () => ok } })) } })
  const r = await startReal(eng, wid)
  expect((await stepsOf(r.runId)).find((s) => s.stepId === SEND)).toMatchObject({ status: 'succeeded', port: 'done' })
})

// ---------- Task 28b vòng 1: chạy tay có kiểm bản và chống trùng ----------

test('start tay: expectVersionId khác bản hiện hành → STALE (không tạo lần chạy); đúng bản thì chạy', async () => {
  const e = engine()
  const w = await mkWorkflow(G([trig, send()], [edge(TRIG, 'next', SEND)]))
  const before = await db.select().from(schema.workflowRun).where(eq(schema.workflowRun.workflowId, w))
  await expect(e.start({ workflowId: w, mode: 'real', trigger: 'manual', input: {}, tainted: false, runAs: 'u1', expectVersionId: 'v-cu' })).rejects.toMatchObject({ code: 'STALE', message: expect.stringContaining('bản mới') })
  expect(await db.select().from(schema.workflowRun).where(eq(schema.workflowRun.workflowId, w))).toHaveLength(before.length)
  const r = await e.start({ workflowId: w, mode: 'real', trigger: 'manual', input: {}, tainted: false, runAs: 'u1', expectVersionId: `v-${w}` })
  expect(r.runId).toBeTruthy()
})

test('start tay: bản đã xuất bản không có kích hoạt thủ công → INVALID; chạy thử và đúng kích hoạt thì không ảnh hưởng', async () => {
  const e = engine()
  const w = await mkWorkflow(G([S(TRIG, 'trigger.webhook', 'Hook', {}), send()], [edge(TRIG, 'next', SEND)]))
  await expect(startReal(e, w)).rejects.toMatchObject({ code: 'INVALID', message: expect.stringContaining('thủ công') })
  expect(await db.select().from(schema.workflowRun).where(eq(schema.workflowRun.workflowId, w))).toHaveLength(0)
})

test('start với dedupeKey: gọi lại cùng khoá trả lần chạy cũ, không tạo lần hai', async () => {
  const e = engine()
  const w = await mkWorkflow(G([trig, send()], [edge(TRIG, 'next', SEND)]))
  const k = `manual:u1:${randomUUID()}`
  const a = await e.start({ workflowId: w, mode: 'real', trigger: 'manual', input: {}, tainted: false, runAs: 'u1', dedupeKey: k })
  const b = await e.start({ workflowId: w, mode: 'real', trigger: 'manual', input: {}, tainted: false, runAs: 'u1', dedupeKey: k })
  expect(b.runId).toBe(a.runId)
  expect(await db.select().from(schema.workflowRun).where(eq(schema.workflowRun.workflowId, w))).toHaveLength(1)
})

test('28b I1: dedupeKey gắn đầu vào: cùng khoá + cùng đầu vào trả lần cũ (dup), khác đầu vào CONFLICT, không tạo lần hai', async () => {
  const e = engine()
  const w = await mkWorkflow(G([trig, send()], [edge(TRIG, 'next', SEND)]))
  const k = `manual:u1:${randomUUID()}`
  const go = (input: unknown) => e.start({ workflowId: w, mode: 'real', trigger: 'manual', input, tainted: false, runAs: 'u1', dedupeKey: k })
  const a = await go({ ten: 'An', so: 1 })
  expect((a as { dup?: boolean }).dup).toBeUndefined()
  const b = await go({ so: 1, ten: 'An' }) // cùng nội dung, khác thứ tự khoá
  expect(b).toMatchObject({ runId: a.runId, dup: true })
  await expect(go({ ten: 'Bình', so: 1 })).rejects.toMatchObject({ code: 'CONFLICT', message: 'Lần trước đã được tạo với dữ liệu khác, xem Lịch sử chạy' })
  expect(await db.select().from(schema.workflowRun).where(eq(schema.workflowRun.workflowId, w))).toHaveLength(1)
})

test('W1: expectRevision (chạy thử cả workflow): nháp đã đổi so với bản người bấm thấy → STALE, không tạo lần chạy; đúng bản thì chạy', async () => {
  const e = engine()
  const w = await mkWorkflow(G([trig], []))
  const rev = (await wfOf(w)).draftRevision
  const go = (r: number) => e.start({ workflowId: w, mode: 'test', trigger: 'manual', input: {}, tainted: false, runAs: 'u1', expectRevision: r })
  await expect(go(rev + 1)).rejects.toMatchObject({ code: 'STALE' })
  expect(await db.select().from(schema.workflowRun).where(eq(schema.workflowRun.workflowId, w))).toHaveLength(0)
  expect((await go(rev)).runId).toBeTruthy()
})

test('B7: lỗi liên tiếp không báo người chạy đã rời space; thông báo trỏ /app/workflow/<id>', async () => {
  await db.insert(schema.user).values({ id: 'u9', name: 'Đã rời', email: 'u9@x.vn' }).onConflictDoNothing()
  const w = await mkWorkflow(G([trig, send()], [edge(TRIG, 'next', SEND)]))
  const e = engine({ 'send.message': failing })
  const notes = () => db.select().from(schema.notification).where(eq(schema.notification.dedupeKey, `workflow-failing:${w}`))
  for (let i = 0; i < 5; i++) await e.start({ workflowId: w, mode: 'real', trigger: 'manual', input: {}, tainted: false, runAs: 'u9' })
  expect((await wfOf(w)).failStreak).toBe(5)
  expect(await notes()).toEqual([])
  await db.update(schema.workflow).set({ failStreak: 0 }).where(eq(schema.workflow.id, w))
  for (let i = 0; i < 5; i++) await startReal(e, w)
  const n = await notes()
  expect(n).toHaveLength(1)
  expect(n[0]).toMatchObject({ userId: 'u1', link: `/app/workflow/${w}` })
})

test('I1 testTaint: bot.task đứng trước bước được thử (chỉ khi thử một bước) tính tainted như wait.email; bước đứng sau hoặc nhánh khác thì không', () => {
  const st = (id: string, kind: string, config: unknown = {}) => ({ id, kind, name: id, config, pos: { x: 0, y: 0 } })
  const g = { steps: [st('s_trig0001', 'trigger.manual', { fields: [] }), st('s_bot00001', 'bot.task'), st('s_send0001', 'send.message'), st('s_side0001', 'send.message')],
    edges: [{ from: 's_trig0001', port: 'next', to: 's_bot00001' }, { from: 's_bot00001', port: 'done', to: 's_send0001' }, { from: 's_trig0001', port: 'next', to: 's_side0001' }] } as unknown as Graph
  expect(testTaint(g, 's_send0001')).toBe(true)
  expect(testTaint(g)).toBe(false) // N6: thử cả đồ thì bot chạy thật, taint biết lúc chạy; không tính sẵn bot.task
  expect(testTaint(g, 's_bot00001')).toBe(false)
})
