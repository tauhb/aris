// NC25a Task 9: duyệt cả lô và giấy phép. Chờ duyệt, Lặp, Gọi, Trả kết quả là handler thật; bước ghi qua kết nối là handler giả gọi approvedFor (như Task 11),
// Đọc bảng giả làm lần chạy nhiễm. Không đường nào ghi qua kết nối mà người duyệt chưa thấy đúng tham số.
import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { approvalBindings, approvalOfStep, decideApproval, schema } from '@aris/db'
import type { Graph, StepKind } from '@aris/contracts/workflows'
import { WorkflowEngine } from '../src/workflows/engine.ts'
import type { StepCtx, StepHandler, StepResult } from '../src/workflows/types.ts'
import { taintRun } from '../src/workflows/vars.ts'
import { approvedFor, argsHash, resolveCallArgs } from '../src/workflows/approval-binding.ts'
import { grantsForChild, readGrants, type Grants } from '../src/workflows/grants.ts'
import { edge, env, freshSpace, G, kidsOf, master, runOf, S, settle, setup, stepsOf, svc, teardown } from './workflow-children-helpers.ts'

beforeAll(setup)
afterAll(teardown)

const TRIG = 's_trig0001', RD = 's_read0001', APR = 's_apr00001', HOLD = 's_hold0001', EACH = 's_each0001', CALL = 's_call0001', AFTER = 's_after001', PROBE = 's_probe001'
const CT = 's_ctrig001', CRD = 's_cread001', CHOLD = 's_chold001', WR = 's_write001', KCALL = 's_kcall001'
const ENDED = ['succeeded', 'failed', 'cancelled']
const CONN = { connectorId: 'c1', via: { kind: 'mine' } as const, op: 'gui' }

// ---------- handler giả ----------
const attempts: Array<{ run: string; parent: string | null; ok: boolean; why?: string; args: Record<string, unknown> }> = []
/** Đổi tham số gửi đi của một con (theo index của phần tử): giả kẻ sửa giá trị sau lúc duyệt. */
let tamper: ((ctx: StepCtx, args: Record<string, unknown>) => Record<string, unknown>) | null = null
/** Số lần bước ghi hỏng (retryable) sau khi đã qua cửa. */
let failAfterGate = 0
/** Phần tử (index) mà bước ghi hỏng hẳn sau khi đã qua cửa. */
const failHard = new Set<number>()
const probes: Grants[] = []
const fakes: Partial<Record<StepKind, StepHandler>> = {
  // Ở cha: Đọc bảng (nhiễm), trả danh sách từ đầu vào. Ở con: đọc thêm dữ liệu ngoài (nhiễm).
  'table.read': {
    kind: 'table.read',
    async run(ctx) {
      await taintRun(ctx)
      return { port: 'found', output: { rows: ctx.run.parentRunId ? [] : (ctx.input as { rows: unknown[] }).rows, hasMore: false } }
    },
  },
  'connector.call': {
    kind: 'connector.call',
    async run(ctx): Promise<StepResult> {
      const c = ctx.step.config as { connectorId: string; via: { kind: 'mine' }; op: string; args: Record<string, unknown> }
      let args = resolveCallArgs(c.args, { outputs: ctx.outputs, runVars: ctx.runVars })
      if (tamper) args = tamper(ctx, args)
      const res = await approvedFor(ctx, { connectorId: c.connectorId, via: c.via, op: c.op, args })
      attempts.push({ run: ctx.run.id, parent: ctx.run.parentRunId, ok: res.ok, ...(res.ok ? {} : { why: res.why }), args })
      await taintRun(ctx) // lời gọi nào cũng làm lần chạy nhiễm (Task 11)
      if (!res.ok) return { error: { code: 'NEEDS_APPROVAL', message: res.why } }
      if (failAfterGate > 0) { failAfterGate--; return { error: { code: 'CONNECTOR_ERROR', message: 'hỏng tạm', retryable: true } } }
      if (failHard.has((ctx.input as { index?: number }).index ?? 0)) return { error: { code: 'CONNECTOR_ERROR', message: 'hỏng sau khi qua cửa' } }
      return { port: 'done', output: { sent: true } }
    },
  },
  // Bước giữ (chờ tới khi test đánh thức 'due').
  'logic.switch': {
    kind: 'logic.switch',
    async run() { return { wait: { reason: 'timer', dueAt: null } } },
    async resume(_ctx, ev) { return ev.kind === 'due' ? { port: 'a', output: {} } : { wait: { reason: 'timer', dueAt: null } } },
  },
  // Dò giấy phép của nhánh (Task 10 dùng): gọi grantsForChild kind 'branch' ngay tại bước.
  'logic.if': {
    kind: 'logic.if',
    async run(ctx) {
      if (ctx.step.id === PROBE) probes.push(await grantsForChild(ctx, { kind: 'branch', index: 0 }))
      return { port: 'true', output: {} }
    },
  },
}
const engine = () => new WorkflowEngine({ db: env.db, master, svc, now: () => env.clock, handlers: fakes })

