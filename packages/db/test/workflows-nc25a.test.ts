// NC25a Task 5: lần chạy con, chuỗi gọi, bản con ghim, migration 0096.
import { randomBytes } from 'node:crypto'
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { eq, inArray, sql } from 'drizzle-orm'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import type { Graph } from '@aris/contracts/workflows'
import type { Column } from '@aris/contracts/tables'
import { nextChain, type Chain } from '@aris/contracts/workflow-chain'
import {
  addRoutineRun, callersOf, chainOfBotRun, childOutput, childrenOf, countWorkflowChainRuns, countRealRunsLastHour, createApproval, createDb, createRows, createTable, decideApproval,
  finishStepRun, insertChildren, insertRun, insertStepRun, lastTestOutputs, listRuns, listWorkflows, newWrappedSpaceKey, outputsOf, outputsOfTree, parkStepRun,
  childApprovalIssues, childTaintSources, treeHasApproval, deleteWorkflow, pinnedChildren, publishWorkflowVersion, writesOfTree, purgeWorkflowData, runInput, runMigrations, schema, setRunStatus, waitingParents, withTenant, WorkflowError,
  type ChildSpec, type Db, type RunRow, type WorkflowRow,
} from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
const now = new Date('2026-12-01T10:00:00Z')
const DAY = 24 * 3600_000
const FOLDER = fileURLToPath(new URL('../drizzle', import.meta.url))

const st = (id: string, kind: string, config: unknown, name = id) => ({ id, kind, name, config, pos: { x: 0, y: 0 } })
const field = (key: string, required = true) => ({ key, name: key, type: 'text', description: '', required })
const g = (...steps: Array<ReturnType<typeof st>>) => ({ steps, edges: [] }) as unknown as Graph
const calleeGraph = (fields = [field('ten')], ...more: Array<ReturnType<typeof st>>) => g(st('s_trig0001', 'trigger.call', { fields }), ...more)
const manualGraph = g(st('s_trig0001', 'trigger.manual', { fields: [] }))
const wf = async (id: string) => (await sys.select().from(schema.workflow).where(eq(schema.workflow.id, id)))[0]! as WorkflowRow
const tx = <T>(f: (x: Parameters<Parameters<Db['transaction']>[0]>[0]) => Promise<T>) => sys.transaction(f)

/** Workflow + một phiên bản (id `v_<id>`) làm bản hiện hành. */
async function mkWf(id: string, o: { space?: string; status?: 'draft' | 'on' | 'off'; archived?: boolean; graph?: Graph; children?: Record<string, string>; publish?: boolean } = {}) {
  const space = o.space ?? 's1', graph = o.graph ?? calleeGraph()
  await sys.insert(schema.workflow).values({ id, orgId: 'o1', spaceId: space, name: `WF ${id}`, draft: graph, createdBy: 'u1', status: o.status ?? 'on', archivedAt: o.archived ? now : null })
  if (o.publish === false) return
  await sys.insert(schema.workflowVersion).values({ id: `v_${id}`, orgId: 'o1', spaceId: space, workflowId: id, version: 1, graph, children: o.children ?? null })
  await sys.update(schema.workflow).set({ currentVersionId: `v_${id}` }).where(eq(schema.workflow.id, id))
}

const rootRun = async (workflowId: string, o: Partial<Parameters<typeof insertRun>[2]> = {}) =>
  tx(async (x) => insertRun(x, master, { workflow: await wf(workflowId), versionId: null, graphSnapshot: manualGraph, mode: 'real', trigger: 'manual', input: {}, tainted: false, runAs: 'u1', ...o }))
