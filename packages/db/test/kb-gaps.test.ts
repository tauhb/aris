// packages/db/test/kb-gaps.test.ts
import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import {
  claimDrafts, createDb, createTopic, failDraft, gapBatch, gapQuestions, joinTopic, KbError, listGapTopics, logKbSearch, markAnswerCited, markGrouped, newWrappedSpaceKey, pruneEmptyTopics,
  queueDraft, readTopic, renameTopic, reopenLostCovers, runMigrations, saveDraft, schema, setTopicStatus, topicsForSpace, withTenant, type Db,
} from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
const u1 = { userId: 'u1', orgId: 'o1' }
const unit = (v: number[]) => { const a = new Array<number>(1024).fill(0); v.forEach((x, i) => { a[i] = x }); const n = Math.hypot(...a); return a.map((x) => x / n) }
const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000)
const runOfLog = new Map<string, string>()
const runOf = (id: string) => runOfLog.get(id)!

/** Ghi một dòng log qua logKbSearch rồi chỉnh các cột chỉ systemDb sửa được; trả id dòng. */
async function log(runId: string | null, o: { query?: string; hits?: number; top?: number | null; cited?: boolean | null; ageH?: number; botId?: string; guest?: boolean; embedding?: number[] | null; spaceId?: string } = {}): Promise<string> {
  const tag = `${runId ?? 'norun'}-${Math.random()}`
  await logKbSearch(sys, master, { orgId: 'o1', spaceId: o.spaceId ?? 's1', botId: o.botId ?? 'b1', runId, query: o.query ?? `câu hỏi ${tag}`, collectionIds: ['k1'], hits: o.hits ?? 0,
    topSimilarity: o.top ?? null, guest: o.guest ?? false, queryEmbedding: o.embedding ?? null, queryEmbedModel: o.embedding ? 'm' : null })
  const rows = await sys.select().from(schema.kbSearchLog).where(eq(schema.kbSearchLog.guest, o.guest ?? false))
  const row = rows.filter((r) => r.runId === runId && !runOfLog.has(r.id)).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0]!
  await sys.update(schema.kbSearchLog).set({ answerCited: o.cited ?? null, createdAt: hoursAgo(o.ageH ?? 0) }).where(eq(schema.kbSearchLog.id, row.id))
  runOfLog.set(row.id, runId ?? 'norun')
  return row.id
}

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); const a = createDb(t.appUrl)
  sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values([{ id: 'u1', name: 'U1', email: 'u1@x.vn' }, { id: 'u2', name: 'U2', email: 'u2@x.vn' }])
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values([{ id: 's1', orgId: 'o1', name: 'Chung', ownerId: 'u1' }, { id: 's2', orgId: 'o1', name: 'Riêng U2', ownerId: 'u2' }])
  await sys.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }, { spaceId: 's2', userId: 'u2', orgId: 'o1', role: 'owner' }])
  for (const sp of ['s1', 's2']) await sys.insert(schema.spaceKey).values({ spaceId: sp, orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, sp) })
  await sys.insert(schema.bot).values([{ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Lan' }, { id: 'b2', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Mai' }])
  await sys.insert(schema.thread).values({ id: 't1', orgId: 'o1', spaceId: 's1', botId: 'b1' })
  const runs = ['r1', 'r2', 'r3', 'r4', 'r5', 'rA', 'rB', 'rC', 'rD', 'rE', 'rF', 'rG', 'rH']
  await sys.insert(schema.run).values([...runs.map((id) => ({ id, orgId: 'o1', spaceId: 's1', threadId: 't1', botId: 'b1', trigger: 'user' })), { id: 'r-test', orgId: 'o1', spaceId: 's1', threadId: 't1', botId: 'b1', trigger: 'test' }])
  await sys.insert(schema.kbCollection).values([
    { id: 'k1', orgId: 'o1', scope: 'space', spaceId: 's1', name: 'Sổ tay', createdBy: 'u1' },
    { id: 'k2', orgId: 'o1', scope: 'space', spaceId: 's1', name: 'Quy trình', createdBy: 'u1' },
    { id: 'k-org', orgId: 'o1', scope: 'org', spaceId: null, name: 'Quy chế', orgScope: { all: true, spaceIds: [], departmentIds: [] }, createdBy: 'u1' },
    { id: 'kx', orgId: 'o1', scope: 'space', spaceId: 's2', name: 'Của U2', createdBy: 'u2' },
  ])
  await sys.insert(schema.kbSource).values([
    { id: 'src1', orgId: 'o1', collectionId: 'k1', spaceId: 's1', kind: 'note', title: 'FAQ', addedBy: 'u1' },
    { id: 'src-org', orgId: 'o1', collectionId: 'k-org', spaceId: null, kind: 'note', title: 'Quy chế', addedBy: 'u1' },
    { id: 'srcx', orgId: 'o1', collectionId: 'kx', spaceId: 's2', kind: 'note', title: 'Lạ', addedBy: 'u2' },
  ])
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

