// NC25a Task 10: Song song và Gộp. Song song, Gộp, Chờ duyệt, Lặp, Trả kết quả là handler thật; bước việc (logic.switch), bước sau (logic.if), Đọc bảng (nhiễm)
// và Ghi qua kết nối (gọi approvedFor như Task 11) là handler giả. Kiểm khoá: không giao dịch nào giữ khoá ghi cả dòng cha và dòng con.
import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { approvalOfStep, decideApproval, outputsOf, schema } from '@aris/db'
import type { Graph, StepKind } from '@aris/contracts/workflows'
import { testTaint, WorkflowEngine } from '../src/workflows/engine.ts'
import type { StepHandler, StepResult } from '../src/workflows/types.ts'
import { taintRun } from '../src/workflows/vars.ts'
import { approvedFor, resolveCallArgs } from '../src/workflows/approval-binding.ts'
import { edge, entered, env, freshSpace, G, gate, kidsOf, lockViolations, master, probeLocks, runOf, S, settle, setup, stepsOf, svc, teardown } from './workflow-children-helpers.ts'

beforeAll(setup)
afterAll(teardown)

const TRIG = 's_trig0001', P = 's_par00001', J = 's_join0001', AFTER = 's_aftr0001', LOI = 's_loi00001'
const A1 = 's_a1000001', A2 = 's_a2000001', B1 = 's_b1000001', B2 = 's_b2000001', C1 = 's_c1000001'
const RD = 's_rd000001', APR = 's_apr00001', APRA = 's_apra0001', APRB = 's_aprb0001', APR2 = 's_apr20001'
const WA = 's_wa000001', WB = 's_wb000001', W = 's_w0000001', RA = 's_ra000001', X = 's_x0000001', EACH = 's_each0001'
const CT = 's_ctrig001', CRET = 's_cret0001'
const ENDED = ['succeeded', 'failed', 'cancelled']
const CONN = { connectorId: 'c1', via: { kind: 'mine' } as const, op: 'gui' }

// ---------- handler giả ----------
/** Mỗi lần một bước giả chạy: lần chạy, bước, cấu hình đã giải biến. */
const ran: Array<{ run: string; step: string; config: unknown }> = []
const writes: Array<{ run: string; step: string; ok: boolean; why?: string }> = []
const fakes: Partial<Record<StepKind, StepHandler>> = {
  // Bước việc: `value` quyết định cách làm (ok, fail, flaky, gate:<tên>, failgate:<tên>).
  'logic.switch': {
    kind: 'logic.switch',
    async run(ctx): Promise<StepResult> {
      await probeLocks('bước việc')
      ran.push({ run: ctx.run.id, step: ctx.step.id, config: ctx.config })
      const v = (ctx.step.config as { value: string }).value
      const out = { v: `${ctx.step.id}-xong` }
      if (v === 'fail') return { error: { code: 'OTHER_ERROR', message: 'Bước hỏng' } }
      if (v === 'flaky' && ctx.stepRun.attempt === 1) return { error: { code: 'OTHER_ERROR', message: 'Bước hỏng lần đầu' } }
      if (v.startsWith('gate:') || v.startsWith('failgate:')) {
        const g = v.slice(v.indexOf(':') + 1)
        return { call: async () => { entered.add(g); await gate(g).p; return () => (v.startsWith('fail') ? { error: { code: 'OTHER_ERROR', message: 'Bước hỏng' } } : { port: 'a', output: out }) } }
      }
      return { port: 'a', output: out }
    },
  },
  'logic.if': { kind: 'logic.if', async run(ctx) { ran.push({ run: ctx.run.id, step: ctx.step.id, config: ctx.config }); return { port: 'true', output: {} } } },
  'table.read': { kind: 'table.read', async run(ctx) { await taintRun(ctx); return { port: 'found', output: { rows: [], hasMore: false } } } },
  'connector.call': {
    kind: 'connector.call',
    async run(ctx): Promise<StepResult> {
      const c = ctx.step.config as { args: Record<string, unknown> }
      const args = resolveCallArgs(c.args, { outputs: ctx.outputs, runVars: ctx.runVars })
      const res = await approvedFor(ctx, { ...CONN, args })
      writes.push({ run: ctx.run.id, step: ctx.step.id, ok: res.ok, ...(res.ok ? {} : { why: res.why }) })
      await taintRun(ctx)
      if (!res.ok) return { error: { code: 'NEEDS_APPROVAL', message: res.why } }
      const g = typeof args.gate === 'string' ? args.gate : null
      if (g) return { call: async () => { entered.add(g); await gate(g).p; return () => ({ port: 'done', output: { sent: true } }) } }
      return { port: 'done', output: { sent: true } }
    },
  },
}
const engine = () => new WorkflowEngine({ db: env.db, master, svc, now: () => env.clock, handlers: fakes, lockProbe: probeLocks })

