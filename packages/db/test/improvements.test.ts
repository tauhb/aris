import { eq, sql } from 'drizzle-orm'
import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { IMPROVE_LIMITS, type ImproveResult } from '@aris/contracts'
import {
  appendMessage, collectImproveInputs, createDb, createTopic, discardImprovement, ensureBotVersion, failImprovement, getImprovement, HIDDEN_RATING_TEXT, ImproveError, listImprovements, listRatings, logKbSearch, markGrouped,
  markImproveApplied, newWrappedSpaceKey, openImprovement, openImprovementOf, ratingPrefill, recordBotVersion, recoverImprovements, retryImprovement, runMigrations, saveImproveAnalysis,
  schema, setImproveTesting, setRating, settleImproveTest, staleIfChanged, type Db, type ImproveInputs,
} from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db
const ends: Array<() => Promise<void>> = []
const DAY = 86_400_000
const ago = (days: number) => new Date(Date.now() - days * DAY)
const empty: ImproveInputs = { down: [], up: [], failed: [], gaps: [] }
const result: ImproveResult = {
  diagnosis: [{ id: 'd1', title: 'Thiếu chính sách', explain: 'Bot không biết hoàn tiền', cause: 'instructions', evidence: ['r1'] }],
  changes: [{ id: 'c1', target: { kind: 'instructions' }, after: 'Trả lời ngắn, nêu chính sách hoàn tiền', reason: 'Thêm chính sách', fixes: ['d1'] }, { id: 'c2', target: { kind: 'skill', skillId: 'k1' }, after: 'x', reason: 'y', fixes: [] }],
}

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); sys = s.db; ends.push(() => s.pool.end())
  await sys.insert(schema.user).values([{ id: 'u1', name: 'Lan', email: 'u1@x.vn' }])
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'A', ownerId: 'u1' })
  await sys.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' })
  await sys.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
})
beforeEach(async () => {
  await sys.delete(schema.botImprovement)
  await sys.delete(schema.botRating)
  await sys.delete(schema.kbGapTopic)
  await sys.delete(schema.kbSearchLog)
  await sys.delete(schema.thread)
  await sys.delete(schema.botVersion)
  await sys.delete(schema.bot)
  await sys.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris', instructions: 'Trả lời ngắn', modelProvider: 'c1', modelId: 'deepseek/chat' })
  await recordBotVersion(sys, master, { botId: 'b1', by: 'system', source: 'initial' })
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

const open1 = () => openImprovement(sys, master, { botId: 'b1', by: 'user:u1' })
const statusOf = async (id: string) => (await sys.select().from(schema.botImprovement).where(eq(schema.botImprovement.id, id)))[0]!.status

test('openImprovement: một phiên mở mỗi bot', async () => {
  const { id } = await open1()
  expect(await openImprovementOf(sys, 'b1')).toBe(id)
  const rec = await getImprovement(sys, master, id)
  expect(rec).toMatchObject({ status: 'analyzing', attempt: 1, baseVersion: 1, botId: 'b1', spaceId: 's1', createdBy: 'user:u1', inputs: null, result: null, selection: null })
  await expect(open1()).rejects.toMatchObject({ code: 'OPEN_EXISTS' })
  // đua đồng thời: đúng một bên thắng, bên kia OPEN_EXISTS
  await discardImprovement(sys, { id })
  const rs = await Promise.allSettled([open1(), open1()])
  expect(rs.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
  expect((rs.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason).toBeInstanceOf(ImproveError)
  await expect(openImprovement(sys, master, { botId: 'nope', by: 'user:u1' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('collectImproveInputs: giới hạn, 👎 có nhận xét trước, bỏ lượt budget_exceeded và test, gap open của bot', async () => {
  await sys.insert(schema.thread).values([{ id: 't1', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u1', kind: 'bot' }])
  const m = (id: string, role: 'user' | 'bot', text: string, runId?: string) => sys.transaction((tx) => appendMessage(tx, master, { id, threadId: 't1', role, blocks: [{ type: 'text', text }], runId }))
  await sys.insert(schema.run).values({ id: 'run1', orgId: 'o1', spaceId: 's1', threadId: 't1', botId: 'b1', userId: 'u1', status: 'completed' })
  await m('m0', 'user', 'Gói Pro hoàn tiền không?')
  await m('m1', 'bot', 'Không hoàn tiền.', 'run1')
  // 45 lượt 👎: i<5 có nhận xét; i càng lớn càng cũ. Một 👎 quá cũ (ngoài cửa sổ) và một 👍.
  for (let i = 0; i < 45; i++) {
    await setRating(sys, master, { target: { messageId: 'm1' }, rater: `visitor:${i}`, value: -1, comment: i >= 40 ? `chê ${i}` : null, surface: 'web' })
    await sys.update(schema.botRating).set({ createdAt: ago(1 + i * 0.1) }).where(eq(schema.botRating.rater, `visitor:${i}`))
  }
  await setRating(sys, master, { target: { messageId: 'm1' }, rater: 'visitor:old', value: -1, comment: 'rất cũ', surface: 'web' })
  await sys.update(schema.botRating).set({ createdAt: ago(100) }).where(eq(schema.botRating.rater, 'visitor:old'))
  // 12 👍: 2 cái cũ nhất có nhận xét; chỉ lấy 10 gần nhất, không ưu tiên nhận xét.
  for (let i = 0; i < 12; i++) {
    await setRating(sys, master, { target: { messageId: 'm1' }, rater: `visitor:up${i}`, value: 1, comment: i >= 10 ? `khen ${i}` : null, surface: 'web' })
    await sys.update(schema.botRating).set({ createdAt: ago(1 + i * 0.1) }).where(eq(schema.botRating.rater, `visitor:up${i}`))
  }
  // 👍 mới nhất trên tin dài để kiểm tra cắt.
  await m('mlong', 'user', 'Q'.repeat(1500))
  await m('mlong2', 'bot', 'A'.repeat(2500), 'run1')
  await setRating(sys, master, { target: { messageId: 'mlong2' }, rater: 'visitor:long', value: 1, surface: 'web' })
  await sys.update(schema.botRating).set({ createdAt: ago(0.5) }).where(eq(schema.botRating.rater, 'visitor:long'))

  // 25 lượt lỗi thừa để kiểm tra trần 20 và thứ tự mới trước.
  await sys.insert(schema.run).values(Array.from({ length: 25 }, (_, i) => ({ id: `fx${i}`, orgId: 'o1', spaceId: 's1', threadId: 't1', botId: 'b1', userId: 'u1', status: 'failed', createdAt: ago(2 + i * 0.01) })))
  // Lượt lỗi: f1 có tin bot, f2 chạm trần, f3 thử, f4 chưa có tin bot, f5 ngoài cửa sổ.
  await sys.insert(schema.run).values([
    { id: 'f1', orgId: 'o1', spaceId: 's1', threadId: 't1', botId: 'b1', userId: 'u1', status: 'failed', error: { message: 'Model hết hạn mức' } },
    { id: 'f2', orgId: 'o1', spaceId: 's1', threadId: 't1', botId: 'b1', userId: 'u1', status: 'failed', endReason: 'budget_exceeded' },
    { id: 'f3', orgId: 'o1', spaceId: 's1', threadId: 't1', botId: 'b1', userId: 'u1', status: 'failed', trigger: 'test' },
    { id: 'f4', orgId: 'o1', spaceId: 's1', threadId: 't1', botId: 'b1', userId: 'u1', status: 'failed', error: { code: 'x', detail: 'y'.repeat(400) } },
    { id: 'f5', orgId: 'o1', spaceId: 's1', threadId: 't1', botId: 'b1', userId: 'u1', status: 'failed', createdAt: ago(100) },
  ])
  await m('m2', 'user', 'Câu hỏi lượt lỗi 1')
  await m('m3', 'bot', 'Trả lời dở', 'f1')
  await m('m4', 'user', 'Câu hỏi lượt lỗi 4')
  await sys.update(schema.run).set({ createdAt: sql`now()` }).where(eq(schema.run.id, 'f4'))

  // Gap open của b1 (log gắn bot b1) và một gap của bot khác.
  const mkGap = async (title: string, botId: string, q: string) => {
    const tp = await createTopic(sys, master, { orgId: 'o1', spaceId: 's1', title, collectionIds: [], embedding: null, embedModel: null })
    await logKbSearch(sys, master, { orgId: 'o1', spaceId: 's1', botId, runId: null, query: q, collectionIds: [], hits: 0, topSimilarity: null, guest: false })
    const logs = await sys.select().from(schema.kbSearchLog)
    const row = logs.find((l) => l.botId === botId && l.gapTopicId === null)!
    await markGrouped(sys, [row.id], tp)
    return tp
  }
  const g1 = await mkGap('Hoàn tiền', 'b1', 'Hoàn tiền thế nào?')
  await sys.insert(schema.bot).values({ id: 'b2', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Khác', modelProvider: 'c1', modelId: 'deepseek/chat' })
  await mkGap('Việc khác', 'b2', 'Câu khác')

  const inp = await collectImproveInputs(sys, master, { botId: 'b1', since: ago(IMPROVE_LIMITS.windowDays) })
  expect(inp.down).toHaveLength(IMPROVE_LIMITS.down)
  expect(inp.down.slice(0, 5).every((d) => d.comment !== null)).toBe(true) // có nhận xét trước
  expect(inp.down.slice(0, 5).map((d) => d.comment)).toEqual(['chê 40', 'chê 41', 'chê 42', 'chê 43', 'chê 44'])
  expect(inp.down.slice(5).every((d) => d.comment === null)).toBe(true)
  expect(inp.down.some((d) => d.comment === 'rất cũ')).toBe(false)
  expect(inp.down[0]).toMatchObject({ question: 'Gói Pro hoàn tiền không?', answer: 'Không hoàn tiền.', surface: 'web' })
  expect(inp.down[0]!.at).toBeInstanceOf(Date)
  expect(inp.down.slice(5).map((d) => d.at.getTime())).toEqual([...inp.down.slice(5).map((d) => d.at.getTime())].sort((a, b) => b - a)) // mới trước
  // 👍: tối đa 10, mới nhất trước (không ưu tiên nhận xét); 2 cái cũ nhất (có nhận xét) bị loại.
  expect(inp.up).toHaveLength(IMPROVE_LIMITS.up)
  expect(inp.up[0]!.question).toHaveLength(IMPROVE_LIMITS.questionChars)
  expect(inp.up[0]!.answer).toHaveLength(IMPROVE_LIMITS.answerChars)
  expect(inp.up.slice(1)).toHaveLength(9)
  expect(inp.up.slice(1).every((u) => u.answer === 'Không hoàn tiền.')).toBe(true)
  // Lượt lỗi: tối đa 20, mới nhất trước.
  expect(inp.failed).toHaveLength(IMPROVE_LIMITS.failed)
  expect(inp.failed.map((f) => f.id)).toEqual(['f4', 'f1', ...Array.from({ length: 18 }, (_, i) => `fx${i}`)])
  const f1 = inp.failed.find((f) => f.id === 'f1')!
  expect(f1).toMatchObject({ question: 'Câu hỏi lượt lỗi 1', error: 'Model hết hạn mức' })
  const f4 = inp.failed.find((f) => f.id === 'f4')!
  expect(f4.question).toBe('Câu hỏi lượt lỗi 4')
  expect(f4.error.length).toBe(300)
  expect(inp.gaps).toEqual([{ id: g1, title: 'Hoàn tiền', questionCount: 1, examples: ['Hoàn tiền thế nào?'] }])
  expect(inp.gaps.length).toBeLessThanOrEqual(IMPROVE_LIMITS.gaps)
  // Gap tính trong cửa sổ: câu hỏi cũ hơn `since` không được tính.
  expect((await collectImproveInputs(sys, master, { botId: 'b1', since: new Date(Date.now() + 60_000) })).gaps).toEqual([])
})

test('vòng đời: analyzing → ready → testing → tested → retry (attempt 2) → … → applied', async () => {
  const { id } = await open1()
  expect(await saveImproveAnalysis(sys, master, { id, inputs: empty, result, costMicros: 120 })).toBe(true)
  expect(await saveImproveAnalysis(sys, master, { id, inputs: empty, result, costMicros: 1 })).toBe(false) // đã ready
  expect(await statusOf(id)).toBe('ready')
  await expect(settleImproveTest(sys, { id })).resolves.toBeUndefined()
  expect(await statusOf(id)).toBe('ready') // không nhảy bước
  await sys.insert(schema.botTestRun).values({ id: 'tr1', orgId: 'o1', spaceId: 's1', botId: 'b1', candidateKind: 'draft', baselineVersion: 1, candidateSpec: 'x', candidateSkills: 'x', by: 'u1' })
  const testRunId = 'tr1'
  const sel = [{ changeId: 'c1', after: 'Đã sửa' }]
  await setImproveTesting(sys, master, { id, selection: sel, testRunId })
  expect(await statusOf(id)).toBe('testing')
  await settleImproveTest(sys, { id })
  expect(await statusOf(id)).toBe('tested')
  let rec = (await getImprovement(sys, master, id))!
  expect(rec.testRunId).toBe('tr1'); expect(rec.selection).toEqual(sel); expect(rec.result).toEqual(result); expect(rec.costMicros).toBe(120)
  expect(rec.inputs).toEqual(empty)
  await retryImprovement(sys, { id, note: 'Ngắn hơn' })
  rec = (await getImprovement(sys, master, id))!
  expect(rec).toMatchObject({ status: 'analyzing', attempt: 2, note: 'Ngắn hơn' })
  await expect(retryImprovement(sys, { id, note: 'x' })).rejects.toMatchObject({ code: 'BAD_STATE' }) // đang analyzing
  await expect(setImproveTesting(sys, master, { id, selection: sel, testRunId: null })).rejects.toMatchObject({ code: 'BAD_STATE' })
  await saveImproveAnalysis(sys, master, { id, inputs: empty, result, costMicros: 30 })
  expect((await getImprovement(sys, master, id))!.costMicros).toBe(150)
  await setImproveTesting(sys, master, { id, selection: sel, testRunId: null })
  expect(await statusOf(id)).toBe('tested')
  expect(await markImproveApplied(sys, { botId: 'b1', version: 2 })).toBe(id)
  rec = (await getImprovement(sys, master, id))!
  expect(rec).toMatchObject({ status: 'applied', appliedVersion: 2 })
  expect(await openImprovementOf(sys, 'b1')).toBeNull()
  expect(await markImproveApplied(sys, { botId: 'b1', version: 3 })).toBeNull()
  await expect(discardImprovement(sys, { id })).rejects.toMatchObject({ code: 'BAD_STATE' })
  const hist = await listImprovements(sys, master, { botId: 'b1' })
  expect(hist).toEqual([{ id, status: 'applied', createdAt: rec.createdAt, by: 'user:u1', appliedVersion: 2, changeCount: 1 }])
})

test('retry quá 3 lần báo LIMIT; discard và fail', async () => {
  const { id } = await open1()
  for (let i = 0; i < 2; i++) {
    await saveImproveAnalysis(sys, master, { id, inputs: empty, result, costMicros: 0 })
    await retryImprovement(sys, { id, note: `lần ${i}` })
  }
  await saveImproveAnalysis(sys, master, { id, inputs: empty, result, costMicros: 0 })
  expect((await getImprovement(sys, master, id))!.attempt).toBe(3)
  await expect(retryImprovement(sys, { id, note: 'x' })).rejects.toMatchObject({ code: 'LIMIT' })
  await expect(retryImprovement(sys, { id: 'none', note: 'x' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  // changeCount lấy từ result khi chưa chọn
  expect((await listImprovements(sys, master, { botId: 'b1' }))[0]!.changeCount).toBe(2)
  await failImprovement(sys, { id, error: 'x' }) // ready: không đổi
  expect(await statusOf(id)).toBe('ready')
  await discardImprovement(sys, { id })
  expect(await statusOf(id)).toBe('discarded')
  const b = await open1()
  await failImprovement(sys, { id: b.id, error: 'Model lỗi' })
  expect(await getImprovement(sys, master, b.id)).toMatchObject({ status: 'failed', error: 'Model lỗi' })
  expect((await listImprovements(sys, master, { botId: 'b1' })).map((h) => h.id)).toEqual([b.id, id])
})

test('staleIfChanged: bản panel mới → stale; bản drift không', async () => {
  const { id } = await open1()
  await saveImproveAnalysis(sys, master, { id, inputs: empty, result, costMicros: 0 })
  expect(await staleIfChanged(sys, { id })).toBe(false)
  await sys.update(schema.bot).set({ instructions: 'Đổi tay' }).where(eq(schema.bot.id, 'b1'))
  expect(await ensureBotVersion(sys, master, 'b1')).toBe(2) // drift
  expect(await staleIfChanged(sys, { id })).toBe(false)
  expect(await statusOf(id)).toBe('ready')
  await sys.update(schema.bot).set({ instructions: 'Đổi qua panel' }).where(eq(schema.bot.id, 'b1'))
  await recordBotVersion(sys, master, { botId: 'b1', by: 'user:u1', source: 'panel' })
  expect(await staleIfChanged(sys, { id })).toBe(true)
  expect(await statusOf(id)).toBe('stale')
  expect(await staleIfChanged(sys, { id })).toBe(false) // đã đóng
  expect(await openImprovementOf(sys, 'b1')).toBeNull()
})

test('recoverImprovements đánh failed phiên analyzing cũ', async () => {
  const { id } = await open1()
  expect(await recoverImprovements(sys, { olderThan: ago(1) })).toBe(0)
  await sys.update(schema.botImprovement).set({ updatedAt: ago(1) }).where(eq(schema.botImprovement.id, id))
  expect(await recoverImprovements(sys, { olderThan: new Date(Date.now() - 600_000) })).toBe(1)
  expect(await getImprovement(sys, master, id)).toMatchObject({ status: 'failed', error: 'Bị ngắt' })
  expect(await recoverImprovements(sys, { olderThan: new Date() })).toBe(0)
})

test('inputs/result/selection mã hoá', async () => {
  const { id } = await open1()
  const inputs: ImproveInputs = { ...empty, up: [{ id: 'r1', question: 'Câu hỏi bí mật', answer: 'Đáp án bí mật' }] }
  await saveImproveAnalysis(sys, master, { id, inputs, result, costMicros: 0 })
  await setImproveTesting(sys, master, { id, selection: [{ changeId: 'c1', after: 'Chọn bí mật' }], testRunId: null })
  const [raw] = await sys.select().from(schema.botImprovement).where(eq(schema.botImprovement.id, id))
  expect(raw!.result).not.toBe(JSON.stringify(result)); expect(raw!.result).not.toContain('chính sách')
  expect(raw!.inputs).not.toContain('bí mật'); expect(raw!.selection).not.toContain('bí mật')
  expect((await getImprovement(sys, master, id))!.inputs).toEqual(inputs)
})

test.each(['work', 'api', 'room'])('collectImproveInputs: lượt lỗi ở thread %s không vào đề xuất (chỉ người của thread đọc được, chủ bot và quản trị thì không)', async (kind) => {
  await sys.insert(schema.thread).values([
    { id: 't1', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u1', kind: 'bot' },
    { id: 'tw', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u1', kind },
  ])
  for (const [th, text] of [['t1', 'câu ở chat'], ['tw', 'câu kín']] as const) await sys.transaction((tx) => appendMessage(tx, master, { threadId: th, role: 'user', blocks: [{ type: 'text', text }] }))
  await sys.insert(schema.run).values(['t1', 'tw'].map((threadId) => ({ id: `f-${threadId}`, orgId: 'o1', spaceId: 's1', threadId, botId: 'b1', userId: 'u1', status: 'failed', createdAt: new Date(Date.now() + 1000) })))
  const inp = await collectImproveInputs(sys, master, { botId: 'b1', since: ago(1) })
  expect(inp.failed.map((f) => f.question)).toEqual(['câu ở chat'])
})

test('collectImproveInputs: lượt lỗi ở chat riêng của chủ cũ (owner_hidden) không vào đề xuất; chủ cũ nhận lại bot thì có', async () => {
  await sys.insert(schema.user).values({ id: 'u-old', name: 'Chủ cũ', email: 'chu-cu@x.vn' }).onConflictDoNothing()
  await sys.insert(schema.thread).values({ id: 'th-old', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u-old', kind: 'bot', ownerHidden: true })
  await sys.transaction((tx) => appendMessage(tx, master, { threadId: 'th-old', role: 'user', blocks: [{ type: 'text', text: 'câu của chủ cũ' }] }))
  await sys.insert(schema.run).values({ id: 'f-old', orgId: 'o1', spaceId: 's1', threadId: 'th-old', botId: 'b1', userId: 'u-old', status: 'failed', createdAt: new Date(Date.now() + 1000) })
  const questions = async () => (await collectImproveInputs(sys, master, { botId: 'b1', since: ago(1) })).failed.map((f) => f.question)
  expect(await questions()).toEqual([])
  const [b] = await sys.select().from(schema.bot).where(eq(schema.bot.id, 'b1'))
  await sys.update(schema.bot).set({ ownerId: 'u-old' }).where(eq(schema.bot.id, 'b1'))
  try { expect(await questions()).toEqual(['câu của chủ cũ']) } finally { await sys.update(schema.bot).set({ ownerId: b!.ownerId }).where(eq(schema.bot.id, 'b1')) }
})

test('đánh giá ở chat riêng của chủ cũ (owner_hidden): Cải thiện bot bỏ qua, danh sách che nội dung, không điền câu thử; chủ cũ nhận lại bot thì có', async () => {
  await sys.insert(schema.user).values({ id: 'u-old', name: 'Chủ cũ', email: 'chu-cu@x.vn' }).onConflictDoNothing()
  await sys.insert(schema.thread).values({ id: 'th-old', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u-old', kind: 'bot', ownerHidden: true })
  await sys.transaction((tx) => appendMessage(tx, master, { id: 'q-old', threadId: 'th-old', role: 'user', blocks: [{ type: 'text', text: 'câu riêng' }] }))
  for (const [id, value] of [['a-down', -1], ['a-up', 1]] as const) {
    await sys.transaction((tx) => appendMessage(tx, master, { id, threadId: 'th-old', role: 'bot', blocks: [{ type: 'text', text: 'đáp riêng' }] }))
    await setRating(sys, master, { target: { messageId: id }, rater: 'user:u-old', value, comment: value === -1 ? 'chê riêng' : null, surface: 'web' })
  }
  const down = async () => (await sys.select().from(schema.botRating).where(eq(schema.botRating.messageId, 'a-down')))[0]!
  const read = async () => {
    const inp = await collectImproveInputs(sys, master, { botId: 'b1', since: ago(1) })
    const list = await listRatings(sys, master, { orgId: 'o1', botIds: ['b1'], filter: { days: 7 } })
    return { inp, list }
  }
  const hidden = await read()
  expect(hidden.inp.down).toEqual([]); expect(hidden.inp.up).toEqual([])
  expect(hidden.list.rows).toHaveLength(2)
  expect(JSON.stringify(hidden.list.rows)).not.toContain('riêng"')
  for (const r of hidden.list.rows) expect(r).toMatchObject({ comment: null, link: null, answer: HIDDEN_RATING_TEXT })
  await expect(ratingPrefill(sys, master, (await down()).id, 'b1')).rejects.toMatchObject({ code: 'NOT_FOUND' })

  await sys.update(schema.bot).set({ ownerId: 'u-old' }).where(eq(schema.bot.id, 'b1'))
  const shown = await read()
  expect(shown.inp.down).toMatchObject([{ question: 'câu riêng', answer: 'đáp riêng', comment: 'chê riêng' }]); expect(shown.inp.up).toHaveLength(1)
  expect(shown.list.rows.map((r) => r.answer)).toEqual(['đáp riêng', 'đáp riêng'])
  expect((await ratingPrefill(sys, master, (await down()).id, 'b1')).message).toBe('câu riêng')
})

test('collectImproveInputs (GĐ 3 đợt 4): lượt lỗi ở thread mật hay loại lạ không thành bằng chứng; chat riêng, nhóm, kênh như cũ', async () => {
  const threads = [['ib', 'bot', 'u1'], ['ig', 'group', null], ['ic', 'channel', null], ['im', 'sealed', 'u1'], ['il', 'later-kind', 'u1']] as const
  for (const [id, kind, userId] of threads) {
    await sys.insert(schema.thread).values({ id, orgId: 'o1', spaceId: 's1', botId: kind === 'group' ? null : 'b1', userId, kind })
    await sys.insert(schema.run).values({ id: `run-${id}`, orgId: 'o1', spaceId: 's1', threadId: id, botId: 'b1', status: 'failed' })
    await sys.transaction((tx) => appendMessage(tx, master, { threadId: id, role: 'user', runId: `run-${id}`, blocks: [{ type: 'text', text: `câu ${kind}` }] }))
  }
  const inp = await collectImproveInputs(sys, master, { botId: 'b1', since: ago(1) })
  expect(inp.failed.map((f) => f.id).sort()).toEqual(['run-ib', 'run-ic', 'run-ig'])
  expect(JSON.stringify(inp)).not.toContain('câu sealed')
})
