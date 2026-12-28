import { randomBytes } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { claimSources, createDb, createTopic, finishSource, logKbSearch, markGrouped, newWrappedSpaceKey, queueDraft, readTopic, runMigrations, schema, seal, type Db } from '@aris/db'
import { KbGapDrafter } from '../src/kb/gap-draft.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, end: () => Promise<void>, drafter: KbGapDrafter, topicId: string

type Reply = { content?: string; before?: () => Promise<void> }
let replies: Reply[] = []
const sent: Array<{ url: string; body: any }> = []
const fakeFetch = (async (url: string, init: RequestInit) => {
  sent.push({ url, body: JSON.parse(String(init.body)) })
  const r = replies.shift() ?? { content: 'không phải json' }
  await r.before?.()
  return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: r.content } }], usage: { prompt_tokens: 300, completion_tokens: 40 } }), { status: 200, headers: { 'content-type': 'application/json' } })
}) as unknown as typeof fetch
const ok = (o: Partial<{ covered_by: string | null; title: string; body: string }> = {}): Reply => ({ content: JSON.stringify({ covered_by: null, title: 'Phép năm chuyển sang năm sau?', body: 'Tối đa {{cần điền: số ngày}} ngày.', ...o }) })

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); sys = s.db; end = () => s.pool.end()
  await sys.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Chung', ownerId: 'u1' })
  await sys.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await sys.insert(schema.modelCredential).values({ id: 'cr1', orgId: 'o1', ownerId: 'u1', label: 'DS', baseUrl: 'http://ds.test/v1', apiKey: seal(master, 'k', 'model_credential:cr1'), models: ['ds-chat'] })
  await sys.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Lan' })
  await sys.insert(schema.thread).values({ id: 't1', orgId: 'o1', spaceId: 's1', botId: 'b1' })
  await sys.insert(schema.orgPolicy).values({ orgId: 'o1', helperModel: 'cr1/ds-chat' }).onConflictDoUpdate({ target: schema.orgPolicy.orgId, set: { helperModel: 'cr1/ds-chat' } })
})
beforeEach(async () => {
  sent.length = 0; replies = []
  await sys.delete(schema.usageRecord); await sys.delete(schema.kbSearchLog); await sys.delete(schema.kbGapTopic); await sys.delete(schema.run)
  await sys.update(schema.orgPolicy).set({ helperModel: 'cr1/ds-chat' }).where(eq(schema.orgPolicy.orgId, 'o1'))
  topicId = await createTopic(sys, master, { orgId: 'o1', spaceId: 's1', title: 'phép năm', collectionIds: [], embedding: null, embedModel: null })
  await sys.insert(schema.run).values({ id: 'r1', orgId: 'o1', spaceId: 's1', threadId: 't1', botId: 'b1', trigger: 'user' })
  await logKbSearch(sys, master, { orgId: 'o1', spaceId: 's1', botId: 'b1', runId: 'r1', query: 'phép năm còn lại gọi 0903123112 được không', collectionIds: [], hits: 0, topSimilarity: null, guest: false, queryEmbedding: null, queryEmbedModel: null })
  const [row] = await sys.select().from(schema.kbSearchLog)
  await markGrouped(sys, [row!.id], topicId)
  await queueDraft(sys, { id: topicId, by: 'u1' })
  drafter = new KbGapDrafter({ db: sys, master, fetch: fakeFetch, deepseekHosts: ['ds.test'] })
})
afterAll(async () => { await end?.(); await t?.drop() })

test('viết nháp: đầu vào đã ẩn định danh, có khung dữ liệu; kết quả lưu mã hoá, state ready', async () => {
  replies.push(ok())
  expect(await drafter.tick()).toBe(1)
  const body = JSON.stringify(sent[0]!.body)
  expect(body).toContain('<gap_questions>'); expect(body).not.toContain('0903123112')
  const tp = await readTopic(sys, master, topicId)
  expect(tp).toMatchObject({ draftState: 'ready', draftTitle: 'Phép năm chuyển sang năm sau?', draftEdited: false, draftNote: null })
  const raw = await sys.execute(sql`select draft_body from kb_gap_topic where id = ${topicId}`)
  expect(String((raw.rows[0] as any).draft_body)).not.toContain('cần điền')
})

test('covered_by thành draft_note', async () => {
  replies.push(ok({ covered_by: 'Quy chế nghỉ phép' }))
  await drafter.tick()
  expect((await readTopic(sys, master, topicId))!.draftNote).toBe('Tài liệu «Quy chế nghỉ phép» có vẻ đã trả lời. Cân nhắc Bỏ qua.')
})