test('gapBatch: answer_cited=false là lỗ hổng; true thì skip; null quá 1 giờ và trượt là lỗ hổng; null mới thì chờ; lượt thử và không có run thì skip', async () => {
  await log('r1', { cited: false })
  await log('r2', { cited: true })
  await log('r3', { cited: null, ageH: 2, hits: 0 })
  await log('r4', { cited: null, ageH: 2, hits: 3, top: 0.8 })
  await log('r5', { cited: null, ageH: 0, hits: 0 })
  await log('r-test', { cited: false })
  await log(null, { cited: false })
  const { gaps, skip } = await gapBatch(sys, master, { orgId: 'o1', limit: 100 })
  expect(gaps.map((g) => runOf(g.logId)).sort()).toEqual(['r1', 'r3'])
  expect(skip.map(runOf).sort()).toEqual(['norun', 'r-test', 'r2', 'r4'])
  expect(gaps[0]!.query).toContain('câu hỏi')
  expect(gaps[0]!.spaceId).toBe('s1'); expect(gaps[0]!.collectionIds).toEqual(['k1'])
  // top_similarity dưới ngưỡng cũng là trượt; limit và lọc space.
  expect((await gapBatch(sys, master, { orgId: 'o1', limit: 1 })).gaps.length + (await gapBatch(sys, master, { orgId: 'o1', limit: 1 })).skip.length).toBe(1)
  expect((await gapBatch(sys, master, { orgId: 'o1', spaceId: 's2', limit: 100 })).gaps).toEqual([])
  // Sau khi gom thì không trả lại; dòng r5 (chờ) vẫn chưa được trả.
  await markGrouped(sys, [...gaps.map((g) => g.logId), ...skip], null)
  const again = await gapBatch(sys, master, { orgId: 'o1', limit: 100 })
  expect([...again.gaps.map((g) => g.logId), ...again.skip]).toEqual([])
})

test('gapBatch: vector câu tìm được trả về; top_similarity dưới 0,30 là trượt', async () => {
  const id = await log('rF', { cited: null, ageH: 2, hits: 2, top: 0.2, embedding: unit([1, 1]) })
  const { gaps } = await gapBatch(sys, master, { orgId: 'o1', limit: 100 })
  const g = gaps.find((x) => x.logId === id)!
  expect(g.embedModel).toBe('m'); expect(g.embedding).toHaveLength(1024)
  expect(g.embedding![0]).toBeCloseTo(Math.SQRT1_2, 5)
  await markGrouped(sys, [id], null)
})