// ---------- đồ ----------
const job = (id: string, value = 'ok') => S(id, 'logic.switch', `Việc ${id.slice(2, 4)}`, { value, cases: [{ key: 'a', equals: 'x' }] })
const check = (id: string, left = 'a') => S(id, 'logic.if', `Kiểm ${id.slice(2, 4)}`, { mode: 'all', conditions: [{ left, op: 'eq', right: 'a' }] })
const par = (keys = ['a', 'b']) => S(P, 'flow.parallel', 'Song song', { branches: keys.map((k) => ({ key: k, name: `Nhánh ${k.toUpperCase()}` })) })
const join = () => S(J, 'flow.join', 'Gộp', { parallelId: P })
const read = (id: string) => S(id, 'table.read', `Đọc ${id.slice(2, 4)}`, { tableId: 't', filters: [] })
const card = (id: string) => S(id, 'wait.approval', `Duyệt ${id.slice(2, 6)}`, { approvers: ['u2'], proposal: 'Cho gửi?' })
const write = (id: string, args: Record<string, unknown> = { loai: 'chao' }) => S(id, 'connector.call', `Ghi ${id.slice(2, 4)}`, { ...CONN, opKind: 'write', args })
const trig = () => S(TRIG, 'trigger.manual', 'Bắt đầu', { fields: [] })

let nWf = 0
async function mk(graph: Graph, spaceId: string, children?: Record<string, string>) {
  const id = `wp${++nWf}-${randomUUID().slice(0, 6)}`
  await env.db.insert(schema.workflow).values({ id, orgId: 'o1', spaceId, name: `Quy trình ${nWf}`, draft: graph, createdBy: 'u1', status: 'on', runAs: 'u1' })
  const versionId = `v1-${id}`
  await env.db.insert(schema.workflowVersion).values({ id: versionId, orgId: 'o1', spaceId, workflowId: id, version: 1, graph, publishedBy: 'u1', children: children ?? null })
  await env.db.update(schema.workflow).set({ currentVersionId: versionId }).where(eq(schema.workflow.id, id))
  return { id, versionId }
}
async function publish(id: string, graph: Graph) {
  const [w] = await env.db.select().from(schema.workflow).where(eq(schema.workflow.id, id))
  const [v] = await env.db.select().from(schema.workflowVersion).where(eq(schema.workflowVersion.id, w!.currentVersionId!))
  const versionId = `v2-${id}`
  await env.db.insert(schema.workflowVersion).values({ id: versionId, orgId: 'o1', spaceId: w!.spaceId, workflowId: id, version: 2, graph, publishedBy: 'u1', children: v!.children })
  await env.db.update(schema.workflow).set({ currentVersionId: versionId, draft: graph }).where(eq(schema.workflow.id, id))
}
async function flow(graph: Graph, children?: Record<string, string>, space?: string) {
  const sp = space ?? await freshSpace({ runAs: 'u2' })
  return { space: sp, ...(await mk(graph, sp, children)) }
}
const start = (e: WorkflowEngine, wf: string, o: { background?: boolean } = {}) =>
  e.start({ workflowId: wf, mode: 'real', trigger: 'manual', input: { items: [1, 2, 3] }, tainted: false, runAs: 'u1', ...o })
const ended = (id: string) => async () => ENDED.includes((await runOf(id)).status)
const rowOf = async (runId: string, stepId: string) => (await stepsOf(runId)).filter((s) => s.stepId === stepId).at(-1)
const ranIn = (runId: string, step: string) => ran.filter((r) => r.run === runId && r.step === step).length
const treeRan = async (runId: string, step: string) => { const ids = [runId, ...(await kidsOf(runId)).map((k) => k.id)]; return ran.filter((r) => ids.includes(r.run) && r.step === step).length }
const branch = async (runId: string, index: number) => (await kidsOf(runId)).find((k) => k.childIndex === index)!
async function approve(e: WorkflowEngine, runId: string, stepId: string) {
  const sr = (await rowOf(runId, stepId))!
  const a = (await env.db.transaction((tx) => approvalOfStep(tx as never, master, sr.id)))!
  await env.db.transaction((tx) => decideApproval(tx as never, master, { id: a.id, userId: 'u2', choice: 'approve', proposal: null, now: new Date() }))
  await e.wake(sr.id, { kind: 'approval', choice: 'approve', proposal: '', by: 'u2' })
}
const waitingAt = (runId: string, stepId: string) => async () => (await rowOf(runId, stepId))?.status === 'waiting'
const openGate = (name: string) => gate(name).open()

