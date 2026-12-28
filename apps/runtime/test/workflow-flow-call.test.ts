// NC25a Task 7: bước Gọi workflow (flow.call) và Trả kết quả (flow.return) với handler thật; bước khác trong con là handler giả.
import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { outputsOf, putConnection, schema } from '@aris/db'
import { STEP_HANDLERS } from '../src/workflows/steps/index.ts'
import type { Graph, StepKind } from '@aris/contracts/workflows'
import { WorkflowEngine } from '../src/workflows/engine.ts'
import type { StepHandler } from '../src/workflows/types.ts'
import { taintRun } from '../src/workflows/vars.ts'
import { edge, env, freshSpace, G, kidsOf, master, runOf, S, settle, setup, stepsOf, svc, teardown } from './workflow-children-helpers.ts'

beforeAll(setup)
afterAll(teardown)

const TRIG = 's_trig0001', CALL = 's_call0001', CALL2 = 's_call0002', AFTER = 's_after001', CT = 's_ctrig001', KS = 's_kid00001', RET = 's_ret00001', TAINT = 's_taint001'
const ENDED = ['succeeded', 'failed', 'cancelled']

// ---------- handler giả của bước trong con ----------
const seen = { runAs: [] as Array<{ runAs: string | null; consentUser: unknown }> }
let kidMode: 'ok' | 'fail' | 'wait' = 'ok'
const fakes: Partial<Record<StepKind, StepHandler>> = {
  // Việc con: làm theo kidMode; ghi người chạy mà bước thấy (bước Gọi kết nối dùng đúng ctx.run.runAs để chọn kết nối 'mine').
  'logic.switch': {
    kind: 'logic.switch',
    async run(ctx) {
      seen.runAs.push({ runAs: ctx.run.runAs, consentUser: (ctx.run.consent as { userId?: unknown } | null)?.userId ?? null })
      if (kidMode === 'fail') return { error: { code: 'OTHER_ERROR', message: `Không gửi được cho khach-bi-mat@vd.vn (${JSON.stringify(ctx.input)})` } }
      if (kidMode === 'wait') return { wait: { reason: 'timer', dueAt: null } }
      return { port: 'a', output: { v: 1 } }
    },
    async resume(_ctx, ev) { return ev.kind === 'due' ? { port: 'a', output: { v: 'due' } } : { wait: { reason: 'timer', dueAt: null } } },
  },
  // Nhận dữ liệu ngoài (như Đọc bảng): lần chạy nhiễm.
  'table.read': { kind: 'table.read', async run(ctx) { await taintRun(ctx); return { port: 'done', output: { rows: [] } } } },
  'logic.if': { kind: 'logic.if', async run(ctx) { afterRan.push(ctx.run.id); return { port: 'true', output: {} } } },
  // Gọi kết nối thật tới hết phần chọn kết nối (pickTarget → targetFor); có `call` (sắp gọi mạng) thì coi như đã chọn được, không gọi thật.
  'connector.call': {
    kind: 'connector.call',
    async run(ctx) {
      const r = await STEP_HANDLERS['connector.call']!.run(ctx)
      return 'call' in r ? { port: 'done', output: { picked: true } } : r
    },
  },
}
const afterRan: string[] = []
const engine = () => new WorkflowEngine({ db: env.db, master, svc, now: () => env.clock, handlers: fakes })

