import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, listGapTopics, logKbSearch, newWrappedSpaceKey, runMigrations, schema, type Db } from '@aris/db'
import { KB_GAP_GROUP_BATCH } from '@aris/contracts'
import { internalApp } from '../src/internal-api.ts'
import { KbGapGrouper } from '../src/kb/gap-group.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, end: () => Promise<void>, g: KbGapGrouper
const unit = (v: number[]) => { const a = new Array<number>(1024).fill(0); v.forEach((x, i) => { a[i] = x }); const n = Math.hypot(...a); return a.map((x) => x / n) }
const ago = (h: number) => new Date(Date.now() - h * 3_600_000)
let seq = 0

async function gap(o: { query: string; spaceId?: string; orgId?: string; embedding?: number[] | null; model?: string }): Promise<string> {
  const orgId = o.orgId ?? 'o1'; const spaceId = o.spaceId ?? 's1'; const runId = `run-${++seq}`
  const botId = orgId === 'o1' ? 'b1' : 'b2'
  await sys.insert(schema.run).values({ id: runId, orgId, spaceId: orgId === 'o1' ? 's1' : 's3', threadId: orgId === 'o1' ? 't1' : 't2', botId, trigger: 'user' })
  await logKbSearch(sys, master, { orgId, spaceId, botId, runId, query: o.query, collectionIds: [], hits: 0, topSimilarity: null, guest: false,
    queryEmbedding: o.embedding ?? null, queryEmbedModel: o.embedding ? (o.model ?? 'm') : null })
  const [row] = await sys.select().from(schema.kbSearchLog).where(eq(schema.kbSearchLog.runId, runId))
  await sys.update(schema.kbSearchLog).set({ answerCited: false, createdAt: ago(2) }).where(eq(schema.kbSearchLog.id, row!.id))
  return row!.id
}
const counts = async (orgId = 'o1', spaceId?: string) => (await listGapTopics(sys, master, { orgId, ...(spaceId ? { spaceId } : {}) })).map((x) => x.questionCount).sort((a, b) => a - b)

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); sys = s.db; end = () => s.pool.end()
  await sys.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await sys.insert(schema.organization).values([{ id: 'o1', name: 'O1', slug: 'o1' }, { id: 'o2', name: 'O2', slug: 'o2' }])
  await sys.insert(schema.space).values([{ id: 's1', orgId: 'o1', name: 'Chung', ownerId: 'u1' }, { id: 's2', orgId: 'o1', name: 'Hai', ownerId: 'u1' }, { id: 's3', orgId: 'o2', name: 'Ba', ownerId: 'u1' }])
  for (const [sp, org] of [['s1', 'o1'], ['s2', 'o1'], ['s3', 'o2']] as const) await sys.insert(schema.spaceKey).values({ spaceId: sp, orgId: org, wrappedKey: newWrappedSpaceKey(master, sp) })
  await sys.insert(schema.bot).values([{ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Lan' }, { id: 'b2', orgId: 'o2', spaceId: 's3', ownerId: 'u1', name: 'Mai' }])
  await sys.insert(schema.thread).values([{ id: 't1', orgId: 'o1', spaceId: 's1', botId: 'b1' }, { id: 't2', orgId: 'o2', spaceId: 's3', botId: 'b2' }])
})
beforeEach(async () => {
  await sys.delete(schema.kbSearchLog); await sys.delete(schema.kbGapTopic)
  g = new KbGapGrouper({ db: sys, master })
})
afterAll(async () => { await end?.(); await t?.drop() })

test('câu gần nghĩa vào cùng chủ đề, câu xa mở chủ đề mới (vector)', async () => {
  await gap({ query: 'a', embedding: unit([1, 0]) }); await gap({ query: 'b', embedding: unit([0.9, 0.436]) }); await gap({ query: 'c', embedding: unit([0, 0, 1]) })
  expect(await g.tick()).toBe(3)
  expect(await counts()).toEqual([1, 2])
})

test('khác embed_model thì không nhập chủ đề cũ', async () => {
  await gap({ query: 'a', embedding: unit([1, 0]), model: 'm1' })
  expect(await g.tick()).toBe(1)
  await gap({ query: 'b', embedding: unit([1, 0]), model: 'm2' })
  expect(await g.tick()).toBe(1)
  expect(await counts()).toEqual([1, 1])
})

test('không có vector thì gom theo từ khoá (Jaccard)', async () => {
  await gap({ query: 'nghỉ phép năm cộng dồn' }); await gap({ query: 'nghi phep nam cong don khong' }); await gap({ query: 'quy trình hoàn ứng công tác' })
  expect(await g.tick()).toBe(3)
  expect(await counts()).toEqual([1, 2])
})

test('câu mới vào chủ đề đã bỏ qua, không mở chủ đề mới', async () => {
  await gap({ query: 'a', embedding: unit([1, 0]) })
  await g.tick()
  await sys.update(schema.kbGapTopic).set({ status: 'dismissed' })
  await gap({ query: 'b', embedding: unit([1, 0.05]) })
  await g.tick()
  const ts = await listGapTopics(sys, master, { orgId: 'o1' })
  expect(ts).toHaveLength(1)
  expect(ts[0]!.questionCount).toBe(2)
  expect(ts[0]!.status).toBe('dismissed')
})

test('mỗi công ty tối đa KB_GAP_GROUP_BATCH dòng mỗi lượt; công ty khác không bị nuốt', async () => {
  for (let i = 0; i < KB_GAP_GROUP_BATCH + 5; i++) await gap({ query: `câu số ${i}`, embedding: unit([1, 0]) })
  await gap({ query: 'công ty hai', orgId: 'o2', spaceId: 's3' })
  expect(await g.tick()).toBe(KB_GAP_GROUP_BATCH + 1)
  expect(await counts('o2')).toEqual([1])
  expect(await g.tick()).toBe(5)
}, 60_000)

test('Gom ngay đến giữa lượt đang chạy: chờ, không chạy song song, không sinh chủ đề thừa', async () => {
  for (let i = 0; i < 8; i++) await gap({ query: `x${i}`, embedding: unit([1, 0]) })
  const [a, b, c] = await Promise.all([g.tick(), g.tick({ orgId: 'o1', spaceId: 's1' }), g.tick()])
  expect(c).toBe(0)
  expect(a + b).toBe(8)
  expect(await counts()).toEqual([8])
  await g.idle()
})

test('route /internal/kb/gaps/group chỉ gom space đó', async () => {
  await gap({ query: 'a', spaceId: 's1' }); await gap({ query: 'b', spaceId: 's2' })
  const app = internalApp({} as never, 'bi-mat', { gapGroup: (p) => g.tick(p) })
  const post = (body: unknown, secret = 'bi-mat') => app.request('/internal/kb/gaps/group', { method: 'POST', headers: { 'x-aris-internal': secret, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  expect((await post({ orgId: 'o1', spaceId: 's1' }, 'sai')).status).toBe(403)
  expect((await post({ orgId: 'o1' })).status).toBe(400)
  const r = await post({ orgId: 'o1', spaceId: 's1' })
  expect(await r.json()).toEqual({ grouped: 1 })
  expect(await counts('o1', 's1')).toEqual([1])
  expect(await counts('o1', 's2')).toEqual([])
})