const spec = async (index: number, o: Partial<ChildSpec> & { workflowId?: string } = {}): Promise<ChildSpec> => {
  const { workflowId, ...rest } = o
  return { index, kind: 'item', input: { item: index, index: index }, workflow: await wf(workflowId ?? 'wQ'), versionId: 'v_wQ', taintSeq: null, ...rest }
}
const put = (parent: RunRow, stepId: string, children: ChildSpec[]) => tx((x) => insertChildren(x, master, { parent, stepId, children, now }))
const rowOf = async (id: string) => (await sys.select().from(schema.workflowRun).where(eq(schema.workflowRun.id, id)))[0]!
const countKids = async (parentId: string) => Number((await sys.execute(sql`select count(*)::int as n from workflow_run where parent_run_id = ${parentId}`)).rows[0]!.n)
const countRoot = async (rootId: string) => Number((await sys.execute(sql`select count(*)::int as n from workflow_run where root_run_id = ${rootId}`)).rows[0]!.n)
const doneStep = async (run: RunRow, stepId: string, output: unknown, status: 'succeeded' | 'failed' = 'succeeded') => tx(async (x) => {
  const s = await insertStepRun(x, master, { run, stepId, input: {} })
  await finishStepRun(x, master, { stepRun: s, status, output, now })
  return s
})

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl), a = createDb(t.appUrl); sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values([{ id: 'u1', name: 'Lan', email: 'u1@x.vn' }, { id: 'u2', name: 'Minh', email: 'u2@x.vn' }])
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values([{ id: 's1', orgId: 'o1', name: 'A', ownerId: 'u1' }, { id: 's2', orgId: 'o1', name: 'B', ownerId: 'u1' }])
  await sys.insert(schema.spaceMember).values([
    { spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }, { spaceId: 's1', userId: 'u2', orgId: 'o1', role: 'member' }, { spaceId: 's2', userId: 'u1', orgId: 'o1', role: 'owner' }])
  await sys.insert(schema.spaceKey).values([{ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') }, { spaceId: 's2', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's2') }])
  await mkWf('wP', { graph: manualGraph })
  await mkWf('wQ')
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

// ---------- insertChildren ----------
test('insertChildren: con chép chế độ, người chạy, đồng ý, nhiễm từ cha; chuỗi nối thêm workflow con; đầu vào niêm phong; chèn lại không thêm dòng', async () => {
  const consent = { userId: 'u2', items: [{ key: 'k', sig: 'x' }] }
  const parent = await rootRun('wP', { mode: 'test', runAs: 'u2', tainted: true, consent: consent.items, trigger: 'manual' })
  await sys.update(schema.workflowRun).set({ consent, triggeredBy: 'u2' }).where(eq(schema.workflowRun.id, parent.id))
  const p = await rowOf(parent.id)
  const ids = await put(p, 's_each0001', [await spec(0, { taintSeq: 0 }), await spec(1, { taintSeq: 0 })])
  expect(ids).toHaveLength(2)
  const rows = await Promise.all(ids.map(rowOf))
  expect(rows.map((r) => r.childIndex)).toEqual([0, 1])
  for (const r of rows) {
    expect(r).toMatchObject({
      parentRunId: p.id, parentStepId: 's_each0001', childKind: 'item', rootRunId: p.id, workflowId: 'wQ', versionId: 'v_wQ', trigger: 'call', status: 'queued',
      mode: 'test', runAs: 'u2', tainted: true, taintSeq: 0, held: false, spaceId: 's1', orgId: 'o1', chainId: p.chain!.id, triggeredBy: 'u2',
    })
    expect(r.consent).toEqual(consent)
    expect(r.chain).toEqual({ id: p.chain!.id, depth: p.chain!.depth + 1, path: [...p.chain!.path, 'wQ'] })
  }
  expect(await tx((x) => runInput(x, master, rows[1]!))).toEqual({ item: 1, index: 1 })
  expect(await put(p, 's_each0001', [await spec(0), await spec(1)])).toEqual(ids)
  expect(await countKids(p.id)).toBe(2)
})

test('insertChildren: nhánh dùng đồ và chuỗi của cha (không tăng độ sâu); con của con mang gốc của cha', async () => {
  const parent = await rootRun('wP', { versionId: 'v_wP', graphSnapshot: manualGraph })
  const wP = await wf('wP')
  const [bid] = await put(parent, 's_para0001', [{ index: 0, kind: 'branch', input: null, workflow: wP, versionId: null, taintSeq: null, entryStepId: 's_ent00001', stopStepId: 's_join0001' }])
  const b = await rowOf(bid!)
  expect(b).toMatchObject({ childKind: 'branch', workflowId: 'wP', versionId: 'v_wP', entryStepId: 's_ent00001', stopStepId: 's_join0001', rootRunId: parent.id, chainId: parent.chainId })
  expect(b.graphSnapshot).toEqual(manualGraph)
  expect(b.chain).toEqual(parent.chain)
  // con của nhánh: gốc vẫn là gốc của cây, không phải nhánh
  const [cid] = await put(b, 's_call0001', [await spec(0, { kind: 'call' })])
  const c = await rowOf(cid!)
  expect(c.rootRunId).toBe(parent.id)
  expect(c.chain).toEqual({ id: parent.chain!.id, depth: parent.chain!.depth + 1, path: [...parent.chain!.path, 'wQ'] })
  expect(await countRoot(parent.id)).toBe(2)
})

test('insertChildren: 501 con ném LIMIT và không chèn dòng nào; 500 vừa đủ, thêm một con ở bước khác thì ném', async () => {
  const p1 = await rootRun('wP')
  const many = await Promise.all(Array.from({ length: 501 }, (_, i) => spec(i)))
  const err = await put(p1, 's_each0001', many).then(() => null, (e) => e)
  expect(err).toBeInstanceOf(WorkflowError)
  expect((err as WorkflowError).code).toBe('LIMIT')
  expect(await countKids(p1.id)).toBe(0)
  await put(p1, 's_each0001', many.slice(0, 500))
  expect(await countKids(p1.id)).toBe(500)
  expect(await put(p1, 's_each0001', many.slice(0, 500))).toHaveLength(500) // chèn lại: không tính thêm
  await expect(put(p1, 's_other001', [await spec(0)])).rejects.toMatchObject({ code: 'LIMIT' })
  expect(await countKids(p1.id)).toBe(500)
})

test('insertChildren: hai giao dịch song song cùng gốc không vượt 500 (khoá tư vấn theo gốc)', async () => {
  const root = await rootRun('wP')
  const [branchId] = await put(root, 's_para0001', [{ index: 0, kind: 'branch', input: null, workflow: await wf('wP'), versionId: null, taintSeq: null }])
  const branch = await rowOf(branchId!)
  const a = await Promise.all(Array.from({ length: 250 }, (_, i) => spec(i)))
  const r = await Promise.allSettled([put(root, 's_each0001', a), put(branch, 's_each0002', a)])
  expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1)
  const bad = r.find((x) => x.status === 'rejected') as PromiseRejectedResult
  expect(bad.reason).toMatchObject({ code: 'LIMIT' })
  expect(await countRoot(root.id)).toBe(251)
})

test('childrenOf: theo child_index, lọc theo bước', async () => {
  const p = await rootRun('wP')
  await put(p, 's_a0000001', [await spec(2), await spec(0), await spec(1)])
  await put(p, 's_b0000001', [await spec(0)])
  const all = await tx((x) => childrenOf(x, { parentRunId: p.id }))
  expect(all).toHaveLength(4)
  const a = await tx((x) => childrenOf(x, { parentRunId: p.id, stepId: 's_a0000001' }))
  expect(a.map((r) => r.childIndex)).toEqual([0, 1, 2])
})

// ---------- đầu ra ----------
test('childOutput: đầu ra bước Trả kết quả thành công cuối cùng; không có thì {}', async () => {
  const ret = st('s_ret00001', 'flow.return', { fields: [] }), ret2 = st('s_ret00002', 'flow.return', { fields: [] })
  const gr = calleeGraph([field('ten')], ret, ret2)
  await mkWf('wR', { graph: gr })
  const p = await rootRun('wP')
  const [id] = await put(p, 's_call0001', [await spec(0, { kind: 'call', workflowId: 'wR', versionId: 'v_wR' })])
  const c = await rowOf(id!)
  expect(await tx((x) => childOutput(x, master, c))).toEqual({})
  await doneStep(c, 's_trig0001', { ten: 'a' })
  await doneStep(c, 's_ret00001', { kq: 1 }, 'failed')
  expect(await tx((x) => childOutput(x, master, c))).toEqual({})
  await doneStep(c, 's_ret00001', { kq: 1 })
  expect(await tx((x) => childOutput(x, master, c))).toEqual({ kq: 1 })
  await doneStep(c, 's_ret00002', { kq: 2 })
  expect(await tx((x) => childOutput(x, master, c))).toEqual({ kq: 2 })
})

test('outputsOfTree: nhánh thấy cha và chính nó, không thấy nhánh khác; cha thấy các nhánh đã thành công', async () => {
  const p = await rootRun('wP')
  await doneStep(p, 's_a0000001', 'goc')
  const wP = await wf('wP')
  const [b1, b2, b3] = (await put(p, 's_para0001', ['x', 'y', 'z'].map((_, i) => ({ index: i, kind: 'branch' as const, input: null, workflow: wP, versionId: null, taintSeq: null })))).map((x) => x)
  const r1 = await rowOf(b1!), r2 = await rowOf(b2!), r3 = await rowOf(b3!)
  await doneStep(r1, 's_b1000001', 'nhanh1'); await doneStep(r2, 's_b2000001', 'nhanh2'); await doneStep(r3, 's_b3000001', 'nhanh3')
  expect([...(await tx((x) => outputsOfTree(x, master, r1))).entries()]).toEqual([['s_a0000001', 'goc'], ['s_b1000001', 'nhanh1']])
  // chưa nhánh nào xong: cha chỉ thấy phần của mình
  expect([...(await tx((x) => outputsOfTree(x, master, p))).keys()]).toEqual(['s_a0000001'])
  await tx(async (x) => { await setRunStatus(x, { runId: r1.id, status: 'succeeded', now }); await setRunStatus(x, { runId: r2.id, status: 'succeeded', now }); await setRunStatus(x, { runId: r3.id, status: 'failed', now, error: 'x' }) })
  const m = await tx((x) => outputsOfTree(x, master, p))
  expect(Object.fromEntries(m)).toEqual({ s_a0000001: 'goc', s_b1000001: 'nhanh1', s_b2000001: 'nhanh2' })
  // nhánh của nhánh thấy cả hai tầng cha
  const [n1] = await put(r1, 's_para0002', [{ index: 0, kind: 'branch', input: null, workflow: wP, versionId: null, taintSeq: null }])
  const rn = await rowOf(n1!)
  await doneStep(rn, 's_n1000001', 'long')
  expect(Object.fromEntries(await tx((x) => outputsOfTree(x, master, rn)))).toEqual({ s_a0000001: 'goc', s_b1000001: 'nhanh1', s_n1000001: 'long' })
})

test('outputsOf giữ nguyên: chỉ phần của chính lần chạy', async () => {
  const p = await rootRun('wP'); await doneStep(p, 's_a0000001', 1)
  const [b] = await put(p, 's_para0001', [{ index: 0, kind: 'branch', input: null, workflow: await wf('wP'), versionId: null, taintSeq: null }])
  expect([...(await tx((x) => outputsOf(x, master, p))).keys()]).toEqual(['s_a0000001'])
  const bRow = await rowOf(b!)
  expect((await tx((x) => outputsOf(x, master, bRow))).size).toBe(0)
})

// ---------- bộ quét cha ----------
test('waitingParents: cha chờ children mà mọi con đã xong; loại trừ theo exclude; con chưa xong hoặc còn queued thì chưa', async () => {
  const p = await rootRun('wP')
  const sr = await tx(async (x) => { const s = await insertStepRun(x, master, { run: p, stepId: 's_each0001', input: {} }); await parkStepRun(x, master, { stepRun: s, reason: 'children', dueAt: null }); return s })
  const ids = await put(p, 's_each0001', [await spec(0), await spec(1)])
  expect(await tx((x) => waitingParents(x, { limit: 50, exclude: [] }))).not.toContainEqual({ stepRunId: sr.id })
  await tx((x) => setRunStatus(x, { runId: ids[0]!, status: 'succeeded', now }))
  expect(await tx((x) => waitingParents(x, { limit: 50, exclude: [] }))).not.toContainEqual({ stepRunId: sr.id })
  await tx((x) => setRunStatus(x, { runId: ids[1]!, status: 'failed', now, error: 'x' }))
  expect(await tx((x) => waitingParents(x, { limit: 50, exclude: [] }))).toContainEqual({ stepRunId: sr.id })
  expect(await tx((x) => waitingParents(x, { limit: 50, exclude: [sr.id] }))).not.toContainEqual({ stepRunId: sr.id })
})

// ---------- con bị ẩn khỏi danh sách và đếm ----------
test('con không hiện ở danh sách lần chạy, không tính giờ, không tính 7 ngày, không làm lần chạy gần nhất, không vào dữ liệu mẫu thử', async () => {
  await mkWf('wL', { graph: manualGraph })
  const root = await rootRun('wL', { mode: 'test' })
  await doneStep(root, 's_root0001', 'goc')
  const real = await rootRun('wL')
  await doneStep(real, 's_real0001', 'that')
  await sys.update(schema.workflowRun).set({ createdAt: new Date(Date.now() - 1000) }).where(eq(schema.workflowRun.id, real.id))
  const wL = await wf('wL')
  const [c1] = await put(real, 's_each0001', [{ ...(await spec(0)), workflow: wL }])
  const [c2] = await put(root, 's_each0001', [{ ...(await spec(0)), workflow: wL }])
  await sys.update(schema.workflowRun).set({ createdAt: new Date() }).where(eq(schema.workflowRun.id, c1!))
  await doneStep(await rowOf(c2!), 's_kid00001', 'con')
  const listed = await tx((x) => listRuns(x, { workflowId: 'wL', limit: 50 }))
  expect(listed.map((r) => r.id).sort()).toEqual([root.id, real.id].sort())
  expect(await tx((x) => countRealRunsLastHour(x, 'wL', new Date(Date.now() + 1000)))).toBe(1)
  const [w] = (await tx((x) => listWorkflows(x, { spaceId: 's1' }))).filter((r) => r.id === 'wL')
  expect(w).toMatchObject({ runs7d: 1, lastRun: { id: real.id } })
  const m = await tx((x) => lastTestOutputs(x, master, 'wL'))
  expect([...m.keys()]).toEqual(['s_root0001'])
})

// ---------- chuỗi ----------
test('countWorkflowChainRuns (NC25b): chain id trùng ở space khác không cộng vào trần', async () => {
  await mkWf('wChainS2', { space: 's2' })
  const chain = { id: 'chuoi-trung', depth: 0, path: ['wP'] }
  await rootRun('wP', { chain }); await rootRun('wP', { chain }); await rootRun('wChainS2', { chain })
  expect(await tx((x) => countWorkflowChainRuns(x, 'chuoi-trung', { orgId: 'o1', spaceId: 's1' }))).toBe(2)
  expect(await tx((x) => countWorkflowChainRuns(x, 'chuoi-trung', { orgId: 'o1', spaceId: 's2' }))).toBe(1)
  expect(await tx((x) => countWorkflowChainRuns(x, 'chuoi-trung', { orgId: 'o2', spaceId: 's1' }))).toBe(0)
})

test('insertRun: lần chạy gốc có chain và chain_id (mặc định mở chuỗi mới, depth 0); nhận chuỗi do nơi gọi tính', async () => {
  const a = await rootRun('wP')
  expect(a.chain).toEqual({ id: expect.any(String), depth: 0, path: ['wP'] })
  expect(a.chainId).toBe(a.chain!.id)
  const given: Chain = nextChain({ id: 'chuoi-1', depth: 1, path: ['wX'] }, 'wP', () => 'khong')
  const b = await rootRun('wP', { chain: given, triggeredBy: 'u2' })
  expect(b).toMatchObject({ chain: given, chainId: 'chuoi-1', triggeredBy: 'u2', parentRunId: null, rootRunId: null, held: false })
})

test('countWorkflowChainRuns: chỉ đếm lần chạy không có cha theo chain_id', async () => {
  const chain = { id: 'chuoi-dem', depth: 0, path: ['wP'] }
  const a = await rootRun('wP', { chain }), b = await rootRun('wP', { chain })
  await put(a, 's_each0001', [await spec(0), await spec(1)])
  expect(await tx((x) => countWorkflowChainRuns(x, 'chuoi-dem', { orgId: 'o1', spaceId: 's1' }))).toBe(2)
  expect(await tx((x) => countWorkflowChainRuns(x, 'khong-co', { orgId: 'o1', spaceId: 's1' }))).toBe(0)
  expect(b.chainId).toBe('chuoi-dem')
})

test('chainOfBotRun: qua bước workflow, rồi qua routine_run; không thấy thì null', async () => {
  await sys.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris' })
  await sys.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u1' })
  await sys.insert(schema.run).values([1, 2, 3].map((i) => ({ id: `br${i}`, orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', userId: 'u1' })))
  const chain = { id: 'chuoi-bot', depth: 2, path: ['wA', 'wB', 'wP'] }
  const r = await rootRun('wP', { chain })
  await tx(async (x) => { const s = await insertStepRun(x, master, { run: r, stepId: 's_bot00001', input: {} }); await parkStepRun(x, master, { stepRun: s, reason: 'bot', dueAt: null, botRunId: 'br1' }) })
  expect(await tx((x) => chainOfBotRun(x, 'br1'))).toEqual(chain)
  await sys.insert(schema.routine).values({ id: 'ro1', orgId: 'o1', spaceId: 's1', botId: 'b1', name: 'r', instruction: 'x', trigger: { kind: 'webhook' }, timezone: 'Asia/Ho_Chi_Minh', createdBy: 'user:u1' })
  const rr = await tx((x) => addRoutineRun(x, master, { routineId: 'ro1', scheduledFor: now, trigger: 'manual', runId: 'br2', chain }))
  expect(rr).not.toBeNull()
  expect(await tx((x) => chainOfBotRun(x, 'br2'))).toEqual(chain)
  expect(await tx((x) => chainOfBotRun(x, 'br3'))).toBeNull()
})

test('createRows: sự kiện row_created mang chuỗi của lần chạy ghi; ghi tay thì null', async () => {
  const cols: Column[] = [{ id: 'c_ten', name: 'Tên', type: 'text' }]
  const tb = await withTenant(app, { userId: 'u1', orgId: 'o1' }, (x) => createTable(x, { orgId: 'o1', spaceId: 's1', name: 'Chuỗi', columns: cols, actor: 'user:u1' }))
  const chain = { id: 'chuoi-bang', depth: 1, path: ['wA', 'wP'] }
  await withTenant(app, { userId: 'u1', orgId: 'o1' }, async (x) => {
    await createRows(x, { tableId: tb.id, actor: 'user:u1', rows: [{ c_ten: 'a' }], chain })
    await createRows(x, { tableId: tb.id, actor: 'user:u1', rows: [{ c_ten: 'b' }] })
  })
  const ev = await sys.select().from(schema.dataTableEvent).where(eq(schema.dataTableEvent.tableId, tb.id))
  expect(ev.map((e) => e.chain).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))).toEqual([chain, null].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))))
})

// ---------- bản ghim ----------
const callStep = (id: string, wid: string, inputs: Record<string, string> = { ten: 'x' }, kind: 'flow.call' | 'flow.each' = 'flow.call') =>
  st(id, kind, kind === 'flow.each' ? { list: '{{a}}', workflowId: wid, inputs } : { workflowId: wid, inputs })
const pin = (graph: Graph, workflowId?: string) => tx((x) => pinnedChildren(x, { spaceId: 's1', graph, ...(workflowId ? { workflowId } : {}) }))
const codes = (r: { issues: Array<{ code: string }> }) => r.issues.map((i) => i.code)

test('pinnedChildren: con hợp lệ được ghim vào bản hiện hành', async () => {
  const r = await pin(g(st('s_trig0001', 'trigger.manual', { fields: [] }), callStep('s_call0001', 'wQ'), callStep('s_each0001', 'wQ', { ten: 'x' }, 'flow.each')))
  expect(r.issues).toEqual([])
  expect(r.children).toEqual({ s_call0001: 'v_wQ', s_each0001: 'v_wQ' })
})

test('pinnedChildren: CHILD_INVALID khi thiếu trường bắt buộc, khác space, tắt, lưu trữ, chưa xuất bản, sai kiểu kích hoạt, không tồn tại', async () => {
  await mkWf('wOther', { space: 's2' }); await mkWf('wOff', { status: 'off' }); await mkWf('wArc', { archived: true }); await mkWf('wDraft', { publish: false })
  await mkWf('wMan', { graph: manualGraph }); await mkWf('wOpt', { graph: calleeGraph([field('ten'), field('ghi_chu', false)]) })
  const bad = async (wid: string, inputs?: Record<string, string>) => {
    const r = await pin(g(st('s_trig0001', 'trigger.manual', { fields: [] }), callStep('s_call0001', wid, inputs)))
    expect(codes(r)).toEqual(['CHILD_INVALID'])
    expect(r.issues[0]!.stepId).toBe('s_call0001')
    expect(r.children).toEqual({})
    return r.issues[0]!.message
  }
  expect(await bad('wQ', {})).toMatch(/ten/)
  expect(await bad('wOther')).toMatch(/space/i)
  expect(await bad('wOff')).toMatch(/bật/)
  expect(await bad('wArc')).toMatch(/lưu trữ/)
  expect(await bad('wDraft')).toMatch(/xuất bản/)
  expect(await bad('wMan')).toMatch(/Được gọi/)
  expect(await bad('khong-co')).toMatch(/không tìm thấy|không còn/i)
  expect(codes(await pin(g(st('s_trig0001', 'trigger.manual', { fields: [] }), callStep('s_call0001', 'wOpt'))))).toEqual([]) // trường tuỳ chọn không bắt buộc
})

test('pinnedChildren: vòng A -> B -> A (theo bản ghim của B) bị chặn', async () => {
  await mkWf('wA', { graph: g(st('s_trig0001', 'trigger.call', { fields: [field('ten')] }), callStep('s_call0001', 'wB')) })
  await mkWf('wB', { graph: calleeGraph([field('ten')], callStep('s_call0001', 'wA')), children: { s_call0001: 'v_wA' } })
  const r = await pin(g(st('s_trig0001', 'trigger.call', { fields: [field('ten')] }), callStep('s_call0001', 'wB')), 'wA')
  expect(codes(r)).toEqual(['CHILD_INVALID'])
  expect(r.issues[0]!.message).toMatch(/vòng/i)
})

test('pinnedChildren: sâu 5 tầng còn được, sâu 6 thì CHILD_INVALID', async () => {
  // c1 -> c2 -> ... : cn gọi c(n+1) qua bản ghim
  const N = 7
  for (let i = N; i >= 1; i--) {
    const next = i < N ? { s_call0001: `v_c${i + 1}` } : undefined
    await mkWf(`c${i}`, { graph: calleeGraph([field('ten')], ...(i < N ? [callStep('s_call0001', `c${i + 1}`)] : [])), children: next })
  }
  const root = (first: string) => g(st('s_trig0001', 'trigger.manual', { fields: [] }), callStep('s_call0001', first))
  expect(codes(await pin(root('c3')))).toEqual([])  // c3..c7: 5 tầng con
  const r = await pin(root('c2'))                    // c2..c7: 6 tầng con
  expect(codes(r)).toEqual(['CHILD_INVALID'])
  expect(r.issues[0]!.message).toMatch(/sâu/i)
})

test('pinnedChildren: thân Lặp không được chứa Lặp ở bất kỳ tầng nào (kể cả qua con của con)', async () => {
  const each = (id: string, w: string) => callStep(id, w, { ten: 'x' }, 'flow.each')
  await mkWf('e3', { graph: calleeGraph([field('ten')], each('s_each0001', 'wQ')), children: { s_each0001: 'v_wQ' } }) // có Lặp (đã ghim con)
  await mkWf('e2', { graph: calleeGraph([field('ten')], callStep('s_call0001', 'e3')), children: { s_call0001: 'v_e3' } })
  await mkWf('e2ok', { graph: calleeGraph([field('ten')], callStep('s_call0001', 'wQ')), children: { s_call0001: 'v_wQ' } })
  const root = (inner: ReturnType<typeof st>) => g(st('s_trig0001', 'trigger.manual', { fields: [] }), inner)
  expect(codes(await pin(root(each('s_each0001', 'e3'))))).toEqual(['CHILD_INVALID'])   // con có Lặp
  const r = await pin(root(each('s_each0001', 'e2')))                               // con của con có Lặp
  expect(codes(r)).toEqual(['CHILD_INVALID']); expect(r.issues[0]!.message).toMatch(/Lặp/)
  expect(codes(await pin(root(each('s_each0001', 'e2ok'))))).toEqual([])
  expect(codes(await pin(root(callStep('s_call0001', 'e3'))))).toEqual([])         // Gọi (không Lặp) tới con có Lặp thì được
})

test('callersOf: workflow cùng space có bản hiện hành gọi workflow này; lưu trữ không tính', async () => {
  await mkWf('caller1', { graph: g(st('s_trig0001', 'trigger.manual', { fields: [] }), callStep('s_call0001', 'wCallee')) })
  await mkWf('caller2', { graph: g(st('s_trig0001', 'trigger.manual', { fields: [] }), callStep('s_each0001', 'wCallee', { ten: 'x' }, 'flow.each')) })
  await mkWf('callerArc', { graph: g(st('s_trig0001', 'trigger.manual', { fields: [] }), callStep('s_call0001', 'wCallee')), archived: true })
  await mkWf('wCallee'); await mkWf('khac', { graph: manualGraph })
  const r = await tx((x) => callersOf(x, 'wCallee'))
  expect(r.map((c) => c.id).sort()).toEqual(['caller1', 'caller2'])
  expect(r[0]).toHaveProperty('name')
  expect(await tx((x) => callersOf(x, 'khac'))).toEqual([])
})

// ---------- xuất bản, dọn ----------
test('publishWorkflowVersion nhận children và giữ bản con còn được bản hiện hành hoặc lần chạy chưa xong ghim tới', async () => {
  await mkWf('wKid', { graph: calleeGraph() })
  // 52 bản của wKid: bản 1 (v_wKid) bị cha hiện hành ghim, bản 2 bị lần chạy chưa kết thúc của bản cha cũ ghim, bản 3 không ai ghim
  const vals = Array.from({ length: 51 }, (_, i) => ({ id: `kv${i + 2}`, orgId: 'o1', spaceId: 's1', workflowId: 'wKid', version: i + 2, graph: calleeGraph() }))
  await sys.insert(schema.workflowVersion).values(vals)
  await mkWf('wPar', { graph: manualGraph, children: { s_call0001: 'v_wKid' } })
  await sys.insert(schema.workflowVersion).values({ id: 'vparold', orgId: 'o1', spaceId: 's1', workflowId: 'wPar', version: 0, graph: manualGraph, children: { s_call0001: 'kv2' } })
  await sys.insert(schema.workflowRun).values({ id: 'run-par-old', orgId: 'o1', spaceId: 's1', workflowId: 'wPar', versionId: 'vparold', mode: 'real', trigger: 'manual', status: 'waiting' })
  const out = await tx(async (x) => {
    await sys.update(schema.workflow).set({ draft: calleeGraph() }).where(eq(schema.workflow.id, 'wKid'))
    return publishWorkflowVersion(x, master, { id: 'wKid', userId: 'u1', note: null, children: {} })
  })
  expect(out.version).toBe(53)
  const left = new Set((await sys.select({ id: schema.workflowVersion.id }).from(schema.workflowVersion).where(eq(schema.workflowVersion.workflowId, 'wKid'))).map((r) => r.id))
  expect(left.has('v_wKid')).toBe(true)   // bị bản hiện hành của wPar ghim
  expect(left.has('kv2')).toBe(true)      // bị lần chạy chưa kết thúc ghim
  expect(left.has('kv3')).toBe(false)     // không ai ghim: bị dọn
  expect(left.size).toBe(52)
  const pub = await sys.select().from(schema.workflowVersion).where(eq(schema.workflowVersion.id, out.versionId))
  expect(pub[0]!.children).toEqual({})
  // children được lưu
  await sys.update(schema.workflow).set({ draft: calleeGraph() }).where(eq(schema.workflow.id, 'wKid'))
  const o2 = await tx((x) => publishWorkflowVersion(x, master, { id: 'wKid', userId: 'u1', note: null, children: { s_call0001: 'v_wQ' } }))
  expect((await sys.select().from(schema.workflowVersion).where(eq(schema.workflowVersion.id, o2.versionId)))[0]!.children).toEqual({ s_call0001: 'v_wQ' })
})

test('purgeWorkflowData: chỉ chọn lần chạy gốc, con đi theo cascade; con còn sống thì giữ gốc', async () => {
  const old = new Date(now.getTime() - 100 * DAY)
  const mk = async (live: boolean) => {
    const root = await rootRun('wP')
    const ids = await put(root, 's_each0001', [await spec(0), await spec(1)])
    await sys.update(schema.workflowRun).set({ status: 'succeeded', endedAt: old }).where(eq(schema.workflowRun.id, root.id))
    await sys.update(schema.workflowRun).set({ status: 'succeeded', endedAt: old }).where(eq(schema.workflowRun.id, ids[0]!))
    await sys.update(schema.workflowRun).set(live ? { status: 'waiting' } : { status: 'failed', endedAt: old }).where(eq(schema.workflowRun.id, ids[1]!))
    return { root: root.id, ids }
  }
  const dead = await mk(false), alive = await mk(true)
  await purgeWorkflowData(sys, now)
  const exist = async (id: string) => (await sys.select({ id: schema.workflowRun.id }).from(schema.workflowRun).where(eq(schema.workflowRun.id, id))).length
  expect([await exist(dead.root), await exist(dead.ids[0]!), await exist(dead.ids[1]!)]).toEqual([0, 0, 0])
  expect([await exist(alive.root), await exist(alive.ids[0]!), await exist(alive.ids[1]!)]).toEqual([1, 1, 1])
})

test('purgeWorkflowData M4: mỗi giao dịch xoá không quá `batch` dòng lần chạy, kể cả con theo cascade (gốc nhiều con, con lồng)', async () => {
  const old = new Date(now.getTime() - 100 * DAY)
  await sys.execute(sql`create table if not exists purge_log (tx bigint)`)
  await sys.execute(sql`create or replace function purge_log_fn() returns trigger language plpgsql as $$ begin insert into purge_log values (txid_current()); return old; end $$`)
  await sys.execute(sql`drop trigger if exists purge_log_tg on workflow_run`)
  await sys.execute(sql`create trigger purge_log_tg after delete on workflow_run for each row execute function purge_log_fn()`)
  try {
    const roots: string[] = []
    for (let r = 0; r < 3; r++) {
      const root = await rootRun('wP')
      roots.push(root.id)
      const ids = await put(root, 's_each0001', await Promise.all(Array.from({ length: 7 }, (_, i) => spec(i))))
      // một con có cháu (con lồng): cháu mang root_run_id của gốc
      const mid = await rowOf(ids[0]!)
      await put(mid, 's_each0002', [await spec(0), await spec(1)])
      await sys.update(schema.workflowRun).set({ status: 'succeeded', endedAt: old }).where(sql`${schema.workflowRun.id} = ${root.id} or ${schema.workflowRun.rootRunId} = ${root.id}`)
    }
    await sys.execute(sql`delete from purge_log`)
    const r = await purgeWorkflowData(sys, now, { batch: 4 })
    expect(r.runs).toBeGreaterThanOrEqual(3)
    for (const id of roots) expect(await countRoot(id)).toBe(0)
    expect((await sys.select().from(schema.workflowRun).where(inArray(schema.workflowRun.id, roots)))).toHaveLength(0)
    const per = (await sys.execute(sql`select tx, count(*)::int as n from purge_log group by tx`)).rows as Array<{ n: number }>
    expect(per.reduce((a, x) => a + x.n, 0)).toBe(3 * (1 + 7 + 2))
    expect(Math.max(...per.map((x) => x.n))).toBeLessThanOrEqual(4)
  } finally {
    await sys.execute(sql`drop trigger if exists purge_log_tg on workflow_run`)
  }
})

// ---------- thẻ duyệt lô ----------
test('createApproval nhận items/columns (niêm phong, tối đa 100 dòng 6 cột); decideApproval ghi picked hợp lệ', async () => {
  const p = await rootRun('wP')
  const sr = await tx(async (x) => { const s = await insertStepRun(x, master, { run: p, stepId: 's_app00001', input: {} }); await parkStepRun(x, master, { stepRun: s, reason: 'approval', dueAt: null }); return s })
  const items = Array.from({ length: 3 }, (_, i) => ({ ten: `Khách ${i}` }))
  const columns = [{ key: 'ten', name: 'Tên' }]
  const choices = [{ key: 'approve', name: 'Duyệt', allow: true }]
  const { id } = await tx((x) => createApproval(x, master, { stepRun: sr, workflowId: 'wP', approvers: ['u1'], proposal: 'p', choices, expiresAt: new Date(Date.now() + DAY), items, columns }))
  const row = (await sys.select().from(schema.workflowApproval).where(eq(schema.workflowApproval.id, id)))[0]!
  expect(row.items).toBeTypeOf('string'); expect(row.items).not.toContain('Khách')
  expect(row.columns).toEqual(columns)
  const big = Array.from({ length: 101 }, () => ({}))
  await expect(tx((x) => createApproval(x, master, { stepRun: sr, workflowId: 'wP', approvers: ['u1'], proposal: 'p', choices, expiresAt: new Date(), items: big, columns }))).rejects.toMatchObject({ code: 'LIMIT' })
  const cols7 = Array.from({ length: 7 }, (_, i) => ({ key: `c${i}`, name: `C${i}` }))
  await expect(tx((x) => createApproval(x, master, { stepRun: sr, workflowId: 'wP', approvers: ['u1'], proposal: 'p', choices, expiresAt: new Date(), items, columns: cols7 }))).rejects.toMatchObject({ code: 'LIMIT' })
  await expect(tx((x) => decideApproval(x, master, { id, userId: 'u1', choice: 'approve', proposal: null, now: new Date(), picked: [0, 3] }))).rejects.toMatchObject({ code: 'INVALID' })
  await expect(tx((x) => decideApproval(x, master, { id, userId: 'u1', choice: 'approve', proposal: null, now: new Date(), picked: [2, 0, 2] }))).rejects.toMatchObject({ code: 'INVALID' }) // T9: trùng → từ chối
  expect(await tx((x) => decideApproval(x, master, { id, userId: 'u1', choice: 'approve', proposal: null, now: new Date(), picked: [2, 0] }))).toEqual({ stepRunId: sr.id })
  expect((await sys.select().from(schema.workflowApproval).where(eq(schema.workflowApproval.id, id)))[0]!.picked).toEqual([0, 2])
})

// ---------- migration từ 0095 ----------
test('migration 0096 chạy từ 0095 với dữ liệu sẵn có: dòng cũ giữ nguyên, cột mới mặc định, đồng ý cũ được điền versionId', async () => {
  const mt = await createTestDatabase()
  const { db, pool } = createDb(mt.ownerUrl, 1)
  try {
    const old = mkdtempSync(join(tmpdir(), 'aris-migrate-'))
    cpSync(FOLDER, old, { recursive: true })
    const journal = JSON.parse(readFileSync(join(old, 'meta/_journal.json'), 'utf8'))
    const at = journal.entries.findIndex((e: { tag: string }) => e.tag.startsWith('0096'))
    expect(at).toBeGreaterThan(0)
    journal.entries = journal.entries.slice(0, at)
    writeFileSync(join(old, 'meta/_journal.json'), JSON.stringify(journal))
    await migrate(db, { migrationsFolder: old })
    await db.execute(sql`insert into "user" (id, name, email) values ('u1', 'Lan', 'l@x.vn')`)
    await db.execute(sql`insert into organization (id, name, slug) values ('o1', 'O', 'o1')`)
    await db.execute(sql`insert into space (id, org_id, name, owner_id) values ('s1', 'o1', 'A', 'u1')`)
    await db.execute(sql`insert into workflow (id, org_id, space_id, name, draft, consent) values ('w1', 'o1', 's1', 'A', '{"steps":[],"edges":[]}', '{"userId":"u1","keys":["k1"]}')`)
    await db.execute(sql`insert into workflow_version (id, org_id, space_id, workflow_id, version, graph) values ('v1', 'o1', 's1', 'w1', 1, '{"steps":[],"edges":[]}')`)
    await db.execute(sql`update workflow set current_version_id = 'v1' where id = 'w1'`)
    await db.execute(sql`insert into workflow_run (id, org_id, space_id, workflow_id, version_id, mode, trigger, status, consent) values ('r1', 'o1', 's1', 'w1', 'v1', 'real', 'manual', 'waiting', '{"userId":"u1","keys":["k1"]}')`)
    await db.execute(sql`insert into workflow_step_run (id, org_id, space_id, run_id, step_id, seq, status, wait_reason) values ('sr1', 'o1', 's1', 'r1', 's_a', 1, 'waiting', 'timer')`)
    await migrate(db, { migrationsFolder: FOLDER })
    const r = (await db.execute(sql`select parent_run_id, root_run_id, child_kind, chain, chain_id, held, status, consent from workflow_run where id = 'r1'`)).rows[0]!
    expect(r).toMatchObject({ parent_run_id: null, root_run_id: null, child_kind: null, chain: null, chain_id: null, held: false, status: 'waiting', consent: { userId: 'u1', keys: ['k1'], versionId: 'v1' } })
    expect((await db.execute(sql`select consent from workflow where id = 'w1'`)).rows[0]).toEqual({ consent: { userId: 'u1', keys: ['k1'], versionId: 'v1' } })
    expect((await db.execute(sql`select children from workflow_version where id = 'v1'`)).rows[0]).toEqual({ children: null })
    await db.execute(sql`update workflow_step_run set wait_reason = 'children' where id = 'sr1'`) // wait_chk có 'children'
    await expect(db.execute(sql`update workflow_step_run set wait_reason = 'la' where id = 'sr1'`)).rejects.toThrow()
  } finally { await pool.end(); await mt.drop() }
})

test('ràng buộc con: child_kind chỉ call/item/branch; hình dạng con phải đủ; unique (cha, bước, thứ tự)', async () => {
  const p = await rootRun('wP')
  const base = { orgId: 'o1', spaceId: 's1', workflowId: 'wP', mode: 'real' as const, trigger: 'call' }
  const msg = async (v: Record<string, unknown>) => String(await sys.insert(schema.workflowRun).values({ ...base, ...v } as never).then(() => '', (e) => e?.cause?.message ?? e))
  expect(await msg({ parentRunId: p.id, parentStepId: 's_a', childKind: 'la', childIndex: 0, rootRunId: p.id })).toMatch(/workflow_run_child_kind_chk/)
  expect(await msg({ parentRunId: p.id, childKind: 'item' })).toMatch(/workflow_run_child_shape_chk/)
  expect(await msg({ childKind: 'item' })).toMatch(/workflow_run_child_shape_chk/)
  const ok = { parentRunId: p.id, parentStepId: 's_a', childKind: 'item', childIndex: 0, rootRunId: p.id }
  expect(await msg(ok)).toBe('')
  expect(await msg(ok)).toMatch(/workflow_run_child_uq/)
})

// ---------- vòng sửa 1 ----------
test('I2 outputsOfTree: nhánh thấy nhánh succeeded của Song song KHÁC (P1 -> Gộp -> P2), vẫn không thấy anh em cùng bước', async () => {
  const wP = await wf('wP')
  const p = await rootRun('wP')
  const br = (i: number) => ({ index: i, kind: 'branch' as const, input: null, workflow: wP, versionId: null, taintSeq: null })
  const [b1, b2] = await put(p, 's_para0001', [br(0), br(1)])
  const [b3, b4] = await put(p, 's_para0002', [br(0), br(1)])
  const [r1, r2, r3, r4] = await Promise.all([b1!, b2!, b3!, b4!].map(rowOf))
  await doneStep(r1!, 's_b1000001', 'n1'); await doneStep(r2!, 's_b2000001', 'n2'); await doneStep(r3!, 's_b3000001', 'n3'); await doneStep(r4!, 's_b4000001', 'n4')
  await tx(async (x) => { await setRunStatus(x, { runId: r1!.id, status: 'succeeded', now }); await setRunStatus(x, { runId: r2!.id, status: 'succeeded', now }) })
  const m3 = Object.fromEntries(await tx((x) => outputsOfTree(x, master, r3!)))
  expect(m3).toEqual({ s_b1000001: 'n1', s_b2000001: 'n2', s_b3000001: 'n3' }) // thấy P1, không thấy b4 (anh em cùng bước)
})

test('I3 waitingParents: cha đợi mà mất hết con (xoá workflow con) vẫn được nhặt', async () => {
  const p = await rootRun('wP')
  const sr = await tx(async (x) => { const s = await insertStepRun(x, master, { run: p, stepId: 's_each0001', input: {} }); await parkStepRun(x, master, { stepRun: s, reason: 'children', dueAt: null }); return s })
  await mkWf('wGone')
  await put(p, 's_each0001', [await spec(0, { workflowId: 'wGone', versionId: 'v_wGone' })])
  expect(await tx((x) => waitingParents(x, { limit: 50, exclude: [] }))).not.toContainEqual({ stepRunId: sr.id })
  await tx((x) => deleteWorkflow(x, 'wGone'))
  expect(await countKids(p.id)).toBe(0)
  expect(await tx((x) => waitingParents(x, { limit: 50, exclude: [] }))).toContainEqual({ stepRunId: sr.id })
})

test('I4 pinnedChildren: 5 tầng con hợp lệ, 6 sai, cả khi có và không có workflowId; khớp chainBlock', async () => {
  const N = 7
  for (let i = N; i >= 1; i--) {
    const id = `d${i}`
    await mkWf(id, { graph: calleeGraph([field('ten')], ...(i < N ? [callStep('s_call0001', `d${i + 1}`)] : [])), children: i < N ? { s_call0001: `v_d${i + 1}` } : undefined })
  }
  const root = (first: string) => g(st('s_trig0001', 'trigger.manual', { fields: [] }), callStep('s_call0001', first))
  for (const self of [undefined, 'wSelf']) {
    expect(codes(await pin(root('d3'), self))).toEqual([])
    expect(codes(await pin(root('d2'), self))).toEqual(['CHILD_INVALID'])
  }
  // khớp chainBlock: gốc depth 0, con thứ 5 depth 5 còn được, thứ 6 bị chặn
  const { chainBlock } = await import('@aris/contracts/workflow-chain')
  expect(chainBlock({ id: 'x', depth: 4, path: ['a', 'b', 'c', 'd', 'e'] }, 'f')).toBeNull()
  expect(chainBlock({ id: 'x', depth: 5, path: ['a', 'b', 'c', 'd', 'e', 'f'] }, 'g')).not.toBeNull()
})

test('I5 R9 đệ quy: bản con của bản con (hai tầng) được giữ khi bản hiện hành hoặc lần chạy dở ghim dây chuyền', async () => {
  await mkWf('wLeaf'); await mkWf('wMid', { children: { s_x: 'v_wLeaf' } })
  const old = Array.from({ length: 51 }, (_, i) => ({ id: `lk${i + 2}`, orgId: 'o1', spaceId: 's1', workflowId: 'wLeaf', version: i + 2, graph: calleeGraph() }))
  await sys.insert(schema.workflowVersion).values(old)
  await sys.insert(schema.workflowVersion).values({ id: 'vmid2', orgId: 'o1', spaceId: 's1', workflowId: 'wMid', version: 2, graph: calleeGraph(), children: { s_x: 'lk2' } })
  await mkWf('wTop', { graph: manualGraph, children: { s_call0001: 'vmid2' } })
  await sys.update(schema.workflow).set({ draft: calleeGraph() }).where(eq(schema.workflow.id, 'wLeaf'))
  await tx((x) => publishWorkflowVersion(x, master, { id: 'wLeaf', userId: 'u1', note: null, children: {} }))
  const left = new Set((await sys.select({ id: schema.workflowVersion.id }).from(schema.workflowVersion).where(eq(schema.workflowVersion.workflowId, 'wLeaf'))).map((r) => r.id))
  expect(left.has('lk2')).toBe(true)      // wTop hiện hành -> vmid2 -> lk2
  expect(left.has('v_wLeaf')).toBe(true)  // wMid hiện hành ghim trực tiếp
  expect(left.has('lk3')).toBe(false)     // không ai ghim
})

test('M1 insertChildren: con khác space hoặc nhánh khác workflow cha thì ném; M2 con không có bản ghim thì ném lỗi cần xuất bản lại', async () => {
  await mkWf('wOtherS', { space: 's2' })
  const p = await rootRun('wP')
  await expect(put(p, 's_a0000001', [await spec(0, { workflowId: 'wOtherS' })])).rejects.toMatchObject({ code: 'INVALID' })
  await expect(put(p, 's_a0000001', [{ index: 0, kind: 'branch', input: null, workflow: await wf('wQ'), versionId: null, taintSeq: null }])).rejects.toMatchObject({ code: 'INVALID' })
  const err = await put(p, 's_a0000001', [await spec(0, { versionId: null })]).then(() => null, (e) => e)
  expect(err).toBeInstanceOf(WorkflowError); expect(err.message).toMatch(/xuất bản lại/)
  expect(await countKids(p.id)).toBe(0)
})

test('M7/M8 insertChildren: cha chain null dựng chuỗi một lần cho cả lô, path có workflow cha; createdAt theo now', async () => {
  const p = await rootRun('wP')
  await sys.update(schema.workflowRun).set({ chain: null, chainId: null }).where(eq(schema.workflowRun.id, p.id))
  const p2 = await rowOf(p.id)
  const at = new Date('2026-01-02T03:04:05Z')
  const kids = await Promise.all([spec(0), spec(1)])
  const ids = await tx((x) => insertChildren(x, master, { parent: p2, stepId: 's_each0001', children: kids, now: at }))
  const rows = await Promise.all(ids.map(rowOf))
  expect(rows[0]!.chainId).toBe(rows[1]!.chainId)
  expect(rows[0]!.chain).toEqual({ id: rows[0]!.chainId, depth: 1, path: ['wP', 'wQ'] })
  expect(rows[1]!.chain).toEqual({ id: rows[0]!.chainId, depth: 1, path: ['wP', 'wQ'] })
  expect(rows[0]!.createdAt.toISOString()).toBe(at.toISOString())
})

test('M3 pinnedChildren: workflow khác space không lộ tên', async () => {
  await mkWf('wSecret', { space: 's2' })
  const r = await pin(g(st('s_trig0001', 'trigger.manual', { fields: [] }), callStep('s_call0001', 'wSecret')))
  expect(r.issues[0]!.message).not.toContain('WF wSecret')
})

test('M4 insertChildren: lô lớn hơn trần ném LIMIT dù đã có sẵn', async () => {
  const p = await rootRun('wP')
  const many = await Promise.all(Array.from({ length: 501 }, (_, i) => spec(i)))
  await expect(put(p, 's_each0001', many)).rejects.toMatchObject({ code: 'LIMIT' })
})

test('M6 decideApproval: kiểm quyền, đã đóng, hết hạn TRƯỚC picked; thẻ có items cần picked khi cổng cho phép', async () => {
  const p = await rootRun('wP')
  const mkCard = async (o: { items?: unknown[]; allow?: boolean; expires?: Date }) => {
    const sr = await tx(async (x) => { const s = await insertStepRun(x, master, { run: p, stepId: `s_m6${Math.random().toString(36).slice(2, 7)}`, input: {} }); await parkStepRun(x, master, { stepRun: s, reason: 'approval', dueAt: null }); return s })
    return tx((x) => createApproval(x, master, { stepRun: sr, workflowId: 'wP', approvers: ['u1'], proposal: 'p', choices: [{ key: 'approve', name: 'Duyệt', allow: o.allow ?? true }, { key: 'reject', name: 'Từ chối' }], expiresAt: o.expires ?? new Date(Date.now() + DAY), items: o.items }))
  }
  const dec = (id: string, userId: string, choice: string, picked?: number[]) => tx((x) => decideApproval(x, master, { id, userId, choice, proposal: null, now: new Date(), ...(picked ? { picked } : {}) }))
  const c = await mkCard({ items: [{ a: 1 }] })
  expect(await dec(c.id, 'u2', 'approve', [9])).toBeNull()                 // không có quyền: null, không INVALID
  await expect(dec(c.id, 'u1', 'approve')).rejects.toMatchObject({ code: 'INVALID' }) // cổng cho phép mà thiếu picked
  expect(await dec(c.id, 'u1', 'reject')).not.toBeNull()                // cổng từ chối không cần picked
  const e = await mkCard({ items: [{ a: 1 }], expires: new Date(Date.now() - 1000) })
  expect(await dec(e.id, 'u1', 'approve', [9])).toBeNull()                  // hết hạn trước picked
  const plain = await mkCard({})
  expect(await dec(plain.id, 'u1', 'approve')).not.toBeNull()               // thẻ cũ không items: không cần picked
})

// ---------- Task 7 ----------
const T7 = { trig: 's_trig0001', call: 's_call0001', w: 's_writ0001', apr: 's_apr00001', rd: 's_read0001' }
const ghi = (id = T7.w, op = 'ghi') => st(id, 'connector.call', { connectorId: 'cn', via: { kind: 'mine' }, op, opKind: 'write', args: { x: op } }, `Ghi ${op}`)
const chain = (...steps: Array<ReturnType<typeof st>>) => ({ steps, edges: steps.slice(1).map((x, i) => ({ from: steps[i]!.id, port: i === 0 ? 'next' : steps[i]!.kind === 'wait.approval' ? 'approve' : 'done', to: x.id })) }) as unknown as Graph
const apr = () => st(T7.apr, 'wait.approval', { approvers: ['u1'], proposal: 'ok?', choices: [{ key: 'approve', name: 'Duyệt' }, { key: 'reject', name: 'Từ chối' }] }, 'Duyệt')

test('M2 pinnedChildren: bản con có bước Gọi/Lặp mà không ghim bản → CHILD_INVALID, cần xuất bản lại workflow con', async () => {
  await mkWf('m2kid', { graph: calleeGraph([field('ten')], callStep('s_call0001', 'wQ')) }) // bản cũ không có children
  const r = await pin(g(st('s_trig0001', 'trigger.manual', { fields: [] }), callStep('s_call0001', 'm2kid')))
  expect(codes(r)).toEqual(['CHILD_INVALID'])
  expect(r.issues[0]!.message).toMatch(/xuất bản lại/)
  expect(r.children).toEqual({})
})

test('writesOfTree: thao tác ghi của cha và của cây con theo bản ghim, kèm tên workflow con và bản', async () => {
  await mkWf('t7leaf', { graph: chain(st(T7.trig, 'trigger.call', { fields: [] }), ghi(T7.w, 'la')) })
  await mkWf('t7mid', { graph: chain(st(T7.trig, 'trigger.call', { fields: [] }), ghi(T7.w, 'giua'), callStep(T7.call, 't7leaf', {})), children: { [T7.call]: 'v_t7leaf' } })
  const top = chain(st(T7.trig, 'trigger.manual', { fields: [] }), ghi(T7.w, 'cha'), callStep(T7.call, 't7mid', {}))
  const w = await tx((x) => writesOfTree(x, top, { [T7.call]: 'v_t7mid' }))
  expect(w.map((x) => [x.op, x.childName ?? null, x.versionId ?? null])).toEqual([['cha', null, null], ['giua', 'WF t7mid', 'v_t7mid'], ['la', 'WF t7leaf', 'v_t7leaf']])
  // Không ghim (bản nháp, chưa xuất bản): chỉ của cha.
  expect((await tx((x) => writesOfTree(x, top, null))).map((x) => x.op)).toEqual(['cha'])
})

test('childApprovalIssues: nguồn ngoài ở cha tới bước Gọi, con ghi không qua Chờ duyệt trong con → MISSING_APPROVAL (kể cả con của con)', async () => {
  await mkWf('t7w', { graph: chain(st(T7.trig, 'trigger.call', { fields: [] }), ghi()) })
  await mkWf('t7gated', { graph: chain(st(T7.trig, 'trigger.call', { fields: [] }), apr(), ghi()) })
  await mkWf('t7nest', { graph: chain(st(T7.trig, 'trigger.call', { fields: [] }), callStep(T7.call, 't7w', {})), children: { [T7.call]: 'v_t7w' } })
  const run = (trigger: string, wid: string, pre: Array<ReturnType<typeof st>> = []) =>
    tx((x) => childApprovalIssues(x, chain(st(T7.trig, trigger, trigger === 'trigger.form' ? { title: 'F', fields: [{ key: 'a', label: 'A', type: 'text' }] } : { fields: [] }), ...pre, callStep(T7.call, wid, {})), { [T7.call]: `v_${wid}` }))
  const bad = await run('trigger.form', 't7w')
  expect(bad.map((i) => [i.code, i.stepId])).toEqual([['MISSING_APPROVAL', T7.call]])
  expect(bad[0]!.message).toContain('WF t7w')
  expect(bad[0]!.message).toContain('Ghi ghi')
  expect(await run('trigger.manual', 't7w')).toEqual([])                                  // không có nguồn ngoài
  expect(await run('trigger.form', 't7gated')).toEqual([])                                // con tự có Chờ duyệt trước bước ghi
  expect((await run('trigger.form', 't7nest')).map((i) => i.code)).toEqual(['MISSING_APPROVAL']) // ghi ở con của con
  // Task 9: thẻ duyệt ở cha trước bước Gọi là cửa cho con (giấy phép), kể cả con của con.
  expect(await run('trigger.form', 't7w', [apr()])).toEqual([])
  expect(await run('trigger.form', 't7nest', [apr()])).toEqual([])
  // Nguồn ngoài giữa chừng (Đọc bảng) ở cha cũng tính.
  expect((await run('trigger.manual', 't7w', [st(T7.rd, 'table.read', { tableId: 't', filters: [] })])).map((i) => i.code)).toEqual(['MISSING_APPROVAL'])
})

// ---------- Task 8 ----------
test('waitingParents: con còn giữ (held, Lặp chưa nhả) không tính là đang chạy; con giữ đã được nhả thì tính', async () => {
  const p = await rootRun('wP')
  const sr = await tx(async (x) => { const s = await insertStepRun(x, master, { run: p, stepId: 's_each0002', input: {} }); await parkStepRun(x, master, { stepRun: s, reason: 'children', dueAt: null }); return s })
  const ids = await put(p, 's_each0002', [await spec(0), await spec(1, { held: true }), await spec(2, { held: true })])
  expect(await tx((x) => waitingParents(x, { limit: 50, exclude: [] }))).not.toContainEqual({ stepRunId: sr.id })
  await tx((x) => setRunStatus(x, { runId: ids[0]!, status: 'succeeded', now }))
  // Chỉ còn con giữ: việc nhả bị mất, cha phải được đánh thức.
  expect(await tx((x) => waitingParents(x, { limit: 50, exclude: [] }))).toContainEqual({ stepRunId: sr.id })
  await sys.update(schema.workflowRun).set({ held: false }).where(eq(schema.workflowRun.id, ids[1]!))
  expect(await tx((x) => waitingParents(x, { limit: 50, exclude: [] }))).not.toContainEqual({ stepRunId: sr.id })
})

test('treeHasApproval: Chờ duyệt ở chính bản hoặc ở con của con theo bản ghim; không có thì false', async () => {
  await mkWf('t8apr', { graph: chain(st(T7.trig, 'trigger.call', { fields: [] }), apr()) })
  await mkWf('t8mid', { graph: chain(st(T7.trig, 'trigger.call', { fields: [] }), callStep(T7.call, 't8apr', {})), children: { [T7.call]: 'v_t8apr' } })
  await mkWf('t8top', { graph: chain(st(T7.trig, 'trigger.call', { fields: [] }), callStep(T7.call, 't8mid', {})), children: { [T7.call]: 'v_t8mid' } })
  await mkWf('t8none', { graph: chain(st(T7.trig, 'trigger.call', { fields: [] }), ghi()) })
  await mkWf('t8nopin', { graph: chain(st(T7.trig, 'trigger.call', { fields: [] }), callStep(T7.call, 't8apr', {})) })
  expect(await tx((x) => treeHasApproval(x, 'v_t8apr'))).toBe(true)
  expect(await tx((x) => treeHasApproval(x, 'v_t8top'))).toBe(true)
  expect(await tx((x) => treeHasApproval(x, 'v_t8none'))).toBe(false)
  expect(await tx((x) => treeHasApproval(x, 'v_t8nopin'))).toBe(false) // không ghim: không đi xuống
  expect(await tx((x) => treeHasApproval(x, 'v_khong_co'))).toBe(false)
})

test('childTaintSources: bước Gọi/Lặp mà cây con có nguồn ngoài tới được từ Được gọi (kể cả con của con); nguồn không tới được hoặc không ghim thì không', async () => {
  const read = st(T7.rd, 'table.read', { tableId: 't', filters: [] })
  await mkWf('t8rd', { graph: chain(st(T7.trig, 'trigger.call', { fields: [] }), read) })
  await mkWf('t8clean', { graph: chain(st(T7.trig, 'trigger.call', { fields: [] }), st('s_logic001', 'logic.if', { mode: 'all', conditions: [] })) })
  // Nguồn ngoài nằm trong đồ nhưng không nối tới từ kích hoạt.
  await mkWf('t8island', { graph: { steps: [st(T7.trig, 'trigger.call', { fields: [] }), read], edges: [] } as unknown as Graph })
  await mkWf('t8nest', { graph: chain(st(T7.trig, 'trigger.call', { fields: [] }), callStep(T7.call, 't8rd', {})), children: { [T7.call]: 'v_t8rd' } })
  const top = (wid: string, kind: 'flow.call' | 'flow.each' = 'flow.call') => chain(st(T7.trig, 'trigger.manual', { fields: [] }), callStep(T7.call, wid, {}, kind))
  expect(await tx((x) => childTaintSources(x, top('t8rd'), { [T7.call]: 'v_t8rd' }))).toEqual([T7.call])
  expect(await tx((x) => childTaintSources(x, top('t8rd', 'flow.each'), { [T7.call]: 'v_t8rd' }))).toEqual([T7.call])
  expect(await tx((x) => childTaintSources(x, top('t8nest'), { [T7.call]: 'v_t8nest' }))).toEqual([T7.call])
  expect(await tx((x) => childTaintSources(x, top('t8clean'), { [T7.call]: 'v_t8clean' }))).toEqual([])
  expect(await tx((x) => childTaintSources(x, top('t8island'), { [T7.call]: 'v_t8island' }))).toEqual([])
  expect(await tx((x) => childTaintSources(x, top('t8rd'), null))).toEqual([])
})

test('treeHasApproval: cây sâu quá trần (không kiểm hết được) thì coi là có Chờ duyệt', async () => {
  const trig = () => st(T7.trig, 'trigger.call', { fields: [] })
  await mkWf('t8d6', { graph: chain(trig(), ghi()) })
  for (let i = 5; i >= 0; i--) await mkWf(`t8d${i}`, { graph: chain(trig(), callStep(T7.call, `t8d${i + 1}`, {})), children: { [T7.call]: `v_t8d${i + 1}` } })
  expect(await tx((x) => treeHasApproval(x, 'v_t8d3'))).toBe(false) // 4 tầng: đi hết, không có
  expect(await tx((x) => treeHasApproval(x, 'v_t8d0'))).toBe(true)  // 7 tầng: quá trần
})

// ---------- Task 9 vòng sửa 1 ----------
test('T9 I1: Form → Chờ duyệt → Gọi A (con đọc bảng) → Gọi B (con ghi): Gọi A là nguồn ngoài ở cha nên thẻ không phủ Gọi B → MISSING_APPROVAL', async () => {
  const CA = 's_callA001', CB = 's_callB001'
  await mkWf('t9rd', { graph: chain(st(T7.trig, 'trigger.call', { fields: [] }), st(T7.rd, 'table.read', { tableId: 't', filters: [] })) })
  await mkWf('t9w', { graph: chain(st(T7.trig, 'trigger.call', { fields: [] }), ghi()) })
  const top = chain(st(T7.trig, 'trigger.form', { title: 'F', fields: [{ key: 'a', label: 'A', type: 'text' }] }), apr(), callStep(CA, 't9rd', {}), callStep(CB, 't9w', {}))
  const pins = { [CA]: 'v_t9rd', [CB]: 'v_t9w' }
  const extra = await tx((x) => childTaintSources(x, top, pins))
  expect(extra).toContain(CA)
  const issues = await tx((x) => childApprovalIssues(x, top, pins, extra))
  expect(issues.map((i) => [i.code, i.stepId])).toEqual([['MISSING_APPROVAL', CB]])
  // Không có Gọi A: thẻ phủ Gọi B.
  const ok = chain(st(T7.trig, 'trigger.form', { title: 'F', fields: [{ key: 'a', label: 'A', type: 'text' }] }), apr(), callStep(CB, 't9w', {}))
  expect(await tx((x) => childApprovalIssues(x, ok, { [CB]: 'v_t9w' }, []))).toEqual([])
})

test('T9 minor 3: Lặp sau thẻ thường → MISSING_APPROVAL kèm gợi ý dùng Chờ duyệt có danh sách và {{Thẻ.items}}', async () => {
  await mkWf('t9w2', { graph: chain(st(T7.trig, 'trigger.call', { fields: [] }), ghi()) })
  const top = chain(st(T7.trig, 'trigger.form', { title: 'F', fields: [{ key: 'a', label: 'A', type: 'text' }] }), apr(),
    st(T7.call, 'flow.each', { list: `{{${T7.trig}.a}}`, workflowId: 't9w2', inputs: {}, parallel: 1, onError: 'continue', maxItems: 10 }, 'Lặp'))
  const [i] = await tx((x) => childApprovalIssues(x, top, { [T7.call]: 'v_t9w2' }, []))
  expect(i).toMatchObject({ code: 'MISSING_APPROVAL', stepId: T7.call })
  expect(i!.message).toContain('Chờ duyệt có danh sách')
  expect(i!.message).toContain('.items}}')
})
