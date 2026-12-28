// NC25b Task 1: migration 0097, người được gọi, đồng ý của người chat, gắn trang App, nền Email tới, gộp sự kiện dòng sửa.
import { randomBytes } from 'node:crypto'
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { eq, sql } from 'drizzle-orm'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { toFile } from '@aris/contracts/workflow-file'
import { CallersZ, GraphZ, RunTriggerZ, type Graph } from '@aris/contracts/workflows'
import {
  appLinkByKey, appLinks, callableByBot, claimRowEvents, createDb, dropMailCursor, linkApp, mailCursor, mailOrigin, markMailSeen, newWrappedSpaceKey, openRowUpdateBefore,
  parseCallers, pinnedChildren, purgeBot, purgeMail, recordMailSent, runMigrations, saveUserConsent, schema, setMailCursor, unlinkApp, upsertRowUpdated, userConsent, withTenant, WorkflowError, wfKey,
  type Db,
} from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db, sys2: Db
const ends: Array<() => Promise<void>> = []
const FOLDER = fileURLToPath(new URL('../drizzle', import.meta.url))
const u1 = { userId: 'u1', orgId: 'o1' }, u2 = { userId: 'u2', orgId: 'o1' }, u3 = { userId: 'u3', orgId: 'o1' }
const now = new Date('2026-12-04T10:00:00Z')
const graph = { steps: [], edges: [] }
const err = async (p: Promise<unknown>) => { try { await p; return '' } catch (e) { return String((e as { cause?: { message?: string } })?.cause?.message ?? e) } }
const count = async (tb: string, where = 'true') => Number((await sys.execute(sql.raw(`select count(*)::int as n from ${tb} where ${where}`))).rows[0]!.n)

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl), s2 = createDb(t.ownerUrl), a = createDb(t.appUrl)
  sys = s.db; sys2 = s2.db; app = a.db; ends.push(() => s.pool.end(), () => s2.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values([{ id: 'u1', name: 'Lan', email: 'u1@x.vn' }, { id: 'u2', name: 'Minh', email: 'u2@x.vn' }, { id: 'u3', name: 'Hà', email: 'u3@x.vn' }])
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values([{ id: 's1', orgId: 'o1', name: 'A', ownerId: 'u1' }, { id: 's2', orgId: 'o1', name: 'B', ownerId: 'u3' }])
  await sys.insert(schema.spaceMember).values([
    { spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }, { spaceId: 's1', userId: 'u2', orgId: 'o1', role: 'member' }, { spaceId: 's2', userId: 'u3', orgId: 'o1', role: 'owner' }])
  await sys.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await sys.insert(schema.workflow).values([
    { id: 'w1', orgId: 'o1', spaceId: 's1', name: 'Gửi báo giá', draft: graph, createdBy: 'u1' },
    { id: 'w2', orgId: 'o1', spaceId: 's1', name: 'Việc khác', draft: graph, createdBy: 'u1' },
    { id: 'w3', orgId: 'o1', spaceId: 's2', name: 'Việc của Hà', draft: graph, createdBy: 'u3' }])
  await sys.insert(schema.bot).values([{ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Bot A' }, { id: 'b2', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Bot B' }, { id: 'b3', orgId: 'o1', spaceId: 's2', ownerId: 'u3', name: 'Bot C' }])
  await sys.insert(schema.appPage).values([
    { id: 'p1', orgId: 'o1', spaceId: 's1', botId: 'b1', slug: 'bao-gia', title: 'Báo giá' }, { id: 'p3', orgId: 'o1', spaceId: 's2', botId: 'b3', slug: 'c', title: 'C' }])
})
afterAll(async () => { for (const e of ends) await e(); await t.drop() })

test('RunTriggerZ nhận bot, app, email', () => {
  for (const k of ['bot', 'app', 'email']) expect(RunTriggerZ.parse(k)).toBe(k)
})

test('CallersZ: mặc định, trần 20 bot, auto mặc định false', () => {
  expect(CallersZ.safeParse({ bots: [{ botId: '' }] }).success).toBe(false)
  expect(CallersZ.parse({})).toEqual({ workflows: true, bots: [] })
  expect(CallersZ.parse({ bots: [{ botId: 'b1' }] }).bots).toEqual([{ botId: 'b1', auto: false }])
  expect(CallersZ.safeParse({ bots: Array.from({ length: 21 }, (_, i) => ({ botId: `b${i}` })) }).success).toBe(false)
  expect(parseCallers({ bots: 'hỏng' })).toEqual({ workflows: true, bots: [] })
})

// ---------- workflow.callers / app_output ----------
test('workflow mới: callers mặc định {workflows:true,bots:[]}, app_output false', async () => {
  const [w] = await sys.select().from(schema.workflow).where(eq(schema.workflow.id, 'w1'))
  expect(w!.callers).toEqual({ workflows: true, bots: [] })
  expect(w!.appOutput).toBe(false)
})

