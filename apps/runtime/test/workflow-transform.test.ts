// NC24 Task 6: bước "Tính toán" (data.transform).
import { randomBytes, randomUUID } from 'node:crypto'
import { asc, eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, notifyIn, runMigrations, schema, stepRunsOf, type Db } from '@aris/db'
import type { Graph } from '@aris/contracts/workflows'
import { WorkflowEngine } from '../src/workflows/engine.ts'
import type { StepServices } from '../src/workflows/types.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>
const svc = { notify: notifyIn, publicUrl: 'https://aris.test', linkSecret: randomBytes(32) } as unknown as StepServices
let engine: WorkflowEngine

const S = (id: string, kind: string, name: string, config: unknown) => ({ id, kind, name, config, pos: { x: 0, y: 0 } })
const edge = (from: string, port: string, to: string) => ({ from, port, to })
const TRIG = 's_trig0001', TF = 's_trans001', TF2 = 's_trans002'
type F = { key: string; name: string; formula: string }

async function mkWf(g: Graph) {
  const id = `w-${randomUUID().slice(0, 8)}`
  await db.insert(schema.workflow).values({ id, orgId: 'o1', spaceId: 's1', name: 'Tính', draft: g, createdBy: 'u1', status: 'on', runAs: 'u1' })
  await db.insert(schema.workflowVersion).values({ id: `v-${id}`, orgId: 'o1', spaceId: 's1', workflowId: id, version: 1, graph: g, publishedBy: 'u1' })
  await db.update(schema.workflow).set({ currentVersionId: `v-${id}` }).where(eq(schema.workflow.id, id))
  return id
}
const one = (fields: F[], extra: { steps?: unknown[]; edges?: unknown[] } = {}) => ({
  steps: [S(TRIG, 'trigger.manual', 'Kích hoạt', { fields: [] }), S(TF, 'data.transform', 'Tính', { fields }), ...(extra.steps ?? [])],
  edges: [edge(TRIG, 'next', TF), ...(extra.edges ?? [])],
}) as Graph

async function go(g: Graph, input: unknown, tainted = false) {
  const id = await mkWf(g)
  const r = await engine.start({ workflowId: id, mode: 'real', trigger: 'manual', input, tainted, runAs: 'u1' })
  const [run] = await db.select().from(schema.workflowRun).where(eq(schema.workflowRun.id, r.runId))
  const steps = await db.select().from(schema.workflowStepRun).where(eq(schema.workflowStepRun.runId, r.runId)).orderBy(asc(schema.workflowStepRun.seq))
  const rows = await db.transaction((tx) => stepRunsOf(tx, master, run!))
  const step = (sid: string) => steps.find((s) => s.stepId === sid)!
  const row = (sid: string) => rows.find((x) => x.stepId === sid) as { inputData: any; outputData: any } | undefined
  return { run: run!, step, row, id }
}
const f = (key: string, formula: string): F => ({ key, name: `Trường ${key}`, formula })

beforeAll(async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values([{ id: 'u1', name: 'Lan', email: 'lan@x.vn' }])
  await db.insert(schema.organization).values({ id: 'o1', name: 'An Phát', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 's1', ownerId: 'u1' })
  await db.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  engine = new WorkflowEngine({ db, master, svc })
})
afterAll(async () => { vi.restoreAllMocks(); await end?.(); await t?.drop() })

test('giá trị có kiểu từ đầu ra: số cộng ra số, trường sau dùng [key], cổng Xong', async () => {
  const r = await go(one([f('t', `{{${TRIG}.a}} + {{${TRIG}.b}}`), f('u', '[t] * 2'), f('n', `ĐẾM({{${TRIG}.ds}})`)]), { a: 2, b: 3, ds: [1, 2, 3] })
  expect(r.step(TF)).toMatchObject({ status: 'succeeded', port: 'done' })
  expect(r.row(TF)!.outputData).toEqual({ t: 5, u: 10, n: 3 })
})

test('nội dung khách (nháy, NẾU, {{run.resume_link}}) chỉ là chữ, không thành công thức hay biến', async () => {
  const evil = ['"); NẾU(1;', '{{run.resume_link}}', '" & "x', '{{s_trig0001.a}}']
  const r = await go(one(evil.map((_, i) => f(`k${i}`, `{{${TRIG}.e${i}}} & "!"`))), Object.fromEntries(evil.map((v, i) => [`e${i}`, v])))
  expect(r.step(TF).status).toBe('succeeded')
  expect(r.row(TF)!.outputData).toEqual({ k0: '"); NẾU(1;!', k1: '{{run.resume_link}}!', k2: '" & "x!', k3: '{{s_trig0001.a}}!' })
})

test('{{run.id}} đọc được; biến run không có thì lỗi, không đọc thuộc tính lạ', async () => {
  const r = await go(one([f('m', '{{run.id}}')]), {})
  expect(typeof r.row(TF)!.outputData.m).toBe('string')
  expect(r.row(TF)!.outputData.m.length).toBeGreaterThan(0)
  const bad = await go(one([f('m', '{{run.constructor}}')]), {})
  expect(bad.step(TF)).toMatchObject({ status: 'failed', errorCode: 'FORMULA_INVALID' })
})

test('lỗi công thức → FORMULA_INVALID, lời lỗi có tên trường, không chứa giá trị khách; bước không nhiễm thêm', async () => {
  const r = await go(one([f('a', '1 + 1'), f('b', `{{${TRIG}.x}} + 1`)]), { x: 'BÍ MẬT KHÁCH' })
  expect(r.step(TF)).toMatchObject({ status: 'failed', errorCode: 'FORMULA_INVALID' })
  expect(r.step(TF).error).toContain('Trường b')
  expect(r.step(TF).error).not.toContain('BÍ MẬT')
  expect(r.run.status).toBe('failed')
})