test('JSON hỏng thì thử lại, hết lượt thì error', async () => {
  expect(await drafter.tick()).toBe(1)
  let [r] = (await sys.execute(sql`select draft_state, draft_next_try_at, draft_error from kb_gap_topic where id = ${topicId}`)).rows as any[]
  expect(r.draft_state).toBe('queued'); expect(r.draft_next_try_at).not.toBeNull(); expect(r.draft_error).toBe('Model phụ không trả lời được, thử lại sau.')
  for (const n of [2, 3]) {
    await sys.execute(sql`update kb_gap_topic set draft_next_try_at = null where id = ${topicId}`)
    expect(await drafter.tick()).toBe(1)
    ;[r] = (await sys.execute(sql`select draft_state, draft_attempts from kb_gap_topic where id = ${topicId}`)).rows as any[]
    expect(r.draft_attempts).toBe(n)
  }
  expect(r.draft_state).toBe('error')
})

test('chưa có Model phụ thì error, không thử lại', async () => {
  await sys.update(schema.orgPolicy).set({ helperModel: null }).where(eq(schema.orgPolicy.orgId, 'o1'))
  await drafter.tick()
  const tp = await readTopic(sys, master, topicId)
  expect(tp).toMatchObject({ draftState: 'error', draftError: 'Công ty chưa chọn Model phụ.' })
  expect(sent.length).toBe(0)
})

test('mất lease thì không ghi đè kết quả', async () => {
  replies.push({ ...ok(), before: async () => { await sys.execute(sql`update kb_gap_topic set draft_locked_until = now() + interval '1 hour' where id = ${topicId}`) } })
  await drafter.tick()
  expect((await readTopic(sys, master, topicId))!.draftState).toBe('drafting')
})

test('ghi sổ dùng kind kb_draft, bot_id kb:gap, user_id người bấm', async () => {
  replies.push(ok())
  await drafter.tick()
  const rows = await sys.select().from(schema.usageRecord).where(eq(schema.usageRecord.kind, 'kb_draft'))
  expect(rows.length).toBeGreaterThan(0)
  expect(rows.every((x) => x.botId === 'kb:gap' && x.userId === 'u1')).toBe(true)
})

test('hai tick chồng nhau chỉ chạy một', async () => {
  replies.push(ok())
  const [a, b] = await Promise.all([drafter.tick(), drafter.tick()])
  expect(a + b).toBe(1)
})

test('nhận tối đa 2 chủ đề mỗi lần, giữ chỗ 3 phút', async () => {
  const extra = [await createTopic(sys, master, { orgId: 'o1', spaceId: 's1', title: 'b', collectionIds: [], embedding: null, embedModel: null }), await createTopic(sys, master, { orgId: 'o1', spaceId: 's1', title: 'c', collectionIds: [], embedding: null, embedModel: null })]
  for (const id of extra) await queueDraft(sys, { id, by: 'u1' })
  await sys.update(schema.orgPolicy).set({ helperModel: null }).where(eq(schema.orgPolicy.orgId, 'o1'))
  const before = Date.now()
  const { claimDrafts } = await import('@aris/db')
  const got = await claimDrafts(sys, { limit: 2, leaseMs: 3 * 60_000 })
  expect(got).toHaveLength(2)
  expect(got[0]!.lockedUntil.getTime() - before).toBeGreaterThan(170_000); expect(got[0]!.lockedUntil.getTime() - before).toBeLessThan(190_000)
  // Chính drafter dùng 2 chủ đề mỗi lần: hai chủ đề còn queued, một tick xử lý đúng 2.
  await sys.execute(sql`update kb_gap_topic set draft_state = 'queued', draft_locked_until = null`)
  expect(await drafter.tick()).toBe(2)
})

test('chữ tài liệu tìm được giữ nguyên định danh; câu hỏi thì bị ẩn', async () => {
  await sys.insert(schema.kbCollection).values({ id: 'k1', orgId: 'o1', scope: 'space', spaceId: 's1', name: 'Sổ tay', createdBy: 'u1' })
  await sys.insert(schema.kbSource).values({ id: 'src1', orgId: 'o1', collectionId: 'k1', spaceId: 's1', kind: 'note', title: 'Tổng đài', addedBy: 'u1', status: 'pending' })
  const [src] = await claimSources(sys, { limit: 1, leaseMs: 60_000 })
  await finishSource(sys, master, { source: src!, contentHash: 'h', embedModel: null, chunks: [{ text: 'Phép năm còn lại gọi tổng đài 18001234 được không', indexText: 'Tổng đài — Phép năm còn lại gọi tổng đài 18001234 được không', loc: {}, embedding: null }] })
  await sys.update(schema.kbGapTopic).set({ collectionIds: ['k1'] }).where(eq(schema.kbGapTopic.id, topicId))
  replies.push(ok())
  await drafter.tick()
  const body = JSON.stringify(sent[0]!.body)
  expect(body).toContain('18001234'); expect(body).not.toContain('0903123112')
  await sys.delete(schema.kbCollection).where(eq(schema.kbCollection.id, 'k1'))
})