// ---------- đồ ----------
const FIELDS = [
  { key: 'so', name: 'Số', type: 'number' }, { key: 'co', name: 'Có', type: 'bool' }, { key: 'ten', name: 'Tên', type: 'text' },
  { key: 'muc', name: 'Mức', type: 'choice', choices: ['cao', 'thap'], required: false },
]
const childG = (o: { ret?: boolean; retValue?: string; taint?: boolean; fields?: unknown[] } = {}): Graph => {
  const steps: unknown[] = [S(CT, 'trigger.call', 'Được gọi', { fields: o.fields ?? FIELDS })]
  const edges = []
  let prev = CT, port = 'next'
  if (o.taint) { steps.push(S(TAINT, 'table.read', 'Đọc', { tableId: 't', filters: [] })); edges.push(edge(prev, port, TAINT)); prev = TAINT; port = 'done' }
  steps.push(S(KS, 'logic.switch', 'Việc con', { value: 'x', cases: [{ key: 'a', equals: 'x' }] })); edges.push(edge(prev, port, KS))
  if (o.ret !== false) {
    steps.push(S(RET, 'flow.return', 'Trả', { fields: [{ key: 'tong', name: 'Tổng', value: `{{${CT}.so}}` }, { key: 'ok', name: 'Được', value: o.retValue ?? `{{${CT}.co}}` }, { key: 'loi', name: 'Lời', value: `Chào {{${CT}.ten}}` }] }))
    edges.push(edge(KS, 'a', RET))
  }
  return G(steps, edges)
}
const INPUTS = { so: `{{${TRIG}.n}}`, co: `{{${TRIG}.b}}`, ten: `{{${TRIG}.ten}}` }
const parentG = (child: string, o: { inputs?: Record<string, string>; second?: string; trigger?: 'manual' | 'taint' } = {}): Graph => {
  const steps: unknown[] = [S(TRIG, 'trigger.manual', 'Bắt đầu', { fields: [] }), S(CALL, 'flow.call', 'Gọi con', { workflowId: child, inputs: o.inputs ?? INPUTS })]
  const edges = [edge(TRIG, 'next', CALL)]
  if (o.second) { steps.push(S(CALL2, 'flow.call', 'Gọi con hai', { workflowId: o.second, inputs: o.inputs ?? INPUTS })); edges.push(edge(CALL, 'done', CALL2)) }
  steps.push(S(AFTER, 'logic.if', 'Sau', { mode: 'all', conditions: [{ left: 'a', op: 'eq', right: 'a' }] })); edges.push(edge(o.second ? CALL2 : CALL, 'done', AFTER))
  return G(steps, edges)
}

let nWf = 0
async function mk(graph: Graph, spaceId: string, o: { runAs?: string; children?: Record<string, string>; status?: 'on' | 'off' } = {}) {
  const id = `wf${++nWf}-${randomUUID().slice(0, 6)}`
  await env.db.insert(schema.workflow).values({ id, orgId: 'o1', spaceId, name: `Con ${nWf}`, draft: graph, createdBy: o.runAs ?? 'u1', status: o.status ?? 'on', runAs: o.runAs ?? 'u1' })
  const versionId = await publish(id, graph, o.children)
  return { id, versionId }
}
async function publish(id: string, graph: Graph, children?: Record<string, string>) {
  const [w] = await env.db.select().from(schema.workflow).where(eq(schema.workflow.id, id))
  const n = (await env.db.select().from(schema.workflowVersion).where(eq(schema.workflowVersion.workflowId, id))).length + 1
  const versionId = `v${n}-${id}`
  await env.db.insert(schema.workflowVersion).values({ id: versionId, orgId: 'o1', spaceId: w!.spaceId, workflowId: id, version: n, graph, publishedBy: 'u1', children: children ?? null })
  await env.db.update(schema.workflow).set({ currentVersionId: versionId, draft: graph }).where(eq(schema.workflow.id, id))
  return versionId
}
/** Con và cha (cha đã ghim bản hiện hành của con). */
async function pair(o: { child?: Graph; runAs?: string; childRunAs?: string; parentOpts?: Parameters<typeof parentG>[1] } = {}) {
  const space = await freshSpace({ runAs: 'u2' })
  const child = await mk(o.child ?? childG(), space, { runAs: o.childRunAs })
  const parent = await mk(parentG(child.id, o.parentOpts), space, { runAs: o.runAs, children: { [CALL]: child.versionId } })
  return { space, child, parent }
}
const start = (e: WorkflowEngine, wf: string, input: unknown, o: { runAs?: string; tainted?: boolean; consent?: Array<{ key: string; sig: string }> } = {}) =>
  e.start({ workflowId: wf, mode: 'real', trigger: 'manual', input, tainted: o.tainted ?? false, runAs: o.runAs ?? 'u1', ...(o.consent ? { consent: o.consent } : {}) })
const ended = (id: string) => async () => ENDED.includes((await runOf(id)).status)
const outs = (runId: string) => env.db.transaction(async (tx) => outputsOf(tx, master, await runOf(runId)))
const lastOf = async (runId: string) => (await stepsOf(runId)).at(-1)!