test('createTopic + joinTopic cập nhật centroid và member_count; listGapTopics đếm từ log, lọc bot; readTopic', async () => {
  const tp = await createTopic(sys, master, { orgId: 'o1', spaceId: 's1', title: 'Nghỉ phép cộng dồn', collectionIds: ['k1'], embedding: unit([1, 0]), embedModel: 'm' })
  await joinTopic(sys, { topicId: tp, embedding: unit([0, 1]), collectionIds: ['k2', 'k1'] })
  const [seed] = (await topicsForSpace(sys, master, 's1')).filter((x) => x.id === tp)
  expect(seed!.memberCount).toBe(2); expect(seed!.embedModel).toBe('m')
  expect(seed!.centroid![0]).toBeCloseTo(Math.SQRT1_2, 5); expect(seed!.centroid![1]).toBeCloseTo(Math.SQRT1_2, 5)
  const a = await log('rA', { cited: false, botId: 'b1', query: 'Nghỉ phép có cộng dồn không?', ageH: 3 })
  const b = await log('rB', { cited: false, botId: 'b2', guest: true, query: 'Phép năm cộng dồn thế nào?', ageH: 2 })
  await markGrouped(sys, [a, b], tp)
  expect((await topicsForSpace(sys, master, 's1')).find((x) => x.id === tp)!.firstQuery).toBe('Nghỉ phép có cộng dồn không?')
  const [v] = await listGapTopics(sys, master, { orgId: 'o1', spaceId: 's1' })
  expect(v).toMatchObject({ id: tp, title: 'Nghỉ phép cộng dồn', questionCount: 2, runCount: 2, collectionIds: ['k1', 'k2'], status: 'open', guest: true, draftState: 'none', newSinceCovered: 0 })
  expect(v!.botIds.sort()).toEqual(['b1', 'b2']); expect(v!.examples).toEqual(['Phép năm cộng dồn thế nào?', 'Nghỉ phép có cộng dồn không?'])
  const onlyB2 = await listGapTopics(sys, master, { orgId: 'o1', botId: 'b2' })
  expect(onlyB2[0]!.questionCount).toBe(1); expect(onlyB2[0]!.botIds).toEqual(['b2'])
  expect(await listGapTopics(sys, master, { orgId: 'o1', botId: 'b-none' })).toEqual([])
  expect((await listGapTopics(sys, master, { orgId: 'o1', collectionId: 'k2' })).map((x) => x.id)).toEqual([tp])
  expect(await listGapTopics(sys, master, { orgId: 'o1', collectionId: 'k-none' })).toEqual([])
  expect(await listGapTopics(sys, master, { orgId: 'o1', status: ['covered'] })).toEqual([])
  expect(await listGapTopics(sys, master, { orgId: 'o1', since: new Date(Date.now() + 60_000) })).toEqual([])
  expect(await listGapTopics(sys, master, { orgId: 'o1', spaceId: 's2' })).toEqual([])
  const r = await readTopic(sys, master, tp)
  expect(r).toMatchObject({ id: tp, orgId: 'o1', title: 'Nghỉ phép cộng dồn', draftTitle: null, draftBody: null, draftEdited: false, questionCount: 2 })
  expect(await readTopic(sys, master, 'none')).toBeNull()
  // tiêu đề được mã hoá ở dạng lưu.
  const [raw] = await sys.select().from(schema.kbGapTopic).where(eq(schema.kbGapTopic.id, tp))
  expect(raw!.title).not.toContain('Nghỉ phép')
  // gapQuestions: mới nhất trước, đã giải mã, lọc bot.
  const qs = await gapQuestions(sys, master, { topicId: tp })
  expect(qs.map((q) => q.query)).toEqual(['Phép năm cộng dồn thế nào?', 'Nghỉ phép có cộng dồn không?'])
  expect(qs[0]).toMatchObject({ botId: 'b2', guest: true, answerCited: false, runId: 'rB', hits: 0, topSimilarity: null })
  expect((await gapQuestions(sys, master, { topicId: tp, botId: 'b1' })).map((q) => q.query)).toEqual(['Nghỉ phép có cộng dồn không?'])
  expect(await gapQuestions(sys, master, { topicId: tp, limit: 1 })).toHaveLength(1)
})

test('joinTopic không vector giữ centroid và member_count; chủ đề không vector nhận vector đầu tiên', async () => {
  const kw = await createTopic(sys, master, { orgId: 'o1', spaceId: 's1', title: 'Theo từ khoá', collectionIds: [], embedding: null, embedModel: null })
  await joinTopic(sys, { topicId: kw, embedding: null, collectionIds: ['k1'] })
  let [s] = (await topicsForSpace(sys, master, 's1')).filter((x) => x.id === kw)
  expect(s).toMatchObject({ centroid: null, memberCount: 0, firstQuery: null })
  await joinTopic(sys, { topicId: kw, embedding: unit([0, 0, 1]), collectionIds: [] })
  ;[s] = (await topicsForSpace(sys, master, 's1')).filter((x) => x.id === kw)
  expect(s!.memberCount).toBe(1); expect(s!.centroid![2]).toBeCloseTo(1, 5)
  await sys.delete(schema.kbGapTopic).where(eq(schema.kbGapTopic.id, kw))
})

