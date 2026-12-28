// NC19: DB workflow: tạo, nháp, ghim, phiên bản, bật/tắt, routine ẩn.
import { randomBytes } from 'node:crypto'
import { and, eq, isNull } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import type { Graph } from '@aris/contracts/workflows'
import {
  archiveBot, archiveWorkflow, hasRowUpdateListener, createDb, createRoutine, createTable, createWorkflow, purgeBot, renameWorkflow, deleteWorkflow, disableWorkflowsOfPerson, getVersion, getWorkflow, listRoutines, listVersions, listWorkflows, newWrappedSpaceKey,
  publishWorkflowVersion, readPins, restoreToDraft, rotateFormCode, rotateWebhookKey, runMigrations, saveWorkflowDraft, savePins, schema, setEnabled, WorkflowError, workflowByForm, withTenant, type Db,
} from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
const u1 = { userId: 'u1', orgId: 'o1' }
const now = new Date('2026-12-01T10:00:00Z')
const as = <T>(f: (tx: Parameters<Parameters<typeof withTenant>[2]>[0]) => Promise<T>) => withTenant(app, u1, f)
const code = async (p: Promise<unknown>) => { try { await p; return '' } catch (e) { return e instanceof WorkflowError ? e.code : String(e) } }

const step = (id: string, kind: string, config: unknown, name = id) => ({ id, kind, name, config, pos: { x: 0, y: 0 } })
const graphOf = (trigger: ReturnType<typeof step>): Graph => ({
  steps: [trigger, step('s_aaaaaaa2', 'send.message', { to: 'member', userIds: ['u1'], text: 'Xong rồi' }, 'Báo')] as Graph['steps'],
  edges: [{ from: trigger.id, port: 'next', to: 's_aaaaaaa2' }],
})
const T = (id: string) => `s_aaaa${id}`
const sched = step(T('0001'), 'trigger.schedule', { schedule: { kind: 'schedule', every: 'day', at: '07:00' }, timezone: 'Asia/Ho_Chi_Minh' }, 'Lịch')
const hook = step(T('0002'), 'trigger.webhook', {}, 'Hook')
const form = step(T('0003'), 'trigger.form', { title: 'Đăng ký', intro: '', fields: [{ key: 'ten', label: 'Tên', type: 'text', required: true }], thanks: 'Cảm ơn' }, 'Biểu mẫu')