/** Trước → Song song(a: A1 → A2, b: B1 → B2) → Gộp → Sau (dùng biến của cả hai nhánh). */
const twoBranches = (o: { a1?: string; b1?: string; loi?: boolean; noJoin?: boolean } = {}): Graph => G(
  [trig(), par(), job(A1, o.a1), check(A2), job(B1, o.b1), check(B2), ...(o.noJoin ? [] : [join(), check(AFTER, `{{${A1}.v}}+{{${B1}.v}}`)]), ...(o.loi ? [check(LOI)] : [])],
  [edge(TRIG, 'next', P), edge(P, 'a', A1), edge(A1, 'a', A2), edge(P, 'b', B1), edge(B1, 'a', B2),
    ...(o.noJoin ? [] : [edge(A2, 'true', J), edge(B2, 'true', J), edge(J, 'next', AFTER)]), ...(o.loi ? [edge(P, 'error', LOI)] : [])],
)

beforeEach(() => { ran.length = 0; writes.length = 0; lockViolations.length = 0 })

test('hai nhánh chạy chồng thời gian thật, Gộp đúng một lần, sau Gộp dùng biến của cả hai nhánh', async () => {
  const e = engine()
  const f = await flow(twoBranches({ a1: 'gate:p1-a', b1: 'gate:p1-b' }))
  const r = await start(e, f.id, { background: true })
  // Cả hai nhánh cùng đang ở giữa bước của mình (chưa nhánh nào xong): chạy song song thật.
  await settle(e, async () => entered.has('p1-a') && entered.has('p1-b'), { noIdle: true })
  const kids = await kidsOf(r.runId)
  expect(kids.map((k) => ({ kind: k.childKind, index: k.childIndex, entry: k.entryStepId, stop: k.stopStepId }))).toEqual([
    { kind: 'branch', index: 0, entry: A1, stop: J }, { kind: 'branch', index: 1, entry: B1, stop: J },
  ])
  expect((await rowOf(r.runId, P))).toMatchObject({ status: 'waiting', waitReason: 'children' })
  openGate('p1-b'); openGate('p1-a')
  await settle(e, ended(r.runId))
  expect((await runOf(r.runId)).status).toBe('succeeded')
  expect((await stepsOf(r.runId)).map((s) => `${s.stepId}:${s.status}${s.port ? `:${s.port}` : ''}`)).toEqual([`${TRIG}:succeeded:next`, `${P}:succeeded:__join`, `${J}:succeeded:next`, `${AFTER}:succeeded:true`])
  expect(ranIn(r.runId, AFTER)).toBe(1)
  // Biến của bước trong cả hai nhánh có giá trị sau Gộp.
  expect(ran.find((x) => x.run === r.runId && x.step === AFTER)!.config).toMatchObject({ conditions: [{ left: `${A1}-xong+${B1}-xong` }] })
  // Nhánh không đi qua Gộp, không chạy bước sau Gộp.
  for (const k of await kidsOf(r.runId)) expect((await stepsOf(k.id)).map((s) => s.stepId)).not.toContain(J)
  expect(lockViolations).toEqual([])
})

test('nhánh lỗi: dừng nhánh đang chờ duyệt (thẻ đóng), chờ nhánh đang ghi dở ghi xong rồi mới kết luận BRANCH_FAILED (cổng Lỗi không nối)', async () => {
  const e = engine()
  const g = G(
    [trig(), par(['a', 'b', 'c']), card(APRA), check(A2), write(WB, { loai: 'chao', gate: 'p2-w' }), check(B2), job(C1, 'failgate:p2-c'), join(), check(AFTER)],
    [edge(TRIG, 'next', P), edge(P, 'a', APRA), edge(APRA, 'approve', A2), edge(P, 'b', WB), edge(WB, 'done', B2), edge(P, 'c', C1), edge(J, 'next', AFTER)],
  )
  const f = await flow(g)
  const r = await start(e, f.id, { background: true })
  await settle(e, async () => entered.has('p2-w') && entered.has('p2-c') && (await kidsOf(r.runId)).length === 3 && await waitingAt((await branch(r.runId, 0)).id, APRA)(), { noIdle: true })
  const [ka, kb, kc] = [await branch(r.runId, 0), await branch(r.runId, 1), await branch(r.runId, 2)]
  const cardRow = (await rowOf(ka.id, APRA))!
  openGate('p2-c') // nhánh C lỗi
  await settle(e, async () => (await runOf(ka.id)).status === 'cancelled', { noIdle: true })
  // Thẻ của nhánh A đóng; nhánh B đang ghi dở chưa bị huỷ, cha vẫn chờ.
  expect((await env.db.transaction((tx) => approvalOfStep(tx as never, master, cardRow.id)))!.closedReason).toBe('cancelled')
  expect((await runOf(kc.id)).status).toBe('failed')
  expect((await runOf(kb.id)).status).toBe('running')
  expect((await rowOf(kb.id, WB))!.status).toBe('running')
  expect((await runOf(r.runId)).status).toBe('waiting')
  openGate('p2-w') // ghi xong
  await settle(e, ended(r.runId))
  expect((await rowOf(kb.id, WB))).toMatchObject({ status: 'succeeded', port: 'done' })
  expect((await runOf(kb.id)).status).toBe('cancelled')
  expect(await rowOf(kb.id, B2)).toBeUndefined() // dừng trước bước kế
  const run = await runOf(r.runId)
  expect(run.status).toBe('failed')
  expect(await rowOf(r.runId, P)).toMatchObject({ status: 'failed', errorCode: 'BRANCH_FAILED', error: "Nhánh 'Nhánh C' lỗi ở bước 'Việc c1' (mã OTHER_ERROR)" })
  expect(await rowOf(r.runId, J)).toBeUndefined()
  expect(lockViolations).toEqual([])
})

