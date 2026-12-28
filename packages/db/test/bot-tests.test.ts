import { eq, inArray } from 'drizzle-orm'
import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import {
  attachTestRun, createDb, createDraft, createTestCase, finishTestRun, latestRunForVersion, listTestCases, newWrappedSpaceKey, readTestRunCandidate, recordBotVersion, removeTestCase, reorderTestCases, runMigrations, saveTestResult, schema, startTestRun, testRunStatus, updateDraft, updateTestCase, withTenant, type Db,
} from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
const u1 = { userId: 'u1', orgId: 'o1' }
const u3 = { userId: 'u3', orgId: 'o1' }

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); const a = createDb(t.appUrl)
  sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values([{ id: 'u1', name: 'U1', email: 'u1@x.vn' }, { id: 'u3', name: 'U3', email: 'u3@x.vn' }])
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values([{ id: 's1', orgId: 'o1', name: 'A', ownerId: 'u1' }, { id: 's3', orgId: 'o1', name: 'B', ownerId: 'u3' }])
  await sys.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }, { spaceId: 's3', userId: 'u3', orgId: 'o1', role: 'owner' }])
  await sys.insert(schema.spaceKey).values(['s1', 's3'].map((id) => ({ spaceId: id, orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, id) })))
})
beforeEach(async () => {
  await sys.delete(schema.thread)
  await sys.delete(schema.botVersion).where(eq(schema.botVersion.botId, 'b1'))
  await sys.delete(schema.bot).where(inArray(schema.bot.id, ['b1', 'b9']))
  await sys.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris', instructions: 'Trả lời ngắn', modelProvider: 'c1', modelId: 'deepseek/chat' })
  await recordBotVersion(sys, master, { botId: 'b1', by: 'system', source: 'initial' })
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

const input = (message: string, extra: Partial<Parameters<typeof createTestCase>[2]['input']> = {}) => ({ message, mustInclude: ['x'], mustExclude: [] as string[], rubric: '', ...extra })
const mkCase = (message: string, extra = {}) => createTestCase(sys, master, { botId: 'b1', input: input(message, extra), by: 'user:u1' })

test('CRUD câu thử, giới hạn 30, RLS', async () => {
  const c = await mkCase('giảm 30%?', { mustInclude: [], mustExclude: ['đồng ý giảm'] })
  expect((await listTestCases(sys, master, 'b1'))[0]).toMatchObject({ id: c.id, message: 'giảm 30%?', mustExclude: ['đồng ý giảm'] })
  // RLS: space khác không thấy dòng nào trong các bảng.
  expect(await withTenant(app, u3, (tx) => tx.select().from(schema.botTestCase))).toEqual([])
  expect(await withTenant(app, u1, (tx) => tx.select().from(schema.botTestCase))).toHaveLength(1)
  for (let i = 0; i < 29; i++) await mkCase(`c${i}`)
  await expect(mkCase('thừa')).rejects.toMatchObject({ code: 'LIMIT' })
})

test('sửa, xoá, sắp xếp lại câu thử', async () => {
  const a = await mkCase('a'); const b = await mkCase('b'); const c = await mkCase('c')
  const u = await updateTestCase(sys, master, { id: a.id, input: input('a2', { rubric: 'lịch sự' }) })
  expect(u).toMatchObject({ message: 'a2', rubric: 'lịch sự' })
  await reorderTestCases(sys, { botId: 'b1', ids: [c.id, a.id, b.id] })
  expect((await listTestCases(sys, master, 'b1')).map((x) => x.message)).toEqual(['c', 'a2', 'b'])
  await expect(reorderTestCases(sys, { botId: 'b1', ids: [c.id] })).rejects.toMatchObject({ code: 'INVALID' })
  await removeTestCase(sys, b.id)
  expect((await listTestCases(sys, master, 'b1')).map((x) => x.message)).toEqual(['c', 'a2'])
  await expect(updateTestCase(sys, master, { id: b.id, input: input('z') })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('lần chạy: kết quả, câu tụt, chạy lại thì dừng lần cũ, gắn bản', async () => {
  const c = await mkCase('m', { mustInclude: ['dạ'] })
  await createDraft(sys, master, { botId: 'b1', userId: 'u1', by: 'user:u1' })
  const r1 = await startTestRun(sys, master, { botId: 'b1', candidate: 'draft', by: 'user:u1' })
  expect(r1.caseCount).toBe(1)
  const r2 = await startTestRun(sys, master, { botId: 'b1', candidate: 'draft', by: 'user:u1' })
  expect(await testRunStatus(sys, master, r1.runId)).toMatchObject({ status: 'stopped', stopReason: 'replaced' })
  await saveTestResult(sys, master, { runId: r2.runId, caseId: c.id, side: 'baseline', passed: true, reply: 'dạ', reasons: [] })
  await saveTestResult(sys, master, { runId: r2.runId, caseId: c.id, side: 'candidate', passed: false, reply: 'không', reasons: ['Thiếu "dạ"'] })
  await finishTestRun(sys, { runId: r2.runId, status: 'done', costMicros: 5 })
  const s = await testRunStatus(sys, master, r2.runId)
  expect(s.summary).toEqual({ candidatePass: 0, baselinePass: 1, regressed: 1 })
  expect(s).toMatchObject({ status: 'done', total: 2, done: 2, candidateKind: 'draft', baselineVersion: 1 })
  expect(s.results[0]).toMatchObject({ message: 'm', regressed: true, candidate: { passed: false, reply: 'không', reasons: ['Thiếu "dạ"'] } })
  await attachTestRun(sys, { botId: 'b1', candidate: 'draft', version: 2 })
  expect((await latestRunForVersion(sys, master, { botId: 'b1', version: 2 }))?.summary.regressed).toBe(1)
  expect(await latestRunForVersion(sys, master, { botId: 'b1', version: 3 })).toBeNull()
  // RLS: space khác không thấy lần chạy và kết quả.
  expect(await withTenant(app, u3, (tx) => tx.select().from(schema.botTestRun))).toEqual([])
  expect(await withTenant(app, u3, (tx) => tx.select().from(schema.botTestResult))).toEqual([])
})

test('saveTestResult chỉ ghi vào lần chạy còn đang chạy, trả về đã ghi hay chưa', async () => {
  const c = await mkCase('m')
  const r = await startTestRun(sys, master, { botId: 'b1', candidate: { version: 1 }, by: 'user:u1' })
  expect(await saveTestResult(sys, master, { runId: r.runId, caseId: c.id, side: 'candidate', passed: true, reply: 'ok', reasons: [] })).toBe(true)
  await finishTestRun(sys, { runId: r.runId, status: 'stopped', stopReason: 'user' })
  expect(await saveTestResult(sys, master, { runId: r.runId, caseId: c.id, side: 'candidate', passed: false, reply: 'muộn', reasons: ['x'] })).toBe(false)
  const rows = await sys.select().from(schema.botTestResult).where(eq(schema.botTestResult.runId, r.runId))
  expect(rows).toHaveLength(1)
  expect(rows[0]!.passed).toBe(true)
  // Lần chạy bị thay bằng lần mới cũng không nhận thêm.
  const r2 = await startTestRun(sys, master, { botId: 'b1', candidate: { version: 1 }, by: 'user:u1' })
  const r3 = await startTestRun(sys, master, { botId: 'b1', candidate: { version: 1 }, by: 'user:u1' })
  expect(await saveTestResult(sys, master, { runId: r2.runId, caseId: c.id, side: 'candidate', passed: true, reply: 'ok', reasons: [] })).toBe(false)
  expect(await saveTestResult(sys, master, { runId: r3.runId, caseId: c.id, side: 'candidate', passed: true, reply: 'ok', reasons: [] })).toBe(true)
})

test('chạy một phiên bản: ứng viên trùng bản nền chỉ tính một phía; không nháp thì NO_DRAFT', async () => {
  await expect(startTestRun(sys, master, { botId: 'b1', candidate: 'draft', by: 'user:u1' })).rejects.toMatchObject({ code: 'NO_DRAFT' })
  await mkCase('m')
  const r = await startTestRun(sys, master, { botId: 'b1', candidate: { version: 1 }, by: 'user:u1' })
  expect(await testRunStatus(sys, master, r.runId)).toMatchObject({ candidateKind: 'version', candidateVersion: 1, baselineVersion: 1, total: 1 })
  await expect(startTestRun(sys, master, { botId: 'b1', candidate: { version: 9 }, by: 'user:u1' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('đọc lại ứng viên đã đóng băng của lần chạy, không đổi khi nháp đổi tiếp', async () => {
  await mkCase('m')
  await createDraft(sys, master, { botId: 'b1', userId: 'u1', changes: { instructions: 'BAN-DONG-BANG' }, by: 'user:u1' })
  const r = await startTestRun(sys, master, { botId: 'b1', candidate: 'draft', by: 'user:u1' })
  await updateDraft(sys, master, { botId: 'b1', patch: { instructions: 'DA-DOI' } })
  const c = await readTestRunCandidate(sys, master, r.runId)
  expect(c!.spec.instructions).toBe('BAN-DONG-BANG')
  expect(c!.skills).toEqual({})
  expect(await readTestRunCandidate(sys, master, 'khong-co')).toBeNull()
})

test('chỉ giữ 20 lần chạy nháp gần nhất của mỗi bot', async () => {
  await mkCase('m')
  await createDraft(sys, master, { botId: 'b1', userId: 'u1', by: 'user:u1' })
  const ids: string[] = []
  for (let i = 0; i < 23; i++) ids.push((await startTestRun(sys, master, { botId: 'b1', candidate: 'draft', by: 'user:u1' })).runId)
  const rows = await sys.select({ id: schema.botTestRun.id }).from(schema.botTestRun).where(eq(schema.botTestRun.botId, 'b1'))
  expect(rows).toHaveLength(20)
  expect(rows.map((r) => r.id).sort()).toEqual(ids.slice(3).sort())
})

test('cắt bản cũ cũng xoá lần chạy thử gắn hoặc chạy bản đó, kèm kết quả', async () => {
  const c = await mkCase('m')
  const r = await startTestRun(sys, master, { botId: 'b1', candidate: { version: 1 }, by: 'user:u1' })
  await saveTestResult(sys, master, { runId: r.runId, caseId: c.id, side: 'candidate', passed: true, reply: 'ok', reasons: [] })
  await finishTestRun(sys, { runId: r.runId, status: 'done' })
  for (let i = 0; i < 100; i++) { await sys.update(schema.bot).set({ instructions: `bản ${i}` }).where(eq(schema.bot.id, 'b1')); await recordBotVersion(sys, master, { botId: 'b1', by: 'user:u1', source: 'panel' }) }
  expect(await sys.select().from(schema.botTestRun).where(eq(schema.botTestRun.id, r.runId))).toEqual([])
  expect(await sys.select().from(schema.botTestResult).where(eq(schema.botTestResult.runId, r.runId))).toEqual([])
})

test('createTestCase ratingId: source feedback; trùng ratingId báo INVALID', async () => {
  await sys.insert(schema.thread).values({ id: 'tr', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u1', kind: 'bot' })
  await sys.insert(schema.message).values({ id: 'mr', orgId: 'o1', spaceId: 's1', threadId: 'tr', seq: 1, role: 'bot', blocks: 'x' })
  await sys.insert(schema.botRating).values({ id: 'rt1', orgId: 'o1', spaceId: 's1', botId: 'b1', messageId: 'mr', rater: 'user:u1', value: -1, surface: 'web' })
  const c = await createTestCase(sys, master, { botId: 'b1', input: input('hoàn tiền?'), by: 'user:u1', ratingId: 'rt1' })
  expect(c.source).toBe('feedback')
  expect((await sys.select().from(schema.botTestCase))[0]!.ratingId).toBe('rt1')
  await expect(createTestCase(sys, master, { botId: 'b1', input: input('lại'), by: 'user:u1', ratingId: 'rt1' })).rejects.toMatchObject({ code: 'INVALID', message: 'Đánh giá này đã ở bộ câu thử' })
})