// ---------- đồ ----------
const field = (key: string) => ({ key, name: key, type: 'text', required: false })
const write = (args: Record<string, unknown> = { to: `{{${CT}.email}}`, loai: 'chao' }, o: { retry?: boolean } = {}) =>
  ({ ...S(WR, 'connector.call', 'Gửi thư', { ...CONN, opKind: 'write', args }), ...(o.retry ? { retry: true } : {}) })
/** Con: Được gọi → [Đọc bảng] → [Giữ] → Gửi thư. */
const childG = (o: { read?: boolean; hold?: boolean; args?: Record<string, unknown>; retry?: boolean } = {}): Graph => {
  const steps: unknown[] = [S(CT, 'trigger.call', 'Được gọi', { fields: [field('email')] })]
  const edges = []
  let prev = CT, port = 'next'
  if (o.read) { steps.push(S(CRD, 'table.read', 'Đọc thêm', { tableId: 't', filters: [] })); edges.push(edge(prev, port, CRD)); prev = CRD; port = 'found' }
  if (o.hold) { steps.push(S(CHOLD, 'logic.switch', 'Giữ', { value: 'x', cases: [{ key: 'a', equals: 'x' }] })); edges.push(edge(prev, port, CHOLD)); prev = CHOLD; port = 'a' }
  steps.push(write(o.args, { retry: o.retry })); edges.push(edge(prev, port, WR))
  return G(steps, edges)
}
/** Con gọi cháu: Được gọi → Gọi cháu (email chuyển thẳng). */
const midG = (grand: string): Graph => G([S(CT, 'trigger.call', 'Được gọi', { fields: [field('email')] }), S(KCALL, 'flow.call', 'Gọi cháu', { workflowId: grand, inputs: { email: `{{${CT}.email}}` } })], [edge(CT, 'next', KCALL)])

const card = (o: { list?: string } = {}) => S(APR, 'wait.approval', 'Duyệt danh sách', {
  approvers: ['u2'], proposal: 'Gửi thư chào cho các khách này?', list: o.list ?? `{{${RD}.rows}}`, columns: [{ label: 'Email', path: 'values.email' }],
  choices: [{ key: 'approve', name: 'Duyệt' }, { key: 'reject', name: 'Từ chối' }],
})
type ParentOpts = { hold?: boolean; rejectToEach?: boolean; clean?: boolean }
/** Cha: Bắt đầu → Đọc bảng (nhiễm) → Duyệt lô → [Giữ] → Lặp {{Duyệt.items}} → Sau. `clean`: danh sách lấy thẳng từ đầu vào, không Đọc bảng. */
const parentG = (child: string, o: ParentOpts = {}): Graph => {
  const steps: unknown[] = [S(TRIG, 'trigger.manual', 'Bắt đầu', { fields: [] })]
  const edges = []
  if (o.clean) { steps.push(card({ list: `{{${TRIG}.rows}}` })); edges.push(edge(TRIG, 'next', APR)) }
  else { steps.push(S(RD, 'table.read', 'Tìm khách', { tableId: 't', filters: [] }), card()); edges.push(edge(TRIG, 'next', RD), edge(RD, 'found', APR)) }
  let prev = APR, port = 'approve'
  if (o.hold) { steps.push(S(HOLD, 'logic.switch', 'Giữ', { value: 'x', cases: [{ key: 'a', equals: 'x' }] })); edges.push(edge(APR, 'approve', HOLD)); prev = HOLD; port = 'a' }
  steps.push(S(EACH, 'flow.each', 'Lặp khách', { list: `{{${APR}.items}}`, workflowId: child, inputs: { email: '{{item.values.email}}' }, parallel: 5, onError: 'continue', maxItems: 100 }))
  edges.push(edge(prev, port, EACH))
  if (o.rejectToEach) edges.push(edge(APR, 'reject', EACH))
  steps.push(S(AFTER, 'logic.if', 'Sau', { mode: 'all', conditions: [{ left: 'a', op: 'eq', right: 'a' }] })); edges.push(edge(EACH, 'done', AFTER))
  return G(steps, edges)
}

