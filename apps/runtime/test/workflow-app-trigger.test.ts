// NC25b Task 6: trang App gọi workflow, phần runtime. API (đã kiểm quyền) gửi `start` với trigger 'app': runtime ép nhiễm, ghi người bấm,
// chỉ chạy bản hiện hành có kích hoạt Được gọi, ép đầu vào theo trường. Engine thật, route thật, Scheduler + TableRowDispatcher thật (chặn vòng).
import { randomBytes, randomUUID } from 'node:crypto'
import { and, asc, eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, createTable, newWrappedSpaceKey, notifyIn, putConnection, runMigrations, schema, writeKeyOf, writeSig, type Db } from '@aris/db'
import { newColumnId } from '@aris/contracts/tables'
import type { Chain } from '@aris/contracts/workflow-chain'
import type { Graph, Step } from '@aris/contracts/workflows'
import { Scheduler } from '../src/routines/scheduler.ts'
import { TableRowDispatcher } from '../src/routines/table-rows.ts'
import { WorkflowEngine } from '../src/workflows/engine.ts'
import { workflowRoutes } from '../src/workflows/routes.ts'
import type { StepServices } from '../src/workflows/types.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>
let engine: WorkflowEngine, sch: Scheduler, disp: TableRowDispatcher, app: Hono
const svc = { notify: notifyIn, publicUrl: 'https://aris.test', linkSecret: randomBytes(32) } as unknown as StepServices
const projector = { onFinish: () => {}, holdText: () => {}, skipRun: () => {}, postSystem: async () => {}, postText: async () => {}, failRun: async () => {} } as never

const S = (id: string, kind: string, name: string, config: unknown): Step => ({ id, kind, name, config, pos: { x: 0, y: 0 } }) as Step
const edge = (from: string, port: string, to: string) => ({ from, port, to })
const G = (steps: Step[], edges: ReturnType<typeof edge>[]) => ({ steps, edges }) as Graph
const CT = 's_ctrig001', TRIG = 's_trig0001', WR = 's_write001', CALL = 's_call0001', RET = 's_ret00001', CC = 's_conn0001'
const FIELDS = [{ key: 'ten', name: 'Tên khách', type: 'text', required: true }, { key: 'so', name: 'Số tiền', type: 'number', required: false }]
const called = (rest: Step[] = [], edges: ReturnType<typeof edge>[] = []) => G([S(CT, 'trigger.call', 'Được gọi', { fields: FIELDS }), ...rest], edges)

type Tb = { id: string; name: string; col: string }
let nT = 0
async function mkTable(): Promise<Tb> {
  const col = newColumnId(), name = `Bảng ${++nT}`
  const tb = await db.transaction((tx) => createTable(tx, { orgId: 'o1', spaceId: 's1', name, columns: [{ id: col, name: 'Tên', type: 'text' }], actor: 'user:u1' }))
  return { id: tb.id, name, col }
}
const write = (tb: Tb) => S(WR, 'table.write', 'Ghi bảng', { tableId: tb.id, mode: 'add', values: { [tb.col]: 'từ quy trình' } })

let nW = 0
/** Quy trình đã xuất bản, đang bật, chạy dưới u1; `on` thì kèm routine ẩn kích hoạt theo dòng mới của bảng đó. */
async function wf(graph: Graph, o: { on?: Tb; children?: Record<string, string>; status?: 'on' | 'off'; consent?: unknown } = {}) {
  const id = `w${++nW}-${randomUUID().slice(0, 6)}`
  await db.insert(schema.workflow).values({ id, orgId: 'o1', spaceId: 's1', name: `Quy trình ${nW}`, draft: graph, createdBy: 'u1', status: o.status ?? 'on', runAs: 'u1', ...(o.consent ? { consent: o.consent as never } : {}) })
  await db.insert(schema.workflowVersion).values({ id: `v-${id}`, orgId: 'o1', spaceId: 's1', workflowId: id, version: 1, graph, publishedBy: 'u1', children: o.children ?? null })
  await db.update(schema.workflow).set({ currentVersionId: `v-${id}` }).where(eq(schema.workflow.id, id))
  if (o.on) {
    await db.insert(schema.bot).values({ id: `b-${id}`, orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: `Bot ${id}` })
    await db.insert(schema.routine).values({
      id: `r-${id}`, orgId: 'o1', spaceId: 's1', botId: `b-${id}`, name: `wf ${id}`, instruction: '', kind: 'workflow', workflowId: id, enabled: true,
      trigger: { kind: 'table_row', tableId: o.on.id, filters: [] }, timezone: 'Asia/Ho_Chi_Minh', createdBy: 'user:u1', userId: 'u1',
    })
  }
  return id
}

