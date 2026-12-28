// NC19: RLS, ràng buộc và xoá theo của 6 bảng workflow.
import { randomBytes } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, runMigrations, schema, withTenant, type Db } from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
const u1 = { userId: 'u1', orgId: 'o1' }, u2 = { userId: 'u2', orgId: 'o1' }, u3 = { userId: 'u3', orgId: 'o1' }
const err = async (p: Promise<unknown>) => { try { await p; return '' } catch (e) { return String((e as { cause?: { message?: string } })?.cause?.message ?? e) } }
const graph = { steps: [], edges: [] }

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl), a = createDb(t.appUrl); sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values([{ id: 'u1', name: 'Lan', email: 'u1@x.vn' }, { id: 'u2', name: 'Minh', email: 'u2@x.vn' }, { id: 'u3', name: 'Hà', email: 'u3@x.vn' }])
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values([{ id: 's1', orgId: 'o1', name: 'A', ownerId: 'u1' }, { id: 's2', orgId: 'o1', name: 'B', ownerId: 'u3' }])
  await sys.insert(schema.spaceMember).values([
    { spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }, { spaceId: 's1', userId: 'u2', orgId: 'o1', role: 'member' },
    { spaceId: 's2', userId: 'u3', orgId: 'o1', role: 'owner' }])
  await sys.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await sys.insert(schema.workflow).values([
    { id: 'w1', orgId: 'o1', spaceId: 's1', name: 'Duyệt đơn', draft: graph, createdBy: 'u1' },
    { id: 'w3', orgId: 'o1', spaceId: 's2', name: 'Việc của Hà', draft: graph, createdBy: 'u3' }])
})
afterAll(async () => { for (const e of ends) await e(); await t.drop() })

test('thành viên space thấy workflow, người space khác không thấy', async () => {
  const a = await withTenant(app, u1, (tx) => tx.select().from(schema.workflow))
  expect(a.map((w) => w.id)).toEqual(['w1'])
  expect(await withTenant(app, u3, (tx) => tx.select().from(schema.workflow))).toHaveLength(1)
  expect((await withTenant(app, u3, (tx) => tx.select().from(schema.workflow)))[0]!.id).toBe('w3')
})

test('thêm lần chạy: vào space mình được, vào space khác lỗi RLS', async () => {
  await withTenant(app, u2, (tx) => tx.insert(schema.workflowRun).values({ id: 'r1', orgId: 'o1', spaceId: 's1', workflowId: 'w1', mode: 'real', trigger: 'manual' }))
  await expect(withTenant(app, u2, (tx) => tx.insert(schema.workflowRun).values({ orgId: 'o1', spaceId: 's2', workflowId: 'w3', mode: 'real', trigger: 'manual' }))).rejects.toThrow()
  expect(await withTenant(app, u3, (tx) => tx.select().from(schema.workflowRun))).toEqual([])
})

test('ràng buộc check của run và step_run', async () => {
  expect(await err(sys.insert(schema.workflowRun).values({ orgId: 'o1', spaceId: 's1', workflowId: 'w1', mode: 'real', trigger: 'manual', status: 'la' }))).toMatch(/workflow_run_status_chk/)
  expect(await err(sys.insert(schema.workflowStepRun).values({ orgId: 'o1', spaceId: 's1', runId: 'r1', stepId: 's_a', seq: 1, status: 'waiting', waitReason: 'khac' }))).toMatch(/workflow_step_run_wait_chk/)
})

test('workflow_approval: aris_app chỉ đọc; workflow_event: aris_app không đụng được', async () => {
  await sys.insert(schema.workflowStepRun).values({ id: 'sr1', orgId: 'o1', spaceId: 's1', runId: 'r1', stepId: 's_a', seq: 1, status: 'waiting', waitReason: 'approval' })
  await expect(withTenant(app, u1, (tx) => tx.insert(schema.workflowApproval).values({ orgId: 'o1', spaceId: 's1', workflowId: 'w1', stepRunId: 'sr1', approvers: ['u1'], proposal: 'x', choices: [], expiresAt: new Date() }))).rejects.toThrow()
  await sys.insert(schema.workflowApproval).values({ id: 'ap1', orgId: 'o1', spaceId: 's1', workflowId: 'w1', stepRunId: 'sr1', approvers: ['u1'], proposal: 'x', choices: [{ key: 'approve', name: 'Duyệt' }], expiresAt: new Date() })
  expect(await withTenant(app, u1, (tx) => tx.select().from(schema.workflowApproval))).toHaveLength(1)
  expect(await withTenant(app, u3, (tx) => tx.select().from(schema.workflowApproval))).toHaveLength(0)
  await expect(withTenant(app, u1, (tx) => tx.update(schema.workflowApproval).set({ decision: 'approve' }))).rejects.toThrow()
  await sys.insert(schema.workflowEvent).values({ orgId: 'o1', spaceId: 's1', workflowId: 'w1', payload: 'x' })
  await expect(withTenant(app, u1, (tx) => tx.select().from(schema.workflowEvent))).rejects.toThrow()
  await expect(withTenant(app, u1, (tx) => tx.insert(schema.workflowEvent).values({ orgId: 'o1', spaceId: 's1', workflowId: 'w1', payload: 'x' }))).rejects.toThrow()
})