test('pruneEmptyTopics xoá chủ đề không còn log; reopenLostCovers mở lại khi nguồn phủ bị xoá hoặc lỗi', async () => {
  const keep = await createTopic(sys, master, { orgId: 'o1', spaceId: 's1', title: 'Còn câu', collectionIds: [], embedding: null, embedModel: null })
  const empty = await createTopic(sys, master, { orgId: 'o1', spaceId: 's1', title: 'Trống', collectionIds: [], embedding: null, embedModel: null })
  await markGrouped(sys, [await log('rC', { cited: false })], keep)
  expect(await pruneEmptyTopics(sys)).toBe(1)
  const ids = (await sys.select({ id: schema.kbGapTopic.id }).from(schema.kbGapTopic)).map((x) => x.id)
  expect(ids).toContain(keep); expect(ids).not.toContain(empty)
  // log bị xoá (hết 90 ngày) thì chủ đề bị xoá ở lần sau, nháp đi cùng.
  const oldLog = await log('rD', { cited: false })
  const old = await createTopic(sys, master, { orgId: 'o1', spaceId: 's1', title: 'Cũ', collectionIds: [], embedding: null, embedModel: null })
  await markGrouped(sys, [oldLog], old)
  await sys.delete(schema.kbSearchLog).where(eq(schema.kbSearchLog.id, oldLog))
  expect(await pruneEmptyTopics(sys)).toBe(1)

  // reopenLostCovers
  await sys.insert(schema.kbSource).values([
    { id: 'src-ok', orgId: 'o1', collectionId: 'k1', spaceId: 's1', kind: 'note', title: 'ok', addedBy: 'u1', status: 'ready' },
    { id: 'src-gone', orgId: 'o1', collectionId: 'k1', spaceId: 's1', kind: 'note', title: 'gone', addedBy: 'u1', status: 'ready' },
    { id: 'src-err', orgId: 'o1', collectionId: 'k1', spaceId: 's1', kind: 'note', title: 'err', addedBy: 'u1', status: 'error' },
  ])
  const mk = async (src: string, run: string) => {
    const id = await createTopic(sys, master, { orgId: 'o1', spaceId: 's1', title: src, collectionIds: [], embedding: null, embedModel: null })
    await markGrouped(sys, [await log(run, { cited: false })], id)
    await sys.update(schema.kbGapTopic).set({ status: 'covered', coveredSourceId: src, statusBy: 'u1', statusAt: new Date() }).where(eq(schema.kbGapTopic.id, id))
    return id
  }
  const tOk = await mk('src-ok', 'rE'); const tGone = await mk('src-gone', 'r1'); const tErr = await mk('src-err', 'r2')
  await sys.delete(schema.kbSource).where(eq(schema.kbSource.id, 'src-gone'))
  expect(await reopenLostCovers(sys)).toBe(2)
  const st = async (id: string) => (await sys.select().from(schema.kbGapTopic).where(eq(schema.kbGapTopic.id, id)))[0]!
  expect(await st(tOk)).toMatchObject({ status: 'covered', coveredSourceId: 'src-ok' })
  expect(await st(tGone)).toMatchObject({ status: 'open', coveredSourceId: null })
  expect(await st(tErr)).toMatchObject({ status: 'open', coveredSourceId: null })
  // Câu mới sau khi phủ: newSinceCovered.
  const late = await log('r3', { cited: false }); await markGrouped(sys, [late], tOk)
  const v = (await listGapTopics(sys, master, { orgId: 'o1', status: ['covered'] })).find((x) => x.id === tOk)!
  expect(v).toMatchObject({ status: 'covered', coveredSourceId: 'src-ok', newSinceCovered: 1 })
})