let nWf = 0
async function mk(graph: Graph, spaceId: string, children?: Record<string, string>) {
  const id = `wb${++nWf}-${randomUUID().slice(0, 6)}`
  await env.db.insert(schema.workflow).values({ id, orgId: 'o1', spaceId, name: `Quy trình ${nWf}`, draft: graph, createdBy: 'u1', status: 'on', runAs: 'u1' })
  const versionId = `v1-${id}`
  await env.db.insert(schema.workflowVersion).values({ id: versionId, orgId: 'o1', spaceId, workflowId: id, version: 1, graph, publishedBy: 'u1', children: children ?? null })
  await env.db.update(schema.workflow).set({ currentVersionId: versionId }).where(eq(schema.workflow.id, id))
  return { id, versionId }
}
async function batch(o: ParentOpts & { child?: Graph } = {}) {
  const space = await freshSpace({ runAs: 'u2' })
  const child = await mk(o.child ?? childG(), space)
  const parent = await mk(parentG(child.id, o), space, { [EACH]: child.versionId })
  return { space, child, parent }
}
const rowsOf = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `r${i + 1}`, values: { email: `khach${i + 1}@vd.vn`, ten: `Khách ${i + 1}` } }))
const start = (e: WorkflowEngine, wf: string, rows: unknown[], o: { tainted?: boolean } = {}) =>
  e.start({ workflowId: wf, mode: 'real', trigger: 'manual', input: { rows }, tainted: o.tainted ?? false, runAs: 'u1' })
const ended = (id: string) => async () => ENDED.includes((await runOf(id)).status)
const rowOf = async (runId: string, stepId: string) => (await stepsOf(runId)).filter((s) => s.stepId === stepId).at(-1)!
const cardOf = async (runId: string) => {
  const sr = await rowOf(runId, APR)
  return { sr, a: (await env.db.transaction((tx) => approvalOfStep(tx as never, master, sr.id)))! }
}
const decide = (id: string, o: { choice?: string; picked?: number[]; proposal?: string | null; userId?: string } = {}) =>
  env.db.transaction((tx) => decideApproval(tx as never, master, { id, userId: o.userId ?? 'u2', choice: o.choice ?? 'approve', proposal: o.proposal ?? null, now: new Date(), ...(o.picked ? { picked: o.picked } : {}) }))
/** Quyết rồi đánh thức bước chờ duyệt. */
async function approve(e: WorkflowEngine, runId: string, o: { choice?: string; picked?: number[] } = {}) {
  const { sr, a } = await cardOf(runId)
  expect(await decide(a.id, o)).toEqual({ stepRunId: sr.id })
  await e.wake(sr.id, { kind: 'approval', choice: o.choice ?? 'approve', proposal: '', by: 'u2' })
}
const kidAttempts = (runId: string) => attempts.filter((x) => x.parent === runId)

beforeEach(async () => { attempts.length = 0; tamper = null; failAfterGate = 0; probes.length = 0; failHard.clear() })

test('duyệt 12/14: đúng 12 con, mỗi con gửi đúng tham số của dòng mình và qua cửa nhờ giấy phép; đầu ra thẻ có items/skipped; thẻ hiện tham số từng dòng', async () => {
  const e = engine()
  const f = await batch()
  const rows = rowsOf(14)
  const r = await start(e, f.parent.id, rows)
  await settle(e, async () => (await rowOf(r.runId, APR))?.status === 'waiting')
  const { a } = await cardOf(r.runId)
  expect(a.columns).toEqual([{ key: 'values.email', name: 'Email' }])
  expect(a.items).not.toContain('khach1@vd.vn') // niêm phong
  const picked = [0, 1, 2, 4, 5, 6, 8, 9, 10, 11, 12, 13] // bỏ dòng 4 và 8
  await approve(e, r.runId, { picked })
  await settle(e, ended(r.runId))
  expect((await runOf(r.runId)).status).toBe('succeeded')
  const kids = await kidsOf(r.runId)
  expect(kids).toHaveLength(12)
  const sent = kidAttempts(r.runId)
  expect(sent).toHaveLength(12)
  expect(sent.every((x) => x.ok)).toBe(true)
  expect(sent.map((x) => x.args.to).sort()).toEqual(picked.map((i) => rows[i]!.values.email).sort())
  // Giấy phép đúng con, đúng bước, đúng băm.
  const g0 = await env.db.transaction((tx) => readGrants(tx as never, master, kids[0]!))
  expect(g0).toMatchObject({ clean: false, items: [{ stepPath: WR, hash: argsHash({ ...CONN, args: { to: 'khach1@vd.vn', loai: 'chao' } }) }] })
  const g2 = await env.db.transaction((tx) => readGrants(tx as never, master, kids[3]!)) // phần tử thứ 4 là dòng 5 (dòng 4 bị bỏ)
  expect(g2!.items[0]!.hash).toBe(argsHash({ ...CONN, args: { to: 'khach5@vd.vn', loai: 'chao' } }))
})