test('truyền số và đúng sai giữ kiểu; chữ ép theo kiểu trường; Trả kết quả thành đầu ra của bước Gọi', async () => {
  kidMode = 'ok'
  const e = engine()
  const f = await pair()
  const r = await start(e, f.parent.id, { n: 5, b: true, ten: 'Lan' })
  await settle(e, ended(r.runId))
  expect((await runOf(r.runId)).status).toBe('succeeded')
  const [k] = await kidsOf(r.runId)
  expect(k).toMatchObject({ status: 'succeeded', childKind: 'call', versionId: f.child.versionId, workflowId: f.child.id })
  expect((await outs(k!.id)).get(CT)).toEqual({ so: 5, co: true, ten: 'Lan' })
  expect((await outs(r.runId)).get(CALL)).toEqual({ tong: 5, ok: true, loi: 'Chào Lan' })
  expect((await lastOf(r.runId)).stepId).toBe(AFTER)

  // Chữ "7" vào trường số thành 7, "false" vào trường đúng/sai thành false; biến ghép chữ thành chữ.
  const r2 = await start(e, f.parent.id, { n: '7', b: 'false', ten: 3 })
  await settle(e, ended(r2.runId))
  const [k2] = await kidsOf(r2.runId)
  expect((await outs(k2!.id)).get(CT)).toEqual({ so: 7, co: false, ten: '3' })
  expect((await outs(r2.runId)).get(CALL)).toEqual({ tong: 7, ok: false, loi: 'Chào 3' })
})

test('giá trị sai kiểu hoặc thiếu trường bắt buộc: INVALID_VALUE, không tạo con, lời lỗi không có giá trị', async () => {
  kidMode = 'ok'
  const e = engine()
  const f = await pair()
  const r = await start(e, f.parent.id, { n: 'muoi-bi-mat', b: true, ten: 'Lan' })
  await settle(e, ended(r.runId))
  expect((await runOf(r.runId)).status).toBe('failed')
  const row = await lastOf(r.runId)
  expect(row).toMatchObject({ stepId: CALL, status: 'failed', errorCode: 'INVALID_VALUE' })
  expect(row.error).toContain('Số')
  expect(row.error).not.toContain('muoi-bi-mat')
  expect(await kidsOf(r.runId)).toEqual([])

  const g = await pair({ parentOpts: { inputs: { so: `{{${TRIG}.n}}`, co: `{{${TRIG}.b}}` } } })
  const r2 = await start(e, g.parent.id, { n: 1, b: true })
  await settle(e, ended(r2.runId))
  expect(await lastOf(r2.runId)).toMatchObject({ stepId: CALL, status: 'failed', errorCode: 'INVALID_VALUE' })
  expect((await lastOf(r2.runId)).error).toContain('Tên')
})

test('không có bước Trả kết quả: đầu ra của bước Gọi là {}', async () => {
  kidMode = 'ok'
  const e = engine()
  const f = await pair({ child: childG({ ret: false }) })
  const r = await start(e, f.parent.id, { n: 1, b: true, ten: 'x' })
  await settle(e, ended(r.runId))
  expect((await runOf(r.runId)).status).toBe('succeeded')
  expect((await outs(r.runId)).get(CALL)).toEqual({})
})

test('con xuất bản v2 sau khi cha xuất bản: cha vẫn chạy bản v1 đã ghim', async () => {
  kidMode = 'ok'
  const e = engine()
  const f = await pair()
  await publish(f.child.id, childG({ retValue: 'ban-hai' }))
  const r = await start(e, f.parent.id, { n: 2, b: true, ten: 'x' })
  await settle(e, ended(r.runId))
  const [k] = await kidsOf(r.runId)
  expect(k!.versionId).toBe(f.child.versionId)
  expect((await outs(r.runId)).get(CALL)).toMatchObject({ ok: true })
})

