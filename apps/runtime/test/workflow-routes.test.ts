// NC19 Task 15: route nội bộ /internal/workflows/*.
import { randomBytes, randomUUID } from 'node:crypto'
import { asc, eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { approvalOfStep, createDb, decideApproval, newWrappedSpaceKey, notifyIn, runMigrations, savePins, schema, type Db } from '@aris/db'
import type { Graph } from '@aris/contracts/workflows'
import { WorkflowEngine } from '../src/workflows/engine.ts'
import { workflowRoutes } from '../src/workflows/routes.ts'
import type { StepHandler, StepServices } from '../src/workflows/types.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>
const svc = { notify: notifyIn, publicUrl: 'https://aris.test', linkSecret: randomBytes(32) } as unknown as StepServices
let engine: WorkflowEngine
let app: Hono
const sent: string[] = []
const fakeSend: StepHandler = { kind: 'send.message', async run(ctx) { sent.push(ctx.step.id); return { port: 'done', output: {} } } }

const S = (id: string, kind: string, name: string, config: unknown) => ({ id, kind, name, config, pos: { x: 0, y: 0 } })
const edge = (from: string, port: string, to: string) => ({ from, port, to })
const sw = (id: string) => S(id, 'logic.switch', id, { value: 'x', cases: [{ key: 'a', equals: 'x' }] })
const TRIG = 's_trig0001'
const linkGraph = (n = 1) => ({
  steps: [S(TRIG, 'trigger.manual', 'Kích hoạt', { fields: [] }),
    ...Array.from({ length: n }, (_, i) => S(`s_link000${i + 1}`, 'wait.link', `Chờ ${i + 1}`, { hours: 24 })), sw('s_dabam001')],
  edges: [edge(TRIG, 'next', 's_link0001'), ...Array.from({ length: n }, (_, i) => edge(`s_link000${i + 1}`, 'clicked', i + 1 < n ? `s_link000${i + 2}` : 's_dabam001'))],
}) as Graph
const aprGraph = () => ({
  steps: [S(TRIG, 'trigger.manual', 'Kích hoạt', { fields: [] }), S('s_apr00001', 'wait.approval', 'Duyệt', { approvers: ['u2'], proposal: 'Giảm 10%' }), sw('s_apv00001'), sw('s_tuchoi01')],
  edges: [edge(TRIG, 'next', 's_apr00001'), edge('s_apr00001', 'approve', 's_apv00001'), edge('s_apr00001', 'reject', 's_tuchoi01')],
}) as Graph
const badSendGraph = () => ({
  steps: [S(TRIG, 'trigger.manual', 'Kích hoạt', { fields: [] }), S('s_send0001', 'send.message', 'Gửi', { to: 'member', userIds: ['u2'], text: 'Chào {{s_trig0001.ten}}' })],
  edges: [edge(TRIG, 'next', 's_send0001')],
}) as Graph

let n = 0
async function mk(g: Graph, o: { draft?: Graph; status?: string; publish?: boolean } = {}) {
  const id = `w${++n}-${randomUUID().slice(0, 6)}`
  await db.insert(schema.workflow).values({ id, orgId: 'o1', spaceId: 's1', name: 'Quy trình', draft: o.draft ?? g, createdBy: 'u1', status: (o.status ?? 'on') as 'on', runAs: 'u2' })
  if (o.publish !== false) {
    await db.insert(schema.workflowVersion).values({ id: `v-${id}`, orgId: 'o1', spaceId: 's1', workflowId: id, version: 1, graph: g, publishedBy: 'u1' })
    await db.update(schema.workflow).set({ currentVersionId: `v-${id}` }).where(eq(schema.workflow.id, id))
  }
  return id
}
const post = async (op: string, body: unknown) => {
  const res = await app.request(`/${op}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const out = { status: res.status, json: await res.json() as any }
  await engine.idle()
  return out
}
const startReal = async (g: Graph) => {
  const workflowId = await mk(g)
  const r = await post('start', { workflowId, input: {}, runAs: 'u2', mode: 'real', trigger: 'manual' })
  return { workflowId, ...r }
}
const stepsOf = (runId: string) => db.select().from(schema.workflowStepRun).where(eq(schema.workflowStepRun.runId, runId)).orderBy(asc(schema.workflowStepRun.seq))
const runOf = async (runId: string) => (await db.select().from(schema.workflowRun).where(eq(schema.workflowRun.id, runId)))[0]!

beforeAll(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values(['u1', 'u2'].map((id) => ({ id, name: id, email: `${id}@x.vn` })))
  await db.insert(schema.organization).values({ id: 'o1', name: 'An Phát', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 's1', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.spaceMember).values(['u1', 'u2'].map((u) => ({ spaceId: 's1', userId: u, orgId: 'o1', role: u === 'u1' ? 'owner' as const : 'member' as const })))
  engine = new WorkflowEngine({ db, master, svc, handlers: { 'send.message': fakeSend } })
  app = workflowRoutes(engine, { db, master })
})
afterAll(async () => { vi.restoreAllMocks(); await end?.(); await t?.drop() })

test('start: quy trình không có → 404 {code, message}; body sai → 400', async () => {
  const r = await post('start', { workflowId: 'khong-co', input: {}, runAs: 'u2', mode: 'real', trigger: 'manual' })
  expect(r.status).toBe(404)
  expect(r.json).toMatchObject({ code: 'NOT_FOUND', message: expect.any(String) })
  expect((await post('start', { workflowId: 1 })).status).toBe(400)
  expect((await post('start', { workflowId: 'x', input: {}, runAs: 'u2', mode: 'real', trigger: 'webhook' })).status).toBe(400)
})

test('start thật: trả {runId, status}, dùng phiên bản, tainted mặc định false; biểu mẫu gửi tainted true', async () => {
  const a = await startReal(linkGraph())
  expect(a.status).toBe(200)
  expect(a.json).toMatchObject({ status: 'running' })
  expect((await runOf(a.json.runId)).status).toBe('waiting')
  const run = await runOf(a.json.runId)
  expect(run).toMatchObject({ mode: 'real', trigger: 'manual', tainted: false, runAs: 'u2' })
  const id = await mk(linkGraph())
  const f = await post('start', { workflowId: id, input: { ten: 'x' }, runAs: 'u2', mode: 'real', trigger: 'form', tainted: true })
  expect(f.status).toBe(200)
  expect(await runOf(f.json.runId)).toMatchObject({ trigger: 'form', tainted: true })
})

test('start: chưa xuất bản → 400 INVALID; quy trình tắt nhận form → 400; chạy tay quy trình tắt vẫn được', async () => {
  const draftOnly = await mk(linkGraph(), { publish: false, status: 'draft' })
  const r = await post('start', { workflowId: draftOnly, input: {}, runAs: 'u2', mode: 'real', trigger: 'manual' })
  expect(r).toMatchObject({ status: 400, json: { code: 'INVALID' } })
  const off = await mk(linkGraph(), { status: 'off' })
  const form = await post('start', { workflowId: off, input: {}, runAs: 'u2', mode: 'real', trigger: 'form', tainted: true })
  expect(form).toMatchObject({ status: 400, json: { code: 'INVALID' } })
  expect((await post('start', { workflowId: off, input: {}, runAs: 'u2', mode: 'real', trigger: 'manual' })).status).toBe(200)
})

test('start thử: dùng bản nháp, không dùng phiên bản đã xuất bản', async () => {
  const published = linkGraph(1)
  const draft = linkGraph(2)
  const id = await mk(published, { draft })
  const r = await post('start', { workflowId: id, input: {}, runAs: 'u2', mode: 'test', trigger: 'manual' })
  expect(r.status).toBe(200)
  const run = await runOf(r.json.runId)
  expect(run.mode).toBe('test')
  expect((await link(r.json.runId, (await linkStep(r.json.runId)).id)).json).toEqual({ ok: true })
  expect((await stepsOf(r.json.runId)).map((s) => s.stepId)).toContain('s_link0002')
})

test('test: chạy thử cả workflow từ bản nháp (như start mode test)', async () => {
  const id = await mk(linkGraph(1), { draft: linkGraph(2) })
  const r = await post('test', { workflowId: id, input: {}, runAs: 'u2' })
  expect(r.status).toBe(200)
  expect(await runOf(r.json.runId)).toMatchObject({ mode: 'test', trigger: 'manual' })
})

test('start: trần 200 lần/giờ → 400 LIMIT', async () => {
  const id = await mk(linkGraph())
  const run = (await post('start', { workflowId: id, input: {}, runAs: 'u2', mode: 'real', trigger: 'manual' })).json.runId
  const src = await runOf(run)
  await db.insert(schema.workflowRun).values(Array.from({ length: 200 }, () => ({ ...src, id: randomUUID(), createdAt: new Date() })) as any)
  const r = await post('start', { workflowId: id, input: {}, runAs: 'u2', mode: 'real', trigger: 'manual' })
  expect(r).toMatchObject({ status: 400, json: { code: 'LIMIT' } })
})

const linkStep = async (runId: string, stepId = 's_link0001') => (await stepsOf(runId)).find((x) => x.stepId === stepId)!
const link = async (runId: string, stepRunId: string, data: unknown = {}) => post('link', { runId, stepRunId, data })

test('link: bước không có/không chờ link → {ok:false}; bước chờ link thì đi tiếp {ok:true}; bấm lại → {ok:false}', async () => {
  expect(await link('khong-co', 'khong-co')).toMatchObject({ status: 200, json: { ok: false } })
  const a = await startReal(linkGraph())
  const s1 = await linkStep(a.json.runId)
  // stepRunId của lần chạy khác thì không trả lời
  const other = await startReal(linkGraph())
  expect((await link(other.json.runId, s1.id)).json).toEqual({ ok: false })
  expect((await link(a.json.runId, s1.id, { ten: 'An' })).json).toEqual({ ok: true })
  expect((await runOf(a.json.runId)).status).toBe('succeeded')
  expect((await link(a.json.runId, s1.id)).json).toEqual({ ok: false })
})

test('link: dữ liệu quá 8 KB hoặc không phải object → 400', async () => {
  const a = await startReal(linkGraph())
  const s1 = await linkStep(a.json.runId)
  expect((await link(a.json.runId, s1.id, { x: 'a'.repeat(9000) })).status).toBe(400)
  expect((await link(a.json.runId, s1.id, [1])).status).toBe(400)
  expect((await runOf(a.json.runId)).status).toBe('waiting')
})

test('link bấm đôi và hai bước link liên tiếp: lần hai (cùng stepRunId của bước 1) không trả lời bước link thứ hai', async () => {
  const a = await startReal(linkGraph(2))
  const s1 = await linkStep(a.json.runId)
  expect((await link(a.json.runId, s1.id)).json).toEqual({ ok: true })
  expect((await link(a.json.runId, s1.id)).json).toEqual({ ok: false })
  const s2 = await linkStep(a.json.runId, 's_link0002')
  expect(s2).toMatchObject({ status: 'waiting' })
  expect((await runOf(a.json.runId)).status).toBe('waiting')
  // Bước link thứ hai vẫn trả lời được khi người dùng bấm đúng bước đó.
  expect((await link(a.json.runId, s2.id)).json).toEqual({ ok: true })
  expect((await runOf(a.json.runId)).status).toBe('succeeded')
})

test('link: đoạn đầu lỗi SQL → 500 và bước vẫn chờ (không báo ok khi dữ liệu mới ở bộ nhớ); thử lại được', async () => {
  const a = await startReal(linkGraph())
  const s1 = await linkStep(a.json.runId)
  const spy = vi.spyOn(engine as any, 'segment').mockRejectedValueOnce(new Error('mất kết nối CSDL'))
  const r = await app.request('/link', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ runId: a.json.runId, stepRunId: s1.id, data: {} }) })
  spy.mockRestore()
  expect(r.status).toBe(500)
  expect(await linkStep(a.json.runId)).toMatchObject({ status: 'waiting' })
  expect((await runOf(a.json.runId)).status).toBe('waiting')
  expect((await link(a.json.runId, s1.id)).json).toEqual({ ok: true })
  expect((await runOf(a.json.runId)).status).toBe('succeeded')
})

test('link trả sau khi đoạn đầu commit: bước đã xong khi phản hồi tới (trước cả idle)', async () => {
  const a = await startReal(linkGraph())
  const s1 = await linkStep(a.json.runId)
  const res = await app.request('/link', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ runId: a.json.runId, stepRunId: s1.id, data: { x: 1 } }) })
  expect(await res.json()).toEqual({ ok: true })
  expect(await linkStep(a.json.runId)).toMatchObject({ status: 'succeeded', port: 'clicked' })
  await engine.idle()
})

test('link bấm đôi đồng thời: chỉ một lần ok:true, bước 1 chạy một lần, bước link thứ hai vẫn chờ', async () => {
  const a = await startReal(linkGraph(2))
  const s1 = await linkStep(a.json.runId)
  const rs = await Promise.all([link(a.json.runId, s1.id), link(a.json.runId, s1.id)])
  expect(rs.filter((r) => r.json.ok)).toHaveLength(1)
  const steps = await stepsOf(a.json.runId)
  expect(steps.filter((x) => x.stepId === 's_link0001')).toHaveLength(1)
  expect(steps.filter((x) => x.stepId === 's_link0002')).toMatchObject([{ status: 'waiting' }])
})

test('start/link/approval trả ngay khi trạng thái đã ghi, vòng chạy ở nền; lỗi nền chỉ ghi log', async () => {
  let release!: () => void
  const gate = new Promise<void>((r) => { release = r })
  const slowEngine = new WorkflowEngine({ db, master, svc, handlers: { 'send.message': { kind: 'send.message', async run() { await gate; return { port: 'done', output: {} } } } } })
  const slow = workflowRoutes(slowEngine, { db, master })
  const g = { steps: [S(TRIG, 'trigger.manual', 'Kích hoạt', { fields: [] }), S('s_send0001', 'send.message', 'Gửi', { to: 'member', userIds: ['u2'], text: 'x' }), S('s_link0001', 'wait.link', 'Chờ', { hours: 24 })],
    edges: [edge(TRIG, 'next', 's_send0001'), edge('s_send0001', 'done', 's_link0001')] } as Graph
  const id = await mk(g)
  const res = await slow.request('/start', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ workflowId: id, input: {}, runAs: 'u2', mode: 'real', trigger: 'manual' }) })
  const { runId, status } = await res.json() as any
  expect(res.status).toBe(200)
  expect(status).toBe('running')
  expect((await runOf(runId)).status).toBe('running')
  release()
  await slowEngine.idle()
  expect((await runOf(runId)).status).toBe('waiting')
  // Lỗi nền: không unhandled rejection, chỉ log.
  const unhandled = vi.fn()
  process.on('unhandledRejection', unhandled)
  const boom = new WorkflowEngine({ db, master, svc, handlers: { 'send.message': { kind: 'send.message', async run() { throw new Error('hỏng') }, } } })
  vi.spyOn(boom as any, 'loop').mockRejectedValue(new Error('nền hỏng'))
  const r2 = await workflowRoutes(boom, { db, master }).request('/start', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ workflowId: await mk(g), input: {}, runAs: 'u2', mode: 'real', trigger: 'manual' }) })
  expect(r2.status).toBe(200)
  await boom.idle()
  await new Promise((r) => setTimeout(r, 20))
  process.off('unhandledRejection', unhandled)
  expect(unhandled).not.toHaveBeenCalled()
})

test('start: trigger form luôn tainted dù body gửi false', async () => {
  const id = await mk(linkGraph())
  const f = await post('start', { workflowId: id, input: {}, runAs: 'u2', mode: 'real', trigger: 'form', tainted: false })
  expect(await runOf(f.json.runId)).toMatchObject({ trigger: 'form', tainted: true })
})

test('approval: API đã ghi quyết định, route chỉ wake; bước sai loại hoặc không chờ → lỗi', async () => {
  const a = await startReal(aprGraph())
  const apr = (await stepsOf(a.json.runId)).find((s) => s.stepId === 's_apr00001')!
  const card = (await db.transaction((tx) => approvalOfStep(tx, master, apr.id)))!
  await db.transaction((tx) => decideApproval(tx, master, { id: card.id, userId: 'u2', choice: 'approve', proposal: null, now: new Date() }))
  const r = await post('approval', { stepRunId: apr.id, choice: 'approve', proposal: 'Giảm 10%', by: 'u2' })
  expect(r).toMatchObject({ status: 200, json: { ok: true } })
  expect((await runOf(a.json.runId)).status).toBe('succeeded')
  // Bước đã xong: không còn chờ duyệt.
  expect((await post('approval', { stepRunId: apr.id, choice: 'approve', proposal: '', by: 'u2' })).status).toBe(409)
  expect((await post('approval', { stepRunId: 'khong-co', choice: 'approve', proposal: '', by: 'u2' })).status).toBe(404)
  // Bước chờ link không phải bước chờ duyệt.
  const l = await startReal(linkGraph())
  const lk = (await stepsOf(l.json.runId)).find((s) => s.stepId === 's_link0001')!
  expect((await post('approval', { stepRunId: lk.id, choice: 'approve', proposal: '', by: 'u2' })).status).toBe(409)
  expect((await runOf(l.json.runId)).status).toBe('waiting')
})

test('approval: chưa có quyết định trong thẻ thì wake không làm bước đi', async () => {
  const a = await startReal(aprGraph())
  const apr = (await stepsOf(a.json.runId)).find((s) => s.stepId === 's_apr00001')!
  expect((await post('approval', { stepRunId: apr.id, choice: 'approve', proposal: '', by: 'u2' })).json).toEqual({ ok: true })
  expect((await runOf(a.json.runId)).status).toBe('waiting')
})

test('cancel, skip, retry, retry-needs-config', async () => {
  const a = await startReal(linkGraph())
  expect((await post('cancel', { runId: a.json.runId, by: 'u1' })).json).toEqual({ ok: true })
  expect((await runOf(a.json.runId)).status).toBe('cancelled')
  expect((await post('cancel', { runId: 'khong-co', by: 'u1' })).status).toBe(404)
  // skip chỉ có tác dụng với lần chạy thử.
  const id = await mk(linkGraph())
  const t1 = await post('start', { workflowId: id, input: {}, runAs: 'u2', mode: 'test', trigger: 'manual' })
  expect((await post('skip', { runId: t1.json.runId })).json).toEqual({ ok: true })
  expect((await runOf(t1.json.runId)).status).toBe('succeeded')
  // retry: lần chạy lỗi (bước gửi dùng biến thiếu).
  const bad = await startReal(badSendGraph())
  expect((await runOf(bad.json.runId)).status).toBe('failed')
  expect((await post('retry-needs-config', { runId: bad.json.runId })).json).toEqual({ needs: false })
  expect((await post('retry', { runId: bad.json.runId, useCurrentConfig: false })).json).toEqual({ ok: true })
  expect((await post('retry', { runId: a.json.runId, useCurrentConfig: false })).status).toBe(400)
  expect((await post('retry-needs-config', { runId: 'khong-co' })).json).toEqual({ needs: false })
})

test('test-step: runtime tự đọc nháp, ghim và đầu ra thử; thiếu dữ liệu → 400; không có → 404', async () => {
  const g = {
    steps: [S(TRIG, 'trigger.manual', 'Kích hoạt', { fields: [] }), S('s_send0001', 'send.message', 'Gửi', { to: 'member', userIds: ['u2'], text: 'Chào {{s_trig0001.ten}}' })],
    edges: [edge(TRIG, 'next', 's_send0001')],
  } as Graph
  const id = await mk(g)
  const miss = await post('test-step', { workflowId: id, stepId: 's_send0001', runAs: 'u2' })
  expect(miss).toMatchObject({ status: 400, json: { code: 'INVALID' } })
  await db.transaction((tx) => savePins(tx, master, { id, pins: { [TRIG]: { ten: 'An' } } }))
  sent.length = 0
  const ok = await post('test-step', { workflowId: id, stepId: 's_send0001', runAs: 'u2' })
  expect(ok.status).toBe(200)
  expect(ok.json.runId).toEqual(expect.any(String))
  expect(sent).toEqual(['s_send0001'])
  expect(await runOf(ok.json.runId)).toMatchObject({ mode: 'test', trigger: 'test_step' })
  expect((await post('test-step', { workflowId: 'khong-co', stepId: 's_send0001', runAs: 'u2' })).status).toBe(404)
})

test('W1/W4/M4: skip nhận stepRunId (lệch → 409), test và test-step nhận revision (lệch → 409), start lặp trả dup và đổi dữ liệu → 409', async () => {
  const id = await mk(linkGraph())
  const [{ rev }] = (await db.select({ rev: schema.workflow.draftRevision }).from(schema.workflow).where(eq(schema.workflow.id, id))).map((r) => ({ rev: r.rev }))
  // test: revision lệch
  expect(await post('test', { workflowId: id, input: {}, runAs: 'u2', revision: rev + 1 })).toMatchObject({ status: 409, json: { code: 'STALE' } })
  const t1 = await post('test', { workflowId: id, input: {}, runAs: 'u2', revision: rev })
  expect(t1.status).toBe(200)
  // skip: mã bước lệch → 409 và bước vẫn chờ; đúng mã thì đi tiếp
  const waiting = (await stepsOf(t1.json.runId)).find((x) => x.status === 'waiting')!
  expect(await post('skip', { runId: t1.json.runId, stepRunId: 'buoc-khac' })).toMatchObject({ status: 409, json: { code: 'CONFLICT' } })
  expect((await runOf(t1.json.runId)).status).toBe('waiting')
  expect((await post('skip', { runId: t1.json.runId, stepRunId: waiting.id })).json).toEqual({ ok: true })
  expect((await runOf(t1.json.runId)).status).toBe('succeeded')
  // test-step: revision lệch
  expect(await post('test-step', { workflowId: id, stepId: 's_link0001', runAs: 'u2', revision: rev + 5 })).toMatchObject({ status: 409, json: { code: 'STALE' } })
  // start: lặp cùng khoá trả dup; khác dữ liệu → 409
  const key = `manual:u2:${randomUUID()}`
  const a = await post('start', { workflowId: id, input: { a: 1 }, runAs: 'u2', mode: 'real', trigger: 'manual', dedupeKey: key })
  expect(a.json.dup).toBeUndefined()
  const b = await post('start', { workflowId: id, input: { a: 1 }, runAs: 'u2', mode: 'real', trigger: 'manual', dedupeKey: key })
  expect(b.json).toMatchObject({ runId: a.json.runId, dup: true })
  expect(await post('start', { workflowId: id, input: { a: 2 }, runAs: 'u2', mode: 'real', trigger: 'manual', dedupeKey: key })).toMatchObject({ status: 409, json: { code: 'CONFLICT' } })
})