test('đầu ra thẻ: items là dòng được chọn (máy chủ lọc), skipped là số dòng bỏ; thẻ lưu tham số từng dòng cho người duyệt xem', async () => {
  const e = engine()
  const f = await batch({ hold: true })
  const rows = rowsOf(3)
  const r = await start(e, f.parent.id, rows)
  await settle(e, async () => (await rowOf(r.runId, APR))?.status === 'waiting')
  const { a } = await cardOf(r.runId)
  const view = await env.db.transaction(async (tx) => (await import('@aris/db')).openApprovalsFor(tx as never, master, { orgId: 'o1', userId: 'u2' }))
  const mine = view.find((x) => x.id === a.id)!
  expect(mine.batch).toMatchObject({ columns: ['Email'], rows: [{ cells: ['khach1@vd.vn'] }, { cells: ['khach2@vd.vn'] }, { cells: ['khach3@vd.vn'] }] })
  expect(mine.batch!.rows[1]!.writes).toEqual([expect.objectContaining({ step: expect.stringContaining('Gửi thư'), args: [{ name: 'to', value: 'khach2@vd.vn', type: 'string' }, { name: 'loai', value: 'chao', type: 'string' }] })])
  await approve(e, r.runId, { picked: [0, 2] })
  await settle(e, async () => (await rowOf(r.runId, HOLD))?.status === 'waiting')
  const outs = await env.db.transaction(async (tx) => (await import('@aris/db')).outputsOf(tx as never, master, await runOf(r.runId)))
  expect(outs.get(APR)).toMatchObject({ choice: 'approve', items: [rows[0], rows[2]], skipped: 1 })
})

test('chọn dòng: ngoài khoảng, trùng, âm, không nguyên, dòng của thẻ khác → INVALID; rỗng chỉ từ chối được; thẻ lô không sửa nội dung', async () => {
  const e = engine()
  const f = await batch()
  const r1 = await start(e, f.parent.id, rowsOf(3))
  const r2 = await start(e, f.parent.id, rowsOf(9))
  await settle(e, async () => (await rowOf(r1.runId, APR))?.status === 'waiting' && (await rowOf(r2.runId, APR))?.status === 'waiting')
  const { a } = await cardOf(r1.runId)
  for (const picked of [[3], [0, 0], [-1], [1.5], [7] /* dòng 8 có ở thẻ kia, không ở thẻ này */]) {
    await expect(decide(a.id, { picked })).rejects.toMatchObject({ code: 'INVALID' })
  }
  await expect(decide(a.id, { picked: [] })).rejects.toMatchObject({ code: 'INVALID' })
  await expect(decide(a.id)).rejects.toMatchObject({ code: 'INVALID' }) // cổng cho phép mà không chọn dòng
  await expect(decide(a.id, { picked: [0], proposal: 'Sửa nội dung' })).rejects.toMatchObject({ code: 'INVALID' })
  expect(await decide(a.id, { choice: 'reject', picked: [] })).not.toBeNull()
})

test('N1: cổng cho phép theo allowPorts: lựa chọn đánh dấu allow cần chọn dòng, lựa chọn không cho phép thì không', async () => {
  const e = engine()
  const space = await freshSpace({ runAs: 'u2' })
  const child = await mk(childG(), space)
  const g = parentG(child.id)
  const apr = g.steps.find((s) => s.id === APR)!
  ;(apr.config as { choices: unknown }).choices = [{ key: 'gui', name: 'Gửi', allow: true }, { key: 'approve', name: 'Duyệt', allow: false }, { key: 'reject', name: 'Từ chối' }]
  g.edges = g.edges.map((x) => (x.from === APR ? { ...x, port: 'gui' } : x))
  const parent = await mk(g, space, { [EACH]: child.versionId })
  const r = await start(e, parent.id, rowsOf(2))
  await settle(e, async () => (await rowOf(r.runId, APR))?.status === 'waiting')
  const { a } = await cardOf(r.runId)
  await expect(decide(a.id, { choice: 'gui' })).rejects.toMatchObject({ code: 'INVALID' })
  expect(await decide(a.id, { choice: 'approve' })).not.toBeNull() // duyet không cho phép (allow: false): không cần chọn dòng
})