test('con tắt giữa lúc cha chờ con khác: lượt gọi sau lỗi CHILD_DISABLED, không tạo con; con lưu trữ, xoá, khác space cũng CHILD_DISABLED', async () => {
  const e = engine()
  const space = await freshSpace()
  kidMode = 'wait'
  const a = await mk(childG(), space)
  const b = await mk(childG(), space)
  const parent = await mk(parentG(a.id, { second: b.id }), space, { children: { [CALL]: a.versionId, [CALL2]: b.versionId } })
  const r = await start(e, parent.id, { n: 1, b: true, ten: 'x' })
  await settle(e, async () => (await kidsOf(r.runId))[0]?.status === 'waiting')
  await env.db.update(schema.workflow).set({ status: 'off' }).where(eq(schema.workflow.id, b.id))
  kidMode = 'ok'
  const [ka] = await kidsOf(r.runId)
  const w = (await stepsOf(ka!.id)).find((s) => s.status === 'waiting')!
  await e.wake(w.id, { kind: 'due' })
  await settle(e, ended(r.runId))
  expect((await runOf(r.runId)).status).toBe('failed')
  expect(await lastOf(r.runId)).toMatchObject({ stepId: CALL2, status: 'failed', errorCode: 'CHILD_DISABLED' })
  expect((await kidsOf(r.runId)).map((k) => k.parentStepId)).toEqual([CALL])

  for (const how of ['archived', 'deleted', 'space'] as const) {
    const f = await pair()
    if (how === 'archived') await env.db.update(schema.workflow).set({ archivedAt: new Date() }).where(eq(schema.workflow.id, f.child.id))
    if (how === 'deleted') await env.db.delete(schema.workflow).where(eq(schema.workflow.id, f.child.id))
    if (how === 'space') await env.db.update(schema.workflow).set({ spaceId: await freshSpace() }).where(eq(schema.workflow.id, f.child.id))
    const r2 = await start(e, f.parent.id, { n: 1, b: true, ten: 'x' })
    await settle(e, ended(r2.runId))
    expect(await lastOf(r2.runId), how).toMatchObject({ stepId: CALL, status: 'failed', errorCode: 'CHILD_DISABLED' })
    expect(await kidsOf(r2.runId), how).toEqual([])
  }
})

test('con tắt "cho workflow khác gọi" sau khi cha ghim: bước Gọi lỗi CHILD_DISABLED với lời rõ, không tạo con', async () => {
  const e = engine()
  kidMode = 'ok'
  const f = await pair()
  await env.db.update(schema.workflow).set({ callers: { workflows: false, bots: [] } }).where(eq(schema.workflow.id, f.child.id))
  const r = await start(e, f.parent.id, { n: 1, b: true, ten: 'x' })
  await settle(e, ended(r.runId))
  expect(await lastOf(r.runId)).toMatchObject({ stepId: CALL, status: 'failed', errorCode: 'CHILD_DISABLED' })
  expect((await stepsOf(r.runId)).find((s) => s.stepId === CALL)?.error ?? '').toMatch(/không còn cho workflow khác gọi/)
  expect(await kidsOf(r.runId)).toEqual([])
})

test('kết nối "mine" trong con là của run_as cha, không phải người bật con; con dùng đồng ý của lần chạy cha', async () => {
  kidMode = 'ok'
  seen.runAs = []
  const e = engine()
  const f = await pair({ runAs: 'u1', childRunAs: 'u2' })
  const consent = [{ key: 'k', sig: 's' }]
  const r = await start(e, f.parent.id, { n: 1, b: true, ten: 'x' }, { runAs: 'u1', consent })
  await settle(e, ended(r.runId))
  expect((await runOf(r.runId)).status).toBe('succeeded')
  const [k] = await kidsOf(r.runId)
  expect(k!.runAs).toBe('u1')
  expect(seen.runAs).toEqual([{ runAs: 'u1', consentUser: 'u1' }])
})

test('con nhiễm (tự nhận dữ liệu ngoài) làm cha nhiễm ở bước Gọi; con chỉ thừa hưởng nhiễm của cha thì không đổi mốc nhiễm của cha', async () => {
  kidMode = 'ok'
  const e = engine()
  const f = await pair({ child: childG({ taint: true }) })
  const r = await start(e, f.parent.id, { n: 1, b: true, ten: 'x' })
  await settle(e, ended(r.runId))
  const run = await runOf(r.runId)
  expect(run.status).toBe('succeeded')
  const callRow = (await stepsOf(r.runId)).find((s) => s.stepId === CALL)!
  expect(run).toMatchObject({ tainted: true, taintSeq: callRow.seq })

  const g = await pair()
  const r2 = await start(e, g.parent.id, { n: 1, b: true, ten: 'x' }, { tainted: true })
  await settle(e, ended(r2.runId))
  const run2 = await runOf(r2.runId)
  const [k2] = await kidsOf(r2.runId)
  expect(k2).toMatchObject({ tainted: true, taintSeq: 0 })
  // Mốc nhiễm của cha giữ như lúc bắt đầu (0), không dời tới bước Gọi.
  expect(run2).toMatchObject({ tainted: true, taintSeq: 0 })
})