test('lỗi đi cổng Lỗi khi đã nối: bước sau chạy với đầu ra lỗi', async () => {
  const g = one([f('b', '1 / 0')], { steps: [S(TF2, 'data.transform', 'Sau', { fields: [f('c', `{{${TF}.error_code}}`)] })], edges: [edge(TF, 'error', TF2)] })
  const r = await go(g, {})
  expect(r.step(TF)).toMatchObject({ status: 'succeeded', port: 'error' })
  expect(r.row(TF2)!.outputData).toEqual({ c: 'FORMULA_INVALID' })
})

test('biến thiếu (bước chưa chạy): lỗi FORMULA_INVALID; NẾU_RỖNG thì dùng giá trị thay', async () => {
  const miss = await go(one([f('a', '{{s_khongco1.x}}')]), {})
  expect(miss.step(TF)).toMatchObject({ status: 'failed', errorCode: 'FORMULA_INVALID' })
  const ok = await go(one([f('a', 'NẾU_RỖNG({{s_khongco1.x}}; "mặc định")')]), {})
  expect(ok.row(TF)!.outputData).toEqual({ a: 'mặc định' })
})

test('đầu vào bước lưu lịch sử là công thức chưa giải', async () => {
  const fields = [f('a', `{{${TRIG}.x}} & "-"`)]
  const r = await go(one(fields), { x: 'GIÁ TRỊ KHÁCH' })
  expect(r.row(TF)!.inputData).toEqual({ fields })
  expect(JSON.stringify(r.row(TF)!.inputData)).not.toContain('GIÁ TRỊ KHÁCH')
})

test('lần chạy nhiễm vẫn nhiễm (tainted và taint_seq giữ nguyên)', async () => {
  const id = await mkWf(one([f('a', '1')]))
  const r = await engine.start({ workflowId: id, mode: 'real', trigger: 'manual', input: {}, tainted: true, runAs: 'u1' })
  const [run] = await db.select().from(schema.workflowRun).where(eq(schema.workflowRun.id, r.runId))
  expect(run).toMatchObject({ tainted: true, status: 'succeeded' })
  expect(run!.taintSeq).toBe(0)
  const clean = await go(one([f('a', '1')]), {})
  expect(clean.run.tainted).toBe(false)
})

test('nhiễm: công thức đọc biến kích hoạt không đổi cờ và taint_seq; lỗi công thức cũng giữ cờ', async () => {
  const ok = await go(one([f('a', `{{${TRIG}.x}} & "!"`)]), { x: 'khách' }, true)
  expect(ok.step(TF).status).toBe('succeeded')
  expect(ok.run).toMatchObject({ tainted: true })
  expect(ok.run.taintSeq).toBe(0)
  const bad = await go(one([f('a', '1 / 0')]), {}, true)
  expect(bad.step(TF)).toMatchObject({ status: 'failed', errorCode: 'FORMULA_INVALID' })
  expect(bad.run.tainted).toBe(true)
  const badClean = await go(one([f('a', '1 / 0')]), {})
  expect(badClean.run.tainted).toBe(false)
})

test('lời lỗi hiện tên bước thay vì mã bước', async () => {
  const g = one([f('a', `{{${TF2}.x}}`)], { steps: [S(TF2, 'data.transform', 'Bước Sau', { fields: [f('c', '1')] })] })
  const r = await go(g, {})
  expect(r.step(TF).error).toContain('{{Bước Sau.x}}')
  expect(r.step(TF).error).not.toContain(TF2)
})

test('tổng đầu ra vượt trần 64 KB của bước: lỗi rõ, không cắt lặng lẽ', async () => {
  const x = 'a'.repeat(20_000)
  const r = await go(one([f('p', `{{${TRIG}.x}} & {{${TRIG}.x}} & {{${TRIG}.x}}`), f('q', '[p]'), f('r', '[p]')]), { x })
  expect(r.step(TF)).toMatchObject({ status: 'failed' })
  expect(r.step(TF).error).toContain('64 KB')
  expect(r.row(TF)?.outputData ?? null).toBeNull()
})

test('testStep: thiếu dữ liệu thử của bước có biến trong công thức → INVALID trước khi chạy; biến nằm trong chữ nháy thì không cần', async () => {
  const g = one([f('a', `{{${TRIG}.x}} + 1`)])
  const wid = await mkWf(g)
  const call = (gr: Graph, pins: Record<string, unknown> = {}) => engine.testStep({ workflowId: wid, stepId: TF, runAs: 'u1', pins, lastOutputs: new Map(), graph: gr })
  await expect(call(g)).rejects.toMatchObject({ code: 'INVALID', message: 'Thiếu dữ liệu thử cho bước "Kích hoạt"' })
  expect(await db.select().from(schema.workflowRun).where(eq(schema.workflowRun.workflowId, wid))).toHaveLength(0)
  const ok = await call(g, { [TRIG]: { x: 4 } })
  const [run] = await db.select().from(schema.workflowRun).where(eq(schema.workflowRun.id, ok.runId))
  const rows = await db.transaction((tx) => stepRunsOf(tx, master, run!))
  expect(rows.find((x) => x.stepId === TF)!.outputData).toEqual({ a: 5 })
  const lit = one([f('a', `"{{${TRIG}.x}}"`)])
  await expect(call(lit)).resolves.toHaveProperty('runId')
})
