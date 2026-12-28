// apps/runtime/test/kb-librarian-review.test.ts
import { randomBytes } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, runMigrations, schema, type Db } from '@aris/db'
import { buildReview, REVIEW_SECTIONS } from '../src/kb/librarian/review.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>
const week = { week: '2026-11-23', thisWeek: '2026-11-30', from: new Date('2026-11-22T17:00:00Z'), to: new Date('2026-11-29T17:00:00Z') }
const c1 = { collectionId: 'k1', orgId: 'o1', scope: 'space' as const, name: 'Sản phẩm', review: week }
const inWeek = new Date('2026-11-25T03:00:00Z'), before = new Date('2026-11-20T03:00:00Z')

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values([{ id: 'u1', name: 'Hà', email: 'u1@x.vn' }, { id: 'u2', name: 'Minh', email: 'u2@x.vn' }])
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Chung', ownerId: 'u1' })
  await db.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }, { spaceId: 's1', userId: 'u2', orgId: 'o1', role: 'member' }])
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.kbCollection).values({ id: 'k1', orgId: 'o1', scope: 'space', spaceId: 's1', name: 'Sản phẩm', createdBy: 'u2' })
})
afterAll(async () => { await end(); await t?.drop() })
beforeEach(async () => { await db.delete(schema.kbReview); await db.delete(schema.notification); await db.delete(schema.kbSource); await db.delete(schema.kbLintIssue); await db.delete(schema.kbLibrarian) })

async function page(id: string, revs: Array<{ revision: number; author: string; at: Date }>) {
  await db.insert(schema.kbSource).values({ id, orgId: 'o1', collectionId: 'k1', spaceId: 's1', kind: 'page', title: `Trang ${id}`, addedBy: 'librarian' })
  await db.insert(schema.kbPage).values({ sourceId: id, orgId: 'o1', collectionId: 'k1', spaceId: 's1', topicKey: id, revision: revs.at(-1)!.revision })
  for (const r of revs) await db.insert(schema.kbPageRevision).values({ pageId: id, orgId: 'o1', collectionId: 'k1', spaceId: 's1', revision: r.revision, title: 'x', body: 'x', author: r.author, createdAt: r.at })
}

test('tuần trống: lưu review, không gửi', async () => {
  expect(await buildReview({ db }, c1, new Date())).toMatchObject({ sent: false })
  expect((await db.select().from(schema.kbReview)).map((r) => r.week)).toEqual(['2026-11-23'])
  expect(await db.select().from(schema.notification)).toEqual([])
})

test('đủ mục, gửi người nhận đúng (người tạo bộ khi chưa có người phụ trách), một lần mỗi tuần', async () => {
  await page('pA', [{ revision: 1, author: 'librarian', at: inWeek }])
  await page('pB', [{ revision: 1, author: 'librarian', at: before }, { revision: 2, author: 'librarian', at: inWeek }, { revision: 3, author: 'u1', at: inWeek }])
  await db.insert(schema.kbPageProposal).values({ pageId: 'pB', orgId: 'o1', collectionId: 'k1', spaceId: 's1', baseRevision: 3, title: 'x', body: 'x', reason: 'stale', createdAt: before })
  await db.insert(schema.kbLintIssue).values([
    { id: 'i1', orgId: 'o1', collectionId: 'k1', spaceId: 's1', kind: 'broken_link', subjectId: 'pA', dedupeKey: 'a', firstSeenAt: inWeek },
    { id: 'i2', orgId: 'o1', collectionId: 'k1', spaceId: 's1', kind: 'stale', subjectId: 'pB', dedupeKey: 'b', firstSeenAt: before },
  ])
  await db.insert(schema.kbSearchLog).values([
    { orgId: 'o1', spaceId: 's1', botId: 'b', query: 'x', collectionIds: ['k1'], hits: 3, createdAt: inWeek },
    { orgId: 'o1', spaceId: 's1', botId: 'b', query: 'x', collectionIds: ['k1', 'k9'], hits: 0, createdAt: inWeek },
    { orgId: 'o1', spaceId: 's1', botId: 'b', query: 'x', collectionIds: ['k9'], hits: 2, createdAt: inWeek },
  ])
  await db.insert(schema.kbLibrarian).values({ collectionId: 'k1', orgId: 'o1', spaceId: 's1', enabled: true,
    history: [{ startedAt: inWeek.toISOString(), finishedAt: null, pagesCreated: 1, pagesUpdated: 1, proposals: 0, skipped: [{ topic: 'x', why: 'y' }], tokensIn: 900, tokensOut: 100 }] })
  const r = await buildReview({ db }, c1, new Date('2026-11-30T01:30:00Z'))
  expect(r).toMatchObject({ sent: true })
  const [rev] = await db.select().from(schema.kbReview)
  expect(rev!.sections).toEqual({
    pages: { created: ['pA'], updated: ['pB'], humanEdits: 1 },
    proposals: { pending: [expect.any(String)] },
    lint: { open: { broken_link: 1, stale: 1 }, opened: ['i1'] },
    searches: { total: 2, withHits: 1 },
    librarian: { runs: 1, tokensIn: 900, tokensOut: 100, skipped: 1 },
  })
  const n = await db.select().from(schema.notification)
  expect(n.map((x) => [x.userId, x.type, x.title, x.link])).toEqual([['u2', 'kb.weekly_review', 'Review tuần: Sản phẩm', '/app/knowledge/k1/librarian']])
  expect(n[0]!.body).toBe('1 trang mới · 1 cập nhật · 1 đề xuất chờ · 2 vấn đề đang mở')
  expect(await buildReview({ db }, c1, new Date())).toMatchObject({ sent: false })
  expect((await db.select().from(schema.notification)).length).toBe(1)
})

test('điểm gọi cho NC6d: hàm thêm vào REVIEW_SECTIONS có mặt trong sections', async () => {
  const extra = async () => ({ key: 'gaps', data: { count: 4 } })
  REVIEW_SECTIONS.push(extra)
  try {
    await buildReview({ db }, c1, new Date())
    const [rev] = await db.select().from(schema.kbReview)
    expect(rev!.sections.gaps).toEqual({ count: 4 })
  } finally { REVIEW_SECTIONS.splice(REVIEW_SECTIONS.indexOf(extra), 1) }
})

test('notify lỗi lần đầu: lần chạy sau vẫn gửi và đánh dấu đã gửi', async () => {
  await page('pA', [{ revision: 1, author: 'librarian', at: inWeek }])
  await db.execute(sql`create function kb_review_block() returns trigger language plpgsql as 'begin raise exception ''chặn thử''; end'`)
  await db.execute(sql`create trigger kb_review_block before insert on notification for each row execute function kb_review_block()`)
  try { await expect(buildReview({ db }, c1, new Date())).rejects.toThrow() } finally {
    await db.execute(sql`drop trigger kb_review_block on notification`); await db.execute(sql`drop function kb_review_block()`)
  }
  expect((await db.select().from(schema.kbReview))[0]!.notifiedAt).toBeNull()
  expect(await buildReview({ db }, c1, new Date())).toMatchObject({ sent: true })
  expect((await db.select().from(schema.kbReview))[0]!.notifiedAt).not.toBeNull()
  expect((await db.select().from(schema.notification)).length).toBe(1)
})