test('con lỗi: bước Gọi lỗi CHILD_FAILED "Workflow con lỗi ở bước …", không lộ giá trị; chạy lại bước hồi sinh đúng con cũ', async () => {
  kidMode = 'fail'
  const e = engine()
  const f = await pair()
  const r = await start(e, f.parent.id, { n: 1, b: true, ten: 'khach-bi-mat' })
  await settle(e, ended(r.runId))
  const run = await runOf(r.runId)
  expect(run.status).toBe('failed')
  const row = await lastOf(r.runId)
  expect(row).toMatchObject({ stepId: CALL, status: 'failed', errorCode: 'CHILD_FAILED' })
  expect(row.error).toContain("Workflow con lỗi ở bước 'Việc con'")
  for (const m of [row.error, run.error]) expect(m).not.toMatch(/bi-mat/)
  const [k] = await kidsOf(r.runId)
  expect(k!.status).toBe('failed')

  kidMode = 'ok'
  await e.retry(r.runId, { useCurrentConfig: false })
  await settle(e, ended(r.runId))
  expect((await runOf(r.runId)).status).toBe('succeeded')
  const kids = await kidsOf(r.runId)
  expect(kids.map((x) => [x.id, x.status])).toEqual([[k!.id, 'succeeded']])
  expect((await outs(r.runId)).get(CALL)).toMatchObject({ ok: true })
})

test('chạy lại bước Gọi khi con đã xong: giữ con, không chạy lại con', async () => {
  kidMode = 'ok'
  const e = engine()
  const f = await pair()
  const r = await start(e, f.parent.id, { n: 4, b: true, ten: 'x' })
  await settle(e, ended(r.runId))
  const [k] = await kidsOf(r.runId)
  const kidSteps = (await stepsOf(k!.id)).length
  // Giả lập bước Gọi lỗi sau khi con đã xong (vd sập lúc nhận kết quả): xoá bước sau, đánh lỗi bước Gọi.
  const call = (await stepsOf(r.runId)).find((s) => s.stepId === CALL)!
  await env.db.delete(schema.workflowStepRun).where(eq(schema.workflowStepRun.stepId, AFTER))
  await env.db.update(schema.workflowStepRun).set({ status: 'failed', errorCode: 'OTHER_ERROR', error: 'x' }).where(eq(schema.workflowStepRun.id, call.id))
  await env.db.update(schema.workflowRun).set({ status: 'failed' }).where(eq(schema.workflowRun.id, r.runId))
  await e.retry(r.runId, { useCurrentConfig: false })
  await settle(e, ended(r.runId))
  expect((await runOf(r.runId)).status).toBe('succeeded')
  expect((await kidsOf(r.runId)).map((x) => x.id)).toEqual([k!.id])
  expect(await stepsOf(k!.id)).toHaveLength(kidSteps)
  expect((await outs(r.runId)).get(CALL)).toEqual({ tong: 4, ok: true, loi: 'Chào x' })
})

test('con bị dừng ngoài ý cha: CHILD_FAILED', async () => {
  kidMode = 'wait'
  const e = engine()
  const f = await pair()
  const r = await start(e, f.parent.id, { n: 1, b: true, ten: 'x' })
  await settle(e, async () => (await kidsOf(r.runId))[0]?.status === 'waiting')
  const [k] = await kidsOf(r.runId)
  await e.cancel(k!.id, null, { internal: true })
  await settle(e, ended(r.runId))
  expect(await lastOf(r.runId)).toMatchObject({ stepId: CALL, status: 'failed', errorCode: 'CHILD_FAILED' })
})

test('workflow con bị xoá khi cha đang chờ: CHILD_FAILED (không kẹt)', async () => {
  kidMode = 'wait'
  const e = engine()
  const f = await pair()
  const r = await start(e, f.parent.id, { n: 1, b: true, ten: 'x' })
  await settle(e, async () => (await kidsOf(r.runId))[0]?.status === 'waiting')
  await env.db.delete(schema.workflow).where(eq(schema.workflow.id, f.child.id))
  const sr = (await stepsOf(r.runId)).find((s) => s.stepId === CALL)!
  await e.wakeParent(sr.id)
  await settle(e, ended(r.runId))
  expect(await lastOf(r.runId)).toMatchObject({ stepId: CALL, status: 'failed', errorCode: 'CHILD_FAILED' })
})