test('queueDraft không nhận lại khi đang chạy; claimDrafts SKIP LOCKED hai worker không trùng; hết hạn nhận lại; saveDraft/failDraft theo chỗ giữ', async () => {
  const mk = async (title: string) => createTopic(sys, master, { orgId: 'o1', spaceId: 's1', title, collectionIds: [], embedding: null, embedModel: null })
  const [d1, d2] = [await mk('d1'), await mk('d2')]
  expect(await queueDraft(sys, { id: d1, by: 'u1' })).toBe(true)
  expect(await queueDraft(sys, { id: d1, by: 'u1' })).toBe(false)
  expect(await queueDraft(sys, { id: d2, by: 'u1' })).toBe(true)
  await expect(queueDraft(sys, { id: 'none', by: 'u1' })).rejects.toBeInstanceOf(KbError)
  const [w1, w2] = await Promise.all([claimDrafts(sys, { limit: 1, leaseMs: 180_000 }), claimDrafts(sys, { limit: 1, leaseMs: 180_000 })])
  const got = [...w1, ...w2]
  expect(got.map((c) => c.id).sort()).toEqual([d1, d2].sort())
  expect(got[0]).toMatchObject({ orgId: 'o1', spaceId: 's1', by: 'u1', attempts: 1 })
  expect(await queueDraft(sys, { id: d1, by: 'u1' })).toBe(false) // đang drafting
  expect(await claimDrafts(sys, { limit: 5, leaseMs: 1000 })).toEqual([])

  const c1 = got.find((c) => c.id === d1)!; const c2 = got.find((c) => c.id === d2)!
  // saveDraft ready cần chỗ giữ khớp.
  await expect(saveDraft(sys, master, { id: d1, title: 'T', body: 'B', edited: false, state: 'ready' })).rejects.toBeInstanceOf(KbError)
  expect(await saveDraft(sys, master, { id: d1, title: 'T', body: 'B', edited: false, state: 'ready', lockedUntil: new Date(c1.lockedUntil.getTime() + 1) })).toBe(false)
  // Người dùng không lưu được khi đang drafting.
  await expect(saveDraft(sys, master, { id: d1, title: 'T', body: 'B', edited: true })).rejects.toMatchObject({ code: 'CONFLICT' })
  expect(await saveDraft(sys, master, { id: d1, title: 'Tiêu đề nháp', body: 'Nội dung **nháp**', edited: false, note: 'Tài liệu X', model: 'mx', state: 'ready', lockedUntil: c1.lockedUntil })).toBe(true)
  const r = await readTopic(sys, master, d1)
  expect(r).toMatchObject({ draftState: 'ready', draftTitle: 'Tiêu đề nháp', draftBody: 'Nội dung **nháp**', draftNote: 'Tài liệu X', draftModel: 'mx', draftEdited: false, draftError: null })
  expect(r!.draftAt).not.toBeNull()
  const [raw] = await sys.select().from(schema.kbGapTopic).where(eq(schema.kbGapTopic.id, d1))
  expect(raw!.draftBody).not.toContain('nháp'); expect(raw!.draftLockedUntil).toBeNull()
  // Người dùng sửa: edited = true, giữ ghi chú khi không truyền.
  expect(await saveDraft(sys, master, { id: d1, title: 'Sửa', body: 'Đã sửa', edited: true })).toBe(true)
  expect(await readTopic(sys, master, d1)).toMatchObject({ draftTitle: 'Sửa', draftBody: 'Đã sửa', draftEdited: true, draftNote: 'Tài liệu X', draftModel: 'mx' })

  // failDraft: lỗi giãn 1 phút, rồi 5 phút, rồi error; chỉ khi chỗ giữ còn nguyên.
  const now = new Date('2026-11-29T10:00:00Z')
  const st = async () => (await sys.select().from(schema.kbGapTopic).where(eq(schema.kbGapTopic.id, d2)))[0]!
  await failDraft(sys, { id: d2, lockedUntil: new Date(c2.lockedUntil.getTime() + 5), error: 'x', retry: true, attempts: 1, now })
  expect((await st()).draftState).toBe('drafting') // chỗ giữ sai thì bỏ qua
  await failDraft(sys, { id: d2, lockedUntil: c2.lockedUntil, error: 'Model lỗi', retry: true, attempts: 1, now })
  let s = await st()
  expect(s).toMatchObject({ draftState: 'queued', draftError: 'Model lỗi', draftLockedUntil: null }); expect(s.draftNextTryAt!.getTime()).toBe(now.getTime() + 60_000)
  expect(await claimDrafts(sys, { limit: 5, leaseMs: 1000, now })).toEqual([]) // chưa tới giờ thử lại
  const [again] = await claimDrafts(sys, { limit: 5, leaseMs: 180_000, now: new Date(now.getTime() + 61_000) })
  expect(again).toMatchObject({ id: d2, attempts: 2 })
  await failDraft(sys, { id: d2, lockedUntil: again!.lockedUntil, error: 'Hết giờ', retry: true, attempts: 2, now })
  s = await st(); expect(s.draftState).toBe('queued'); expect(s.draftNextTryAt!.getTime()).toBe(now.getTime() + 300_000)
  const [third] = await claimDrafts(sys, { limit: 5, leaseMs: 180_000, now: new Date(now.getTime() + 301_000) })
  expect(third!.attempts).toBe(3)
  await failDraft(sys, { id: d2, lockedUntil: third!.lockedUntil, error: 'Hết lượt thử', retry: true, attempts: 3, now })
  expect(await st()).toMatchObject({ draftState: 'error', draftError: 'Hết lượt thử', draftNextTryAt: null })
  // retry=false đi thẳng error.
  await queueDraft(sys, { id: d2, by: 'u1' })
  const [one] = await claimDrafts(sys, { limit: 1, leaseMs: 1000 })
  await failDraft(sys, { id: d2, lockedUntil: one!.lockedUntil, error: 'Đã chạm trần ngân sách', retry: false, attempts: 1 })
  expect(await st()).toMatchObject({ draftState: 'error', draftError: 'Đã chạm trần ngân sách' })

  // Worker sập: hết hạn thì nhận lại; đã nhận đủ 3 lần mà treo thì đánh error.
  await queueDraft(sys, { id: d2, by: 'u1' })
  const t0 = new Date()
  await claimDrafts(sys, { limit: 1, leaseMs: 1000, now: t0 })
  const [re] = await claimDrafts(sys, { limit: 1, leaseMs: 1000, now: new Date(t0.getTime() + 2000) })
  expect(re).toMatchObject({ id: d2, attempts: 2 })
  await claimDrafts(sys, { limit: 1, leaseMs: 1000, now: new Date(t0.getTime() + 4000) })
  expect(await claimDrafts(sys, { limit: 1, leaseMs: 1000, now: new Date(t0.getTime() + 6000) })).toEqual([])
  expect(await st()).toMatchObject({ draftState: 'error', draftLockedUntil: null })
})

