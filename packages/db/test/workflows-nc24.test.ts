// NC24: bản sao nháp (saveBackup/listBackups/restoreBackup), AAD bindings, dọn khi xoá workflow.
import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import type { Graph } from '@aris/contracts/workflows'
import {
  createDb, createWorkflow, deleteWorkflow, getWorkflow, listBackups, newWrappedSpaceKey, restoreBackup, runMigrations, saveBackup, saveWorkflowDraft, schema, WorkflowError, wfAad, withTenant, type Db,
} from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
const u1 = { userId: 'u1', orgId: 'o1' }
const code = async (p: Promise<unknown>) => { try { await p; return '' } catch (e) { return e instanceof WorkflowError ? e.code : String(e) } }
const gOf = (n: number): Graph => ({ steps: [{ id: `s_aaaa000${n}`, kind: 'trigger.manual', name: `Bước ${n}`, config: { fields: [] }, pos: { x: 0, y: 0 } }], edges: [] } as Graph)

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl), a = createDb(t.appUrl); sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values({ id: 'u1', name: 'Lan', email: 'u1@x.vn' })
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'A', ownerId: 'u1' })
  await sys.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' })
  await sys.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
})
afterAll(async () => { for (const e of ends) await e(); await t.drop() })

const mk = (name: string) => withTenant(app, u1, (tx) => createWorkflow(tx, { orgId: 'o1', spaceId: 's1', userId: 'u1', name }))
test('saveBackup chép nháp và revision hiện tại; listBackups mới nhất trước', async () => {
  const w = await mk('Sao lưu')
  const a = await sys.transaction((tx) => saveBackup(tx, { workflow: w, botId: 'b1', byUserId: 'u1' }))
  expect(a.id).toEqual(expect.any(String))
  const w2 = await withTenant(app, u1, async (tx) => { await saveWorkflowDraft(tx, { id: w.id, graph: gOf(2), revision: 1 }); return getWorkflow(tx, w.id) })
  await sys.transaction((tx) => saveBackup(tx, { workflow: w2, botId: 'b2', byUserId: 'u1' }))
  const list = await withTenant(app, u1, (tx) => listBackups(tx, w.id))
  expect(list.map((x) => x.revision)).toEqual([2, 1])
  expect(list[0]).toMatchObject({ botId: 'b2', byUserId: 'u1', orgId: 'o1', spaceId: 's1', restoredAt: null })
  expect(list[0]!.graph).toEqual(gOf(2))
  expect(list[1]!.graph).toEqual(w.draft)
})

test('giữ đúng 10 bản mới nhất mỗi workflow, workflow khác không ảnh hưởng', async () => {
  const w = await mk('Nhiều bản'), other = await mk('Bản khác')
  await sys.transaction((tx) => saveBackup(tx, { workflow: other, botId: 'b1', byUserId: 'u1' }))
  let cur = w
  for (let i = 1; i <= 13; i++) {
    cur = await withTenant(app, u1, async (tx) => { await saveWorkflowDraft(tx, { id: w.id, graph: gOf(i % 9), revision: cur.draftRevision }); return getWorkflow(tx, w.id) })
    await sys.transaction((tx) => saveBackup(tx, { workflow: cur, botId: 'b1', byUserId: 'u1' }))
  }
  const list = await withTenant(app, u1, (tx) => listBackups(tx, w.id))
  expect(list).toHaveLength(10)
  expect(list.map((x) => x.revision)).toEqual([14, 13, 12, 11, 10, 9, 8, 7, 6, 5])
  expect(await withTenant(app, u1, (tx) => listBackups(tx, other.id))).toHaveLength(1)
})

test('restoreBackup đúng revision: chép graph vào nháp, tăng revision, đánh dấu restored_at', async () => {
  const w = await mk('Hoàn tác')
  const b = await sys.transaction((tx) => saveBackup(tx, { workflow: w, botId: 'b1', byUserId: 'u1' }))
  const w2 = await withTenant(app, u1, async (tx) => { await saveWorkflowDraft(tx, { id: w.id, graph: gOf(3), revision: 1 }); return getWorkflow(tx, w.id) })
  const r = await sys.transaction((tx) => restoreBackup(tx, { id: b.id, workflowId: w.id, revision: w2.draftRevision }))
  expect(r.revision).toBe(w2.draftRevision + 1)
  const after = await withTenant(app, u1, (tx) => getWorkflow(tx, w.id))
  expect(after.draft).toEqual(w.draft)
  expect(after.draftRevision).toBe(r.revision)
  const [row] = await sys.select().from(schema.workflowDraftBackup).where(eq(schema.workflowDraftBackup.id, b.id))
  expect(row!.restoredAt).toBeInstanceOf(Date)
})