const post = async (op: string, body: unknown) => {
  const res = await app.request(`/${op}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const out = { status: res.status, json: await res.json() as any }
  await engine.idle()
  return out
}
/** Lời gọi API gửi khi người bấm Chạy trên hộp xác nhận (app-call.ts): runAs là người bật, triggeredBy là người bấm. */
const appStart = (workflowId: string, input: unknown, o: { dedupeKey?: string; tainted?: boolean } = {}) =>
  post('start', { workflowId, input, runAs: 'u1', mode: 'real', trigger: 'app', triggeredBy: 'u2', dedupeKey: o.dedupeKey ?? `app:u2:${randomUUID()}`, ...(o.tainted !== undefined ? { tainted: o.tainted } : {}) })
const runsOf = (workflowId: string) => db.select().from(schema.workflowRun).where(eq(schema.workflowRun.workflowId, workflowId)).orderBy(asc(schema.workflowRun.createdAt), asc(schema.workflowRun.id))
const runRow = async (id: string) => (await db.select().from(schema.workflowRun).where(eq(schema.workflowRun.id, id)))[0]!
const stepOf = async (runId: string, stepId: string) => (await db.select().from(schema.workflowStepRun).where(and(eq(schema.workflowStepRun.runId, runId), eq(schema.workflowStepRun.stepId, stepId))))[0]
async function pump() {
  for (let i = 0; i < 40; i++) {
    await engine.idle(); await sch.idle()
    const n = await disp.tick()
    await sch.idle(); await engine.idle()
    if (n === 0) return
  }
  throw new Error('sự kiện bảng không dừng')
}

beforeAll(async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl, 20); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values([{ id: 'u1', name: 'Thu Hà', email: 'ha@x.vn' }, { id: 'u2', name: 'Minh', email: 'minh@x.vn' }])
  await db.insert(schema.organization).values({ id: 'o1', name: 'An Phát', slug: 'o1' })
  await db.insert(schema.member).values([{ id: 'm1', organizationId: 'o1', userId: 'u1', role: 'owner' }, { id: 'm2', organizationId: 'o1', userId: 'u2', role: 'member' }])
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 's1', ownerId: 'u1' })
  await db.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }, { spaceId: 's1', userId: 'u2', orgId: 'o1', role: 'member' }])
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.connector).values({ id: 'cn-mail', orgId: 'o1', kind: 'mcp', label: 'Thư công ty', url: 'https://mcp.khong-goi.test/mcp', createdBy: 'u1' })
  await db.transaction((tx) => putConnection(tx, master, { orgId: 'o1', connectorId: 'cn-mail', userId: 'u1', accountLabel: 'ha@x', access: 'AT-ha', refresh: null, expiresAt: new Date(Date.now() + 3_600_000), scopes: [] }))
  engine = new WorkflowEngine({ db, master, svc })
  app = workflowRoutes(engine, { db, master })
  sch = new Scheduler({ db, master, projector, supervisor: { prompt: async () => {} }, workflows: engine })
  disp = new TableRowDispatcher({ db, master, fire: (id, trigger, payload, chain) => sch.fire(id, trigger, payload, chain) })
}, 120_000)
afterAll(async () => { vi.restoreAllMocks(); await sch?.stop(); await engine?.idle(); await end?.(); await t?.drop() })

test('trigger app: luôn nhiễm dù nơi gọi gửi tainted false, ghi người bấm, chạy dưới người bật; đầu vào ép theo trường', async () => {
  const A = await wf(called([S(RET, 'flow.return', 'Trả', { fields: [{ key: 'chao', name: 'Chào', value: 'Chào {{s_ctrig001.ten}}' }] })], [edge(CT, 'next', RET)]))
  const r = await appStart(A, { ten: 'An Cư', so: '12500000' }, { tainted: false })
  expect(r.status).toBe(200)
  const run = await runRow(r.json.runId)
  expect(run).toMatchObject({ trigger: 'app', tainted: true, runAs: 'u1', triggeredBy: 'u2', status: 'succeeded' })
  // Chuỗi mới (người bấm), bắt đầu từ chính workflow này.
  expect(run.chain).toMatchObject({ depth: 0, path: [A] })
  expect((await stepOf(run.id, CT))!.status).toBe('succeeded')
})

test('trigger app: bản hiện hành không phải Được gọi, workflow tắt → từ chối, không tạo lần chạy; thiếu người bấm hay đầu vào sai → INVALID', async () => {
  const manual = await wf(G([S(TRIG, 'trigger.manual', 'Bấm', { fields: [] })], []))
  expect((await appStart(manual, {})).status).toBe(400)
  const off = await wf(called(), { status: 'off' })
  const offRes = await appStart(off, { ten: 'An' })
  expect(offRes.status).toBe(400)
  // Chỉ đầu vào sai mới có reason 'input' (API nhận DAU_VAO_SAI bằng trường này, không theo lời).
  expect(offRes.json.reason).toBeUndefined()
  const A = await wf(called())
  expect((await post('start', { workflowId: A, input: { ten: 'An' }, runAs: 'u1', mode: 'real', trigger: 'app', dedupeKey: 'app:u2:x1' })).status).toBe(400)
  expect((await appStart(A, { ten: 'An', la: 'x' })).json).toMatchObject({ code: 'INVALID', reason: 'input' })
  expect((await appStart(A, { so: 5 })).json).toMatchObject({ code: 'INVALID', reason: 'input' })
  expect((await appStart(A, { ten: 'An', so: 'mười' })).json).toMatchObject({ code: 'INVALID', reason: 'input' })
  expect((await appStart(A, { ten: { lồng: 1 } })).json).toMatchObject({ code: 'INVALID', reason: 'input' })
  expect(await runsOf(manual)).toHaveLength(0)
  expect(await runsOf(off)).toHaveLength(0)
  expect(await runsOf(A)).toHaveLength(0)
})

test('bấm hai lần (cùng mã chống trùng): một lần chạy', async () => {
  const A = await wf(called())
  const k = `app:u2:${randomUUID()}`
  const [r1, r2] = await Promise.all([appStart(A, { ten: 'An' }, { dedupeKey: k }), appStart(A, { ten: 'An' }, { dedupeKey: k })])
  expect(r1.json.runId).toBe(r2.json.runId)
  expect(await runsOf(A)).toHaveLength(1)
})

test('bước ghi qua kết nối không có thẻ duyệt: lần chạy App nhiễm nên bước ghi bị NEEDS_APPROVAL, không gọi ra ngoài', async () => {
  const conn = S(CC, 'connector.call', 'Gửi báo giá', { connectorId: 'cn-mail', via: { kind: 'mine' }, op: 'send', opKind: 'write', args: { to: 'ketoan@ancu.example' } })
  const key = writeKeyOf({ connectorId: 'cn-mail', via: { kind: 'mine' }, op: 'send' })
  // Người bật đã đồng ý đúng thao tác này (không thì lỗi là thiếu đồng ý, không phải thiếu duyệt).
  const A = await wf(called([conn], [edge(CT, 'next', CC)]), { consent: { userId: 'u1', items: [{ key, sig: writeSig(key, conn) }] } })
  const r = await appStart(A, { ten: 'An' })
  expect(await stepOf(r.json.runId, CC)).toMatchObject({ status: 'failed', errorCode: 'NEEDS_APPROVAL' })
  expect((await runRow(r.json.runId)).status).toBe('failed')
})

test('App → A → bảng → B → bảng → C gọi A: A bị chặn vòng (chuỗi của lần chạy App mang A)', async () => {
  const t1 = await mkTable(), t2 = await mkTable()
  const A = await wf(called([write(t1)], [edge(CT, 'next', WR)]))
  const B = await wf(G([S(TRIG, 'trigger.table_row', 'Dòng mới', { tableId: t1.id, filters: [] }), write(t2)], [edge(TRIG, 'next', WR)]), { on: t1 })
  const C = await wf(G([S(TRIG, 'trigger.table_row', 'Dòng mới', { tableId: t2.id, filters: [] }), S(CALL, 'flow.call', 'Gọi A', { workflowId: A, inputs: { ten: 'vòng' } })], [edge(TRIG, 'next', CALL)]),
    { on: t2, children: { [CALL]: `v-${A}` } })
  const r = await appStart(A, { ten: 'An' })
  await pump()
  const a = await runsOf(A)
  expect(a).toHaveLength(1)
  expect(a[0]).toMatchObject({ id: r.json.runId, status: 'succeeded' })
  const [b] = await runsOf(B)
  expect(b).toMatchObject({ status: 'succeeded' })
  expect(b!.chain as Chain).toMatchObject({ id: (a[0]!.chain as Chain).id, path: [A, B] })
  const [c] = await runsOf(C)
  expect(c!.chain as Chain).toMatchObject({ path: [A, B, C] })
  expect(await stepOf(c!.id, CALL)).toMatchObject({ status: 'failed', errorCode: 'LOOP_BLOCKED' })
})
