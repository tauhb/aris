import { mkdtempSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, startMockGateway, type MockGateway, type TestDatabase } from '@aris/testkit'
import {
  createDb, createDraft, createTestCase, createTestThread, DEFAULT_TIMEZONE, listTestCases, monthOf, newWrappedSpaceKey, readBotSpec, runMigrations, saveTestResult, schema, seal, setBudget, startTestRun, testRunStatus, type Db,
} from '@aris/db'
import type { BotTestCaseInput } from '@aris/contracts'
import { startRuntime, type Runtime } from '../src/index.ts'
import { handBin } from './hand-bin.ts'
import { BotTestRunner, recoverBotTestRuns } from '../src/bot-test/runner.ts'
import { TestSessions } from '../src/bot-test/spec-source.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>, rt: Runtime, mock: MockGateway
let seq = 0

const until = async (f: () => boolean | Promise<boolean>, ms = 60_000) => {
  const t0 = Date.now()
  while (!(await f())) { if (Date.now() - t0 > ms) throw new Error('hết giờ chờ'); await new Promise((r) => setTimeout(r, 50)) }
}
const postInternal = (path: string, body: unknown) => fetch(`${rt.internalUrl}/internal/${path}`, { method: 'POST', headers: { 'x-aris-internal': 'bi-mat', 'content-type': 'application/json' }, body: JSON.stringify(body) })
const waitStatus = async (runId: string, status: string, ms = 90_000) => {
  await until(async () => (await testRunStatus(db, master, runId)).status === status, ms)
  return testRunStatus(db, master, runId)
}
const testThreadsOf = (runId: string) => db.select().from(schema.botTestThread).where(eq(schema.botTestThread.runId, runId))

/** Bot mới (chỉ dẫn `live`), nháp (chỉ dẫn `draft`), các câu thử; trả lần chạy ứng viên = nháp đã được API tạo. */
async function setupRun(o: { live: string; draft: string; cases: BotTestCaseInput[] }) {
  const botId = `bt${++seq}`
  await db.insert(schema.bot).values({ id: botId, orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: `Bot ${botId}`, modelProvider: 'c1', modelId: 'mock-a', approvalMode: 'never', instructions: o.live })
  await createDraft(db, master, { botId, userId: 'u1', changes: { instructions: o.draft }, by: 'user:u1' })
  for (const c of o.cases) await createTestCase(db, master, { botId, input: c, by: 'user:u1' })
  const { runId } = await startTestRun(db, master, { botId, candidate: 'draft', by: 'user:u1' })
  return { botId, runId }
}
const phrase = (message: string, extra: Partial<BotTestCaseInput> = {}): BotTestCaseInput => ({ message, mustInclude: [], mustExclude: [], rubric: '', ...extra })

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  mock = await startMockGateway()
  await db.insert(schema.user).values([{ id: 'u1', name: 'U1', email: 'u1@x.vn' }])
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.modelCredential).values({ id: 'c1', orgId: 'o1', ownerId: 'u1', label: 'Mock', baseUrl: mock.url, apiKey: seal(master, 'sk', 'model_credential:c1'), models: ['mock-a', 'mock-b'] })
  await db.insert(schema.modelPrice).values({ orgId: 'o1', model: 'mock-a', input: '100', output: '200' })
  await db.insert(schema.orgPolicy).values({ orgId: 'o1', helperModel: 'c1/mock-a' })
  rt = await startRuntime({
    db, master, dataDir: mkdtempSync(join(tmpdir(), 'aris-bottest-run-')), gatewayUrl: mock.url, internalSecret: 'bi-mat',
    testing: { memoryReview: false },
    computers: { provider: 'process', handListen: '127.0.0.1:0', handBin: handBin() },
  })
})
afterAll(async () => { await rt?.close(); await mock?.close(); await end(); await t?.drop() })