test('aris_app: queueDraft, saveDraft, renameTopic, setTopicStatus chạy được; nguồn lạ bị chặn; không ghi draft_locked_until', async () => {
  const tp = await createTopic(sys, master, { orgId: 'o1', spaceId: 's1', title: 'Cũ', collectionIds: ['k1'], embedding: null, embedModel: null })
  const other = await createTopic(sys, master, { orgId: 'o1', spaceId: 's2', title: 'Của U2', collectionIds: [], embedding: null, embedModel: null })
  expect(await withTenant(app, u1, (tx) => queueDraft(tx, { id: tp, by: 'u1' }))).toBe(true)
  expect(await withTenant(app, u1, (tx) => queueDraft(tx, { id: tp, by: 'u1' }))).toBe(false)
  await expect(withTenant(app, u1, (tx) => saveDraft(tx, master, { id: tp, title: 'T', body: 'B', edited: true }))).rejects.toMatchObject({ code: 'CONFLICT' })
  // worker lấy việc rồi trả nháp; sau đó người dùng sửa bằng aris_app.
  const [c] = await claimDrafts(sys, { limit: 10, leaseMs: 60_000 }); expect(c!.id).toBe(tp)
  expect(await saveDraft(sys, master, { id: tp, title: 'Nháp', body: 'Thân', edited: false, state: 'ready', lockedUntil: c!.lockedUntil })).toBe(true)
  expect(await withTenant(app, u1, (tx) => saveDraft(tx, master, { id: tp, title: 'Tiêu đề', body: 'Thân bài', edited: true }))).toBe(true)
  await withTenant(app, u1, (tx) => renameTopic(tx, master, { id: tp, title: '  Tên mới  ' }))
  const r = await withTenant(app, u1, (tx) => readTopic(tx, master, tp))
  expect(r).toMatchObject({ title: 'Tên mới', draftTitle: 'Tiêu đề', draftBody: 'Thân bài', draftEdited: true, draftState: 'ready' })
  await expect(withTenant(app, u1, (tx) => renameTopic(tx, master, { id: tp, title: '   ' }))).rejects.toMatchObject({ code: 'INVALID' })
  // Nguồn lạ (space khác) thì không ghi; nguồn của bộ mình thì ghi được.
  await expect(withTenant(app, u1, (tx) => setTopicStatus(tx, { id: tp, status: 'covered', by: 'u1', coveredSourceId: 'srcx' }))).rejects.toBeInstanceOf(KbError)
  await expect(withTenant(app, u1, (tx) => setTopicStatus(tx, { id: tp, status: 'covered', by: 'u1', coveredSourceId: 'khong-co' }))).rejects.toBeInstanceOf(KbError)
  expect((await sys.select().from(schema.kbGapTopic).where(eq(schema.kbGapTopic.id, tp)))[0]).toMatchObject({ status: 'open', coveredSourceId: null })
  // Bộ công ty chưa nằm trong collection_ids thì không nhận, dù chạy bằng sys.
  await expect(setTopicStatus(sys, { id: tp, status: 'covered', by: 'u1', coveredSourceId: 'src-org' })).rejects.toMatchObject({ code: 'INVALID' })
  expect((await sys.select().from(schema.kbGapTopic).where(eq(schema.kbGapTopic.id, tp)))[0]).toMatchObject({ status: 'open', coveredSourceId: null })
  await withTenant(app, u1, (tx) => setTopicStatus(tx, { id: tp, status: 'covered', by: 'u1', coveredSourceId: 'src1' }))
  expect((await sys.select().from(schema.kbGapTopic).where(eq(schema.kbGapTopic.id, tp)))[0]).toMatchObject({ status: 'covered', coveredSourceId: 'src1', statusBy: 'u1' })
  await withTenant(app, u1, (tx) => setTopicStatus(tx, { id: tp, status: 'open', by: 'u1', coveredSourceId: 'src1' }))
  expect((await sys.select().from(schema.kbGapTopic).where(eq(schema.kbGapTopic.id, tp)))[0]).toMatchObject({ status: 'open', coveredSourceId: null })
  // Có trong collection_ids thì nhận.
  await sys.update(schema.kbGapTopic).set({ collectionIds: ['k1', 'k-org'] }).where(eq(schema.kbGapTopic.id, tp))
  await setTopicStatus(sys, { id: tp, status: 'covered', by: 'u1', coveredSourceId: 'src-org' })
  expect((await sys.select().from(schema.kbGapTopic).where(eq(schema.kbGapTopic.id, tp)))[0]).toMatchObject({ status: 'covered', coveredSourceId: 'src-org' })
  await withTenant(app, u1, (tx) => setTopicStatus(tx, { id: tp, status: 'dismissed', by: 'u1' }))
  // Chủ đề của space khác: RLS ẩn, KbError NOT_FOUND.
  await expect(withTenant(app, u1, (tx) => queueDraft(tx, { id: other, by: 'u1' }))).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(withTenant(app, u1, (tx) => setTopicStatus(tx, { id: other, status: 'dismissed', by: 'u1' }))).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect(await withTenant(app, u1, (tx) => readTopic(tx, master, other))).toBeNull()
  // Cột lease không thuộc GRANT: aris_app chạy saveDraft state 'ready' (xoá lease) bị chặn.
  await sys.update(schema.kbGapTopic).set({ draftState: 'drafting', draftLockedUntil: new Date(Date.now() + 60_000) }).where(eq(schema.kbGapTopic.id, tp))
  const [lease] = await sys.select().from(schema.kbGapTopic).where(eq(schema.kbGapTopic.id, tp))
  await expect(withTenant(app, u1, (tx) => saveDraft(tx, master, { id: tp, title: 'x', body: 'y', edited: false, state: 'ready', lockedUntil: lease!.draftLockedUntil! }))).rejects.toThrow()
  // listGapTopics dưới aris_app chỉ thấy chủ đề của space mình.
  const lst = await withTenant(app, u1, (tx) => listGapTopics(tx, master, { orgId: 'o1' }))
  expect(lst.every((x) => x.spaceId === 's1')).toBe(true)
})