test('đổi một ký tự tham số → NEEDS_APPROVAL; giấy phép dòng 1 không dùng được cho dòng 2', async () => {
  const e = engine()
  const f = await batch()
  const rows = rowsOf(3)
  tamper = (ctx, args) => {
    const thu = (ctx.input as { index?: number }).index
    if (thu === 1) return { ...args, to: `${String(args.to)}x` }
    if (thu === 2) return { ...args, to: rows[0]!.values.email } // tham số của dòng 1 (có giấy phép ở con khác)
    return args
  }
  const r = await start(e, f.parent.id, rows)
  await settle(e, async () => (await rowOf(r.runId, APR))?.status === 'waiting')
  await approve(e, r.runId, { picked: [0, 1, 2] })
  await settle(e, ended(r.runId))
  const kids = await kidsOf(r.runId)
  const byKid = new Map(kidAttempts(r.runId).map((x) => [x.run, x]))
  expect(byKid.get(kids[0]!.id)).toMatchObject({ ok: false })
  expect(byKid.get(kids[1]!.id)).toMatchObject({ ok: false })
  expect(byKid.get(kids[2]!.id)).toMatchObject({ ok: true })
  expect((await rowOf(kids[0]!.id, WR)).errorCode).toBe('NEEDS_APPROVAL')
  expect(byKid.get(kids[0]!.id)!.why).not.toContain('khach')
})

test('con đọc bảng rồi ghi → NEEDS_APPROVAL; thẻ ghi rõ bước đó bị chặn', async () => {
  const e = engine()
  const f = await batch({ child: childG({ read: true }) })
  const r = await start(e, f.parent.id, rowsOf(2))
  await settle(e, async () => (await rowOf(r.runId, APR))?.status === 'waiting')
  const view = await env.db.transaction(async (tx) => (await import('@aris/db')).openApprovalsFor(tx as never, master, { orgId: 'o1', userId: 'u2' }))
  const mine = view.find((x) => x.stepName === 'Duyệt danh sách' && x.runId === r.runId)!
  expect(mine.batch!.rows[0]!.writes[0]!.blocked).toBeTruthy()
  await approve(e, r.runId, { picked: [0, 1] })
  await settle(e, ended(r.runId))
  const sent = kidAttempts(r.runId)
  expect(sent).toHaveLength(2)
  expect(sent.every((x) => !x.ok)).toBe(true)
})

test('bản con khác bản trong thẻ → NEEDS_APPROVAL', async () => {
  const e = engine()
  const f = await batch({ hold: true })
  const r = await start(e, f.parent.id, rowsOf(2))
  await settle(e, async () => (await rowOf(r.runId, APR))?.status === 'waiting')
  await approve(e, r.runId, { picked: [0, 1] })
  await settle(e, async () => (await rowOf(r.runId, HOLD))?.status === 'waiting')
  // Bản con mới (cùng đồ) được ghim cho bước Lặp sau lúc duyệt.
  const v2 = `v2-${f.child.id}`
  await env.db.insert(schema.workflowVersion).values({ id: v2, orgId: 'o1', spaceId: f.space, workflowId: f.child.id, version: 2, graph: childG(), publishedBy: 'u1' })
  await env.db.update(schema.workflowVersion).set({ children: { [EACH]: v2 } }).where(eq(schema.workflowVersion.id, f.parent.versionId))
  await e.wake((await rowOf(r.runId, HOLD)).id, { kind: 'due' })
  await settle(e, ended(r.runId))
  const kids = await kidsOf(r.runId)
  expect(kids.map((k) => k.versionId)).toEqual([v2, v2])
  expect(kidAttempts(r.runId).map((x) => x.ok)).toEqual([false, false])
})

test('từ chối hay hết hạn: không phần tử nào, không giấy phép (items rỗng, skipped đủ)', async () => {
  const e = engine()
  const f = await batch({ rejectToEach: true })
  const r = await start(e, f.parent.id, rowsOf(4))
  await settle(e, async () => (await rowOf(r.runId, APR))?.status === 'waiting')
  await approve(e, r.runId, { choice: 'reject' })
  await settle(e, ended(r.runId))
  const outs = await env.db.transaction(async (tx) => (await import('@aris/db')).outputsOf(tx as never, master, await runOf(r.runId)))
  expect(outs.get(APR)).toMatchObject({ choice: 'reject', items: [], skipped: 4 })
  expect(await kidsOf(r.runId)).toEqual([])

  const r2 = await start(e, f.parent.id, rowsOf(4))
  await settle(e, async () => (await rowOf(r2.runId, APR))?.status === 'waiting')
  const sr = await rowOf(r2.runId, APR)
  await env.db.update(schema.workflowStepRun).set({ dueAt: new Date(env.clock.getTime() - 1000) }).where(eq(schema.workflowStepRun.id, sr.id))
  await e.wake(sr.id, { kind: 'due' })
  await settle(e, ended(r2.runId))
  const outs2 = await env.db.transaction(async (tx) => (await import('@aris/db')).outputsOf(tx as never, master, await runOf(r2.runId)))
  expect(outs2.get(APR)).toMatchObject({ expired: true, items: [], skipped: 4 })
  expect(await kidsOf(r2.runId)).toEqual([])
})