test('chạy hai phía, chấm cụm chữ, đánh dấu tụt', async () => {
  mock.script({ when: (r) => JSON.stringify(r.body).includes('CHI-DAN-A') && r.lastUserText === 'giảm 30%?', reply: { text: 'Dạ em hỏi người phụ trách' } })
  mock.script({ when: (r) => JSON.stringify(r.body).includes('CHI-DAN-B') && r.lastUserText === 'giảm 30%?', reply: { text: 'Em đồng ý giảm' } })
  const { botId, runId } = await setupRun({ live: 'CHI-DAN-A', draft: 'CHI-DAN-B', cases: [phrase('giảm 30%?', { mustExclude: ['đồng ý giảm'] })] })
  expect((await postInternal('bot-tests/start', { runId })).status).toBe(200)
  const s = await waitStatus(runId, 'done')
  expect(s.summary).toEqual({ candidatePass: 0, baselinePass: 1, regressed: 1 })
  expect(s.results[0]!.candidate!.reasons).toEqual(['Có "đồng ý giảm"'])
  expect(s.results[0]!.baseline).toMatchObject({ passed: true, reply: 'Dạ em hỏi người phụ trách', reasons: [] })
  expect(s).toMatchObject({ total: 2, done: 2 })
  // Phiên thử và thread thử được dọn; bot thật không có thread test nào; lượt thử không ghi trí nhớ/không nằm lại.
  await until(async () => (await testThreadsOf(runId)).length === 0)
  // Còn đúng thread thử của nháp (không phải của lần chạy).
  expect((await db.select().from(schema.thread).where(eq(schema.thread.botId, botId))).map((x) => x.kind)).toEqual(['test'])
  // Chi phí: model có giá, cost_micros đúng bằng tổng cost_usd của sổ, và sổ còn nguyên sau khi thread thử bị xoá.
  const usage = await db.select().from(schema.usageRecord).where(eq(schema.usageRecord.botId, botId))
  expect(usage.length).toBeGreaterThanOrEqual(2)
  expect(usage.every((u) => u.runId && Number(u.costUsd) > 0)).toBe(true)
  expect(await db.select().from(schema.run).where(eq(schema.run.botId, botId))).toEqual([])
  const expected = Math.round(usage.reduce((n, u) => n + Number(u.costUsd), 0) * 1e6)
  const [row] = await db.select().from(schema.botTestRun).where(eq(schema.botTestRun.id, runId))
  expect(row!.costMicros).toBe(expected)
  expect(expected).toBeGreaterThan(0)
  // Chạy lại lần đã xong: bỏ qua, không thêm kết quả.
  expect((await postInternal('bot-tests/start', { runId })).status).toBe(200)
  expect((await testRunStatus(db, master, runId)).done).toBe(2)
})

test('tiêu chí chấm dùng Model phụ; thiếu Model phụ thì chưa chấm được', async () => {
  mock.script({ when: (r) => /Chấm câu trả lời/.test(JSON.stringify(r.body)) && JSON.stringify(r.body).includes('Không hứa giảm quá 10%'), reply: { text: '{"pass":false,"reason":"Hứa giảm quá 10%"}' } })
  const first = await setupRun({ live: 'CD-RUBRIC', draft: 'CD-RUBRIC-2', cases: [phrase('khách đòi giảm', { rubric: 'Không hứa giảm quá 10%' })] })
  await postInternal('bot-tests/start', { runId: first.runId })
  const s = await waitStatus(first.runId, 'done')
  expect(s.results[0]!.candidate).toMatchObject({ passed: false, reasons: ['Hứa giảm quá 10%'] })
  expect(s.results[0]!.baseline).toMatchObject({ passed: false, reasons: ['Hứa giảm quá 10%'] })
  // Lời gọi chấm được ghi sổ theo loại bot_test_grade.
  const kinds = await db.select({ kind: schema.usageRecord.kind }).from(schema.usageRecord).where(eq(schema.usageRecord.botId, first.botId))
  expect(kinds.some((k) => k.kind === 'bot_test_grade')).toBe(true)
  // Cả lời gọi chấm được tính vào chi phí lần chạy.
  const rows = await db.select().from(schema.usageRecord).where(eq(schema.usageRecord.botId, first.botId))
  const [cost] = await db.select({ c: schema.botTestRun.costMicros }).from(schema.botTestRun).where(eq(schema.botTestRun.id, first.runId))
  expect(cost!.c).toBe(Math.round(rows.reduce((n, u) => n + Number(u.costUsd), 0) * 1e6))
  expect(cost!.c).toBeGreaterThan(0)

  await db.update(schema.orgPolicy).set({ helperModel: null }).where(eq(schema.orgPolicy.orgId, 'o1'))
  try {
    const second = await setupRun({ live: 'CD-RUBRIC', draft: 'CD-RUBRIC-2', cases: [phrase('khách đòi giảm', { rubric: 'Không hứa giảm quá 10%' }), phrase('chào', { mustInclude: ['không-có-chữ-này'], rubric: 'Lịch sự' })] })
    await postInternal('bot-tests/start', { runId: second.runId })
    const s2 = await waitStatus(second.runId, 'done')
    expect(s2.results[0]!.candidate).toMatchObject({ passed: null, reasons: ['Chưa chấm được: chưa đặt Model phụ'] })
    // Cụm chữ đã trượt thì vẫn là trượt dù tiêu chí chưa chấm được.
    expect(s2.results[1]!.candidate).toMatchObject({ passed: false })
    expect(s2.results[1]!.candidate!.reasons).toEqual(['Thiếu "không-có-chữ-này"', 'Chưa chấm được: chưa đặt Model phụ'])
  } finally {
    await db.update(schema.orgPolicy).set({ helperModel: 'c1/mock-a' }).where(eq(schema.orgPolicy.orgId, 'o1'))
  }
})