test('chạy thử (R8): con không có bản ghim thì dùng bản hiện hành của con lúc chạy', async () => {
  kidMode = 'ok'
  const e = engine()
  const f = await pair()
  const v2 = await publish(f.child.id, childG({ retValue: 'ban-hai' }))
  const r = await e.start({ workflowId: f.parent.id, mode: 'test', trigger: 'manual', input: { n: 1, b: true, ten: 'x' }, tainted: false, runAs: 'u1', graph: parentG(f.child.id) })
  await settle(e, ended(r.runId))
  expect((await runOf(r.runId)).status).toBe('succeeded')
  const [k] = await kidsOf(r.runId)
  expect(k).toMatchObject({ versionId: v2, mode: 'test' })
  expect((await outs(r.runId)).get(CALL)).toMatchObject({ ok: 'ban-hai' })
})

// ---------- Vòng sửa 1 ----------
const setParentGraph = async (id: string, graph: Graph) => {
  const [w] = await env.db.select().from(schema.workflow).where(eq(schema.workflow.id, id))
  const [v] = await env.db.select().from(schema.workflowVersion).where(eq(schema.workflowVersion.id, w!.currentVersionId!))
  return publish(id, graph, v!.children ?? undefined)
}
const failCallStep = async (runId: string) => {
  const call = (await stepsOf(runId)).find((s) => s.stepId === CALL)!
  await env.db.delete(schema.workflowStepRun).where(eq(schema.workflowStepRun.stepId, AFTER))
  await env.db.update(schema.workflowStepRun).set({ status: 'failed', errorCode: 'OTHER_ERROR', error: 'x' }).where(eq(schema.workflowStepRun.id, call.id))
  await env.db.update(schema.workflowRun).set({ status: 'failed' }).where(eq(schema.workflowRun.id, runId))
}

test('kết nối "mine" trong con đi qua pickTarget thật: chọn kết nối của run_as cha (u1), người bật con (u2) không có kết nối', async () => {
  const space = await freshSpace({ runAs: 'u2' })
  await env.db.insert(schema.member).values([{ id: `m-${space}-1`, organizationId: 'o1', userId: 'u1', role: 'owner' }, { id: `m-${space}-2`, organizationId: 'o1', userId: 'u2', role: 'member' }]).onConflictDoNothing()
  const cn = `cn-${space}`
  await env.db.insert(schema.connector).values({ id: cn, orgId: 'o1', kind: 'mcp', label: 'MCP', url: 'https://mcp.example.test/mcp', createdBy: 'u1' })
  await env.db.transaction((tx) => putConnection(tx, master, { orgId: 'o1', connectorId: cn, userId: 'u1', accountLabel: 'u1@x', access: 'AT', refresh: null, expiresAt: new Date(Date.now() + 3_600_000), scopes: [] }))
  const READ = 's_read0002'
  const child = await mk(G([S(CT, 'trigger.call', 'Được gọi', { fields: [] }), S(READ, 'connector.call', 'Đọc', { connectorId: cn, via: { kind: 'mine' }, op: 'doc', opKind: 'read', args: {} })], [edge(CT, 'next', READ)]), space, { runAs: 'u2' })
  const parent = await mk(parentG(child.id, { inputs: {} }), space, { runAs: 'u1', children: { [CALL]: child.versionId } })
  const e = engine()
  const r = await start(e, parent.id, {}, { runAs: 'u1' })
  await settle(e, ended(r.runId))
  const [k] = await kidsOf(r.runId)
  expect(await lastOf(k!.id)).toMatchObject({ stepId: READ, status: 'succeeded' })
  expect((await runOf(r.runId)).status).toBe('succeeded')
  // Đối chứng: chạy dưới u2 (không có kết nối) thì bước Đọc của con không chọn được kết nối.
  await env.db.update(schema.workflow).set({ runAs: 'u2' }).where(eq(schema.workflow.id, parent.id))
  const r2 = await start(e, parent.id, {}, { runAs: 'u2' })
  await settle(e, ended(r2.runId))
  const [k2] = await kidsOf(r2.runId)
  expect(await lastOf(k2!.id)).toMatchObject({ stepId: READ, status: 'failed' })
  expect((await lastOf(k2!.id)).errorCode).toMatch(/^CONNECTOR_/)
})

test('cha đã nhiễm và con tự nhiễm: mốc nhiễm của cha dời tới bước Gọi', async () => {
  kidMode = 'ok'
  const e = engine()
  const f = await pair({ child: childG({ taint: true }) })
  const r = await start(e, f.parent.id, { n: 1, b: true, ten: 'x' }, { tainted: true })
  await settle(e, ended(r.runId))
  const callRow = (await stepsOf(r.runId)).find((s) => s.stepId === CALL)!
  expect(await runOf(r.runId)).toMatchObject({ status: 'succeeded', tainted: true, taintSeq: callRow.seq })
  expect(callRow.seq).toBeGreaterThan(0)
})