test('người duyệt rời space sau lúc duyệt → con bị NEEDS_APPROVAL', async () => {
  const e = engine()
  const f = await batch({ child: childG({ hold: true }) })
  const r = await start(e, f.parent.id, rowsOf(2))
  await settle(e, async () => (await rowOf(r.runId, APR))?.status === 'waiting')
  await approve(e, r.runId, { picked: [0, 1] })
  await settle(e, async () => { const ks = await kidsOf(r.runId); return ks.length === 2 && (await Promise.all(ks.map(async (k) => (await rowOf(k.id, CHOLD))?.status === 'waiting'))).every(Boolean) })
  await env.db.delete(schema.spaceMember).where(eq(schema.spaceMember.spaceId, f.space))
  await env.db.insert(schema.spaceMember).values({ spaceId: f.space, userId: 'u1', orgId: 'o1', role: 'owner' })
  for (const k of await kidsOf(r.runId)) await e.wake((await rowOf(k.id, CHOLD)).id, { kind: 'due' })
  await settle(e, ended(r.runId))
  const sent = kidAttempts(r.runId)
  expect(sent.map((x) => x.ok)).toEqual([false, false])
  expect(sent[0]!.why).toMatch(/không còn là người được duyệt/)
})

test('thử lại an toàn (bước ghi hỏng sau khi qua cửa, tự thử lại) dùng lại được giấy phép', async () => {
  const e = engine()
  const f = await batch({ child: childG({ retry: true }) })
  failAfterGate = 1
  const r = await start(e, f.parent.id, rowsOf(1))
  await settle(e, async () => (await rowOf(r.runId, APR))?.status === 'waiting')
  await approve(e, r.runId, { picked: [0] })
  const [k] = await kidsOf(r.runId)
  await settle(e, async () => (await rowOf(k!.id, WR))?.waitReason === 'retry')
  const w = await rowOf(k!.id, WR)
  await env.db.update(schema.workflowStepRun).set({ dueAt: new Date(env.clock.getTime() - 1000) }).where(eq(schema.workflowStepRun.id, w.id))
  await e.wake(w.id, { kind: 'due' })
  await settle(e, ended(r.runId))
  expect(kidAttempts(r.runId).map((x) => x.ok)).toEqual([true, true])
  expect((await runOf(r.runId)).status).toBe('succeeded')
})

test('giấy phép bị sửa trong db (niêm của con khác, AAD sai) → lỗi, không gọi', async () => {
  const e = engine()
  const f = await batch({ child: childG({ hold: true }) })
  const r = await start(e, f.parent.id, rowsOf(2))
  await settle(e, async () => (await rowOf(r.runId, APR))?.status === 'waiting')
  await approve(e, r.runId, { picked: [0, 1] })
  await settle(e, async () => { const ks = await kidsOf(r.runId); return ks.length === 2 && (await Promise.all(ks.map(async (k) => (await rowOf(k.id, CHOLD))?.status === 'waiting'))).every(Boolean) })
  const [k1, k2] = await kidsOf(r.runId)
  await env.db.update(schema.workflowRun).set({ grants: k2!.grants }).where(eq(schema.workflowRun.id, k1!.id))
  await e.wake((await rowOf(k1!.id, CHOLD)).id, { kind: 'due' })
  await settle(e, ended(k1!.id))
  expect(kidAttempts(r.runId)).toEqual([expect.objectContaining({ run: k1!.id, ok: false })])
  expect((await rowOf(k1!.id, WR)).errorCode).toBe('NEEDS_APPROVAL')
})

test('con của con nhận đúng stepPath; cháu ghi đúng tham số qua cửa', async () => {
  const e = engine()
  const space = await freshSpace({ runAs: 'u2' })
  const grand = await mk(childG(), space)
  const mid = await mk(midG(grand.id), space, { [KCALL]: grand.versionId })
  const parent = await mk(parentG(mid.id), space, { [EACH]: mid.versionId })
  const r = await start(e, parent.id, rowsOf(2))
  await settle(e, async () => (await rowOf(r.runId, APR))?.status === 'waiting')
  await approve(e, r.runId, { picked: [1] })
  await settle(e, ended(r.runId))
  expect((await runOf(r.runId)).status).toBe('succeeded')
  const [k] = await kidsOf(r.runId)
  const gm = await env.db.transaction((tx) => readGrants(tx as never, master, k!))
  expect(gm!.items).toEqual([expect.objectContaining({ stepPath: `${KCALL}/${WR}`, hash: argsHash({ ...CONN, args: { to: 'khach2@vd.vn', loai: 'chao' } }) })])
  const [gk] = await kidsOf(k!.id)
  const gg = await env.db.transaction((tx) => readGrants(tx as never, master, gk!))
  expect(gg!.items).toEqual([expect.objectContaining({ stepPath: WR })])
  expect(attempts.filter((x) => x.parent === k!.id)).toEqual([expect.objectContaining({ ok: true, args: { to: 'khach2@vd.vn', loai: 'chao' } })])
})

