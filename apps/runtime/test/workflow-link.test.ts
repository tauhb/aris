// NC19 Task 11: bước "Chờ link tiếp tục".
import { randomBytes, randomUUID } from 'node:crypto'
import { asc, eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, notifyIn, runMigrations, schema, stepRunsOf, waitingStepOf, type Db } from '@aris/db'
import type { Graph } from '@aris/contracts/workflows'
import { WorkflowEngine, runVarsOf } from '../src/workflows/engine.ts'
import type { StepHandler, StepServices } from '../src/workflows/types.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>
const svc = { notify: notifyIn, publicUrl: 'https://aris.test', linkSecret: randomBytes(32) } as unknown as StepServices
let engine: WorkflowEngine
// send.message chưa có (Task 14): đồ giả ghi lại config đã giải biến của bước.
const sent: Array<{ stepId: string; text: string }> = []
const fakeSend: StepHandler = { kind: 'send.message', async run(ctx) { sent.push({ stepId: ctx.step.id, text: (ctx.config as { text: string }).text }); return { port: 'done', output: {} } } }

const S = (id: string, kind: string, name: string, config: unknown) => ({ id, kind, name, config, pos: { x: 0, y: 0 } })
const edge = (from: string, port: string, to: string) => ({ from, port, to })
const SEND = (id: string) => S(id, 'send.message', 'Gửi link', { to: 'member', userIds: ['u2'], text: 'Bấm vào đây: {{run.resume_link}}' })
const sw = (id: string) => S(id, 'logic.switch', id, { value: 'x', cases: [{ key: 'a', equals: 'x' }] })
const one = () => ({
  steps: [S('s_trig0001', 'trigger.manual', 'Kích hoạt', { fields: [] }), SEND('s_send0001'), S('s_link0001', 'wait.link', 'Chờ bấm', { hours: 24 }), sw('s_dabam001'), sw('s_hethan01')],
  edges: [edge('s_trig0001', 'next', 's_send0001'), edge('s_send0001', 'done', 's_link0001'), edge('s_link0001', 'clicked', 's_dabam001'), edge('s_link0001', 'expired', 's_hethan01')],
}) as Graph
const two = () => ({
  steps: [S('s_trig0001', 'trigger.manual', 'Kích hoạt', { fields: [] }), SEND('s_send0001'), S('s_link0001', 'wait.link', 'Chờ 1', { hours: 24 }), SEND('s_send0002'), S('s_link0002', 'wait.link', 'Chờ 2', { hours: 24 }), sw('s_dabam001')],
  edges: [edge('s_trig0001', 'next', 's_send0001'), edge('s_send0001', 'done', 's_link0001'), edge('s_link0001', 'clicked', 's_send0002'), edge('s_send0002', 'done', 's_link0002'), edge('s_link0002', 'clicked', 's_dabam001')],
}) as Graph

let n = 0
async function go(g: Graph, mode: 'real' | 'test' = 'real') {
  const id = `w${++n}-${randomUUID().slice(0, 6)}`
  await db.insert(schema.workflow).values({ id, orgId: 'o1', spaceId: 's1', name: 'Link', draft: g, createdBy: 'u1', status: 'on', runAs: 'u2' })
  await db.insert(schema.workflowVersion).values({ id: `v-${id}`, orgId: 'o1', spaceId: 's1', workflowId: id, version: 1, graph: g, publishedBy: 'u1' })
  await db.update(schema.workflow).set({ currentVersionId: `v-${id}` }).where(eq(schema.workflow.id, id))
  sent.length = 0
  return (await engine.start({ workflowId: id, mode, trigger: 'manual', input: {}, tainted: false, runAs: 'u2' })).runId
}
async function view(runId: string, stepId = 's_link0001') {
  const [run] = await db.select().from(schema.workflowRun).where(eq(schema.workflowRun.id, runId))
  const steps = await db.select().from(schema.workflowStepRun).where(eq(schema.workflowStepRun.runId, runId)).orderBy(asc(schema.workflowStepRun.seq))
  const out = (await db.transaction(async (tx) => (await stepRunsOf(tx, master, run!)).find((x) => x.stepId === stepId)?.outputData)) as Record<string, unknown> | null | undefined
  return { run: run!, steps, link: steps.find((s) => s.stepId === stepId)!, out, ran: steps.map((s) => s.stepId) }
}
const waiting = (runId: string) => db.transaction((tx) => waitingStepOf(tx, runId, 'link'))