test('con tắt rồi chạy lại khi con cũ lỗi: CHILD_DISABLED trước khi hồi sinh, con cũ không chạy lại', async () => {
  kidMode = 'fail'
  const e = engine()
  const f = await pair()
  const r = await start(e, f.parent.id, { n: 1, b: true, ten: 'x' })
  await settle(e, ended(r.runId))
  const [k] = await kidsOf(r.runId)
  const before = (await stepsOf(k!.id)).length
  await env.db.update(schema.workflow).set({ status: 'off' }).where(eq(schema.workflow.id, f.child.id))
  kidMode = 'ok'
  await e.retry(r.runId, { useCurrentConfig: false })
  await settle(e, ended(r.runId))
  expect(await lastOf(r.runId)).toMatchObject({ stepId: CALL, status: 'failed', errorCode: 'CHILD_DISABLED' })
  expect(await runOf(k!.id)).toMatchObject({ status: 'failed' })
  expect(await stepsOf(k!.id)).toHaveLength(before)
})

test('chạy lại khi con đã xong mà con nay tắt: không kiểm CHILD_DISABLED, dùng kết quả đã có', async () => {
  kidMode = 'ok'
  const e = engine()
  const f = await pair()
  const r = await start(e, f.parent.id, { n: 6, b: true, ten: 'x' })
  await settle(e, ended(r.runId))
  await failCallStep(r.runId)
  await env.db.update(schema.workflow).set({ status: 'off' }).where(eq(schema.workflow.id, f.child.id))
  await e.retry(r.runId, { useCurrentConfig: false })
  await settle(e, ended(r.runId))
  expect((await runOf(r.runId)).status).toBe('succeeded')
  expect((await outs(r.runId)).get(CALL)).toEqual({ tong: 6, ok: true, loi: 'Chào x' })
})

test('"Dùng cấu hình mới" ở bước Gọi: đổi workflow con thì từ chối; chỉ đổi ô nhập mà con cũ đã xong thì tạo con mới với đầu vào mới', async () => {
  kidMode = 'ok'
  const e = engine()
  const f = await pair()
  const r = await start(e, f.parent.id, { n: 1, b: true, ten: 'cu' })
  await settle(e, ended(r.runId))
  await failCallStep(r.runId)
  // Đổi ô nhập.
  await setParentGraph(f.parent.id, parentG(f.child.id, { inputs: { ...INPUTS, ten: 'mới' } }))
  await e.retry(r.runId, { useCurrentConfig: true })
  await settle(e, ended(r.runId))
  expect((await runOf(r.runId)).status).toBe('succeeded')
  const kids = await kidsOf(r.runId)
  expect(kids.map((k) => [k.childIndex, k.status])).toEqual([[0, 'succeeded'], [1, 'succeeded']])
  expect((await outs(r.runId)).get(CALL)).toMatchObject({ loi: 'Chào mới' })

  // Đổi workflow con: từ chối, lời rõ.
  const other = await mk(childG(), f.space)
  const r2 = await start(e, f.parent.id, { n: 1, b: true, ten: 'x' })
  await settle(e, ended(r2.runId))
  await failCallStep(r2.runId)
  await setParentGraph(f.parent.id, parentG(other.id))
  await expect(e.retry(r2.runId, { useCurrentConfig: true })).rejects.toThrow(/Đã đổi workflow con/)
})

test('trường đúng/sai nhận số 1/0; trường không bắt buộc mà biến nguồn trống thì bỏ qua trường', async () => {
  kidMode = 'ok'
  const e = engine()
  const f = await pair({ parentOpts: { inputs: { ...INPUTS, muc: `{{${TRIG}.muc}}` } } })
  const r = await start(e, f.parent.id, { n: 1, b: 1, ten: 'x' })
  await settle(e, ended(r.runId))
  expect((await runOf(r.runId)).status).toBe('succeeded')
  const [k] = await kidsOf(r.runId)
  expect((await outs(k!.id)).get(CT)).toEqual({ so: 1, co: true, ten: 'x' })
  const r2 = await start(e, f.parent.id, { n: 1, b: 0, ten: 'x', muc: '' })
  await settle(e, ended(r2.runId))
  const [k2] = await kidsOf(r2.runId)
  expect((await outs(k2!.id)).get(CT)).toEqual({ so: 1, co: false, ten: 'x' })
})

