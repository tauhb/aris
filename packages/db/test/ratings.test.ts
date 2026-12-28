import { eq, inArray, sql } from 'drizzle-orm'
import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import {
  appendMessage, clearReview, createDb, listRatings, needsReviewFor, newWrappedSpaceKey, ratingPrefill, ratingsForChannelMessages, ratingsForViewer, ratingSummary,
  recordBotVersion, runMigrations, schema, setRating, withTenant, sealChannelText, channelSpaceKey, type Db,
} from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
const NOW = new Date('2026-06-15T12:00:00Z')
const ago = (days: number) => new Date(NOW.getTime() - days * 86_400_000)

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); const a = createDb(t.appUrl)
  sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values([{ id: 'u1', name: 'Lan', email: 'u1@x.vn' }, { id: 'u2', name: 'Minh', email: 'u2@x.vn' }])
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'A', ownerId: 'u1' })
  await sys.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' })
  await sys.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
})
beforeEach(async () => {
  await sys.delete(schema.botRating)
  await sys.delete(schema.botTestCase)
  await sys.delete(schema.channel)
  await sys.delete(schema.botGroup)
  await sys.delete(schema.thread)
  await sys.delete(schema.botVersion)
  await sys.delete(schema.bot)
  await sys.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris', instructions: 'Trả lời ngắn', modelProvider: 'c1', modelId: 'deepseek/chat' })
  await recordBotVersion(sys, master, { botId: 'b1', by: 'system', source: 'initial' })
  await sys.update(schema.botVersion).set({ createdAt: ago(60) })
  await sys.insert(schema.thread).values([
    { id: 't1', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u1', kind: 'bot' },
    { id: 't9', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u1', kind: 'test' },
    { id: 'tg', orgId: 'o1', spaceId: 's1', botId: null, userId: null, kind: 'group' },
  ])
  await sys.insert(schema.botGroup).values({ id: 'g1', orgId: 'o1', spaceId: 's1', threadId: 'tg', name: 'Nhóm', mainBotId: 'b1', createdBy: 'u1' })
  await sys.insert(schema.run).values([
    { id: 'run1', orgId: 'o1', spaceId: 's1', threadId: 't1', botId: 'b1', userId: 'u1', status: 'completed' },
    { id: 'run2', orgId: 'o1', spaceId: 's1', threadId: 't1', botId: 'b1', userId: 'u1', status: 'completed', trigger: 'channel' },
  ])
  const m = (id: string, threadId: string, role: 'user' | 'bot', text: string, runId?: string) =>
    sys.transaction((tx) => appendMessage(tx, master, { id, threadId, role, blocks: [{ type: 'text', text }], runId }))
  await m('m0', 't1', 'user', 'Gói Pro có hoàn tiền không?')
  await m('m1', 't1', 'bot', 'Gói Pro không hoàn tiền sau 7 ngày.', 'run1')
  await m('m9', 't9', 'bot', 'Trả lời thử')
  await m('mg', 'tg', 'bot', 'Nhóm trả lời', 'run1')
  // Kênh: c1 + ct1 (bot b1) + cm0 khách hỏi, cm1 bot trả lời kèm runId.
  await sys.insert(schema.channel).values({ id: 'c1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', kind: 'telegram', name: 'Shop', autoReplyStrangers: true, credential: 'x' })
  await sys.insert(schema.channelContact).values({ id: 'k1', orgId: 'o1', channelId: 'c1', externalId: '1', displayName: 'Chị Hạnh' })
  await sys.insert(schema.channelThread).values({ id: 'ct1', orgId: 'o1', channelId: 'c1', kind: 'direct', externalId: '1', contactId: 'k1', botId: 'b1' })
  const key = await channelSpaceKey(sys, master, 's1')
  await sys.insert(schema.channelMessage).values([
    { id: 'cm0', orgId: 'o1', channelId: 'c1', threadId: 'ct1', direction: 'in', sender: 'contact', contactId: 'k1', text: sealChannelText(key, 'cm0', 'Ship bao lâu?'), createdAt: ago(3) },
    { id: 'cm1', orgId: 'o1', channelId: 'c1', threadId: 'ct1', direction: 'out', sender: 'bot', runId: 'run2', text: sealChannelText(key, 'cm1', 'Ship 3 ngày.'), createdAt: ago(2.9) },
  ])
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

const rate = (messageId: string, value: 1 | -1 | null, extra: { comment?: string | null; rater?: string; userId?: string } = {}) =>
  setRating(sys, master, { target: { messageId }, rater: extra.rater ?? 'user:u1', userId: extra.userId ?? 'u1', value, comment: extra.comment, surface: 'web' })

test('setRating thêm, đổi, gỡ; một dòng mỗi người chấm', async () => {
  const r1 = await setRating(sys, master, { target: { messageId: 'm1' }, rater: 'user:u1', userId: 'u1', value: -1, comment: 'Sai chính sách', surface: 'web' })
  expect(r1).toEqual({ value: -1, comment: 'Sai chính sách' })
  const id = (await sys.select().from(schema.botRating))[0]!.id
  const r2 = await setRating(sys, master, { target: { messageId: 'm1' }, rater: 'user:u1', userId: 'u1', value: 1, surface: 'web' })
  expect(r2).toEqual({ value: 1, comment: null })
  const rows = await sys.select().from(schema.botRating)
  expect(rows).toHaveLength(1)
  expect(rows[0]!.id).toBe(id) // giữ id để AAD của comment còn đúng
  expect(await setRating(sys, master, { target: { messageId: 'm1' }, rater: 'user:u1', userId: 'u1', value: null, surface: 'web' })).toBeNull()
  expect(await sys.select().from(schema.botRating)).toHaveLength(0)
})

test('setRating: comment giữ khi cùng điểm, ghi đè khi gửi lại, rỗng thành null', async () => {
  await rate('m1', -1, { comment: 'Sai' })
  expect(await rate('m1', -1)).toEqual({ value: -1, comment: 'Sai' })
  expect(await rate('m1', -1, { comment: 'Sai giá' })).toEqual({ value: -1, comment: 'Sai giá' })
  expect(await rate('m1', -1, { comment: '' })).toEqual({ value: -1, comment: null })
  expect((await sys.select().from(schema.botRating))[0]!.comment).toBeNull()
  // Người khác chấm cùng tin: dòng riêng.
  await rate('m1', 1, { rater: 'user:u2', userId: 'u2' })
  expect(await sys.select().from(schema.botRating)).toHaveLength(2)
})

test('setRating điền bot_id, space_id, run_id; comment mã hoá', async () => {
  await setRating(sys, master, { target: { messageId: 'm1' }, rater: 'user:u1', userId: 'u1', value: -1, comment: 'x', surface: 'web' })
  const [row] = await sys.select().from(schema.botRating)
  expect(row).toMatchObject({ botId: 'b1', spaceId: 's1', runId: 'run1' }); expect(row!.comment).not.toBe('x')
})

test('setRating từ chối tin user và thread test', async () => {
  await expect(setRating(sys, master, { target: { messageId: 'm0' }, rater: 'user:u1', value: 1, surface: 'web' })).rejects.toMatchObject({ code: 'NOT_BOT' })
  await expect(setRating(sys, master, { target: { messageId: 'm9' }, rater: 'user:u1', value: 1, surface: 'web' })).rejects.toMatchObject({ code: 'TEST_THREAD' })
  await expect(setRating(sys, master, { target: { messageId: 'zz' }, rater: 'user:u1', value: 1, surface: 'web' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(setRating(sys, master, { target: { channelMessageId: 'cm0' }, rater: 'visitor:v', value: 1, surface: 'widget' })).rejects.toMatchObject({ code: 'NOT_BOT' })
})

test('setRating tin kênh lấy bot theo run', async () => {
  const r = await setRating(sys, master, { target: { channelMessageId: 'cm1' }, rater: 'contact:k1', value: -1, comment: 'Chậm', surface: 'telegram' })
  expect(r).toEqual({ value: -1, comment: 'Chậm' })
  expect((await sys.select().from(schema.botRating))[0]).toMatchObject({ botId: 'b1', spaceId: 's1', runId: 'run2', channelMessageId: 'cm1', messageId: null, surface: 'telegram' })
  expect(await ratingsForChannelMessages(sys, { channelMessageIds: ['cm0', 'cm1'], rater: 'contact:k1' })).toEqual(new Map([['cm1', -1]]))
  expect((await ratingsForChannelMessages(sys, { channelMessageIds: ['cm1'], rater: 'contact:other' })).size).toBe(0)
})

test('setRating qua withTenant (RLS) và ratingsForViewer', async () => {
  const r = await withTenant(app, { userId: 'u1', orgId: 'o1' }, (tx) => setRating(tx, master, { target: { messageId: 'm1' }, rater: 'user:u1', userId: 'u1', value: -1, comment: 'Sai', surface: 'web' }))
  expect(r).toEqual({ value: -1, comment: 'Sai' })
  const map = await withTenant(app, { userId: 'u1', orgId: 'o1' }, (tx) => ratingsForViewer(tx, master, { spaceId: 's1', messageIds: ['m0', 'm1'], rater: 'user:u1' }))
  expect([...map]).toEqual([['m1', { value: -1, comment: 'Sai' }]])
  expect((await ratingsForViewer(sys, master, { spaceId: 's1', messageIds: ['m1'], rater: 'user:u2' })).size).toBe(0)
})

const failedRun = (id: string, createdAt: Date, extra: Partial<typeof schema.run.$inferInsert> = {}) =>
  sys.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: 't1', botId: 'b1', userId: 'u1', status: 'failed', createdAt, ...extra })
const downAt = async (id: string, at: Date, rater = 'user:u1') => {
  await sys.insert(schema.botRating).values({ id, orgId: 'o1', spaceId: 's1', botId: 'b1', messageId: 'm1', rater, value: -1, surface: 'web', createdAt: at })
}

test('needsReviewFor: 👎 sau phiên bản mới nhất; drift không đẩy mốc; Đã xem đẩy mốc; lượt lỗi trừ budget_exceeded và test', async () => {
  await downAt('r1', ago(5))
  await failedRun('f1', ago(4))
  await failedRun('f2', ago(4), { endReason: 'budget_exceeded' })
  await failedRun('f3', ago(4), { trigger: 'test' })
  expect([...(await needsReviewFor(sys, ['b1'], NOW))]).toEqual([['b1', { down: 1, failed: 1, since: ago(30), version: null }]])
  // Bản drift mới không đẩy mốc.
  await sys.insert(schema.botVersion).values({ id: 'v-drift', orgId: 'o1', spaceId: 's1', botId: 'b1', version: 2, spec: 'x', specHash: 'h', source: 'drift', by: 'system', createdAt: ago(1) })
  expect((await needsReviewFor(sys, ['b1'], NOW)).get('b1')).toMatchObject({ down: 1, failed: 1, version: null })
  // Bản thật mới hơn 👎 thì sạch.
  await sys.insert(schema.botVersion).values({ id: 'v-edit', orgId: 'o1', spaceId: 's1', botId: 'b1', version: 3, spec: 'x', specHash: 'h2', source: 'edit', by: 'u1', createdAt: ago(3) })
  expect((await needsReviewFor(sys, ['b1'], NOW)).size).toBe(0)
  // 👎 mới sau bản đó hiện lại; Đã xem thì mất.
  await downAt('r2', ago(2), 'user:u2')
  expect((await needsReviewFor(sys, ['b1'], NOW)).get('b1')).toEqual({ down: 1, failed: 0, since: ago(3), version: 3 })
  await clearReview(sys, 'b1', ago(1))
  expect((await needsReviewFor(sys, ['b1'], NOW)).size).toBe(0)
  // Mốc tối thiểu 30 ngày: 👎 cũ hơn 30 ngày không tính dù không có bản mới.
  await sys.update(schema.bot).set({ reviewClearedAt: null })
  await sys.delete(schema.botVersion).where(eq(schema.botVersion.id, 'v-edit'))
  await sys.delete(schema.botVersion).where(eq(schema.botVersion.id, 'v-drift'))
  await sys.delete(schema.botRating)
  await sys.delete(schema.run).where(inArray(schema.run.id, ['f1', 'f2', 'f3']))
  await downAt('r3', ago(40))
  expect((await needsReviewFor(sys, ['b1'], NOW)).size).toBe(0)
  // Bot lưu trữ bị loại.
  await downAt('r4', ago(1), 'user:u2')
  expect((await needsReviewFor(sys, ['b1'], NOW)).size).toBe(1)
  await sys.update(schema.bot).set({ archivedAt: NOW })
  expect((await needsReviewFor(sys, ['b1'], NOW)).size).toBe(0)
  expect((await needsReviewFor(sys, [], NOW)).size).toBe(0)
})

test('ratingSummary: byDay đủ ngày theo múi giờ; satisfaction null khi 0 đánh giá', async () => {
  const empty = await ratingSummary(sys, { orgId: 'o1', days: 7, tz: 'Asia/Ho_Chi_Minh', now: NOW })
  expect(empty).toMatchObject({ total: 0, up: 0, down: 0, satisfaction: null, failed: 0, byBot: [], bySurface: [], needsReviewBots: 0 })
  expect(empty.byDay).toHaveLength(8)
  expect(empty.byDay.every((d) => d.up === 0 && d.down === 0)).toBe(true)
  // 2026-06-14T18:00Z là 15/06 01:00 giờ Việt Nam; 2026-06-14T10:00Z là 14/06 17:00.
  await sys.insert(schema.botRating).values([
    { id: 'a', orgId: 'o1', spaceId: 's1', botId: 'b1', messageId: 'm1', rater: 'user:u1', value: -1, comment: 'x', surface: 'web', createdAt: new Date('2026-06-14T18:00:00Z') },
    { id: 'b', orgId: 'o1', spaceId: 's1', botId: 'b1', messageId: 'm1', rater: 'user:u2', value: 1, surface: 'web', createdAt: new Date('2026-06-14T10:00:00Z') },
    { id: 'c', orgId: 'o1', spaceId: 's1', botId: 'b1', channelMessageId: 'cm1', rater: 'contact:k1', value: 1, surface: 'telegram', createdAt: new Date('2026-06-13T10:00:00Z') },
    { id: 'old', orgId: 'o1', spaceId: 's1', botId: 'b1', channelMessageId: 'cm1', rater: 'contact:zz', value: -1, surface: 'telegram', createdAt: ago(20) },
  ])
  await failedRun('f1', ago(1)); await failedRun('f2', ago(1), { endReason: 'budget_exceeded' })
  const s = await ratingSummary(sys, { orgId: 'o1', days: 7, tz: 'Asia/Ho_Chi_Minh', now: NOW })
  expect(s).toMatchObject({ total: 3, up: 2, down: 1, withComment: 1, failed: 1, needsReviewBots: 1 })
  expect(s.satisfaction).toBeCloseTo(2 / 3)
  expect(s.byDay.find((d) => d.day === '2026-06-15')).toEqual({ day: '2026-06-15', up: 0, down: 1 })
  expect(s.byDay.find((d) => d.day === '2026-06-14')).toEqual({ day: '2026-06-14', up: 1, down: 0 })
  expect(s.byDay.find((d) => d.day === '2026-06-13')).toEqual({ day: '2026-06-13', up: 1, down: 0 })
  expect(s.byDay.find((d) => d.day === '2026-06-12')).toEqual({ day: '2026-06-12', up: 0, down: 0 })
  expect(s.byBot).toEqual([{ botId: 'b1', name: 'Aris', up: 2, down: 1, failed: 1, needsReview: true }])
  expect(s.bySurface).toEqual([{ surface: 'telegram', up: 1, down: 0 }, { surface: 'web', up: 1, down: 1 }])
  // Phạm vi botIds khác: không có gì.
  expect(await ratingSummary(sys, { orgId: 'o1', botIds: ['zz'], days: 30, tz: 'UTC', now: NOW })).toMatchObject({ total: 0, byBot: [], needsReviewBots: 0 })
})

test('listRatings: lọc 👎 + có nhận xét, phân trang con trỏ, answer giải mã, testCaseId, link', async () => {
  await sys.insert(schema.botRating).values([
    { id: 'r1', orgId: 'o1', spaceId: 's1', botId: 'b1', messageId: 'm1', rater: 'user:u1', userId: 'u1', value: -1, surface: 'web', createdAt: ago(1) },
    { id: 'r2', orgId: 'o1', spaceId: 's1', botId: 'b1', channelMessageId: 'cm1', rater: 'contact:k1', value: -1, surface: 'telegram', createdAt: ago(2) },
    { id: 'r3', orgId: 'o1', spaceId: 's1', botId: 'b1', messageId: 'mg', rater: 'visitor:v1', value: 1, surface: 'widget', createdAt: ago(3) },
    { id: 'r4', orgId: 'o1', spaceId: 's1', botId: 'b1', messageId: 'mg', rater: 'user:u2', userId: 'u2', value: -1, surface: 'web', createdAt: ago(4) },
  ])
  // Gắn comment mã hoá đúng AAD thông qua setRating.
  await rate('m1', -1, { comment: 'Sai chính sách' })
  const all = await listRatings(sys, master, { orgId: 'o1', filter: { days: 30 }, now: NOW, limit: 2 })
  expect(all.rows).toHaveLength(2)
  expect(all.next).not.toBeNull()
  const page2 = await listRatings(sys, master, { orgId: 'o1', filter: { days: 30 }, now: NOW, limit: 2, cursor: all.next })
  expect(page2.next).toBeNull()
  const byId = new Map([...all.rows, ...page2.rows].map((r) => [r.id, r]))
  expect(byId.size).toBe(4)
  expect(byId.get('r2')).toMatchObject({ answer: 'Ship 3 ngày.', rater: { kind: 'contact', name: 'Chị Hạnh' }, link: { kind: 'channel', channelThreadId: 'ct1' }, botName: 'Aris', surface: 'telegram' })
  expect(byId.get('r3')).toMatchObject({ rater: { kind: 'visitor', name: 'Khách website' }, answer: 'Nhóm trả lời', link: { kind: 'group', groupId: 'g1' } })
  expect(byId.get('r4')!.rater).toEqual({ kind: 'user', name: 'Minh' })
  const mine = [...byId.values()].find((r) => r.rater.name === 'Lan')!
  expect(mine).toMatchObject({ comment: 'Sai chính sách', answer: 'Gói Pro không hoàn tiền sau 7 ngày.', link: { kind: 'thread', botId: 'b1', userId: 'u1' }, testCaseId: null })
  // Lọc 👎 + có nhận xét.
  const f = await listRatings(sys, master, { orgId: 'o1', filter: { days: 30, value: -1, withComment: true }, now: NOW })
  expect(f.rows.map((r) => r.comment)).toEqual(['Sai chính sách'])
  expect((await listRatings(sys, master, { orgId: 'o1', filter: { days: 30, surface: 'telegram' }, now: NOW })).rows.map((r) => r.id)).toEqual(['r2'])
  expect((await listRatings(sys, master, { orgId: 'o1', botIds: ['zz'], filter: { days: 30 }, now: NOW })).rows).toEqual([])
  expect((await listRatings(sys, master, { orgId: 'o1', filter: { days: 7, value: 1 }, now: NOW })).rows.map((r) => r.id)).toEqual(['r3'])
  // testCaseId qua left join.
  await sys.insert(schema.botTestCase).values({ id: 'tc1', orgId: 'o1', spaceId: 's1', botId: 'b1', position: 0, message: 'x', rubric: 'y', createdBy: 'u1', ratingId: mine.id })
  expect((await listRatings(sys, master, { orgId: 'o1', filter: { days: 30, withComment: true }, now: NOW })).rows[0]!.testCaseId).toBe('tc1')
})

test('ratingPrefill: lấy câu hỏi trước đó; rubric từ nhận xét hoặc mặc định', async () => {
  await rate('m1', -1, { comment: 'Sai chính sách' })
  const id1 = (await sys.select().from(schema.botRating))[0]!.id
  expect(await ratingPrefill(sys, master, id1, 'b1')).toEqual({
    botId: 'b1', message: 'Gói Pro có hoàn tiền không?', rubric: 'Câu trả lời không được lặp lại lỗi người dùng đã chê: «Sai chính sách»', testCaseId: null,
  })
  await setRating(sys, master, { target: { channelMessageId: 'cm1' }, rater: 'contact:k1', value: -1, surface: 'telegram' })
  const id2 = (await sys.select().from(schema.botRating).where(eq(schema.botRating.channelMessageId, 'cm1')))[0]!.id
  expect(await ratingPrefill(sys, master, id2, 'b1')).toEqual({
    botId: 'b1', message: 'Ship bao lâu?', rubric: 'Câu trả lời phải giải quyết đúng câu hỏi và khác câu trả lời đã bị chê: «Ship 3 ngày.»', testCaseId: null,
  })
  await expect(ratingPrefill(sys, master, 'nope', 'b1')).rejects.toMatchObject({ code: 'NOT_FOUND' })
  // Đánh giá của bot khác: NOT_FOUND ngay, không giải mã.
  await expect(ratingPrefill(sys, master, id1, 'b-khac')).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('listRatings: con trỏ không bỏ sót dòng cùng mili giây; lọc botId', async () => {
  const at = '2026-06-15 10:00:00.123456+00'
  await sys.execute(sql`insert into bot_rating (id, org_id, space_id, bot_id, message_id, rater, value, surface, created_at) values
    ('q1', 'o1', 's1', 'b1', 'm1', 'user:u1', -1, 'web', ${at}::timestamptz), ('q2', 'o1', 's1', 'b1', 'm1', 'user:u2', -1, 'web', ${at}::timestamptz),
    ('q3', 'o1', 's1', 'b1', 'm1', 'user:u3', 1, 'web', '2026-06-15 10:00:00.123999+00'::timestamptz), ('q4', 'o1', 's1', 'b1', 'm1', 'user:u4', 1, 'web', '2026-06-15 10:00:00.123001+00'::timestamptz)`)
  const seen: string[] = []
  let cursor: string | null = null
  for (let i = 0; i < 6; i++) {
    const pg = await listRatings(sys, master, { orgId: 'o1', filter: { days: 7 }, now: NOW, limit: 1, cursor })
    seen.push(...pg.rows.map((r) => r.id))
    cursor = pg.next
    if (!cursor) break
  }
  expect(seen).toEqual(['q3', 'q2', 'q1', 'q4'])
  await sys.insert(schema.bot).values({ id: 'b2', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Khác', instructions: 'x', modelProvider: 'c1', modelId: 'deepseek/chat' })
  await sys.update(schema.botRating).set({ botId: 'b2' }).where(eq(schema.botRating.id, 'q4'))
  expect((await listRatings(sys, master, { orgId: 'o1', filter: { days: 7, botId: 'b2' }, now: NOW })).rows.map((r) => r.id)).toEqual(['q4'])
})

test('setRating: hai lần chấm đầu tiên đồng thời không lỗi, một dòng', async () => {
  const go = (value: 1 | -1) => setRating(sys, master, { target: { messageId: 'm1' }, rater: 'user:u1', userId: 'u1', value, surface: 'web' })
  const res = await Promise.all([go(1), go(-1)])
  expect(res).toHaveLength(2)
  expect(await sys.select().from(schema.botRating)).toHaveLength(1)
})

test('GĐ 3 đợt 4: không chấm được tin mật; thống kê không đọc tin mật, không đếm lượt lỗi mật hay loại lạ', async () => {
  await sys.insert(schema.thread).values([
    { id: 't-mat', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u1', kind: 'sealed' },
    { id: 't-la', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u1', kind: 'later-kind' },
  ])
  await sys.insert(schema.run).values([
    { id: 'run-mat', orgId: 'o1', spaceId: 's1', threadId: 't-mat', botId: 'b1', userId: 'u1', status: 'failed', createdAt: ago(1) },
    { id: 'run-la', orgId: 'o1', spaceId: 's1', threadId: 't-la', botId: 'b1', userId: 'u1', status: 'failed', createdAt: ago(1) },
  ])
  await sys.transaction((tx) => appendMessage(tx, master, { id: 'mm', threadId: 't-mat', role: 'bot', runId: 'run-mat', blocks: [{ type: 'text', text: 'đáp mật' }] }))
  await expect(setRating(sys, master, { target: { messageId: 'mm' }, rater: 'user:u1', value: -1, surface: 'web' })).rejects.toMatchObject({ code: 'TEST_THREAD' })
  const summary = () => ratingSummary(sys, { orgId: 'o1', botIds: ['b1'], days: 30, tz: 'Asia/Ho_Chi_Minh', now: NOW })
  expect(await summary()).toMatchObject({ failed: 0, byBot: [], needsReviewBots: 0 })
  expect((await needsReviewFor(sys, ['b1'], NOW)).size).toBe(0)
  // Dòng đánh giá lọt vào bằng đường khác: danh sách không đọc tin, không đưa liên kết tới cuộc mật.
  await sys.insert(schema.botRating).values({ orgId: 'o1', spaceId: 's1', botId: 'b1', messageId: 'mm', rater: 'user:u1', userId: 'u1', value: -1, surface: 'web', createdAt: ago(1) })
  const { rows } = await listRatings(sys, master, { orgId: 'o1', botIds: ['b1'], filter: { days: 30 }, now: NOW })
  expect(rows.map((r) => [r.answer, r.link])).toEqual([['', null]])
})