beforeAll(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values([{ id: 'u1', name: 'Lan', email: 'lan@x.vn' }, { id: 'u2', name: 'Minh', email: 'minh@x.vn' }])
  await db.insert(schema.organization).values({ id: 'o1', name: 'An Phát', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 's1', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }, { spaceId: 's1', userId: 'u2', orgId: 'o1', role: 'member' }])
  engine = new WorkflowEngine({ db, master, svc, handlers: { 'send.message': fakeSend } })
})
afterAll(async () => { vi.restoreAllMocks(); await end?.(); await t?.drop() })

test('tin gửi trước chứa đúng link của run (runVarsOf); bước chờ link waiting reason link, hạn now + hours', async () => {
  const runId = await go(one())
  const r = await view(runId)
  expect(sent).toHaveLength(1)
  expect(sent[0]!.text).toBe(`Bấm vào đây: ${runVarsOf(runId, svc).resume_link}`)
  expect(sent[0]!.text).toMatch(/^Bấm vào đây: https:\/\/aris\.test\/w\/resume\/.+/)
  expect(r.link).toMatchObject({ status: 'waiting', waitReason: 'link' })
  expect(Math.abs(r.link.dueAt!.getTime() - (Date.now() + 24 * 3_600_000))).toBeLessThan(60_000)
})

test('wake link → cổng da_bam, output.data là dữ liệu đã gửi', async () => {
  const runId = await go(one())
  await engine.wake((await waiting(runId))!.id, { kind: 'link', data: { ten: 'Lan', so: 3 } })
  const r = await view(runId)
  expect(r.ran).toContain('s_dabam001'); expect(r.ran).not.toContain('s_hethan01')
  expect(r.out).toEqual({ data: { ten: 'Lan', so: 3 } })
})

test('hết hạn → cổng het_han, data null', async () => {
  const runId = await go(one())
  const w = (await waiting(runId))!
  await db.update(schema.workflowStepRun).set({ dueAt: new Date(Date.now() - 1000) }).where(eq(schema.workflowStepRun.id, w.id))
  await engine.wake(w.id, { kind: 'due' })
  const r = await view(runId)
  expect(r.ran).toContain('s_hethan01'); expect(r.ran).not.toContain('s_dabam001')
  expect(r.out).toEqual({ data: null })
})

test('skip (chạy thử) → da_bam, data {}', async () => {
  const runId = await go(one(), 'test')
  await engine.skipWait(runId)
  const r = await view(runId)
  expect(r.ran).toContain('s_dabam001'); expect(r.out).toEqual({ data: {} })
})

test('hai bước chờ link nối tiếp dùng cùng một link lần lượt', async () => {
  const runId = await go(two())
  await engine.wake((await waiting(runId))!.id, { kind: 'link', data: { buoc: 1 } })
  expect((await view(runId, 's_link0002')).link).toMatchObject({ status: 'waiting' })
  expect(sent).toHaveLength(2)
  expect(sent[1]!.text).toBe(sent[0]!.text)
  await engine.wake((await waiting(runId))!.id, { kind: 'link', data: { buoc: 2 } })
  const r = await view(runId, 's_link0002')
  expect(r.ran).toContain('s_dabam001'); expect(r.out).toEqual({ data: { buoc: 2 } })
  expect(r.run.status).toBe('succeeded')
})

test('dữ liệu người ngoài nhập qua link làm lần chạy bị nhiễm (tainted); hết hạn thì không', async () => {
  const a = await go(one())
  expect((await view(a)).run.tainted).toBe(false)
  await engine.wake((await waiting(a))!.id, { kind: 'link', data: { ten: 'Lan' } })
  expect((await view(a)).run.tainted).toBe(true)
  const b = await go(one())
  const w = (await waiting(b))!
  await db.update(schema.workflowStepRun).set({ dueAt: new Date(Date.now() - 1000) }).where(eq(schema.workflowStepRun.id, w.id))
  await engine.wake(w.id, { kind: 'due' })
  expect((await view(b)).run.tainted).toBe(false)
})