test('restoreBackup lệch revision: STALE và nháp không đổi; sai workflow hoặc id lạ: NOT_FOUND', async () => {
  const w = await mk('Lệch'), other = await mk('Khác')
  const b = await sys.transaction((tx) => saveBackup(tx, { workflow: w, botId: 'b1', byUserId: 'u1' }))
  await withTenant(app, u1, (tx) => saveWorkflowDraft(tx, { id: w.id, graph: gOf(4), revision: 1 }))
  expect(await code(sys.transaction((tx) => restoreBackup(tx, { id: b.id, workflowId: w.id, revision: 1 })))).toBe('STALE')
  const after = await withTenant(app, u1, (tx) => getWorkflow(tx, w.id))
  expect(after.draft).toEqual(gOf(4))
  const [row] = await sys.select().from(schema.workflowDraftBackup).where(eq(schema.workflowDraftBackup.id, b.id))
  expect(row!.restoredAt).toBeNull()
  expect(await code(sys.transaction((tx) => restoreBackup(tx, { id: b.id, workflowId: other.id, revision: other.draftRevision })))).toBe('NOT_FOUND')
  expect(await code(sys.transaction((tx) => restoreBackup(tx, { id: 'khong-co', workflowId: w.id, revision: after.draftRevision })))).toBe('NOT_FOUND')
})

test('deleteWorkflow không để bản sao mồ côi', async () => {
  const w = await mk('Xoá')
  await sys.transaction((tx) => saveBackup(tx, { workflow: w, botId: 'b1', byUserId: 'u1' }))
  await withTenant(app, u1, (tx) => deleteWorkflow(tx, w.id))
  expect(await sys.select().from(schema.workflowDraftBackup).where(eq(schema.workflowDraftBackup.workflowId, w.id))).toEqual([])
})

test('wfAad.bindings gắn id, space và khác AAD của proposal', () => {
  expect(wfAad.bindings('a1', 's1')).toBe('workflow_approval:a1:s1:bindings')
  expect(wfAad.bindings('a1', 's1')).not.toBe(wfAad.proposal('a1', 's1'))
  expect(wfAad.bindings('a1', 's1')).not.toBe(wfAad.bindings('a2', 's1'))
})

test('saveBackup khoá workflow và chép nháp/revision của dòng vừa khoá, không tin p.workflow cũ', async () => {
  const stale = await mk('Khoá')
  await withTenant(app, u1, (tx) => saveWorkflowDraft(tx, { id: stale.id, graph: gOf(5), revision: stale.draftRevision }))
  const b = await sys.transaction((tx) => saveBackup(tx, { workflow: stale, botId: 'b1', byUserId: 'u1' }))
  const [row] = await sys.select().from(schema.workflowDraftBackup).where(eq(schema.workflowDraftBackup.id, b.id))
  expect(row!.graph).toEqual(gOf(5))
  expect(row!.revision).toBe(stale.draftRevision + 1)
  expect(await code(sys.transaction((tx) => saveBackup(tx, { workflow: { ...stale, id: 'khong-co' }, botId: 'b1', byUserId: 'u1' })))).toBe('NOT_FOUND')
  expect(await code(sys.transaction((tx) => restoreBackup(tx, { id: b.id, workflowId: 'khong-co', revision: 1 })))).toBe('NOT_FOUND')
})

test('sắp và cắt tỉa theo revision giảm dần dù created_at bằng nhau', async () => {
  const w = await mk('Thứ tự')
  const at = new Date('2026-12-01T00:00:00Z')
  // id đảo chiều với revision: sắp theo id sẽ ra sai thứ tự.
  await sys.insert(schema.workflowDraftBackup).values(Array.from({ length: 10 }, (_, i) => ({
    id: `z-${String(9 - i).padStart(2, '0')}`, orgId: 'o1', spaceId: 's1', workflowId: w.id, graph: gOf(1), revision: i + 1, botId: 'b1', byUserId: 'u1', createdAt: at })))
  const list = await withTenant(app, u1, (tx) => listBackups(tx, w.id))
  expect(list.map((x) => x.revision)).toEqual([10, 9, 8, 7, 6, 5, 4, 3, 2, 1])
  await withTenant(app, u1, (tx) => saveWorkflowDraft(tx, { id: w.id, graph: gOf(2), revision: w.draftRevision }))
  const cur = await sys.select().from(schema.workflow).where(eq(schema.workflow.id, w.id)).then((r) => r[0]!)
  await sys.transaction((tx) => saveBackup(tx, { workflow: cur, botId: 'b1', byUserId: 'u1' }))
  const after = await withTenant(app, u1, (tx) => listBackups(tx, w.id))
  expect(after).toHaveLength(10)
  expect(after[0]!.revision).toBe(10)
  expect(after.map((x) => x.revision)).toContain(2) // bản revision 1 (cũ nhất) bị cắt, không phải bản mới
  expect(after.map((x) => x.revision)).not.toContain(1)
})