test('cổng Lỗi nối: nhánh lỗi thì đi cổng Lỗi (đầu ra có mã), không Gộp, không bước sau Gộp', async () => {
  const e = engine()
  const f = await flow(twoBranches({ b1: 'fail', loi: true }))
  const r = await start(e, f.id)
  await settle(e, ended(r.runId))
  expect((await runOf(r.runId)).status).toBe('succeeded')
  expect(await rowOf(r.runId, P)).toMatchObject({ status: 'succeeded', port: 'error' })
  const outs = await env.db.transaction(async (tx) => outputsOf(tx as never, master, await runOf(r.runId)))
  expect(outs.get(P)).toMatchObject({ error_code: 'BRANCH_FAILED' })
  expect(ranIn(r.runId, LOI)).toBe(1)
  expect(await rowOf(r.runId, J)).toBeUndefined()
  expect(ranIn(r.runId, AFTER)).toBe(0)
})

test('không có Gộp: lần chạy xong khi mọi nhánh xong; mỗi nhánh chạy hết đường của nó', async () => {
  const e = engine()
  const f = await flow(twoBranches({ noJoin: true }))
  const r = await start(e, f.id)
  await settle(e, ended(r.runId))
  expect((await runOf(r.runId)).status).toBe('succeeded')
  expect(await rowOf(r.runId, P)).toMatchObject({ status: 'succeeded', port: '__join' })
  expect(await treeRan(r.runId, A2)).toBe(1)
  expect(await treeRan(r.runId, B2)).toBe(1)
  expect((await kidsOf(r.runId)).every((k) => k.stopStepId === null && k.status === 'succeeded')).toBe(true)
})

test('nhánh rỗng (nối thẳng Gộp, hay cổng để hở) không tạo lần chạy con; mọi nhánh rỗng thì đi thẳng Gộp', async () => {
  const e = engine()
  const g = G([trig(), par(['a', 'b', 'c']), job(A1), join(), check(AFTER)], [edge(TRIG, 'next', P), edge(P, 'a', A1), edge(P, 'b', J), edge(J, 'next', AFTER)])
  const f = await flow(g)
  const r = await start(e, f.id)
  await settle(e, ended(r.runId))
  expect((await runOf(r.runId)).status).toBe('succeeded')
  expect((await kidsOf(r.runId)).map((k) => k.childIndex)).toEqual([0])
  expect(ranIn(r.runId, AFTER)).toBe(1)
  const empty = await flow(G([trig(), par(), join(), check(AFTER)], [edge(TRIG, 'next', P), edge(P, 'a', J), edge(J, 'next', AFTER)]))
  const r2 = await start(e, empty.id)
  await settle(e, ended(r2.runId))
  expect((await runOf(r2.runId)).status).toBe('succeeded')
  expect(await kidsOf(r2.runId)).toEqual([])
  expect(ranIn(r2.runId, AFTER)).toBe(1)
})

test('chạy lại: nhánh đã xong giữ nguyên, nhánh lỗi chạy lại từ bước lỗi; Gộp một lần', async () => {
  const e = engine()
  const f = await flow(twoBranches({ b1: 'flaky' }))
  const r = await start(e, f.id)
  await settle(e, ended(r.runId))
  expect((await runOf(r.runId)).status).toBe('failed')
  expect(await rowOf(r.runId, P)).toMatchObject({ errorCode: 'BRANCH_FAILED' })
  await e.retry(r.runId, { useCurrentConfig: false })
  await settle(e, ended(r.runId))
  expect((await runOf(r.runId)).status).toBe('succeeded')
  expect(await kidsOf(r.runId)).toHaveLength(2) // không tạo nhánh mới
  expect(await treeRan(r.runId, A1)).toBe(1)
  expect(await treeRan(r.runId, B1)).toBe(2)
  expect(ranIn(r.runId, AFTER)).toBe(1)
  expect((await stepsOf(r.runId)).filter((s) => s.stepId === J)).toHaveLength(1)
  expect(lockViolations).toEqual([])
})