test('markAnswerCited(true) gỡ dòng false đã gom khỏi chủ đề; chủ đề rỗng bị dọn; lượt gom sau bỏ qua', async () => {
  const tp = await createTopic(sys, master, { orgId: 'o1', spaceId: 's1', title: 'Chủ đề sẽ rỗng', collectionIds: ['k1'], embedding: null, embedModel: null })
  const id = await log('rG', { cited: false })
  const other = await log('rG', { cited: false })
  await markGrouped(sys, [id, other], tp)
  expect(await markAnswerCited(sys, 'rG', true)).toBe(2)
  const rows = await sys.select().from(schema.kbSearchLog).where(eq(schema.kbSearchLog.runId, 'rG'))
  expect(rows).toHaveLength(2)
  for (const r of rows) expect(r).toMatchObject({ answerCited: true, gapTopicId: null, groupedAt: null })
  // Dòng true chưa gom thì lượt gom sau chỉ đưa vào skip, không thành lỗ hổng.
  const b = await gapBatch(sys, master, { orgId: 'o1', limit: 100 })
  expect(b.gaps.map((g) => g.logId)).not.toContain(id)
  expect(b.skip).toEqual(expect.arrayContaining([id, other]))
  expect(await pruneEmptyTopics(sys)).toBeGreaterThanOrEqual(1)
  expect(await readTopic(sys, master, tp)).toBeNull()
})

test('markAnswerCited(true) không đụng dòng đã true; markAnswerCited(false) giữ nguyên chủ đề', async () => {
  const tp = await createTopic(sys, master, { orgId: 'o1', spaceId: 's1', title: 'Giữ chủ đề', collectionIds: ['k1'], embedding: null, embedModel: null })
  const id = await log('rH', { cited: null })
  await markGrouped(sys, [id], tp)
  expect(await markAnswerCited(sys, 'rH', false)).toBe(1)
  const [r] = await sys.select().from(schema.kbSearchLog).where(eq(schema.kbSearchLog.id, id))
  expect(r).toMatchObject({ answerCited: false, gapTopicId: tp }); expect(r!.groupedAt).not.toBeNull()
})