test('cha sạch: con không cần thẻ, không có giấy phép', async () => {
  const e = engine()
  const f = await batch({ clean: true })
  const r = await start(e, f.parent.id, rowsOf(2))
  await settle(e, async () => (await rowOf(r.runId, APR))?.status === 'waiting')
  await approve(e, r.runId, { picked: [0, 1] })
  await settle(e, ended(r.runId))
  const kids = await kidsOf(r.runId)
  expect(kids.map((k) => k.grants)).toEqual([null, null]) // con tạo lúc cha sạch: không giấy phép (con nhiễm sau đó chỉ do chính lời gọi ghi)
  expect(kidAttempts(r.runId).map((x) => x.ok)).toEqual([true, true])
})

test('thẻ thường trước bước Gọi phủ thao tác ghi của con: thẻ hiện tham số của con, con ghi qua; đổi tham số → NEEDS_APPROVAL', async () => {
  const e = engine()
  const space = await freshSpace({ runAs: 'u2' })
  const child = await mk(childG(), space)
  const g = G([
    S(TRIG, 'trigger.manual', 'Bắt đầu', { fields: [] }), S(RD, 'table.read', 'Tìm khách', { tableId: 't', filters: [] }),
    S(APR, 'wait.approval', 'Duyệt', { approvers: ['u2'], proposal: 'Gửi?', choices: [{ key: 'approve', name: 'Duyệt' }, { key: 'reject', name: 'Từ chối' }] }),
    S(CALL, 'flow.call', 'Gọi con', { workflowId: child.id, inputs: { email: `{{${RD}.rows.0.values.email}}` } }),
  ], [edge(TRIG, 'next', RD), edge(RD, 'found', APR), edge(APR, 'approve', CALL)])
  const parent = await mk(g, space, { [CALL]: child.versionId })
  const r = await start(e, parent.id, rowsOf(1))
  await settle(e, async () => (await rowOf(r.runId, APR))?.status === 'waiting')
  const bs = await env.db.transaction(async (tx) => approvalBindings<{ stepId: string; view: { step: string; args: unknown[] } }>(tx as never, master, (await rowOf(r.runId, APR)).id))
  expect(bs).toEqual([expect.objectContaining({ stepId: CALL, view: expect.objectContaining({ args: [{ name: 'to', value: 'khach1@vd.vn', type: 'string' }, { name: 'loai', value: 'chao', type: 'string' }] }) })])
  const { sr, a } = await cardOf(r.runId)
  await decide(a.id)
  await e.wake(sr.id, { kind: 'approval', choice: 'approve', proposal: '', by: 'u2' })
  await settle(e, ended(r.runId))
  expect(kidAttempts(r.runId)).toEqual([expect.objectContaining({ ok: true })])

  tamper = (_ctx, args) => ({ ...args, loai: 'khac' })
  const r2 = await start(e, parent.id, rowsOf(1))
  await settle(e, async () => (await rowOf(r2.runId, APR))?.status === 'waiting')
  const c2 = await cardOf(r2.runId)
  await decide(c2.a.id)
  await e.wake(c2.sr.id, { kind: 'approval', choice: 'approve', proposal: '', by: 'u2' })
  await settle(e, ended(r2.runId))
  expect(kidAttempts(r2.runId)).toEqual([expect.objectContaining({ ok: false })])
})

test('grantsForChild kind branch: cha sạch → clean; cha nhiễm có thẻ đã duyệt phía trước → cards có thẻ; thẻ từ chối → không thẻ', async () => {
  const e = engine()
  const space = await freshSpace({ runAs: 'u2' })
  const g = (read: boolean) => G([
    S(TRIG, 'trigger.manual', 'Bắt đầu', { fields: [] }), ...(read ? [S(RD, 'table.read', 'Tìm', { tableId: 't', filters: [] })] : []),
    S(APR, 'wait.approval', 'Duyệt', { approvers: ['u2'], proposal: 'Đi?', choices: [{ key: 'approve', name: 'Duyệt' }, { key: 'reject', name: 'Từ chối' }] }),
    S(PROBE, 'logic.if', 'Dò', { mode: 'all', conditions: [{ left: 'a', op: 'eq', right: 'a' }] }),
  ], [...(read ? [edge(TRIG, 'next', RD), edge(RD, 'found', APR)] : [edge(TRIG, 'next', APR)]), edge(APR, 'approve', PROBE), edge(APR, 'reject', PROBE)])
  const clean = await mk(g(false), space)
  const dirty = await mk(g(true), space)
  for (const [wf, choice] of [[clean.id, 'approve'], [dirty.id, 'approve'], [dirty.id, 'reject']] as const) {
    const r = await start(e, wf, [])
    await settle(e, async () => (await rowOf(r.runId, APR))?.status === 'waiting')
    await approve(e, r.runId, { choice })
    await settle(e, ended(r.runId))
  }
  expect(probes[0]).toEqual({ clean: true, items: [], cards: [] })
  expect(probes[1]).toMatchObject({ clean: false, items: [] })
  expect(probes[1]!.cards).toHaveLength(1)
  expect(probes[2]).toEqual({ clean: false, items: [], cards: [] })
})