test('"Dùng cấu hình mới" cho bước lỗi trong nhánh: cha và nhánh chưa xong nhận cấu hình mới, không giao dịch nào khoá cả cha lẫn nhánh', async () => {
  const e = engine()
  const g1 = twoBranches({ b1: 'failgate:p7-b' })
  const f = await flow(g1)
  const r = await start(e, f.id, { background: true })
  // Nhánh A xong hẳn trước khi nhánh B lỗi (nhánh A không bị dừng).
  await settle(e, async () => entered.has('p7-b') && (await kidsOf(r.runId)).length === 2 && (await branch(r.runId, 0)).status === 'succeeded', { noIdle: true })
  openGate('p7-b')
  await settle(e, ended(r.runId))
  expect((await runOf(r.runId)).status).toBe('failed')
  expect(await e.retryNeedsConfig(r.runId)).toBe(false)
  const g2 = twoBranches({ b1: 'ok' })
  await publish(f.id, g2)
  expect(await e.retryNeedsConfig(r.runId)).toBe(true)
  await e.retry(r.runId, { useCurrentConfig: true })
  await settle(e, ended(r.runId))
  expect((await runOf(r.runId)).status).toBe('succeeded')
  const parent = await runOf(r.runId)
  expect(parent.configFromVersion).toBe(2)
  expect(parent.graphSnapshot!.steps.find((s) => s.id === B1)!.config).toMatchObject({ value: 'ok' })
  const kb = await branch(r.runId, 1)
  expect(kb.graphSnapshot!.steps.find((s) => s.id === B1)!.config).toMatchObject({ value: 'ok' })
  expect(kb.configFromVersion).toBe(2)
  // Nhánh đã xong không bị đụng.
  expect((await branch(r.runId, 0)).graphSnapshot).toBeNull()
  expect(await treeRan(r.runId, B1)).toBe(2)
  expect(lockViolations).toEqual([])
})

// ---------- duyệt và nhiễm ----------
const tainted = (inner: { steps: unknown[]; edges: ReturnType<typeof edge>[] }, o: { card?: boolean } = {}): Graph => G(
  [trig(), read(RD), ...(o.card === false ? [] : [card(APR)]), ...inner.steps],
  [edge(TRIG, 'next', RD), ...(o.card === false ? [edge(RD, 'found', P)] : [edge(RD, 'found', APR), edge(APR, 'approve', P)]), ...inner.edges],
)
const writesOf = (runId: string, step: string) => writes.filter((w) => w.run === runId && w.step === step)

test('thẻ trước Song song phủ bước ghi trong mọi nhánh (cùng đồ, tham số người duyệt đã thấy)', async () => {
  const e = engine()
  const f = await flow(tainted({ steps: [par(), write(WA), write(WB, { loai: 'khac' }), join()], edges: [edge(P, 'a', WA), edge(P, 'b', WB)] }))
  const r = await start(e, f.id)
  await settle(e, waitingAt(r.runId, APR))
  await approve(e, r.runId, APR)
  await settle(e, ended(r.runId))
  expect((await runOf(r.runId)).status).toBe('succeeded')
  const [ka, kb] = [await branch(r.runId, 0), await branch(r.runId, 1)]
  expect(writesOf(ka.id, WA)).toMatchObject([{ ok: true }])
  expect(writesOf(kb.id, WB)).toMatchObject([{ ok: true }])
})

test('thẻ trong nhánh A không phủ bước ghi của nhánh B', async () => {
  const e = engine()
  const f = await flow(tainted({ steps: [par(), card(APRA), write(WA), write(WB), join()], edges: [edge(P, 'a', APRA), edge(APRA, 'approve', WA), edge(P, 'b', WB)] }, { card: false }))
  const r = await start(e, f.id)
  // Nhánh B lỗi nên nhánh A (chưa ai duyệt) bị dừng; thẻ của A không bao giờ phủ được B.
  await settle(e, ended(r.runId))
  const [ka, kb] = [await branch(r.runId, 0), await branch(r.runId, 1)]
  expect(writesOf(kb.id, WB)).toMatchObject([{ ok: false, why: expect.stringContaining('cần một bước Chờ duyệt') }])
  expect((await runOf(ka.id)).status).toBe('cancelled')
  expect(await rowOf(r.runId, P)).toMatchObject({ errorCode: 'BRANCH_FAILED', error: expect.stringContaining('NEEDS_APPROVAL') })
})