async function newWf(name: string, g?: Graph) {
  const w = await as((tx) => createWorkflow(tx, { orgId: 'o1', spaceId: 's1', userId: 'u1', name, graph: g }))
  return w
}
/** Đặt đồ (đã đúng) làm nháp rồi xuất bản. */
async function publish(id: string, g: Graph) {
  const w = await as((tx) => getWorkflow(tx, id))
  await as((tx) => saveWorkflowDraft(tx, { id, graph: g, revision: w.draftRevision }))
  return as((tx) => publishWorkflowVersion(tx, master, { id, userId: 'u1', note: null }))
}

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl), a = createDb(t.appUrl); sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values([{ id: 'u1', name: 'Lan', email: 'u1@x.vn' }, { id: 'u2', name: 'Minh', email: 'u2@x.vn' }])
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values([{ id: 's1', orgId: 'o1', name: 'A', ownerId: 'u1' }, { id: 's2', orgId: 'o1', name: 'Rỗng', ownerId: 'u1' }, { id: 's3', orgId: 'o1', name: 'Đầy', ownerId: 'u1' }])
  await sys.insert(schema.spaceMember).values([
    { spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }, { spaceId: 's1', userId: 'u2', orgId: 'o1', role: 'member' }, { spaceId: 's2', userId: 'u1', orgId: 'o1', role: 'owner' }, { spaceId: 's3', userId: 'u1', orgId: 'o1', role: 'owner' }])
  await sys.insert(schema.spaceKey).values([{ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') }, { spaceId: 's2', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's2') }, { spaceId: 's3', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's3') }])
  await sys.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris' })
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

test('tạo workflow có đồ mặc định một bước kích hoạt; cái thứ 101 thì LIMIT', async () => {
  const w = await newWf('Đầu tiên')
  expect(w).toMatchObject({ status: 'draft', draftRevision: 1, name: 'Đầu tiên', createdBy: 'u1' })
  expect(w.draft.steps).toHaveLength(1)
  expect(w.draft.steps[0]).toMatchObject({ kind: 'trigger.manual', name: 'Kích hoạt', pos: { x: 0, y: 0 } })
  await sys.insert(schema.workflow).values(Array.from({ length: 99 }, (_, i) => ({ orgId: 'o1', spaceId: 's3', name: `w${i}`, draft: { steps: [], edges: [] } })))
  await as((tx) => createWorkflow(tx, { orgId: 'o1', spaceId: 's3', userId: 'u1', name: 'thứ 100' }))
  expect(await code(as((tx) => createWorkflow(tx, { orgId: 'o1', spaceId: 's3', userId: 'u1', name: 'thứ 101' })))).toBe('LIMIT')
  expect(await code(as((tx) => getWorkflow(tx, 'khong-co')))).toBe('NOT_FOUND')
})

test('saveWorkflowDraft: revision đúng tăng 1, revision cũ thì STALE', async () => {
  const w = await newWf('Nháp')
  expect(await as((tx) => saveWorkflowDraft(tx, { id: w.id, graph: graphOf(sched), revision: 1 }))).toEqual({ revision: 2 })
  expect(await code(as((tx) => saveWorkflowDraft(tx, { id: w.id, graph: graphOf(sched), revision: 1 })))).toBe('STALE')
  expect(await code(as((tx) => saveWorkflowDraft(tx, { id: 'khong-co', graph: graphOf(sched), revision: 1 })))).toBe('NOT_FOUND')
  expect((await as((tx) => getWorkflow(tx, w.id))).draft.steps).toHaveLength(2)
  const nhieu = { steps: Array.from({ length: 61 }, (_, i) => step(`s_bbbb${String(i).padStart(4, '0')}`, 'logic.if', {})), edges: [] } as Graph
  expect(await code(as((tx) => saveWorkflowDraft(tx, { id: w.id, graph: nhieu, revision: 2 })))).toBe('LIMIT')
})

test('savePins mã hoá, bước 70 KB thì LIMIT, readPins trả lại đúng', async () => {
  const w = await newWf('Ghim')
  const sid = w.draft.steps[0]!.id
  await as((tx) => savePins(tx, master, { id: w.id, pins: { [sid]: { ten: 'Nguyễn Văn Đặc biệt' } } }))
  const [raw] = await sys.select({ p: schema.workflow.draftPins }).from(schema.workflow).where(eq(schema.workflow.id, w.id))
  expect(raw!.p).toBeTruthy()
  expect(raw!.p).not.toContain('Đặc biệt')
  expect(raw!.p).not.toContain('Nguyễn')
  const row = await as((tx) => getWorkflow(tx, w.id))
  expect(await as((tx) => readPins(tx, master, row))).toEqual({ [sid]: { ten: 'Nguyễn Văn Đặc biệt' } })
  expect(await code(as((tx) => savePins(tx, master, { id: w.id, pins: { [sid]: 'x'.repeat(70 * 1024) } })))).toBe('LIMIT')
  expect(await as((tx) => readPins(tx, master, { ...row, draftPins: null }))).toEqual({})
})

test('publishWorkflowVersion: đồ lỗi INVALID kèm issues; đồ đúng ra version 1 rồi 2', async () => {
  const w = await newWf('Xuất bản')
  const bad = { steps: [step(T('0001'), 'logic.if', { conditions: [] })], edges: [] } as Graph
  await as((tx) => saveWorkflowDraft(tx, { id: w.id, graph: bad, revision: 1 }))
  const e = await as((tx) => publishWorkflowVersion(tx, master, { id: w.id, userId: 'u1', note: null })).catch((x) => x)
  expect(e).toBeInstanceOf(WorkflowError)
  expect(e.code).toBe('INVALID')
  expect(e.data.issues[0].code).toBeTruthy()
  const v1 = await publish(w.id, graphOf(sched))
  expect(v1.version).toBe(1)
  const v2 = await as((tx) => publishWorkflowVersion(tx, master, { id: w.id, userId: 'u1', note: 'Bản hai' }))
  expect(v2.version).toBe(2)
  expect((await as((tx) => getWorkflow(tx, w.id))).currentVersionId).toBe(v2.versionId)
  const list = await as((tx) => listVersions(tx, w.id))
  expect(list.map((v) => [v.version, v.note, v.publishedBy])).toEqual([[2, 'Bản hai', 'u1'], [1, null, 'u1']])
  expect((await as((tx) => getVersion(tx, v1.versionId))).graph.steps).toHaveLength(2)
})

test('giữ 50 bản mới nhất, bản cũ có run trỏ tới thì giữ lại', async () => {
  const w = await newWf('Nhiều bản')
  await publish(w.id, graphOf(sched))
  const [v1] = await sys.select().from(schema.workflowVersion).where(eq(schema.workflowVersion.workflowId, w.id))
  await sys.insert(schema.workflowRun).values({ orgId: 'o1', spaceId: 's1', workflowId: w.id, versionId: v1!.id, mode: 'real', trigger: 'manual' })
  for (let i = 0; i < 52; i++) await as((tx) => publishWorkflowVersion(tx, master, { id: w.id, userId: 'u1', note: null }))
  const vs = (await as((tx) => listVersions(tx, w.id))).map((v) => v.version)
  expect(vs).toHaveLength(51)
  expect(vs[0]).toBe(53)
  expect(vs).toContain(1)
  expect(vs).not.toContain(2)
  expect(vs).not.toContain(3)
  expect(vs).toContain(4)
})

test('setEnabled: chưa có phiên bản thì INVALID', async () => {
  const w = await newWf('Chưa xuất bản')
  expect(await code(as((tx) => setEnabled(tx, master, { id: w.id, on: true, userId: 'u1', now })))).toBe('INVALID')
})

test('kích hoạt lịch: routine ẩn kind workflow, nextRunAt có giá trị, không lọt danh sách routine thường; tắt thì enabled=false', async () => {
  const w = await newWf('Theo lịch')
  await publish(w.id, graphOf(sched))
  const r = await as((tx) => setEnabled(tx, master, { id: w.id, on: true, userId: 'u1', now }))
  expect(r.routineId).toBeTruthy(); expect(r.webhookKey).toBeNull(); expect(r.formCode).toBeNull()
  const [ro] = await sys.select().from(schema.routine).where(eq(schema.routine.id, r.routineId!))
  expect(ro).toMatchObject({ kind: 'workflow', workflowId: w.id, name: `workflow:${w.id}`, botId: 'b1', enabled: true, createdBy: 'user:u1', userId: 'u1', timezone: 'Asia/Ho_Chi_Minh' })
  expect(ro!.nextRunAt).not.toBeNull()
  expect(ro!.trigger).toMatchObject({ kind: 'schedule', every: 'day', at: '07:00' })
  expect(ro!.instruction).not.toBe('')
  expect(await as((tx) => listRoutines(tx, master, { spaceId: 's1' }))).toEqual([])
  expect(await as((tx) => getWorkflow(tx, w.id))).toMatchObject({ status: 'on', runAs: 'u1', failStreak: 0 })
  await as((tx) => setEnabled(tx, master, { id: w.id, on: false, userId: 'u1', now }))
  const [off] = await sys.select().from(schema.routine).where(eq(schema.routine.id, r.routineId!))
  expect(off).toMatchObject({ enabled: false, nextRunAt: null })
  expect((await as((tx) => getWorkflow(tx, w.id))).status).toBe('off')
  // Bật lại dùng lại đúng routine ẩn đó
  expect((await as((tx) => setEnabled(tx, master, { id: w.id, on: true, userId: 'u1', now }))).routineId).toBe(r.routineId)
})

test('webhook trả khoá một lần; xoay khoá cho khoá mới', async () => {
  const w = await newWf('Móc')
  await publish(w.id, graphOf(hook))
  const r = await as((tx) => setEnabled(tx, master, { id: w.id, on: true, userId: 'u1', now }))
  expect(r.webhookKey).toMatch(/^[A-Za-z0-9_-]{43}$/)
  const [ro] = await sys.select().from(schema.routine).where(eq(schema.routine.id, r.routineId!))
  expect(ro).toMatchObject({ trigger: { kind: 'webhook' }, nextRunAt: null })
  expect(ro!.webhookKeyHash).toBeTruthy()
  expect((await as((tx) => setEnabled(tx, master, { id: w.id, on: false, userId: 'u1', now }))).webhookKey).toBeNull()
  expect((await as((tx) => setEnabled(tx, master, { id: w.id, on: true, userId: 'u1', now }))).webhookKey).toBeNull()
  const k2 = await as((tx) => rotateWebhookKey(tx, master, w.id))
  expect(k2.key).not.toBe(r.webhookKey)
})

test('biểu mẫu có formCode 22 ký tự, workflowByForm chỉ trả khi đang bật, xoay mã thì mã cũ hết dùng', async () => {
  const w = await newWf('Biểu mẫu')
  await publish(w.id, graphOf(form))
  const r = await as((tx) => setEnabled(tx, master, { id: w.id, on: true, userId: 'u1', now }))
  expect(r.routineId).toBeNull()
  expect(r.formCode).toMatch(/^[A-Za-z0-9_-]{22}$/)
  expect((await workflowByForm(sys, r.formCode!))?.id).toBe(w.id)
  expect((await workflowByForm(sys, r.formCode!))?.graph.steps).toHaveLength(2)
  const n = await as((tx) => rotateFormCode(tx, w.id))
  expect(n.formCode).not.toBe(r.formCode)
  expect(await workflowByForm(sys, r.formCode!)).toBeNull()
  expect((await workflowByForm(sys, n.formCode))?.id).toBe(w.id)
  await as((tx) => setEnabled(tx, master, { id: w.id, on: false, userId: 'u1', now }))
  expect(await workflowByForm(sys, n.formCode)).toBeNull()
  expect(await workflowByForm(sys, 'khong-co')).toBeNull()
})

test('đổi kích hoạt từ lịch sang biểu mẫu rồi xuất bản khi đang bật: routine cũ bị lưu trữ', async () => {
  const w = await newWf('Đổi kiểu')
  await publish(w.id, graphOf(sched))
  const r = await as((tx) => setEnabled(tx, master, { id: w.id, on: true, userId: 'u1', now }))
  await publish(w.id, graphOf(form))
  const [ro] = await sys.select().from(schema.routine).where(eq(schema.routine.id, r.routineId!))
  expect(ro!.archivedAt).not.toBeNull()
  expect(ro).toMatchObject({ enabled: false, nextRunAt: null })
  expect(await sys.select().from(schema.routine).where(and(eq(schema.routine.workflowId, w.id), isNull(schema.routine.archivedAt)))).toEqual([])
  expect((await as((tx) => getWorkflow(tx, w.id))).formCode).toMatch(/^[A-Za-z0-9_-]{22}$/)
})

test('đang bật mà xuất bản đồ lịch khác thì routine ẩn cập nhật lịch tại chỗ', async () => {
  const w = await newWf('Đổi lịch')
  await publish(w.id, graphOf(sched))
  const r = await as((tx) => setEnabled(tx, master, { id: w.id, on: true, userId: 'u1', now }))
  await publish(w.id, graphOf(step(T('0001'), 'trigger.schedule', { schedule: { kind: 'schedule', every: 'hour' }, timezone: 'Asia/Ho_Chi_Minh' }, 'Lịch')))
  const rows = await sys.select().from(schema.routine).where(eq(schema.routine.workflowId, w.id))
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({ id: r.routineId, enabled: true })
  expect(rows[0]!.trigger).toMatchObject({ every: 'hour' })
})

test('không có bot trong space thì kích hoạt lịch bị INVALID; bot.task chọn bot giữ chỗ', async () => {
  const w = await as((tx) => createWorkflow(tx, { orgId: 'o1', spaceId: 's2', userId: 'u1', name: 'Không bot' }))
  const g = graphOf(sched)
  await as((tx) => saveWorkflowDraft(tx, { id: w.id, graph: g, revision: 1 }))
  await as((tx) => publishWorkflowVersion(tx, master, { id: w.id, userId: 'u1', note: null }))
  const e = await as((tx) => setEnabled(tx, master, { id: w.id, on: true, userId: 'u1', now })).catch((x) => x)
  expect(e).toMatchObject({ code: 'INVALID', message: 'Space cần ít nhất một bot để chạy theo lịch' })
  await sys.insert(schema.bot).values({ id: 'b2', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Bé Na' })
  const w2 = await newWf('Có bot.task')
  const g2: Graph = { steps: [...graphOf(sched).steps, step('s_aaaaaaa3', 'bot.task', { botId: 'b2', instruction: 'Làm đi', fields: [], timeoutMin: 60 }, 'Bot')] as Graph['steps'], edges: [{ from: T('0001'), port: 'next', to: 's_aaaaaaa3' }, { from: 's_aaaaaaa3', port: 'done', to: 's_aaaaaaa2' }] }
  await publish(w2.id, g2)
  const r = await as((tx) => setEnabled(tx, master, { id: w2.id, on: true, userId: 'u1', now }))
  expect((await sys.select().from(schema.routine).where(eq(schema.routine.id, r.routineId!)))[0]!.botId).toBe('b2')
})

test('disableWorkflowsOfPerson tắt workflow có runAs là người đó (và routine ẩn)', async () => {
  const a = await newWf('Của Lan'); const b = await newWf('Của Minh')
  await publish(a.id, graphOf(sched)); await publish(b.id, graphOf(sched))
  const ra = await as((tx) => setEnabled(tx, master, { id: a.id, on: true, userId: 'u1', now }))
  await as((tx) => setEnabled(tx, master, { id: b.id, on: true, userId: 'u2', now }))
  const { off: ids } = await as((tx) => disableWorkflowsOfPerson(tx, { spaceId: 's1', userId: 'u2' }))
  expect(ids).toEqual([b.id])
  expect((await as((tx) => getWorkflow(tx, b.id))).status).toBe('off')
  expect((await as((tx) => getWorkflow(tx, a.id))).status).toBe('on')
  expect((await sys.select().from(schema.routine).where(eq(schema.routine.workflowId, b.id)))[0]).toMatchObject({ enabled: false, nextRunAt: null })
  expect((await sys.select().from(schema.routine).where(eq(schema.routine.id, ra.routineId!)))[0]!.enabled).toBe(true)
})

test('restoreToDraft chép đồ phiên bản vào nháp, revision lệch thì STALE', async () => {
  const w = await newWf('Khôi phục')
  const v1 = await publish(w.id, graphOf(sched))
  const cur = await as((tx) => getWorkflow(tx, w.id))
  await as((tx) => saveWorkflowDraft(tx, { id: w.id, graph: { steps: [], edges: [] }, revision: cur.draftRevision }))
  const now2 = await as((tx) => getWorkflow(tx, w.id))
  expect(await code(as((tx) => restoreToDraft(tx, { id: w.id, versionId: v1.versionId, revision: cur.draftRevision })))).toBe('STALE')
  const r = await as((tx) => restoreToDraft(tx, { id: w.id, versionId: v1.versionId, revision: now2.draftRevision }))
  expect(r.revision).toBe(now2.draftRevision + 1)
  expect((await as((tx) => getWorkflow(tx, w.id))).draft).toEqual(graphOf(sched))
  const other = await newWf('Khác')
  expect(await code(as((tx) => restoreToDraft(tx, { id: other.id, versionId: v1.versionId, revision: 1 })))).toBe('NOT_FOUND')
})

test('listWorkflows: lần chạy gần nhất và số lần chạy thật 7 ngày; lưu trữ ra khỏi danh sách; xoá workflow đang bật vẫn được', async () => {
  const a = await newWf('Có chạy'); const old = new Date(Date.now() - 10 * 24 * 3600_000)
  await sys.insert(schema.workflowRun).values([
    { id: 'lr1', orgId: 'o1', spaceId: 's1', workflowId: a.id, mode: 'real', trigger: 'manual', status: 'succeeded', createdAt: old },
    { id: 'lr2', orgId: 'o1', spaceId: 's1', workflowId: a.id, mode: 'real', trigger: 'manual', status: 'failed' },
    { id: 'lr3', orgId: 'o1', spaceId: 's1', workflowId: a.id, mode: 'test', trigger: 'manual', status: 'succeeded' }])
  const l = (await as((tx) => listWorkflows(tx, { spaceId: 's1' }))).find((x) => x.id === a.id)!
  expect(l.runs7d).toBe(1)
  expect(l.lastRun).toMatchObject({ id: 'lr2', status: 'failed' })
  const none = (await as((tx) => listWorkflows(tx, { spaceId: 's1' }))).find((x) => x.name === 'Nháp')!
  expect(none).toMatchObject({ runs7d: 0, lastRun: null })
  await as((tx) => archiveWorkflow(tx, { id: a.id, now }))
  expect((await as((tx) => listWorkflows(tx, { spaceId: 's1' }))).some((x) => x.id === a.id)).toBe(false)
  expect((await as((tx) => listWorkflows(tx, { spaceId: 's1', archived: true }))).map((x) => x.id)).toEqual([a.id])
})

test('xoá workflow đã xuất bản và đang bật: version, routine ẩn xoá theo', async () => {
  const w = await newWf('Sẽ xoá')
  await publish(w.id, graphOf(sched))
  const r = await as((tx) => setEnabled(tx, master, { id: w.id, on: true, userId: 'u1', now }))
  await as((tx) => deleteWorkflow(tx, w.id))
  expect(await code(as((tx) => getWorkflow(tx, w.id)))).toBe('NOT_FOUND')
  expect(await sys.select().from(schema.workflowVersion).where(eq(schema.workflowVersion.workflowId, w.id))).toEqual([])
  expect(await sys.select().from(schema.routine).where(eq(schema.routine.id, r.routineId!))).toEqual([])
  expect(await code(as((tx) => deleteWorkflow(tx, w.id)))).toBe('NOT_FOUND')
})

// ---------- Vòng sửa 1 ----------
const hookWf = () => graphOf(hook)
const pub = (id: string) => as((tx) => publishWorkflowVersion(tx, master, { id, userId: 'u1', note: null }))

test('R11: đang bật mà xuất bản đổi lịch → webhook thì trả khoá một lần; webhook → lịch → webhook cấp khoá mới', async () => {
  const w = await newWf('Lịch sang móc')
  await publish(w.id, graphOf(sched))
  await as((tx) => setEnabled(tx, master, { id: w.id, on: true, userId: 'u1', now }))
  const p1 = await publish(w.id, hookWf())
  expect(p1.webhookKey).toMatch(/^[A-Za-z0-9_-]{43}$/)
  expect((await pub(w.id)).webhookKey).toBeNull() // xuất bản lại cùng webhook: giữ khoá cũ
  const [r1] = await sys.select().from(schema.routine).where(eq(schema.routine.workflowId, w.id))
  expect(r1!.webhookKeyHash).toBeTruthy()
  await publish(w.id, graphOf(sched))
  const [r2] = await sys.select().from(schema.routine).where(eq(schema.routine.workflowId, w.id))
  expect(r2).toMatchObject({ webhookKeyHash: null, trigger: { kind: 'schedule' } })
  const p3 = await publish(w.id, hookWf())
  expect(p3.webhookKey).toMatch(/^[A-Za-z0-9_-]{43}$/)
  expect(p3.webhookKey).not.toBe(p1.webhookKey)
})

test('rotateWebhookKey trên workflow lịch → INVALID', async () => {
  const w = await newWf('Lịch không móc')
  await publish(w.id, graphOf(sched))
  await as((tx) => setEnabled(tx, master, { id: w.id, on: true, userId: 'u1', now }))
  expect(await code(as((tx) => rotateWebhookKey(tx, master, w.id)))).toBe('INVALID')
  const nokick = await newWf('Chưa có routine')
  expect(await code(as((tx) => rotateWebhookKey(tx, master, nokick.id)))).toBe('INVALID')
})

test('rotateWebhookKey trên workflow đã lưu trữ → CONFLICT', async () => {
  const w = await newWf('Móc rồi lưu trữ')
  await publish(w.id, hookWf())
  await as((tx) => setEnabled(tx, master, { id: w.id, on: true, userId: 'u1', now }))
  await as((tx) => archiveWorkflow(tx, { id: w.id, now }))
  expect(await code(as((tx) => rotateWebhookKey(tx, master, w.id)))).toBe('CONFLICT')
})

test('trigger.table_row: tạo routine ẩn có tableId; bảng space khác → INVALID', async () => {
  const A = 'user:u1'
  const mine = await as((tx) => createTable(tx, { orgId: 'o1', spaceId: 's1', name: 'Đơn', actor: A }))
  const other = await withTenant(app, u1, (tx) => createTable(tx, { orgId: 'o1', spaceId: 's2', name: 'Bảng khác', actor: A }))
  const row = (id: string) => step(T('0004'), 'trigger.table_row', { tableId: id, filters: [] }, 'Dòng mới')
  const w = await newWf('Dòng mới')
  await publish(w.id, graphOf(row(mine.id)))
  const r = await as((tx) => setEnabled(tx, master, { id: w.id, on: true, userId: 'u1', now }))
  const [ro] = await sys.select().from(schema.routine).where(eq(schema.routine.id, r.routineId!))
  expect(ro).toMatchObject({ kind: 'workflow', trigger: { kind: 'table_row', tableId: mine.id }, nextRunAt: null, enabled: true })
  expect(r.webhookKey).toBeNull()
  const w2 = await newWf('Dòng space khác')
  await publish(w2.id, graphOf(row(other.id)))
  const e = await as((tx) => setEnabled(tx, master, { id: w2.id, on: true, userId: 'u1', now })).catch((x) => x)
  expect(e).toBeInstanceOf(WorkflowError)
  expect(e.code).toBe('INVALID')
})

test('NC25b: trigger.table_row ghi on/watch vào routine ẩn (hasRowUpdateListener thấy); mặc định thì không ghi', async () => {
  const mine = await as((tx) => createTable(tx, { orgId: 'o1', spaceId: 's1', name: 'Đơn theo dõi', actor: 'user:u1' }))
  const w = await newWf('Dòng sửa')
  await publish(w.id, graphOf(step(T('0004'), 'trigger.table_row', { tableId: mine.id, filters: [], on: 'both', watch: ['c_a', 'c_b'] }, 'Dòng')))
  const r = await as((tx) => setEnabled(tx, master, { id: w.id, on: true, userId: 'u1', now }))
  const [ro] = await sys.select().from(schema.routine).where(eq(schema.routine.id, r.routineId!))
  expect(ro!.trigger).toMatchObject({ kind: 'table_row', tableId: mine.id, on: 'both', watch: ['c_a', 'c_b'] })
  expect(await sys.transaction((tx) => hasRowUpdateListener(tx, { id: mine.id, spaceId: 's1' }))).toBe(true)
  const w2 = await newWf('Dòng mới thường')
  const mine2 = await as((tx) => createTable(tx, { orgId: 'o1', spaceId: 's1', name: 'Đơn thường', actor: 'user:u1' }))
  await publish(w2.id, graphOf(step(T('0004'), 'trigger.table_row', { tableId: mine2.id, filters: [] }, 'Dòng')))
  const r2 = await as((tx) => setEnabled(tx, master, { id: w2.id, on: true, userId: 'u1', now }))
  const [ro2] = await sys.select().from(schema.routine).where(eq(schema.routine.id, r2.routineId!))
  expect(ro2!.trigger).toEqual({ kind: 'table_row', tableId: mine2.id, filters: [] })
  expect(await sys.transaction((tx) => hasRowUpdateListener(tx, { id: mine2.id, spaceId: 's1' }))).toBe(false)
})

test('lưu trữ workflow tắt routine ẩn, lần hai không đổi gì; workflow đã lưu trữ thì sửa/ghim/đổi tên/xuất bản/bật → CONFLICT', async () => {
  const w = await newWf('Sẽ lưu trữ')
  await publish(w.id, graphOf(sched))
  const r = await as((tx) => setEnabled(tx, master, { id: w.id, on: true, userId: 'u1', now }))
  await as((tx) => archiveWorkflow(tx, { id: w.id, now }))
  expect((await sys.select().from(schema.routine).where(eq(schema.routine.id, r.routineId!)))[0]).toMatchObject({ enabled: false, nextRunAt: null })
  const a1 = (await as((tx) => getWorkflow(tx, w.id))).archivedAt
  await as((tx) => archiveWorkflow(tx, { id: w.id, now: new Date(now.getTime() + 1000) }))
  expect((await as((tx) => getWorkflow(tx, w.id))).archivedAt).toEqual(a1)
  expect(await code(as((tx) => archiveWorkflow(tx, { id: 'khong-co', now })))).toBe('NOT_FOUND')
  const cur = await as((tx) => getWorkflow(tx, w.id))
  expect(await code(as((tx) => saveWorkflowDraft(tx, { id: w.id, graph: graphOf(sched), revision: cur.draftRevision })))).toBe('CONFLICT')
  expect(await code(as((tx) => savePins(tx, master, { id: w.id, pins: {} })))).toBe('CONFLICT')
  expect(await code(as((tx) => renameWorkflow(tx, { id: w.id, name: 'Mới' })))).toBe('CONFLICT')
  expect(await code(pub(w.id))).toBe('CONFLICT')
  expect(await code(as((tx) => setEnabled(tx, master, { id: w.id, on: true, userId: 'u1', now })))).toBe('CONFLICT')
  expect(await code(as((tx) => renameWorkflow(tx, { id: 'khong-co', name: 'x' })))).toBe('NOT_FOUND')
})

test('savePins bỏ ghim của bước không có trong nháp', async () => {
  const w = await newWf('Ghim lạ')
  const id = w.draft.steps[0]!.id
  await as((tx) => savePins(tx, master, { id: w.id, pins: { [id]: { a: 1 }, s_khongco1: { b: 2 } } }))
  expect(await as((tx) => getWorkflow(tx, w.id).then((r) => readPins(tx, master, r)))).toEqual({ [id]: { a: 1 } })
})

test('rotateFormCode khi kích hoạt hiện hành không phải biểu mẫu → INVALID; setEnabled(off) trả formCode null khi không phải biểu mẫu', async () => {
  const w = await newWf('Biểu mẫu rồi lịch')
  await publish(w.id, graphOf(form))
  const on = await as((tx) => setEnabled(tx, master, { id: w.id, on: true, userId: 'u1', now }))
  expect((await as((tx) => setEnabled(tx, master, { id: w.id, on: false, userId: 'u1', now }))).formCode).toBe(on.formCode)
  await publish(w.id, graphOf(sched))
  expect((await as((tx) => getWorkflow(tx, w.id))).formCode).toBe(on.formCode) // mã cũ còn trong cột
  expect((await as((tx) => setEnabled(tx, master, { id: w.id, on: false, userId: 'u1', now }))).formCode).toBeNull()
  expect(await code(as((tx) => rotateFormCode(tx, w.id)))).toBe('INVALID')
  expect(await workflowByForm(sys, on.formCode!)).toBeNull()
})

test('I3: routine ẩn không tính vào hạn mức 50 routine đang bật của bot', async () => {
  await sys.insert(schema.bot).values({ id: 'b3', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Bận' })
  const ids = Array.from({ length: 50 }, (_, i) => `hw${i}`)
  await sys.insert(schema.workflow).values(ids.map((id) => ({ id, orgId: 'o1', spaceId: 's1', name: id, draft: { steps: [], edges: [] }, archivedAt: now })))
  await sys.insert(schema.routine).values(ids.map((id) => ({
    id: `hr-${id}`, orgId: 'o1', spaceId: 's1', botId: 'b3', name: `workflow:${id}`, instruction: 'x', trigger: { kind: 'webhook' }, timezone: 'Asia/Ho_Chi_Minh',
    createdBy: 'user:u1', kind: 'workflow', workflowId: id })))
  const r = await as((tx) => createRoutine(tx, master, { spaceId: 's1', botId: 'b3', name: 'thường', instruction: 'x', trigger: { kind: 'webhook' }, createdBy: 'user:u1' }))
  expect(r.enabled).toBe(true)
})

test('R13: disableWorkflowsOfPerson đặt run_as null, kể cả workflow đang tắt; giá trị trả chỉ gồm workflow vừa chuyển từ bật sang tắt', async () => {
  const on = await newWf('Đang bật'); const off = await newWf('Đang tắt')
  await publish(on.id, graphOf(sched)); await publish(off.id, graphOf(sched))
  await as((tx) => setEnabled(tx, master, { id: on.id, on: true, userId: 'u2', now }))
  await as((tx) => setEnabled(tx, master, { id: off.id, on: true, userId: 'u2', now }))
  await as((tx) => setEnabled(tx, master, { id: off.id, on: false, userId: 'u2', now }))
  const { off: ids, dropped } = await as((tx) => disableWorkflowsOfPerson(tx, { spaceId: 's1', userId: 'u2' }))
  expect(ids).toContain(on.id); expect(ids).not.toContain(off.id)
  // N3: `dropped` lấy từ RETURNING của chính câu bỏ run_as, nên gồm cả workflow đang tắt và không bỏ sót workflow vừa gán run_as
  expect(dropped).toEqual(expect.arrayContaining([on.id, off.id]))
  for (const id of [on.id, off.id]) expect(await as((tx) => getWorkflow(tx, id))).toMatchObject({ status: 'off', runAs: null })
  expect(await sys.select().from(schema.workflow).where(and(eq(schema.workflow.spaceId, 's1'), eq(schema.workflow.runAs, 'u2')))).toEqual([])
})

test('R12: archiveBot không tắt routine ẩn; purgeBot chuyển routine ẩn sang bot sống cũ nhất khác, hết bot thì lưu trữ routine và tắt workflow', async () => {
  await sys.insert(schema.space).values([{ id: 's4', orgId: 'o1', name: 'Hai bot', ownerId: 'u1' }, { id: 's5', orgId: 'o1', name: 'Một bot', ownerId: 'u1' }])
  await sys.insert(schema.spaceMember).values([{ spaceId: 's4', userId: 'u1', orgId: 'o1', role: 'owner' }, { spaceId: 's5', userId: 'u1', orgId: 'o1', role: 'owner' }])
  await sys.insert(schema.spaceKey).values([{ spaceId: 's4', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's4') }, { spaceId: 's5', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's5') }])
  const t0 = Date.now()
  await sys.insert(schema.bot).values([
    { id: 'c1', orgId: 'o1', spaceId: 's4', ownerId: 'u1', name: 'C1', createdAt: new Date(t0 - 3000) },
    { id: 'c2', orgId: 'o1', spaceId: 's4', ownerId: 'u1', name: 'C2', createdAt: new Date(t0 - 2000) },
    { id: 'c3', orgId: 'o1', spaceId: 's4', ownerId: 'u1', name: 'C3', createdAt: new Date(t0 - 1000) },
    { id: 'd1', orgId: 'o1', spaceId: 's5', ownerId: 'u1', name: 'D1' }])
  const mk = async (spaceId: string, name: string) => {
    const w = await as((tx) => createWorkflow(tx, { orgId: 'o1', spaceId, userId: 'u1', name }))
    await publish(w.id, graphOf(sched))
    return { id: w.id, routineId: (await as((tx) => setEnabled(tx, master, { id: w.id, on: true, userId: 'u1', now }))).routineId! }
  }
  const a = await mk('s4', 'Ở s4'); const b = await mk('s5', 'Ở s5')
  const rt = async (id: string) => (await sys.select().from(schema.routine).where(eq(schema.routine.id, id)))[0]!
  expect((await rt(a.routineId)).botId).toBe('c1')
  // lưu trữ đúng bot đang giữ routine ẩn (c1): routine vẫn bật, vẫn trỏ c1
  expect(await sys.transaction((tx) => archiveBot(tx, 'c1'))).toBe(true)
  expect(await rt(a.routineId)).toMatchObject({ enabled: true, botId: 'c1', archivedAt: null })
  expect((await as((tx) => getWorkflow(tx, a.id))).status).toBe('on')
  // purge c1: bot sống cũ nhất còn lại là c2 (c1 đã lưu trữ, c2 sống)
  await sys.transaction((tx) => purgeBot(tx, 'c1'))
  expect(await rt(a.routineId)).toMatchObject({ botId: 'c2', enabled: true, archivedAt: null })
  expect((await as((tx) => getWorkflow(tx, a.id))).status).toBe('on')
  // purge bot cuối của s5: routine ẩn lưu trữ, workflow tắt
  await sys.transaction((tx) => purgeBot(tx, 'd1'))
  const rb = await rt(b.routineId)
  expect(rb.archivedAt).not.toBeNull(); expect(rb).toMatchObject({ enabled: false, nextRunAt: null })
  expect((await as((tx) => getWorkflow(tx, b.id))).status).toBe('off')
})

test('N4: archiveWorkflow trả true lần đầu, false khi lưu trữ lặp', async () => {
  const w = await newWf('Lưu trữ hai lần')
  expect(await as((tx) => archiveWorkflow(tx, { id: w.id, now }))).toBe(true)
  expect(await as((tx) => archiveWorkflow(tx, { id: w.id, now }))).toBe(false)
})