test('một dòng quá 64 KB khi kèm tham số → lỗi bước rõ (không phải LIMIT chung), không mở thẻ', async () => {
  const e = engine()
  const f = await batch()
  const big = [{ id: 'r1', values: { email: 'x'.repeat(40 * 1024) } }]
  const r = await start(e, f.parent.id, big)
  await settle(e, ended(r.runId))
  const row = await rowOf(r.runId, APR)
  expect(row).toMatchObject({ status: 'failed', errorCode: 'OTHER_ERROR' })
  expect(row.error).toMatch(/Dòng thứ 1/)
  expect(await env.db.select().from(schema.workflowApproval).where(eq(schema.workflowApproval.stepRunId, row.id))).toEqual([])
})

test('danh sách duyệt quá 100 dòng → TOO_MANY_ITEMS; không phải danh sách → NOT_A_LIST', async () => {
  const e = engine()
  const f = await batch({ clean: true })
  const r = await start(e, f.parent.id, rowsOf(101).map((x) => ({ id: x.id })))
  await settle(e, ended(r.runId))
  expect(await rowOf(r.runId, APR)).toMatchObject({ status: 'failed', errorCode: 'TOO_MANY_ITEMS' })
  const r2 = await e.start({ workflowId: f.parent.id, mode: 'real', trigger: 'manual', input: { rows: 'khong-phai' }, tainted: false, runAs: 'u1' })
  await settle(e, ended(r2.runId))
  expect(await rowOf(r2.runId, APR)).toMatchObject({ status: 'failed', errorCode: 'NOT_A_LIST' })
})


test('vòng sửa 1 (minor 2): giấy phép chỉ hiệu lực khi thẻ của nó vẫn là lần duyệt mới nhất của bước thẻ; hồi sinh con sau khi thẻ được quyết lại → NEEDS_APPROVAL', async () => {
  const e = engine()
  for (const redecided of [false, true]) {
    attempts.length = 0
    const f = await batch()
    failHard.add(2)
    const r = await start(e, f.parent.id, rowsOf(2))
    await settle(e, async () => (await rowOf(r.runId, APR))?.status === 'waiting')
    await approve(e, r.runId, { picked: [0, 1] })
    await settle(e, ended(r.runId))
    expect((await runOf(r.runId)).status).toBe('failed') // con 2 hỏng sau khi đã qua cửa bằng giấy phép
    if (redecided) {
      // Bước thẻ có lần duyệt mới hơn (như quyết lại và bỏ dòng 2): giấy phép cũ của con 2 hết hiệu lực.
      const old = await rowOf(r.runId, APR)
      const { finishStepRun, insertStepRun } = await import('@aris/db')
      await env.db.transaction(async (tx) => {
        const run = await runOf(r.runId)
        const s = await insertStepRun(tx as never, master, { run, stepId: APR, input: {} })
        await finishStepRun(tx as never, master, { stepRun: s, status: 'succeeded', port: 'approve', output: { choice: 'approve', items: rowsOf(2), skipped: 0, expired: false }, now: new Date() })
        // Lặp lại lỗi sau lần duyệt mới (để chạy lại từ bước Lặp, hồi sinh con 2).
        const l = await insertStepRun(tx as never, master, { run, stepId: EACH, input: {} })
        await tx.update(schema.workflowStepRun).set({ status: 'failed', errorCode: 'CHILD_FAILED', error: 'x', endedAt: new Date() }).where(eq(schema.workflowStepRun.id, l.id))
      })
      expect((await rowOf(r.runId, APR)).id).not.toBe(old.id)
    }
    failHard.clear()
    attempts.length = 0
    await e.retry(r.runId, { useCurrentConfig: false })
    await settle(e, ended(r.runId))
    expect(kidAttempts(r.runId).map((x) => x.ok)).toEqual([!redecided])
    if (redecided) expect(kidAttempts(r.runId)[0]!.why).toMatch(/thẻ duyệt mới hơn|duyệt lại/)
  }
})