test('nhánh tự nhận dữ liệu ngoài: thẻ của cha không phủ nữa, cần thẻ trong nhánh sau lần nhiễm', async () => {
  const e = engine()
  // Nhánh A: Đọc → Ghi, không thẻ trong nhánh: thẻ của cha (đã duyệt) không phủ nữa, bị chặn.
  const f = await flow(tainted({ steps: [par(), read(RA), write(WA), check(B1), join()], edges: [edge(P, 'a', RA), edge(RA, 'found', WA), edge(P, 'b', B1)] }))
  const r = await start(e, f.id)
  await settle(e, waitingAt(r.runId, APR))
  await approve(e, r.runId, APR)
  await settle(e, ended(r.runId))
  const ka = await branch(r.runId, 0)
  expect(ka.taintSeq).toBeGreaterThan(0)
  expect(writesOf(ka.id, WA)).toMatchObject([{ ok: false, why: expect.stringContaining('cần một bước Chờ duyệt') }])
  expect(await rowOf(r.runId, P)).toMatchObject({ errorCode: 'BRANCH_FAILED' })
  // Nhánh B: Đọc → Thẻ trong nhánh → Ghi: duyệt thẻ trong nhánh rồi ghi được.
  const okB = await flow(tainted({ steps: [par(), read(X), card(APRB), write(WB), check(A1), join()],
    edges: [edge(P, 'b', X), edge(X, 'found', APRB), edge(APRB, 'approve', WB), edge(P, 'a', A1)] }))
  const r2 = await start(e, okB.id)
  await settle(e, waitingAt(r2.runId, APR))
  await approve(e, r2.runId, APR)
  await settle(e, async () => (await kidsOf(r2.runId)).length === 2 && await waitingAt((await branch(r2.runId, 1)).id, APRB)())
  await approve(e, (await branch(r2.runId, 1)).id, APRB)
  await settle(e, ended(r2.runId))
  expect((await runOf(r2.runId)).status).toBe('succeeded')
  expect(writesOf((await branch(r2.runId, 1)).id, WB)).toMatchObject([{ ok: true }])
})

test('thẻ trong nhánh B dùng được khi thẻ của cha còn hiệu lực nhưng không khoá lời gọi (tham số chỉ có sau thẻ cha)', async () => {
  const e = engine()
  const f = await flow(tainted({ steps: [par(), job(X), card(APRB), write(WB, { v: `{{${X}.v}}` }), check(A1), join()],
    edges: [edge(P, 'b', X), edge(X, 'a', APRB), edge(APRB, 'approve', WB), edge(P, 'a', A1)] }))
  const r = await start(e, f.id)
  await settle(e, waitingAt(r.runId, APR))
  await approve(e, r.runId, APR)
  await settle(e, async () => (await kidsOf(r.runId)).length === 2 && await waitingAt((await branch(r.runId, 1)).id, APRB)())
  const kb = await branch(r.runId, 1)
  await approve(e, kb.id, APRB)
  await settle(e, ended(r.runId))
  expect((await runOf(r.runId)).status).toBe('succeeded')
  expect(writesOf(kb.id, WB)).toMatchObject([{ ok: true }])
  // Cửa đã qua là thẻ trong nhánh, không phải thẻ của cha.
  const gateOf = (await env.db.transaction(async (tx) => (await import('@aris/db')).readStepState<{ gate?: string }>(tx as never, master, (await rowOf(kb.id, WB))!)))?.gate
  expect(gateOf).toBe((await rowOf(kb.id, APRB))!.id)
})

test('nhánh sạch: thẻ trước Song song vẫn phủ bước ghi sau Gộp (cổng hở trong nhánh đi thẳng Gộp)', async () => {
  const e = engine()
  const f = await flow(tainted({ steps: [par(), job(A1), job(B1), join(), write(W)], edges: [edge(P, 'a', A1), edge(P, 'b', B1), edge(J, 'next', W)] }))
  const r = await start(e, f.id)
  await settle(e, waitingAt(r.runId, APR))
  await approve(e, r.runId, APR)
  await settle(e, ended(r.runId))
  expect((await runOf(r.runId)).status).toBe('succeeded')
  expect(writesOf(r.runId, W)).toMatchObject([{ ok: true }])
})

test('nhánh nhiễm: sau Gộp (và sau cổng Lỗi) cần thẻ mới; cha nhiễm từ bước Song song', async () => {
  const e = engine()
  // Sau Gộp: thẻ trước Song song không còn hiệu lực.
  const f = await flow(tainted({ steps: [par(), read(RA), job(B1), join(), write(W)], edges: [edge(P, 'a', RA), edge(P, 'b', B1), edge(J, 'next', W)] }))
  const r = await start(e, f.id)
  await settle(e, waitingAt(r.runId, APR))
  await approve(e, r.runId, APR)
  await settle(e, ended(r.runId))
  expect(writesOf(r.runId, W)).toMatchObject([{ ok: false, why: expect.stringContaining('cần duyệt lại') }])
  expect((await runOf(r.runId)).status).toBe('failed')
  // Thẻ mới sau Gộp thì ghi được.
  const f2 = await flow(tainted({ steps: [par(), read(RA), job(B1), join(), card(APR2), write(W)], edges: [edge(P, 'a', RA), edge(P, 'b', B1), edge(J, 'next', APR2), edge(APR2, 'approve', W)] }))
  const r2 = await start(e, f2.id)
  await settle(e, waitingAt(r2.runId, APR))
  await approve(e, r2.runId, APR)
  await settle(e, waitingAt(r2.runId, APR2))
  expect((await runOf(r2.runId)).taintSeq).toBe((await rowOf(r2.runId, P))!.seq)
  await approve(e, r2.runId, APR2)
  await settle(e, ended(r2.runId))
  expect((await runOf(r2.runId)).status).toBe('succeeded')
  expect(writesOf(r2.runId, W)).toMatchObject([{ ok: true }])
  // Cổng Lỗi cũng mang nhiễm của nhánh: nhánh đọc dữ liệu ngoài rồi lỗi, bước ghi sau cổng Lỗi cần thẻ mới.
  const f3 = await flow(tainted({ steps: [par(), read(RA), job(A2, 'fail'), job(B1), join(), write(W)], edges: [edge(P, 'a', RA), edge(RA, 'found', A2), edge(P, 'b', B1), edge(P, 'error', W)] }))
  const r3 = await start(e, f3.id)
  await settle(e, waitingAt(r3.runId, APR))
  await approve(e, r3.runId, APR)
  await settle(e, ended(r3.runId))
  expect(await rowOf(r3.runId, P)).toMatchObject({ port: 'error' })
  expect(writesOf(r3.runId, W)).toMatchObject([{ ok: false, why: expect.stringContaining('cần duyệt lại') }])
})