test('callableByBot: bot trong danh sách trả auto, bot khác hoặc workflow không có trả null', async () => {
  await sys.update(schema.workflow).set({ callers: { workflows: true, bots: [{ botId: 'b1', auto: false }, { botId: 'b2', auto: true }] } }).where(eq(schema.workflow.id, 'w1'))
  expect(await withTenant(app, u2, (x) => callableByBot(x, { workflowId: 'w1', botId: 'b1' }))).toEqual({ auto: false })
  expect(await withTenant(app, u2, (x) => callableByBot(x, { workflowId: 'w1', botId: 'b2' }))).toEqual({ auto: true })
  expect(await withTenant(app, u2, (x) => callableByBot(x, { workflowId: 'w1', botId: 'b3' }))).toBeNull()
  expect(await withTenant(app, u2, (x) => callableByBot(x, { workflowId: 'w2', botId: 'b1' }))).toBeNull()
  expect(await withTenant(app, u2, (x) => callableByBot(x, { workflowId: 'khong-co', botId: 'b1' }))).toBeNull()
  expect(await withTenant(app, u3, (x) => callableByBot(x, { workflowId: 'w1', botId: 'b1' }))).toBeNull() // ngoài space: RLS ẩn workflow
})

test('callableByBot: bot đã lưu trữ hay đã xoá mềm không gọi được dù còn trong danh sách', async () => {
  await sys.insert(schema.bot).values({ id: 'b-luu', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Bot lưu trữ' })
  await sys.update(schema.workflow).set({ callers: { workflows: true, bots: [{ botId: 'b-luu', auto: true }] } }).where(eq(schema.workflow.id, 'w1'))
  expect(await withTenant(app, u2, (x) => callableByBot(x, { workflowId: 'w1', botId: 'b-luu' }))).toEqual({ auto: true })
  await sys.update(schema.bot).set({ archivedAt: now }).where(eq(schema.bot.id, 'b-luu'))
  expect(await withTenant(app, u2, (x) => callableByBot(x, { workflowId: 'w1', botId: 'b-luu' }))).toBeNull()
  await sys.update(schema.bot).set({ archivedAt: null, deletedAt: now }).where(eq(schema.bot.id, 'b-luu'))
  expect(await withTenant(app, u2, (x) => callableByBot(x, { workflowId: 'w1', botId: 'b-luu' }))).toBeNull()
  await sys.update(schema.workflow).set({ callers: { workflows: true, bots: [] } }).where(eq(schema.workflow.id, 'w1'))
})

test('xoá bot: bot bị gỡ khỏi callers của mọi workflow, kể cả workflow ở space người xoá không thấy', async () => {
  await sys.insert(schema.bot).values({ id: 'b9', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Bot tạm' })
  await sys.update(schema.workflow).set({ callers: { workflows: false, bots: [{ botId: 'b9', auto: true }, { botId: 'b1', auto: false }] } }).where(eq(schema.workflow.id, 'w2'))
  await sys.update(schema.workflow).set({ callers: { workflows: true, bots: [{ botId: 'b9', auto: false }] } }).where(eq(schema.workflow.id, 'w3'))
  await sys.delete(schema.bot).where(eq(schema.bot.id, 'b9'))
  const rows = Object.fromEntries((await sys.select({ id: schema.workflow.id, callers: schema.workflow.callers }).from(schema.workflow)).map((r) => [r.id, r.callers]))
  expect(rows.w2).toEqual({ workflows: false, bots: [{ botId: 'b1', auto: false }] })
  expect(rows.w3).toEqual({ workflows: true, bots: [] })
  await sys.update(schema.workflow).set({ callers: { workflows: true, bots: [] } }).where(eq(schema.workflow.id, 'w2'))
})

test('purgeBot (xoá mềm, db hệ thống): bot bị gỡ khỏi callers của mọi workflow, kể cả space khác', async () => {
  await sys.insert(schema.bot).values({ id: 'bm', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Bot mềm' })
  await sys.update(schema.workflow).set({ callers: { workflows: true, bots: [{ botId: 'bm', auto: true }, { botId: 'b1', auto: false }] } }).where(eq(schema.workflow.id, 'w2'))
  await sys.update(schema.workflow).set({ callers: { workflows: true, bots: [{ botId: 'bm', auto: false }] } }).where(eq(schema.workflow.id, 'w3'))
  await sys.transaction((x) => purgeBot(x, 'bm'))
  expect((await sys.select({ d: schema.bot.deletedAt }).from(schema.bot).where(eq(schema.bot.id, 'bm')))[0]!.d).not.toBeNull() // vẫn là xoá mềm
  const rows = Object.fromEntries((await sys.select({ id: schema.workflow.id, callers: schema.workflow.callers }).from(schema.workflow)).map((r) => [r.id, r.callers]))
  expect(rows.w2).toEqual({ workflows: true, bots: [{ botId: 'b1', auto: false }] })
  expect(rows.w3).toEqual({ workflows: true, bots: [] })
  await sys.update(schema.workflow).set({ callers: { workflows: true, bots: [] } }).where(eq(schema.workflow.id, 'w2'))
})

test('aris_app không có quyền EXECUTE trên hàm gỡ bot khỏi callers (SECURITY DEFINER) và hàm trigger của nó', async () => {
  const can = async (fn: string) => (await sys.execute<{ ok: boolean }>(sql`select has_function_privilege('aris_app', ${fn}, 'EXECUTE') as ok`)).rows[0]!.ok
  expect(await can('aris_drop_bot_from_callers(text)')).toBe(false)
  expect(await can('aris_bot_drop_callers()')).toBe(false)
  expect(await err(withTenant(app, u1, (tx) => tx.execute(sql`select aris_drop_bot_from_callers('b1')`)))).toMatch(/permission denied/)
})

test('callers không nằm trong đồ: GraphZ bỏ khoá lạ, xuất tệp không mang callers', async () => {
  const parsed = GraphZ.parse({ steps: [], edges: [], callers: { workflows: true, bots: [{ botId: 'b1', auto: true }] } })
  expect(Object.keys(parsed).sort()).toEqual(['edges', 'steps'])
  const f = toFile({ steps: [], edges: [] } as Graph, {}, { name: 'A', description: '' })
  expect(JSON.stringify(f)).not.toMatch(/callers|b1/)
  await sys.update(schema.workflow).set({ callers: { workflows: true, bots: [{ botId: 'b1', auto: true }] } }).where(eq(schema.workflow.id, 'w1'))
  const [v] = await sys.insert(schema.workflowVersion).values({ id: 'v_w1', orgId: 'o1', spaceId: 's1', workflowId: 'w1', version: 1, graph }).returning()
  expect(Object.keys(v!.graph as object).sort()).toEqual(['edges', 'steps'])
})

test('pinnedChildren: workflow không cho workflow khác gọi (callers.workflows=false) thì CHILD_INVALID', async () => {
  const callee = { steps: [{ id: 's_trig0001', kind: 'trigger.call', name: 'Được gọi', config: { fields: [] }, pos: { x: 0, y: 0 } }], edges: [] } as unknown as Graph
  await sys.update(schema.workflow).set({ status: 'on', draft: callee, currentVersionId: null }).where(eq(schema.workflow.id, 'w2'))
  await sys.insert(schema.workflowVersion).values({ id: 'v_w2', orgId: 'o1', spaceId: 's1', workflowId: 'w2', version: 1, graph: callee, children: null })
  await sys.update(schema.workflow).set({ currentVersionId: 'v_w2' }).where(eq(schema.workflow.id, 'w2'))
  const caller = { steps: [{ id: 's_call0001', kind: 'flow.call', name: 'Gọi', config: { workflowId: 'w2', inputs: {} }, pos: { x: 0, y: 0 } }], edges: [] } as unknown as Graph
  const ok = await sys.transaction((x) => pinnedChildren(x, { spaceId: 's1', graph: caller }))
  expect(ok.issues).toEqual([])
  expect(ok.children).toEqual({ s_call0001: 'v_w2' })
  await sys.update(schema.workflow).set({ callers: { workflows: false, bots: [] } }).where(eq(schema.workflow.id, 'w2'))
  const no = await sys.transaction((x) => pinnedChildren(x, { spaceId: 's1', graph: caller }))
  expect(no.issues).toHaveLength(1)
  expect(no.issues[0]).toMatchObject({ code: 'CHILD_INVALID', stepId: 's_call0001' })
  expect(no.issues[0]!.message).toMatch(/không cho workflow khác gọi/)
  await sys.update(schema.workflow).set({ callers: { workflows: true, bots: [] } }).where(eq(schema.workflow.id, 'w2'))
})

// ---------- workflow_user_consent (R1) ----------
test('đồng ý của người chat: riêng từng người, hợp khi lưu thêm, không đụng workflow.consent', async () => {
  expect(await withTenant(app, u2, (x) => userConsent(x, { workflowId: 'w1', userId: 'u2' }))).toBeNull()
  await withTenant(app, u2, (x) => saveUserConsent(x, { workflowId: 'w1', userId: 'u2', items: [{ key: 'k1', sig: 's1' }] }))
  const c = await withTenant(app, u2, (x) => saveUserConsent(x, { workflowId: 'w1', userId: 'u2', items: [{ key: 'k1', sig: 's1' }, { key: 'k2', sig: null }] }))
  expect(c.items).toEqual([{ key: 'k1', sig: 's1' }, { key: 'k2', sig: null }])
  expect(await withTenant(app, u2, (x) => userConsent(x, { workflowId: 'w1', userId: 'u2' }))).toEqual({ userId: 'u2', items: [{ key: 'k1', sig: 's1' }, { key: 'k2', sig: null }] })
  expect(await withTenant(app, u1, (x) => userConsent(x, { workflowId: 'w1', userId: 'u2' }))).toBeNull() // người khác (cùng space) không thấy
  expect((await sys.select({ c: schema.workflow.consent }).from(schema.workflow).where(eq(schema.workflow.id, 'w1')))[0]!.c).toBeNull()
  await expect(withTenant(app, u3, (x) => saveUserConsent(x, { workflowId: 'w1', userId: 'u3', items: [] }))).rejects.toBeInstanceOf(WorkflowError)
})

test('workflow_user_consent RLS: workflow_id phải thuộc đúng space/org của dòng', async () => {
  // u1 là thành viên s1 nhưng workflow w3 thuộc s2: không ghi được dòng (w3, s1) dù space_id hợp lệ với người dùng
  await expect(withTenant(app, u1, (x) => x.insert(schema.workflowUserConsent).values({ workflowId: 'w3', userId: 'u1', orgId: 'o1', spaceId: 's1', items: [] }))).rejects.toThrow()
  await withTenant(app, u1, (x) => x.insert(schema.workflowUserConsent).values({ workflowId: 'w1', userId: 'u1', orgId: 'o1', spaceId: 's1', items: [] }))
  await expect(withTenant(app, u1, (x) => x.update(schema.workflowUserConsent).set({ workflowId: 'w3' }).where(eq(schema.workflowUserConsent.userId, 'u1')))).rejects.toThrow()
  await sys.delete(schema.workflowUserConsent).where(eq(schema.workflowUserConsent.userId, 'u1'))
})

test('workflow_user_consent RLS: không ghi hộ người khác, không ghi vào space khác', async () => {
  const row = { workflowId: 'w1', orgId: 'o1', spaceId: 's1', items: [] }
  await expect(withTenant(app, u2, (x) => x.insert(schema.workflowUserConsent).values({ ...row, userId: 'u1' }))).rejects.toThrow()
  await expect(withTenant(app, u3, (x) => x.insert(schema.workflowUserConsent).values({ ...row, userId: 'u3' }))).rejects.toThrow()
  expect(await withTenant(app, u3, (x) => x.select().from(schema.workflowUserConsent))).toEqual([])
  expect(await withTenant(app, u2, (x) => x.select().from(schema.workflowUserConsent))).toHaveLength(1)
  expect(await withTenant(app, u2, (x) => x.update(schema.workflowUserConsent).set({ userId: 'u1' }).where(eq(schema.workflowUserConsent.userId, 'u2')).returning()).catch(() => 'lỗi')).toBe('lỗi')
})

// ---------- app_page_workflow ----------
test('gắn trang: linkApp, appLinks, đổi mã, mã trùng, khác space', async () => {
  const a = await sys.transaction((x) => linkApp(x, { pageId: 'p1', workflowId: 'w1', key: 'gui-bao-gia', addedBy: 'u1' }))
  expect(a).toMatchObject({ pageId: 'p1', workflowId: 'w1', key: 'gui-bao-gia', orgId: 'o1', spaceId: 's1', addedBy: 'u1' })
  await sys.transaction((x) => linkApp(x, { pageId: 'p1', workflowId: 'w2', key: 'khac', addedBy: 'u1' }))
  expect((await sys.transaction((x) => appLinks(x, 'p1'))).map((l) => l.key)).toEqual(['gui-bao-gia', 'khac'])
  expect((await sys.transaction((x) => appLinks(x, 'p1'))).length).toBe(2)
  await expect(sys.transaction((x) => linkApp(x, { pageId: 'p1', workflowId: 'w2', key: 'gui-bao-gia', addedBy: 'u1' }))).rejects.toMatchObject({ code: 'CONFLICT' })
  await expect(sys.transaction((x) => linkApp(x, { pageId: 'p1', workflowId: 'w3', key: 'ba', addedBy: 'u1' }))).rejects.toMatchObject({ code: 'INVALID' }) // khác space
  await expect(sys.transaction((x) => linkApp(x, { pageId: 'p1', workflowId: 'w1', key: 'Sai Ma', addedBy: 'u1' }))).rejects.toMatchObject({ code: 'INVALID' })
  await expect(sys.transaction((x) => linkApp(x, { pageId: 'khong', workflowId: 'w1', key: 'x', addedBy: 'u1' }))).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await sys.transaction((x) => linkApp(x, { pageId: 'p1', workflowId: 'w2', key: 'moi', addedBy: 'u1' })) // đổi mã của cùng workflow
  expect((await sys.transaction((x) => appLinkByKey(x, { pageId: 'p1', key: 'moi' })))?.workflowId).toBe('w2')
  expect(await sys.transaction((x) => appLinkByKey(x, { pageId: 'p1', key: 'khac' }))).toBeNull()
  expect(await sys.transaction((x) => unlinkApp(x, { pageId: 'p1', workflowId: 'w2' }))).toBe(true)
  expect(await sys.transaction((x) => unlinkApp(x, { pageId: 'p1', workflowId: 'w2' }))).toBe(false)
})

test('app_page_workflow RLS: thành viên space đọc, người space khác không thấy, aris_app không ghi', async () => {
  expect(await withTenant(app, u2, (x) => appLinks(x, 'p1'))).toHaveLength(1)
  expect(await withTenant(app, u3, (x) => appLinks(x, 'p1'))).toHaveLength(0)
  const row = { pageId: 'p1', workflowId: 'w2', key: 'lau', orgId: 'o1', spaceId: 's1' }
  await expect(withTenant(app, u1, (x) => x.insert(schema.appPageWorkflow).values(row))).rejects.toThrow()
  await expect(withTenant(app, u1, (x) => x.update(schema.appPageWorkflow).set({ key: 'z' }))).rejects.toThrow()
  await expect(withTenant(app, u1, (x) => x.delete(schema.appPageWorkflow))).rejects.toThrow()
})

test('mã trùng trong một trang bị chặn bởi unique (page_id, key)', async () => {
  expect(await err(sys.insert(schema.appPageWorkflow).values({ pageId: 'p1', workflowId: 'w2', key: 'gui-bao-gia', orgId: 'o1', spaceId: 's1' }))).toMatch(/app_page_workflow_key_uidx/)
})

// ---------- bảng nền Email tới ----------
test('workflow_mail_*: aris_app không đụng được (chỉ runtime qua db hệ thống)', async () => {
  const cur = { workflowId: 'w1', orgId: 'o1', spaceId: 's1', connectionId: 'c1', startedAt: now, since: now }
  await sys.insert(schema.workflowMailCursor).values(cur)
  await sys.insert(schema.workflowMailSeen).values({ workflowId: 'w1', messageId: 'm0', orgId: 'o1', spaceId: 's1' })
  const [run] = await sys.insert(schema.workflowRun).values({ id: 'rm0', orgId: 'o1', spaceId: 's1', workflowId: 'w1', mode: 'real', trigger: 'manual' }).returning()
  await sys.insert(schema.workflowMailSent).values({ connectionId: 'c1', messageId: 'sent0', threadId: 't0', runId: run!.id, orgId: 'o1', spaceId: 's1' })
  for (const tb of [schema.workflowMailCursor, schema.workflowMailSeen, schema.workflowMailSent]) {
    await expect(withTenant(app, u1, (x) => x.select().from(tb))).rejects.toThrow()
  }
  await expect(withTenant(app, u1, (x) => x.insert(schema.workflowMailSeen).values({ workflowId: 'w1', messageId: 'm1', orgId: 'o1', spaceId: 's1' }))).rejects.toThrow()
  await sys.delete(schema.workflowMailSent); await sys.delete(schema.workflowMailSeen); await sys.delete(schema.workflowMailCursor); await sys.delete(schema.workflowRun).where(eq(schema.workflowRun.id, 'rm0'))
})

test('con trỏ thư: đặt lại làm mới mốc và lỗi; markMailSeen chống trùng; thư đã gửi theo mã hoặc luồng', async () => {
  await sys.transaction((x) => setMailCursor(x, { workflowId: 'w1', orgId: 'o1', spaceId: 's1', connectionId: 'c1', since: now }))
  await sys.update(schema.workflowMailCursor).set({ error: 'mất kết nối', failCount: 3, errorNotified: true, retryAt: now })
  const later = new Date(now.getTime() + 3600_000)
  await sys.transaction((x) => setMailCursor(x, { workflowId: 'w1', orgId: 'o1', spaceId: 's1', connectionId: 'c2', since: later }))
  expect(await sys.transaction((x) => mailCursor(x, 'w1'))).toMatchObject({ connectionId: 'c2', since: later, error: null, failCount: 0, errorNotified: false, retryAt: null })
  expect(await sys.transaction((x) => markMailSeen(x, { workflowId: 'w1', messageId: 'm1', orgId: 'o1', spaceId: 's1', now }))).toBe(true)
  expect(await sys.transaction((x) => markMailSeen(x, { workflowId: 'w1', messageId: 'm1', orgId: 'o1', spaceId: 's1', now }))).toBe(false)
  expect(await sys.transaction((x) => markMailSeen(x, { workflowId: 'w2', messageId: 'm1', orgId: 'o1', spaceId: 's1', now }))).toBe(true) // duy nhất theo (workflow, thư)
  await sys.insert(schema.workflowRun).values({ id: 'rm1', orgId: 'o1', spaceId: 's1', workflowId: 'w1', mode: 'real', trigger: 'manual' })
  await sys.transaction((x) => recordMailSent(x, { connectionId: 'c1', messageId: 'g1', threadId: 'th1', runId: 'rm1', orgId: 'o1', spaceId: 's1', now }))
  await sys.transaction((x) => recordMailSent(x, { connectionId: 'c1', messageId: 'g1', threadId: 'th-khac', runId: 'rm1', orgId: 'o1', spaceId: 's1', now }))
  const skip = (q: { connectionId: string; messageId: string; threadId?: string }) => sys.transaction(async (x) => (await mailOrigin(x, { orgId: 'o1', ...q })).skip)
  expect(await skip({ connectionId: 'c1', messageId: 'g1' })).toBe(true)
  expect(await skip({ connectionId: 'c1', messageId: 'g2', threadId: 'th1' })).toBe(false) // trả lời cùng luồng Gửi tin: không bỏ (mang chuỗi)
  expect(await skip({ connectionId: 'c1', messageId: 'g2', threadId: 'th9' })).toBe(false)
  // mã thư do workflow gửi: bỏ trên toàn tổ chức (như thư mailer), dù tới hộp thư khác
  expect(await skip({ connectionId: 'c-khac', messageId: 'g1', threadId: 'th1' })).toBe(true)
  await sys.transaction((x) => recordMailSent(x, { connectionId: 'c-khac', messageId: 'g1', threadId: 'th-khac2', runId: 'rm1', orgId: 'o1', spaceId: 's1', now }))
  expect(await skip({ connectionId: 'c-khac', messageId: 'g2', threadId: 'th1' })).toBe(false)
  expect(await count('workflow_mail_sent', `message_id = 'g1'`)).toBe(2)
  await sys.delete(schema.workflowMailSent).where(eq(schema.workflowMailSent.connectionId, 'c-khac'))
  // dọn sau 30 ngày
  const old = new Date(now.getTime() - 31 * 24 * 3600_000)
  await sys.transaction((x) => markMailSeen(x, { workflowId: 'w1', messageId: 'cu', orgId: 'o1', spaceId: 's1', now: old }))
  await sys.transaction((x) => recordMailSent(x, { connectionId: 'c1', messageId: 'g-cu', threadId: 'th-cu', runId: 'rm1', orgId: 'o1', spaceId: 's1', now: old }))
  expect(await purgeMail(sys, now)).toEqual({ seen: 1, sent: 1 })
  expect(await count('workflow_mail_seen')).toBe(2)
})

test('xoá workflow, trang, bot, lần chạy không để mồ côi', async () => {
  await sys.insert(schema.workflow).values({ id: 'wx', orgId: 'o1', spaceId: 's1', name: 'Tạm', draft: graph, createdBy: 'u1' })
  await sys.insert(schema.bot).values({ id: 'bx', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Bot x' })
  await sys.insert(schema.appPage).values({ id: 'px', orgId: 'o1', spaceId: 's1', botId: 'bx', slug: 'x', title: 'X' })
  await sys.transaction((x) => linkApp(x, { pageId: 'px', workflowId: 'wx', key: 'a', addedBy: 'u1' }))
  await sys.transaction((x) => linkApp(x, { pageId: 'px', workflowId: 'w1', key: 'b', addedBy: 'u1' }))
  await sys.insert(schema.workflowUserConsent).values({ workflowId: 'wx', userId: 'u2', orgId: 'o1', spaceId: 's1', items: [] })
  await sys.transaction((x) => setMailCursor(x, { workflowId: 'wx', orgId: 'o1', spaceId: 's1', connectionId: 'c', since: now }))
  await sys.transaction((x) => markMailSeen(x, { workflowId: 'wx', messageId: 'mx', orgId: 'o1', spaceId: 's1' }))
  await sys.insert(schema.workflowRun).values({ id: 'rx', orgId: 'o1', spaceId: 's1', workflowId: 'wx', mode: 'real', trigger: 'email' })
  await sys.transaction((x) => recordMailSent(x, { connectionId: 'c1', messageId: 'sx', threadId: 'tx', runId: 'rx', orgId: 'o1', spaceId: 's1' }))
  // xoá workflow: gắn trang, đồng ý, con trỏ, thư đã thấy, thư đã gửi (theo lần chạy) đều mất
  await sys.delete(schema.workflow).where(eq(schema.workflow.id, 'wx'))
  expect(await count('app_page_workflow', `workflow_id = 'wx'`)).toBe(0)
  for (const tb of ['workflow_user_consent', 'workflow_mail_cursor', 'workflow_mail_seen']) expect(await count(tb, `workflow_id = 'wx'`)).toBe(0)
  expect(await count('workflow_mail_sent', `run_id = 'rx'`)).toBe(0)
  // xoá bot kéo theo trang kéo theo gắn trang (workflow w1 vẫn còn)
  expect(await count('app_page_workflow', `page_id = 'px'`)).toBe(1)
  await sys.delete(schema.bot).where(eq(schema.bot.id, 'bx'))
  expect(await count('app_page', `id = 'px'`)).toBe(0)
  expect(await count('app_page_workflow', `page_id = 'px'`)).toBe(0)
  expect(await count('workflow', `id = 'w1'`)).toBe(1)
})

// ---------- sự kiện dòng sửa: gộp ----------
const upd = (tx: Parameters<Parameters<Db['transaction']>[0]>[0], o: { row?: string; changed: string[]; before: Record<string, unknown>; chain?: { id: string; depth: number; path: string[] } | null; now?: Date }) =>
  upsertRowUpdated(tx, master, { orgId: 'o1', spaceId: 's1', tableId: 'tb1', rowId: o.row ?? 'r1', changed: o.changed, before: o.before, chain: o.chain ?? null, now: o.now })
const pending = async (row = 'r1') => (await sys.select().from(schema.dataTableEvent).where(sql`table_id = 'tb1' and row_id = ${row} and kind = 'row_updated' and dispatched_at is null`))

test('row_updated: lần đầu ghi due_at = +10 giây, before niêm; lần hai gộp changed, giữ before đầu và due_at', async () => {
  const id = await sys.transaction((x) => upd(x, { changed: ['c1'], before: { c1: 'a' }, now }))
  const t2 = new Date(now.getTime() + 4000)
  const id2 = await sys.transaction((x) => upd(x, { changed: ['c2', 'c1'], before: { c2: 'x', c1: 'b' }, now: t2 }))
  expect(id2).toBe(id)
  const [e] = await pending()
  expect(e).toMatchObject({ kind: 'row_updated', changed: ['c1', 'c2'], dueAt: new Date(now.getTime() + 10_000), createdAt: now, dispatchedAt: null })
  expect(e!.before).not.toMatch(/"a"|c1/) // niêm phong
  const key = await wfKey(sys, master, 's1')
  expect(openRowUpdateBefore(key, e!)).toEqual({ c1: 'a', c2: 'x' }) // c1 giữ lần đầu, c2 lấy giá trị trước lần sửa của nó
  const quiet = vi.spyOn(console, 'warn').mockImplementation(() => {})
  expect(openRowUpdateBefore(key, { ...e!, id: e!.id + 1 })).toEqual({}) // AAD gắn mã sự kiện
  expect(quiet).toHaveBeenCalledTimes(1)
  quiet.mockRestore()
})

test('openRowUpdateBefore: bản mã hỏng thì cảnh báo (không lộ giá trị) và trả {}', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    const key = await wfKey(sys, master, 's1')
    expect(openRowUpdateBefore(key, { id: 7, spaceId: 's1', before: 'khong-phai-ban-ma-BI-MAT' })).toEqual({})
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0]![0])).not.toMatch(/BI-MAT/)
    warn.mockClear()
    expect(openRowUpdateBefore(key, { id: 7, spaceId: 's1', before: null })).toEqual({}) // không có before: không cảnh báo
    expect(warn).not.toHaveBeenCalled()
  } finally { warn.mockRestore() }
})

test('row_updated: dòng khác hoặc sự kiện đã giao thì ra sự kiện riêng; chỉ một sự kiện chưa giao mỗi dòng', async () => {
  await sys.transaction((x) => upd(x, { row: 'r2', changed: ['c1'], before: { c1: 1 }, now }))
  expect(await pending('r2')).toHaveLength(1)
  const [e] = await pending('r1')
  await sys.update(schema.dataTableEvent).set({ dispatchedAt: now }).where(eq(schema.dataTableEvent.id, e!.id))
  const id = await sys.transaction((x) => upd(x, { changed: ['c3'], before: { c3: 'z' }, now: new Date(now.getTime() + 60_000) }))
  expect(id).not.toBe(e!.id)
  const [n] = await pending('r1')
  expect(n).toMatchObject({ changed: ['c3'], dueAt: new Date(now.getTime() + 70_000) })
  expect(await err(sys.insert(schema.dataTableEvent).values({ orgId: 'o1', spaceId: 's1', tableId: 'tb1', rowId: 'r1', kind: 'row_updated' }))).toMatch(/data_table_event_updated_uq/)
  // row_created không bị ràng buộc này
  await sys.insert(schema.dataTableEvent).values([{ orgId: 'o1', spaceId: 's1', tableId: 'tb1', rowId: 'r1', kind: 'row_created' }, { orgId: 'o1', spaceId: 's1', tableId: 'tb1', rowId: 'r1', kind: 'row_created' }])
  expect(await err(sys.insert(schema.dataTableEvent).values({ orgId: 'o1', spaceId: 's1', tableId: 'tb1', rowId: 'r9', kind: 'row_xoa' as never }))).toMatch(/data_table_event_kind_chk/)
})

test('row_updated: chuỗi khác nhau giữ chuỗi sâu nhất (R4); chuỗi null là nông nhất', async () => {
  const ch = (depth: number) => ({ id: `ch${depth}`, depth, path: Array.from({ length: depth + 1 }, (_, i) => `w${i}`) })
  await sys.transaction((x) => upd(x, { row: 'r3', changed: ['c1'], before: {}, chain: ch(1), now }))
  await sys.transaction((x) => upd(x, { row: 'r3', changed: ['c1'], before: {}, chain: ch(3), now }))
  await sys.transaction((x) => upd(x, { row: 'r3', changed: ['c1'], before: {}, chain: ch(2), now }))
  await sys.transaction((x) => upd(x, { row: 'r3', changed: ['c1'], before: {}, chain: null, now }))
  expect((await pending('r3'))[0]!.chain).toEqual(ch(3))
  await sys.transaction((x) => upd(x, { row: 'r4', changed: ['c1'], before: {}, chain: null, now }))
  await sys.transaction((x) => upd(x, { row: 'r4', changed: ['c1'], before: {}, chain: ch(0), now }))
  expect((await pending('r4'))[0]!.chain).toEqual(ch(0))
})

test('row_updated: hai giao dịch song song (hai kết nối) cùng dòng ra đúng một sự kiện, không mất cột nào', async () => {
  let release!: () => void
  const gate = new Promise<void>((r) => { release = r })
  const a = sys.transaction(async (x) => { const id = await upd(x, { row: 'rp', changed: ['c1'], before: { c1: 'goc' }, now }); await gate; return id })
  await new Promise((r) => setTimeout(r, 150)) // A đã chèn (chưa chốt)
  let bDone = false
  const b = sys2.transaction((x) => upd(x, { row: 'rp', changed: ['c2'], before: { c2: 'hai' }, now: new Date(now.getTime() + 1000) })).then((id) => { bDone = true; return id })
  await new Promise((r) => setTimeout(r, 300))
  expect(bDone).toBe(false) // B đợi A tại chỉ mục duy nhất
  release()
  const [ia, ib] = await Promise.all([a, b])
  expect(ib).toBe(ia)
  const ev = await pending('rp')
  expect(ev).toHaveLength(1)
  expect(ev[0]!.changed).toEqual(['c1', 'c2'])
  expect(ev[0]!.dueAt).toEqual(new Date(now.getTime() + 10_000))
  expect(openRowUpdateBefore(await wfKey(sys, master, 's1'), ev[0]!)).toEqual({ c1: 'goc', c2: 'hai' })
})

test('row_updated: nhiều giao dịch song song cùng lúc vẫn một sự kiện', async () => {
  const dbs = [sys, sys2, sys, sys2, sys, sys2]
  await Promise.all(dbs.map((d, i) => d.transaction((x) => upd(x, { row: 'rq', changed: [`c${i}`], before: { [`c${i}`]: i }, now }))))
  const ev = await pending('rq')
  expect(ev).toHaveLength(1)
  expect(ev[0]!.changed).toEqual(['c0', 'c1', 'c2', 'c3', 'c4', 'c5'])
})

test('claimRowEvents (NC18) vẫn chỉ lấy row_created, không nuốt sự kiện sửa', async () => {
  await sys.insert(schema.dataTableEvent).values({ orgId: 'o1', spaceId: 's1', tableId: 'tb9', rowId: 'rc', kind: 'row_created' })
  const got = await sys.transaction((x) => claimRowEvents(x, 1000))
  expect(got.length).toBeGreaterThan(0)
  expect(got.every((e) => e.kind === 'row_created')).toBe(true)
})

// ---------- migration từ 0096 ----------
test('migration 0097 chạy từ 0096 với dữ liệu sẵn có: workflow cũ có callers mặc định, sự kiện cũ giữ nguyên', async () => {
  const mt = await createTestDatabase()
  const { db, pool } = createDb(mt.ownerUrl, 1)
  try {
    const old = mkdtempSync(join(tmpdir(), 'aris-migrate-'))
    cpSync(FOLDER, old, { recursive: true })
    const journal = JSON.parse(readFileSync(join(old, 'meta/_journal.json'), 'utf8'))
    const at = journal.entries.findIndex((e: { tag: string }) => e.tag.startsWith('0097'))
    expect(at).toBeGreaterThan(0)
    journal.entries = journal.entries.slice(0, at)
    writeFileSync(join(old, 'meta/_journal.json'), JSON.stringify(journal))
    await migrate(db, { migrationsFolder: old })
    await db.execute(sql`insert into "user" (id, name, email) values ('u1', 'Lan', 'l@x.vn')`)
    await db.execute(sql`insert into organization (id, name, slug) values ('o1', 'O', 'o1')`)
    await db.execute(sql`insert into space (id, org_id, name, owner_id) values ('s1', 'o1', 'A', 'u1')`)
    await db.execute(sql`insert into workflow (id, org_id, space_id, name, draft) values ('w1', 'o1', 's1', 'A', '{"steps":[],"edges":[]}')`)
    await db.execute(sql`insert into data_table_event (org_id, space_id, table_id, row_id, kind) values ('o1', 's1', 't1', 'r1', 'row_created')`)
    await migrate(db, { migrationsFolder: FOLDER })
    expect((await db.execute(sql`select callers, app_output from workflow where id = 'w1'`)).rows[0]).toEqual({ callers: { workflows: true, bots: [] }, app_output: false })
    expect((await db.execute(sql`select kind, changed, before, due_at from data_table_event`)).rows[0]).toEqual({ kind: 'row_created', changed: null, before: null, due_at: null })
  } finally { await pool.end(); await mt.drop() }
})

// ---------- migration từ 0097 bản đã gộp main (670a0a3f) ----------
test('migration 0098 chạy từ 0097 bản main với dữ liệu sẵn có: workflow đọc được, có mail_since; bảng thư có cột mới', async () => {
  const mt = await createTestDatabase()
  const { db, pool } = createDb(mt.ownerUrl, 1)
  try {
    const old = mkdtempSync(join(tmpdir(), 'aris-migrate-'))
    cpSync(FOLDER, old, { recursive: true })
    const journal = JSON.parse(readFileSync(join(old, 'meta/_journal.json'), 'utf8'))
    const at = journal.entries.findIndex((e: { tag: string }) => e.tag.startsWith('0098'))
    expect(at).toBeGreaterThan(0)
    journal.entries = journal.entries.slice(0, at)
    writeFileSync(join(old, 'meta/_journal.json'), JSON.stringify(journal))
    await migrate(db, { migrationsFolder: old })
    await db.execute(sql`insert into "user" (id, name, email) values ('u1', 'Lan', 'l@x.vn')`)
    await db.execute(sql`insert into organization (id, name, slug) values ('o1', 'O', 'o1')`)
    await db.execute(sql`insert into space (id, org_id, name, owner_id) values ('s1', 'o1', 'A', 'u1')`)
    await db.execute(sql`insert into workflow (id, org_id, space_id, name, draft) values ('w1', 'o1', 's1', 'A', '{"steps":[],"edges":[]}'), ('w2', 'o1', 's1', 'B', '{"steps":[],"edges":[]}')`)
    await db.execute(sql`insert into workflow_run (id, org_id, space_id, workflow_id, mode, trigger) values ('r1', 'o1', 's1', 'w1', 'real', 'manual')`)
    await db.execute(sql`insert into workflow_mail_cursor (workflow_id, org_id, space_id, connection_id, since) values ('w1', 'o1', 's1', 'c1', now())`)
    await db.execute(sql`insert into workflow_mail_sent (org_id, space_id, connection_id, message_id, thread_id, run_id) values ('o1', 's1', 'c1', 'g1', 'th1', 'r1')`)
    await db.execute(sql`insert into workflow_mail_seen (workflow_id, message_id, org_id, space_id) values ('w1', 'g0', 'o1', 's1')`)
    await migrate(db, { migrationsFolder: FOLDER })
    expect((await db.execute(sql`select sender from workflow_mail_seen where message_id = 'g0'`)).rows[0]).toEqual({ sender: null })
    // Bảng workflow theo schema hiện tại (có mail_since) đọc được: không lỗi "column does not exist".
    const rows = await db.select().from(schema.workflow).orderBy(schema.workflow.id)
    expect(rows.map((r) => [r.id, r.mailSince])).toEqual([['w1', null], ['w2', null]])
    expect((await db.execute(sql`select kind, step_run_id from workflow_mail_sent where message_id = 'g1'`)).rows[0]).toEqual({ kind: 'send', step_run_id: null })
    // Con trỏ cũ (chưa có started_at) bị xoá: runtime đặt lại từ workflow.mail_since.
    expect(await db.select().from(schema.workflowMailCursor)).toEqual([])
    await db.execute(sql`insert into workflow_mail_cursor (workflow_id, org_id, space_id, connection_id, started_at, since) values ('w2', 'o1', 's1', null, now(), now())`)
  } finally { await pool.end(); await mt.drop() }
})