test('Trả kết quả còn bước nối phía sau (đồ lỗi UNKNOWN_PORT lúc kiểm): lúc chạy vẫn kết thúc ở Trả kết quả, bước Trả kết quả không có cổng', async () => {
  kidMode = 'ok'
  const e = engine()
  const AFTER2 = 's_after002'
  const g = childG()
  g.steps.push(S(AFTER2, 'logic.if', 'Sau trả', { mode: 'all', conditions: [{ left: 'a', op: 'eq', right: 'a' }] }) as never)
  g.edges.push(edge(RET, 'done', AFTER2))
  const f = await pair({ child: g })
  afterRan.length = 0
  const r = await start(e, f.parent.id, { n: 1, b: true, ten: 'x' })
  await settle(e, ended(r.runId))
  const [k] = await kidsOf(r.runId)
  expect((await runOf(k!.id)).status).toBe('succeeded')
  expect(afterRan).not.toContain(k!.id)
  expect(await lastOf(k!.id)).toMatchObject({ stepId: RET, status: 'succeeded', port: null })
})

// ---------- Task 8 (hoãn từ Task 7) ----------
test('chạy lại bước Gọi khi con gần nhất còn sống (huỷ con bị mất): cùng ô nhập thì chờ chính nó; ô nhập đã đổi thì INVALID_VALUE, không tạo con mới', async () => {
  const e = engine()
  const failAlive = async (runId: string) => {
    const call = (await stepsOf(runId)).find((s) => s.stepId === CALL)!
    await env.db.update(schema.workflowStepRun).set({ status: 'failed', errorCode: 'OTHER_ERROR', error: 'x', waitReason: null }).where(eq(schema.workflowStepRun.id, call.id))
    await env.db.update(schema.workflowRun).set({ status: 'failed' }).where(eq(schema.workflowRun.id, runId))
  }
  kidMode = 'wait'
  const f = await pair()
  const r = await start(e, f.parent.id, { n: 1, b: true, ten: 'cu' })
  await settle(e, async () => (await kidsOf(r.runId))[0]?.status === 'waiting')
  // Cha lỗi mà việc huỷ con sau commit bị mất (sập): con còn chờ.
  await failAlive(r.runId)
  await e.retry(r.runId, { useCurrentConfig: false })
  await e.idle()
  expect((await runOf(r.runId)).status).toBe('waiting')
  expect(await kidsOf(r.runId)).toHaveLength(1)
  kidMode = 'ok'
  const [k] = await kidsOf(r.runId)
  await e.wake((await stepsOf(k!.id)).find((s) => s.status === 'waiting')!.id, { kind: 'due' })
  await settle(e, ended(r.runId))
  expect((await runOf(r.runId)).status).toBe('succeeded')
  expect(await kidsOf(r.runId)).toHaveLength(1)

  kidMode = 'wait'
  const r2 = await start(e, f.parent.id, { n: 1, b: true, ten: 'cu' })
  await settle(e, async () => (await kidsOf(r2.runId))[0]?.status === 'waiting')
  await failAlive(r2.runId)
  await setParentGraph(f.parent.id, parentG(f.child.id, { inputs: { ...INPUTS, ten: 'mới' } }))
  await e.retry(r2.runId, { useCurrentConfig: true })
  await settle(e, ended(r2.runId))
  expect(await lastOf(r2.runId)).toMatchObject({ stepId: CALL, status: 'failed', errorCode: 'INVALID_VALUE' })
  expect(await kidsOf(r2.runId)).toHaveLength(1)
})

test('chạy lại bước Gọi mà không đọc được đầu vào con cũ: bước lỗi, không tạo con mới', async () => {
  kidMode = 'ok'
  const e = engine()
  const f = await pair()
  const r = await start(e, f.parent.id, { n: 1, b: true, ten: 'x' })
  await settle(e, ended(r.runId))
  await failCallStep(r.runId)
  const [k] = await kidsOf(r.runId)
  await env.db.update(schema.workflowRun).set({ input: 'hong' }).where(eq(schema.workflowRun.id, k!.id))
  await e.retry(r.runId, { useCurrentConfig: false })
  await settle(e, ended(r.runId))
  expect(await lastOf(r.runId)).toMatchObject({ stepId: CALL, status: 'failed', errorCode: 'OTHER_ERROR' })
  expect(await kidsOf(r.runId)).toHaveLength(1)
})