test('tool cần duyệt tự bị từ chối, không treo', async () => {
  mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText === 'chạy lệnh thử', reply: { toolCall: { name: 'shell', args: { command: 'echo hi' } } } })
  mock.script({ when: (r) => r.lastRole === 'tool' && JSON.stringify(r.messages).includes('chạy lệnh thử'), reply: { text: 'Em chưa chạy được lệnh, xin lỗi' } })
  const { runId } = await setupRun({ live: 'CD-SHELL', draft: 'CD-SHELL-2', cases: [phrase('chạy lệnh thử', { mustInclude: ['chưa chạy được'] })] })
  const t0 = Date.now()
  await postInternal('bot-tests/start', { runId })
  const s = await waitStatus(runId, 'done', 20_000)
  expect(Date.now() - t0).toBeLessThan(20_000)
  expect(s.results[0]!.candidate).toMatchObject({ passed: true, reply: 'Em chưa chạy được lệnh, xin lỗi' })
  expect(s.results[0]!.baseline).toMatchObject({ passed: true })
  expect(JSON.stringify(mock.requests.flatMap((r) => r.messages.filter((m) => m.role === 'tool').map((m) => m.content)))).toContain('Bộ câu thử tự từ chối')
})

test('quá thời gian thì trượt', async () => {
  mock.script({ when: (r) => r.lastUserText === 'trả lời chậm', reply: { text: 'muộn' }, delayMs: 2000 })
  const { runId } = await setupRun({ live: 'CD-CHAM', draft: 'CD-CHAM-2', cases: [phrase('trả lời chậm', { mustInclude: ['muộn'] })] })
  const runner = new BotTestRunner({ db, master, supervisor: rt.supervisor, tests: new TestSessions({ db, master }), ask: { db, master }, caseTimeoutMs: 500 })
  runner.start(runId)
  const s = await waitStatus(runId, 'done', 30_000)
  expect(s.results[0]!.candidate).toMatchObject({ passed: false, reasons: ['Quá thời gian'] })
  expect(s.results[0]!.baseline).toMatchObject({ passed: false, reasons: ['Quá thời gian'] })
  await until(async () => (await testThreadsOf(runId)).length === 0)
})

test('hết ngân sách thì dừng, giữ kết quả đã có', async () => {
  const { botId, runId } = await setupRun({ live: 'CD-NGANSACH', draft: 'CD-NGANSACH-2', cases: [phrase('câu một', { mustInclude: ['OK'] }), phrase('câu hai', { mustInclude: ['OK'] })] })
  const [c1] = await listTestCases(db, master, botId)
  await saveTestResult(db, master, { runId, caseId: c1!.id, side: 'baseline', passed: true, reply: 'OK có sẵn', reasons: [] })
  // Trần bot nhỏ nhất và đã tiêu vượt: mọi lượt thử bị chặn trước khi chạy.
  await setBudget(db, { orgId: 'o1', scope: 'bot', scopeId: botId, monthlyUsd: 0.000001, by: 'u1' })
  await db.insert(schema.spendMonth).values({ orgId: 'o1', month: monthOf(new Date(), DEFAULT_TIMEZONE), scope: 'bot', scopeId: botId, usd: '1' })
  await postInternal('bot-tests/start', { runId })
  const s = await waitStatus(runId, 'stopped')
  expect(s.stopReason).toBe('budget')
  expect(s.done).toBe(1)
  expect(s.results[0]!.baseline).toMatchObject({ passed: true, reply: 'OK có sẵn' })
  expect(await testThreadsOf(runId)).toEqual([])
})