test('routine kind = workflow chèn được, kind lạ lỗi check', async () => {
  await sys.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Bot' })
  const base = { orgId: 'o1', spaceId: 's1', botId: 'b1', name: 'ẩn', instruction: 'x', trigger: { kind: 'webhook' }, timezone: 'Asia/Ho_Chi_Minh', createdBy: 'user:u1' }
  await sys.insert(schema.routine).values({ ...base, id: 'ro1', kind: 'workflow', workflowId: 'w1' })
  expect(await err(sys.insert(schema.routine).values({ ...base, kind: 'khac' }))).toMatch(/routine_kind_chk/)
})

test('NC25b: app_page_workflow chỉ đọc theo space; workflow_user_consent của riêng từng người; workflow_mail_* đóng với aris_app', async () => {
  await sys.insert(schema.bot).values({ id: 'bp', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Bot trang' })
  await sys.insert(schema.appPage).values({ id: 'pg1', orgId: 'o1', spaceId: 's1', botId: 'bp', slug: 'p', title: 'P' })
  await sys.insert(schema.appPageWorkflow).values({ pageId: 'pg1', workflowId: 'w1', key: 'gui', orgId: 'o1', spaceId: 's1' })
  expect(await withTenant(app, u2, (tx) => tx.select().from(schema.appPageWorkflow))).toHaveLength(1)
  expect(await withTenant(app, u3, (tx) => tx.select().from(schema.appPageWorkflow))).toHaveLength(0)
  await expect(withTenant(app, u1, (tx) => tx.delete(schema.appPageWorkflow))).rejects.toThrow()
  await withTenant(app, u2, (tx) => tx.insert(schema.workflowUserConsent).values({ workflowId: 'w1', userId: 'u2', orgId: 'o1', spaceId: 's1', items: [{ key: 'k', sig: null }] }))
  expect(await withTenant(app, u1, (tx) => tx.select().from(schema.workflowUserConsent))).toHaveLength(0)
  expect(await withTenant(app, u2, (tx) => tx.select().from(schema.workflowUserConsent))).toHaveLength(1)
  await expect(withTenant(app, u1, (tx) => tx.insert(schema.workflowUserConsent).values({ workflowId: 'w1', userId: 'u2', orgId: 'o1', spaceId: 's1', items: [] }))).rejects.toThrow()
  for (const tb of [schema.workflowMailCursor, schema.workflowMailSeen, schema.workflowMailSent]) await expect(withTenant(app, u1, (tx) => tx.select().from(tb))).rejects.toThrow()
})

test('xoá workflow xoá theo version, run, step_run, approval, event, routine ẩn', async () => {
  await sys.delete(schema.workflow).where(eq(schema.workflow.id, 'w1'))
  const n = async (tb: string) => Number((await sys.execute(sql.raw(`select count(*)::int as n from ${tb}`))).rows[0]!.n)
  for (const tb of ['workflow_run', 'workflow_step_run', 'workflow_approval', 'workflow_event', 'workflow_version']) expect(await n(tb)).toBe(0)
  expect(await sys.select().from(schema.routine).where(eq(schema.routine.id, 'ro1'))).toEqual([])
})

test('current_version_id trỏ version, xoá version thì về null', async () => {
  await sys.insert(schema.workflowVersion).values({ id: 'v1', orgId: 'o1', spaceId: 's2', workflowId: 'w3', version: 1, graph })
  await sys.update(schema.workflow).set({ currentVersionId: 'v1' }).where(eq(schema.workflow.id, 'w3'))
  await expect(sys.update(schema.workflow).set({ currentVersionId: 'khong-co' }).where(eq(schema.workflow.id, 'w3'))).rejects.toThrow()
  await sys.delete(schema.workflowVersion).where(eq(schema.workflowVersion.id, 'v1'))
  expect((await sys.select().from(schema.workflow).where(eq(schema.workflow.id, 'w3')))[0]!.currentVersionId).toBeNull()
})

test('xoá thẳng workflow có version và current_version_id đang trỏ chính nó: xoá được, version đi theo', async () => {
  await sys.insert(schema.workflow).values({ id: 'w4', orgId: 'o1', spaceId: 's2', name: 'Có bản', draft: graph, createdBy: 'u3' })
  await sys.insert(schema.workflowVersion).values([{ id: 'v4a', orgId: 'o1', spaceId: 's2', workflowId: 'w4', version: 1, graph }, { id: 'v4b', orgId: 'o1', spaceId: 's2', workflowId: 'w4', version: 2, graph }])
  await sys.update(schema.workflow).set({ currentVersionId: 'v4b' }).where(eq(schema.workflow.id, 'w4'))
  await sys.delete(schema.workflow).where(eq(schema.workflow.id, 'w4'))
  expect(await sys.select().from(schema.workflow).where(eq(schema.workflow.id, 'w4'))).toEqual([])
  expect(await sys.select().from(schema.workflowVersion).where(eq(schema.workflowVersion.workflowId, 'w4'))).toEqual([])
})

test('routine ẩn: mỗi workflow tối đa một routine chưa lưu trữ; lưu trữ rồi tạo lại được', async () => {
  const base = { orgId: 'o1', spaceId: 's1', botId: 'b1', name: 'ẩn', instruction: 'x', trigger: { kind: 'webhook' }, timezone: 'Asia/Ho_Chi_Minh', createdBy: 'user:u1', kind: 'workflow', workflowId: 'w5' }
  await sys.insert(schema.workflow).values({ id: 'w5', orgId: 'o1', spaceId: 's1', name: 'Một routine', draft: graph, createdBy: 'u1' })
  await sys.insert(schema.routine).values({ ...base, id: 'ro5a' })
  expect(await err(sys.insert(schema.routine).values({ ...base, id: 'ro5b' }))).toMatch(/routine_workflow_uidx/)
  await sys.update(schema.routine).set({ archivedAt: new Date() }).where(eq(schema.routine.id, 'ro5a'))
  await sys.insert(schema.routine).values({ ...base, id: 'ro5b' })
  // routine thường không có workflow_id thì không bị ràng buộc
  await sys.insert(schema.routine).values([{ ...base, id: 'ro6a', kind: 'routine', workflowId: null }, { ...base, id: 'ro6b', kind: 'routine', workflowId: null }])
})

// NC24: bản sao nháp có RLS như workflow_version; cột và giá trị mới.
test('chuẩn bị dữ liệu NC24', async () => {
  await sys.insert(schema.workflow).values({ id: 'w24', orgId: 'o1', spaceId: 's1', name: 'NC24', draft: graph, createdBy: 'u1' })
  await sys.insert(schema.workflowRun).values({ id: 'r24', orgId: 'o1', spaceId: 's1', workflowId: 'w24', mode: 'real', trigger: 'manual' })
})

test('workflow_draft_backup: thành viên space đọc được, người ngoài 0 dòng, aris_app không ghi được', async () => {
  await sys.insert(schema.workflowDraftBackup).values({ id: 'bk1', orgId: 'o1', spaceId: 's1', workflowId: 'w24', graph, revision: 1, botId: 'b1', byUserId: 'u1' })
  expect(await withTenant(app, u2, (tx) => tx.select().from(schema.workflowDraftBackup))).toHaveLength(1)
  expect(await withTenant(app, u3, (tx) => tx.select().from(schema.workflowDraftBackup))).toHaveLength(0)
  await expect(withTenant(app, u3, (tx) => tx.insert(schema.workflowDraftBackup).values({ orgId: 'o1', spaceId: 's1', workflowId: 'w24', graph, revision: 1, botId: 'b1', byUserId: 'u1' }))).rejects.toThrow()
  await expect(withTenant(app, u1, (tx) => tx.insert(schema.workflowDraftBackup).values({ orgId: 'o1', spaceId: 's1', workflowId: 'w24', graph, revision: 2, botId: 'b1', byUserId: 'u1' }))).rejects.toThrow()
  await expect(withTenant(app, u1, (tx) => tx.update(schema.workflowDraftBackup).set({ restoredAt: new Date() }))).rejects.toThrow()
  await expect(withTenant(app, u1, (tx) => tx.delete(schema.workflowDraftBackup))).rejects.toThrow()
})

test('wait_reason retry ghi được, giá trị lạ vẫn bị chặn; cột mới có mặc định null', async () => {
  await sys.insert(schema.workflowStepRun).values({ id: 'sr2', orgId: 'o1', spaceId: 's1', runId: 'r24', stepId: 's_b', seq: 2, status: 'waiting', waitReason: 'retry', retryLeft: 2 })
  expect(await err(sys.insert(schema.workflowStepRun).values({ orgId: 'o1', spaceId: 's1', runId: 'r24', stepId: 's_c', seq: 3, status: 'waiting', waitReason: 'lap' }))).toMatch(/workflow_step_run_wait_chk/)
  const [sr] = await sys.select().from(schema.workflowStepRun).where(eq(schema.workflowStepRun.id, 'sr2'))
  expect(sr!.retryLeft).toBe(2)
  const [r] = await sys.select().from(schema.workflowRun).where(eq(schema.workflowRun.id, 'r24'))
  expect([r!.taintSeq, r!.consent]).toEqual([null, null])
  const [w] = await sys.select().from(schema.workflow).where(eq(schema.workflow.id, 'w24'))
  expect([w!.alert, w!.consent]).toEqual([null, null])
  await sys.insert(schema.workflowStepRun).values({ id: 'sr3', orgId: 'o1', spaceId: 's1', runId: 'r24', stepId: 's_d', seq: 5, status: 'waiting', waitReason: 'approval' })
  await sys.insert(schema.workflowApproval).values({ id: 'ap24', orgId: 'o1', spaceId: 's1', workflowId: 'w24', stepRunId: 'sr3', approvers: ['u1'], proposal: 'x', choices: [], expiresAt: new Date() })
  const [ap] = await sys.select().from(schema.workflowApproval).where(eq(schema.workflowApproval.id, 'ap24'))
  expect(ap!.bindings).toBeNull()
})

test('xoá workflow kéo theo xoá bản sao nháp (FK cascade)', async () => {
  await sys.insert(schema.workflow).values({ id: 'w9', orgId: 'o1', spaceId: 's1', name: 'Tạm', draft: graph })
  await sys.insert(schema.workflowDraftBackup).values({ id: 'bk9', orgId: 'o1', spaceId: 's1', workflowId: 'w9', graph, revision: 1, botId: 'b1', byUserId: 'u1' })
  await sys.delete(schema.workflow).where(eq(schema.workflow.id, 'w9'))
  expect(await sys.select().from(schema.workflowDraftBackup).where(eq(schema.workflowDraftBackup.id, 'bk9'))).toEqual([])
})

test('NC25a: lần chạy con theo RLS của workflow_run; người ngoài space không thấy, không chèn con vào space khác; xoá gốc xoá con', async () => {
  const base = { orgId: 'o1', workflowId: 'w3', mode: 'real' as const, trigger: 'call' }
  await sys.insert(schema.workflowRun).values({ id: 'rg1', orgId: 'o1', spaceId: 's2', workflowId: 'w3', mode: 'real', trigger: 'manual' })
  await sys.insert(schema.workflowRun).values({ ...base, id: 'rc1', spaceId: 's2', parentRunId: 'rg1', parentStepId: 's_a', childKind: 'item', childIndex: 0, rootRunId: 'rg1', chain: { id: 'c', depth: 1, path: ['w3'] }, chainId: 'c' })
  expect((await withTenant(app, u3, (tx) => tx.select({ id: schema.workflowRun.id }).from(schema.workflowRun))).map((r) => r.id).sort()).toEqual(['rc1', 'rg1'])
  expect((await withTenant(app, u1, (tx) => tx.select({ id: schema.workflowRun.id }).from(schema.workflowRun))).map((r) => r.id)).not.toContain('rc1')
  // người ở space khác không chèn được con trỏ vào cha ở space không phải của mình
  await expect(withTenant(app, u1, (tx) => tx.insert(schema.workflowRun).values({ ...base, spaceId: 's2', parentRunId: 'rg1', parentStepId: 's_a', childKind: 'item', childIndex: 1, rootRunId: 'rg1' }))).rejects.toThrow()
  await sys.delete(schema.workflowRun).where(eq(schema.workflowRun.id, 'rg1'))
  expect(await sys.select().from(schema.workflowRun).where(eq(schema.workflowRun.id, 'rc1'))).toEqual([])
})