test('Lặp trong nhánh: chạy con theo bản ghim của cha, sau Gộp đọc được kết quả Lặp', async () => {
  const e = engine()
  const space = await freshSpace({ runAs: 'u2' })
  const child = await mk(G([S(CT, 'trigger.call', 'Được gọi', { fields: [] }), S(CRET, 'flow.return', 'Trả', { fields: [] })], [edge(CT, 'next', CRET)]), space)
  const g = G([trig(), par(), S(EACH, 'flow.each', 'Lặp', { list: `{{${TRIG}.items}}`, workflowId: child.id, inputs: {}, parallel: 2, onError: 'continue', maxItems: 100 }), job(B1), join(), check(AFTER, `{{${EACH}.count}}`)],
    [edge(TRIG, 'next', P), edge(P, 'a', EACH), edge(P, 'b', B1), edge(J, 'next', AFTER)])
  const f = await flow(g, { [EACH]: child.versionId }, space)
  const r = await start(e, f.id)
  await settle(e, ended(r.runId))
  expect((await runOf(r.runId)).status).toBe('succeeded')
  const ka = await branch(r.runId, 0)
  expect((await kidsOf(ka.id)).map((k) => [k.childKind, k.status])).toEqual([['item', 'succeeded'], ['item', 'succeeded'], ['item', 'succeeded']])
  expect(ran.find((x) => x.run === r.runId && x.step === AFTER)!.config).toMatchObject({ conditions: [{ left: '3' }] })
})

// ---------- sập từng mốc ----------
test('sập sau khi tạo nhánh (chưa xếp hàng): hàng đợi đưa nhánh lên và lần chạy xong', async () => {
  const e = engine()
  ;(e as unknown as { promoteSpace: () => Promise<void> }).promoteSpace = async () => {}
  const f = await flow(twoBranches())
  const r = await start(e, f.id)
  expect((await kidsOf(r.runId)).map((k) => k.status)).toEqual(['queued', 'queued'])
  const e2 = engine()
  await e2.promoteQueued()
  await settle(e2, ended(r.runId))
  expect((await runOf(r.runId)).status).toBe('succeeded')
  expect(ranIn(r.runId, AFTER)).toBe(1)
})

test('sập sau khi nhánh xong (chưa báo cha): bộ quét đánh thức bước Song song, Gộp một lần', async () => {
  const e = engine()
  ;(e as unknown as { notifyParent: () => void }).notifyParent = () => {}
  const f = await flow(twoBranches())
  const r = await start(e, f.id)
  await settle(e, async () => (await kidsOf(r.runId)).every((k) => k.status === 'succeeded'))
  expect((await runOf(r.runId)).status).toBe('waiting')
  const e2 = engine()
  const sr = (await rowOf(r.runId, P))!
  await e2.wakeParent(sr.id)
  await e2.wakeParent(sr.id) // gọi lặp vô hại
  await settle(e2, ended(r.runId))
  expect((await runOf(r.runId)).status).toBe('succeeded')
  expect(ranIn(r.runId, AFTER)).toBe(1)
})