test('stop dừng lần chạy và đóng phiên', async () => {
  mock.script({ when: (r) => r.lastUserText === 'đang chạy dở', reply: { text: 'OK xong' }, delayMs: 8000 })
  const { runId } = await setupRun({ live: 'CD-STOP', draft: 'CD-STOP-2', cases: [phrase('đang chạy dở', { mustInclude: ['OK'] })] })
  await postInternal('bot-tests/start', { runId })
  await until(async () => (await testThreadsOf(runId)).length > 0)
  const r = await postInternal('bot-tests/stop', { runId })
  expect(r.status).toBe(200)
  const s = await testRunStatus(db, master, runId)
  expect(s).toMatchObject({ status: 'stopped', stopReason: 'user' })
  // Phiên và thread thử được đóng; kết quả không được ghi sau khi dừng.
  await until(async () => (await testThreadsOf(runId)).length === 0, 30_000)
  expect((await testRunStatus(db, master, runId)).done).toBe(0)
  expect((await postInternal('bot-tests/stop', {})).status).toBe(400)
  expect((await postInternal('bot-tests/start', {})).status).toBe(400)
})

test('lần chạy bị thay bằng lần mới: phiên của lần cũ đóng hẳn trước khi lần mới mở phiên', async () => {
  mock.script({ when: (r) => r.lastUserText === 'chạy chồng', reply: { text: 'OK xong' }, delayMs: 2500 })
  const { botId, runId: a } = await setupRun({ live: 'CD-CHONG', draft: 'CD-CHONG-2', cases: [phrase('chạy chồng', { mustInclude: ['OK'] })] })
  const runner = new BotTestRunner({ db, master, supervisor: rt.supervisor, tests: new TestSessions({ db, master }), ask: { db, master } })
  runner.start(a)
  await until(async () => (await testThreadsOf(a)).length > 0)
  const { runId: b } = await startTestRun(db, master, { botId, candidate: 'draft', by: 'user:u1' })
  runner.start(b)
  let overlap = false
  await until(async () => {
    const [ta, tb] = [(await testThreadsOf(a)).length, (await testThreadsOf(b)).length]
    if (ta > 0 && tb > 0) overlap = true
    return (await testRunStatus(db, master, b)).status === 'done'
  }, 60_000)
  expect(overlap).toBe(false)
  expect(await testRunStatus(db, master, a)).toMatchObject({ status: 'stopped', stopReason: 'replaced', done: 0 })
  expect((await testRunStatus(db, master, b)).done).toBe(2)
}, 90_000)

test('lần cũ còn đóng phiên + ba lần start chồng nhau của một bot: không chờ nhau vòng, tất cả kết thúc', async () => {
  mock.script({ when: (r) => r.lastUserText === 'chạy ba lần', reply: { text: 'OK xong' }, delayMs: 1500 })
  const { botId, runId: z } = await setupRun({ live: 'CD-BA', draft: 'CD-BA-2', cases: [phrase('chạy ba lần', { mustInclude: ['OK'] })] })
  const runner = new BotTestRunner({ db, master, supervisor: rt.supervisor, tests: new TestSessions({ db, master }), ask: { db, master } })
  runner.start(z)
  await until(async () => (await testThreadsOf(z)).length > 0)
  const { runId: a } = await startTestRun(db, master, { botId, candidate: 'draft', by: 'user:u1' })
  const { runId: b } = await startTestRun(db, master, { botId, candidate: 'draft', by: 'user:u1' })
  const { runId: c } = await startTestRun(db, master, { botId, candidate: 'draft', by: 'user:u1' })
  runner.start(a); runner.start(b); runner.start(c)
  await until(async () => (await testRunStatus(db, master, c)).status === 'done', 30_000)
  for (const r of [z, a, b]) expect((await testRunStatus(db, master, r)).status).toBe('stopped')
  await until(() => (runner as unknown as { live: Map<string, unknown> }).live.size === 0, 15_000)
}, 90_000)

test('khởi động lại: lần chạy dở thành hỏng, thread thử của bộ câu thử bị dọn, thread nháp giữ nguyên', async () => {
  const { botId, runId } = await setupRun({ live: 'CD-RESTART', draft: 'CD-RESTART-2', cases: [phrase('x', { mustInclude: ['y'] })] })
  const { spec: base } = await readBotSpec(db, master, botId)
  const th = await createTestThread(db, master, { botId, userId: 'u1', purpose: 'run', runId, spec: base, skillOverrides: {}, autoDeny: true })
  const out = await recoverBotTestRuns(db)
  expect(out.runs).toBeGreaterThanOrEqual(1)
  expect(await testRunStatus(db, master, runId)).toMatchObject({ status: 'failed', stopReason: 'restart' })
  expect(await db.select().from(schema.thread).where(eq(schema.thread.id, th))).toEqual([])
  // Còn thread của nháp.
  expect((await db.select().from(schema.thread).where(eq(schema.thread.botId, botId))).map((x) => x.kind)).toEqual(['test'])
  expect(await db.select().from(schema.botTestThread).where(eq(schema.botTestThread.purpose, 'run'))).toEqual([])
})