test('listGapTopics: createdSince lọc theo ngày tạo chủ đề, còn since lọc theo thời điểm câu hỏi', async () => {
  const old = await createTopic(sys, master, { orgId: 'o1', spaceId: 's2', title: 'Cũ', collectionIds: ['kx'], embedding: null, embedModel: null })
  const fresh = await createTopic(sys, master, { orgId: 'o1', spaceId: 's2', title: 'Mới', collectionIds: ['kx'], embedding: null, embedModel: null })
  await sys.update(schema.kbGapTopic).set({ createdAt: hoursAgo(24 * 10) }).where(eq(schema.kbGapTopic.id, old))
  const l1 = await log(null, { cited: false, spaceId: 's2', ageH: 1 }); const l2 = await log(null, { cited: false, spaceId: 's2', ageH: 1 })
  await markGrouped(sys, [l1], old); await markGrouped(sys, [l2], fresh)
  const week = hoursAgo(24 * 7)
  expect((await listGapTopics(sys, master, { orgId: 'o1', spaceId: 's2' })).map((x) => x.id).sort()).toEqual([old, fresh].sort())
  expect((await listGapTopics(sys, master, { orgId: 'o1', spaceId: 's2', createdSince: week })).map((x) => x.id)).toEqual([fresh])
  // since (câu hỏi trong log) vẫn thấy chủ đề cũ vì câu hỏi mới.
  expect((await listGapTopics(sys, master, { orgId: 'o1', spaceId: 's2', since: week })).map((x) => x.id).sort()).toEqual([old, fresh].sort())
})

test.each(['work', 'api', 'room'])('gapBatch: câu tìm ở thread %s không thành lỗ hổng (chủ đề lỗ hổng cho chủ bot, quản trị space đọc nguyên câu)', async (kind) => {
  await sys.insert(schema.thread).values({ id: `t-${kind}`, orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u1', kind })
  await sys.insert(schema.run).values({ id: `r-${kind}`, orgId: 'o1', spaceId: 's1', threadId: `t-${kind}`, botId: 'b1', trigger: kind === 'work' ? 'user' : kind })
  const id = await log(`r-${kind}`, { cited: false })
  const { gaps, skip } = await gapBatch(sys, master, { orgId: 'o1', limit: 100 })
  expect(gaps.map((g) => g.logId)).not.toContain(id)
  expect(skip).toContain(id)
})

test('gapBatch: câu ở chat riêng của chủ cũ (owner_hidden) không thành lỗ hổng; chủ cũ nhận lại bot thì có', async () => {
  await sys.insert(schema.thread).values({ id: 't-old', orgId: 'o1', spaceId: 's1', botId: 'b2', userId: 'u2', kind: 'bot', ownerHidden: true })
  await sys.insert(schema.run).values({ id: 'r-old', orgId: 'o1', spaceId: 's1', threadId: 't-old', botId: 'b2', trigger: 'user' })
  const id = await log('r-old', { cited: false, botId: 'b2' })
  const batch = () => gapBatch(sys, master, { orgId: 'o1', limit: 100 })
  const hidden = await batch()
  expect(hidden.gaps.map((g) => g.logId)).not.toContain(id)
  expect(hidden.skip).toContain(id)
  await sys.update(schema.bot).set({ ownerId: 'u2' }).where(eq(schema.bot.id, 'b2'))
  try { expect((await batch()).gaps.map((g) => g.logId)).toContain(id) } finally { await sys.update(schema.bot).set({ ownerId: 'u1' }).where(eq(schema.bot.id, 'b2')) }
})

test('GĐ 3 đợt 4: câu tìm của lượt ở thread mật hay loại lạ không thành lỗ hổng; chat riêng, nhóm, kênh, lượt đã mất như cũ', async () => {
  await sys.insert(schema.thread).values([
    { id: 't-nhom', orgId: 'o1', spaceId: 's1', botId: null, kind: 'group' },
    { id: 't-kenh', orgId: 'o1', spaceId: 's1', botId: 'b1', kind: 'channel' },
    { id: 't-mat', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u1', kind: 'sealed' },
    { id: 't-la', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u1', kind: 'later-kind' },
  ])
  const kinds = [['r-nhom', 't-nhom'], ['r-kenh', 't-kenh'], ['r-mat', 't-mat'], ['r-la', 't-la']] as const
  await sys.insert(schema.run).values(kinds.map(([id, threadId]) => ({ id, orgId: 'o1', spaceId: 's1', threadId, botId: 'b1', trigger: 'user' })))
  const ids = new Map<string, string>()
  for (const id of ['rB', 'r-nhom', 'r-kenh', 'r-mat', 'r-la', 'r-gone']) ids.set(await log(id, { cited: false }), id)
  const { gaps, skip } = await gapBatch(sys, master, { orgId: 'o1', limit: 100 })
  expect(gaps.flatMap((g) => ids.get(g.logId) ?? []).sort()).toEqual(['r-gone', 'r-kenh', 'r-nhom', 'rB'])
  expect(skip.flatMap((x) => ids.get(x) ?? []).sort()).toEqual(['r-la', 'r-mat'])
  await markGrouped(sys, [...gaps.map((g) => g.logId), ...skip], null)
})