test('sập sau khi cha quyết dừng (lệnh dừng mất): hết hạn hỏi lại thì dừng nốt và kết luận', async () => {
  const e = engine()
  const realCancel = e.cancel.bind(e)
  let lose = true
  ;(e as unknown as { cancel: typeof e.cancel }).cancel = async (id, by, o) => { if (lose && o?.internal) return; return realCancel(id, by, o) }
  const g = G([trig(), par(), card(APRA), job(B1, 'fail'), join()], [edge(TRIG, 'next', P), edge(P, 'a', APRA), edge(P, 'b', B1)])
  const f = await flow(g)
  const r = await start(e, f.id)
  await settle(e, async () => ENDED.includes((await branch(r.runId, 1)).status) && await waitingAt((await branch(r.runId, 0)).id, APRA)())
  await settle(e)
  const sr = (await rowOf(r.runId, P))!
  expect(sr.status).toBe('waiting')
  expect(sr.dueAt).not.toBeNull() // hẹn hỏi lại việc dừng
  expect((await branch(r.runId, 0)).status).toBe('waiting')
  lose = false
  env.clock = new Date(sr.dueAt!.getTime() + 1000)
  try {
    await e.wake(sr.id, { kind: 'due' })
    await settle(e, ended(r.runId))
  } finally { env.clock = new Date() }
  expect((await branch(r.runId, 0)).status).toBe('cancelled')
  expect((await runOf(r.runId)).status).toBe('failed')
  expect(await rowOf(r.runId, P)).toMatchObject({ errorCode: 'BRANCH_FAILED' })
})

test('đang dừng các nhánh mà nhận sự kiện lạ (hết người duyệt): vẫn giữ hẹn hỏi lại, không chờ vô hạn', async () => {
  const e = engine()
  const realCancel = e.cancel.bind(e)
  let lose = true
  ;(e as unknown as { cancel: typeof e.cancel }).cancel = async (id, by, o) => { if (lose && o?.internal) return; return realCancel(id, by, o) }
  const g = G([trig(), par(), card(APRA), job(B1, 'fail'), join()], [edge(TRIG, 'next', P), edge(P, 'a', APRA), edge(P, 'b', B1)])
  const f = await flow(g)
  const r = await start(e, f.id)
  await settle(e, async () => ENDED.includes((await branch(r.runId, 1)).status) && await waitingAt((await branch(r.runId, 0)).id, APRA)())
  await settle(e)
  const sr = (await rowOf(r.runId, P))!
  expect(sr.dueAt).not.toBeNull()
  // Sự kiện lạ tới khi hạn cũ còn ở tương lai: giữ đúng hạn cũ (không lùi mãi).
  env.clock = new Date(sr.dueAt!.getTime() - 30_000)
  try {
    await e.wake(sr.id, { kind: 'approvers_gone' })
    await settle(e)
  } finally { env.clock = new Date() }
  const after = (await rowOf(r.runId, P))!
  expect(after.status).toBe('waiting')
  expect(after.dueAt?.getTime()).toBe(sr.dueAt!.getTime())
  lose = false
  env.clock = new Date(after.dueAt!.getTime() + 1000)
  try {
    await e.wake(after.id, { kind: 'due' })
    await settle(e, ended(r.runId))
  } finally { env.clock = new Date() }
  expect((await runOf(r.runId)).status).toBe('failed')
})

test('sập giữa lúc hồi sinh nhánh khi chạy lại: bộ quét hồi sinh nốt rồi Gộp', async () => {
  const e = engine()
  const f = await flow(twoBranches({ b1: 'flaky' }))
  const r = await start(e, f.id)
  await settle(e, ended(r.runId))
  ;(e as unknown as { reviveAll: () => Promise<void> }).reviveAll = async () => {}
  await e.retry(r.runId, { useCurrentConfig: false })
  await settle(e)
  expect((await runOf(r.runId)).status).toBe('waiting')
  expect((await branch(r.runId, 1)).status).toBe('failed')
  const e2 = engine()
  await e2.wakeParent((await rowOf(r.runId, P))!.id)
  await settle(e2, ended(r.runId))
  expect((await runOf(r.runId)).status).toBe('succeeded')
  expect(await treeRan(r.runId, A1)).toBe(1)
})

// ---------- chạy thử ----------
test('thử bước sau Gộp cần dữ liệu của bước luôn chạy ở mọi nhánh; nhiễm tính cả bước trong nhánh', async () => {
  const e = engine()
  const g = twoBranches()
  const f = await flow(g)
  const base = { workflowId: f.id, stepId: AFTER, runAs: 'u1', graph: g, lastOutputs: new Map<string, unknown>() }
  await expect(e.testStep({ ...base, pins: { [A1]: { v: 'x' } } })).rejects.toThrow(/Thiếu dữ liệu thử cho bước "Việc b1"/)
  const t = await e.testStep({ ...base, pins: { [A1]: { v: 'x' }, [B1]: { v: 'y' } } })
  await settle(e, ended(t.runId))
  expect((await runOf(t.runId)).status).toBe('succeeded')
  expect(ran.find((x) => x.run === t.runId && x.step === AFTER)!.config).toMatchObject({ conditions: [{ left: 'x+y' }] })
  const mail = G([trig(), par(), S(A1, 'wait.email', 'Hỏi', { to: 'a@b.vn', subject: 's', body: 'b' }), job(B1), join(), check(AFTER)], [edge(TRIG, 'next', P), edge(P, 'a', A1), edge(P, 'b', B1), edge(J, 'next', AFTER)])
  expect(testTaint(mail, AFTER)).toBe(true)
  expect(testTaint(mail, B1)).toBe(false)
})

