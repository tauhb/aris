// packages/db/test/kb-librarian.test.ts
import { randomBytes } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import {
  botCollections, claimLibrarians, createDb, docsOnlyOffWithoutCollections, finishLibrarian, librarianState, newWrappedSpaceKey, requestRun, restoreTopic, reviewRecipients,
  runMigrations, schema, setBotCollections, setLibrarian, withTenant, type Db, type LibrarianRun,
} from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
const u1 = { userId: 'u1', orgId: 'o1' }
const run = (n: number): LibrarianRun => ({ startedAt: `2026-11-${10 + (n % 20)}T19:00:00Z`, finishedAt: null, pagesCreated: n, pagesUpdated: 0, proposals: 0, skipped: [], tokensIn: 0, tokensOut: 0 })
const at = (iso: string) => new Date(iso)

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl), a = createDb(t.appUrl); sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values([{ id: 'u1', name: 'Hà', email: 'u1@x.vn' }, { id: 'u2', name: 'Minh', email: 'u2@x.vn' }, { id: 'u5', name: 'Ngoài', email: 'u5@x.vn' }, { id: 'ny', name: 'Ny', email: 'ny@x.vn' }])
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.member).values([{ id: 'm1', organizationId: 'o1', userId: 'u1', role: 'owner' }, { id: 'm2', organizationId: 'o1', userId: 'u2', role: 'admin' }, { id: 'm5', organizationId: 'o1', userId: 'u5', role: 'member' }, { id: 'm6', organizationId: 'o1', userId: 'ny', role: 'member' }])
  await sys.insert(schema.space).values([{ id: 's1', orgId: 'o1', name: 'Chung', ownerId: 'u1' }, { id: 's2', orgId: 'o1', name: 'Mỹ', ownerId: 'ny' }])
  await sys.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }, { spaceId: 's1', userId: 'u2', orgId: 'o1', role: 'member' }, { spaceId: 's2', userId: 'ny', orgId: 'o1', role: 'owner' }])
  for (const s of ['s1', 's2']) await sys.insert(schema.spaceKey).values({ spaceId: s, orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, s) })
  await sys.insert(schema.userProfile).values({ userId: 'ny', orgId: 'o1', timezone: 'America/New_York' })
  await sys.insert(schema.bot).values([{ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Lan', kbDocsOnly: true }, { id: 'b2', orgId: 'o1', spaceId: 's2', ownerId: 'ny', name: 'Na' }])
  await sys.insert(schema.kbCollection).values([
    { id: 'k1', orgId: 'o1', scope: 'space', spaceId: 's1', name: 'Sổ tay', createdBy: 'u2' },
    { id: 'k2', orgId: 'o1', scope: 'space', spaceId: 's2', name: 'Mỹ', createdBy: 'ny' },
    { id: 'kr', orgId: 'o1', scope: 'org', spaceId: null, name: 'Quy chế', orgScope: { all: false, spaceIds: ['s1'], departmentIds: [] }, createdBy: 'u1', required: true, forGuests: false },
  ])
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })
beforeEach(async () => { await sys.delete(schema.kbLibrarian) })

test('chọn việc: đêm theo giờ chủ space (từ 2 giờ), giữ chỗ nên gọi lại không chọn lại; bộ công ty theo chủ công ty', async () => {
  // 18:30Z: Việt Nam 01:30 (chưa tới), New York 13:30 (đã qua 2 giờ). Giữ chỗ 1 giờ (mặc định 30 phút sẽ hết hạn trước 19:05Z).
  expect((await claimLibrarians(sys, { now: at('2026-11-24T18:30:00Z'), leaseMs: 60 * 60_000 })).map((c) => [c.collectionId, c.lint, c.distill])).toEqual([['k2', true, false]])
  // 19:05Z: Việt Nam 02:05 tới lượt k1 và kr; k2 đang giữ chỗ.
  const c = await claimLibrarians(sys, { now: at('2026-11-24T19:05:00Z') })
  expect(c.map((x) => [x.collectionId, x.tz]).sort()).toEqual([['k1', 'Asia/Ho_Chi_Minh'], ['kr', 'Asia/Ho_Chi_Minh']])
  for (const x of c) expect(await finishLibrarian(sys, { collectionId: x.collectionId, lockedUntil: x.lockedUntil, lintedAt: at('2026-11-24T19:05:00Z') })).toBe(true)
  // Cùng đêm: không chọn lại.
  expect((await claimLibrarians(sys, { now: at('2026-11-24T23:00:00Z') })).map((x) => x.collectionId)).not.toContain('k1')
})

test('bật Thủ thư thì chưng cất đêm; "Chưng cất ngay" chỉ chưng cất, cách nhau 10 phút', async () => {
  await withTenant(app, u1, (tx) => setLibrarian(tx, { collectionId: 'k1', enabled: true }))
  // Đã lint trong đêm ngày 24 (07:00 giờ Việt Nam) để lần chọn lúc 17:06 chỉ có việc chưng cất.
  await sys.update(schema.kbLibrarian).set({ lintedAt: at('2026-11-24T00:00:00Z'), distilledAt: at('2026-11-24T00:00:00Z') }).where(eq(schema.kbLibrarian.collectionId, 'k1'))
  await expect(withTenant(app, u1, (tx) => requestRun(tx, { collectionId: 'k2' }))).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await withTenant(app, u1, (tx) => requestRun(tx, { collectionId: 'k1', now: at('2026-11-24T10:00:00Z') }))
  await expect(withTenant(app, u1, (tx) => requestRun(tx, { collectionId: 'k1', now: at('2026-11-24T10:05:00Z') }))).rejects.toMatchObject({ code: 'CONFLICT' })
  // Khoảng cách tuỳ chỉnh (stack e2e): 1 giây thì bấm lại được ngay sau đó.
  await withTenant(app, u1, (tx) => requestRun(tx, { collectionId: 'k1', now: at('2026-11-24T10:00:02Z'), gapMs: 1000 }))
  // 10:06Z là 17:06 giờ Việt Nam: không phải đêm, chỉ chưng cất.
  const [c] = (await claimLibrarians(sys, { now: at('2026-11-24T10:06:00Z') })).filter((x) => x.collectionId === 'k1')
  expect(c).toMatchObject({ distill: true, lint: false, review: null })
  await finishLibrarian(sys, { collectionId: 'k1', lockedUntil: c!.lockedUntil, distilledAt: at('2026-11-24T10:06:00Z'), run: run(1) })
  expect((await withTenant(app, u1, (tx) => librarianState(tx, 'k1'))).lastRun).toMatchObject({ pagesCreated: 1 })
})

test('review: thứ Hai từ 8 giờ, tuần trước, mỗi tuần một lần', async () => {
  // 2026-11-30 là thứ Hai. 01:30Z = 08:30 giờ Việt Nam.
  const c = (await claimLibrarians(sys, { now: at('2026-11-30T01:30:00Z') })).find((x) => x.collectionId === 'k1')!
  expect(c.review).toEqual({ week: '2026-11-23', thisWeek: '2026-11-30', from: at('2026-11-22T17:00:00Z'), to: at('2026-11-29T17:00:00Z') })
  await finishLibrarian(sys, { collectionId: 'k1', lockedUntil: c.lockedUntil, lintedAt: at('2026-11-30T01:30:00Z'), reviewedWeek: '2026-11-30' })
  expect((await claimLibrarians(sys, { now: at('2026-11-30T05:00:00Z') })).find((x) => x.collectionId === 'k1')).toBeUndefined()
})

test('hai worker chọn cùng lúc không trùng bộ', async () => {
  const [a, b] = await Promise.all([claimLibrarians(sys, { now: at('2026-11-24T19:30:00Z'), limit: 2 }), claimLibrarians(sys, { now: at('2026-11-24T19:30:00Z'), limit: 2 })])
  const ids = [...a, ...b].map((x) => x.collectionId)
  expect(new Set(ids).size).toBe(ids.length)
})

test('lịch sử giữ 20 lần chạy; giữ chỗ sai thì không ghi', async () => {
  for (let i = 0; i < 25; i++) {
    await sys.update(schema.kbLibrarian).set({ lockedUntil: null, lintedAt: null })
    const c = (await claimLibrarians(sys, { now: at('2026-11-24T19:30:00Z') })).find((x) => x.collectionId === 'k1')!
    await finishLibrarian(sys, { collectionId: 'k1', lockedUntil: c.lockedUntil, run: run(i), lintedAt: at('2026-11-24T19:30:00Z') })
  }
  const [l] = await sys.select().from(schema.kbLibrarian).where(eq(schema.kbLibrarian.collectionId, 'k1'))
  expect(l!.history.length).toBe(20)
  expect(l!.lastRun!.pagesCreated).toBe(24)
  expect(await finishLibrarian(sys, { collectionId: 'k1', lockedUntil: at('2020-01-01T00:00:00Z'), run: run(99) })).toBe(false)
})

test('người phụ trách: phải là thành viên space; người nhận review theo thứ tự dự phòng', async () => {
  await expect(withTenant(app, u1, (tx) => setLibrarian(tx, { collectionId: 'k1', stewards: ['u5'] }))).rejects.toMatchObject({ code: 'INVALID' })
  expect(await reviewRecipients(sys, 'k1')).toEqual(['u2']) // chưa có người phụ trách: người tạo bộ
  await withTenant(app, u1, (tx) => setLibrarian(tx, { collectionId: 'k1', stewards: ['u1', 'u2'] }))
  expect((await withTenant(app, u1, (tx) => librarianState(tx, 'k1'))).stewards.map((s) => s.name)).toEqual(['Hà', 'Minh'])
  expect((await reviewRecipients(sys, 'k1')).sort()).toEqual(['u1', 'u2'])
  expect((await reviewRecipients(sys, 'kr')).sort()).toEqual(['u1', 'u2']) // bộ công ty: owner + admin
  // Người phụ trách đã rời space: không nhận review, không hiện trong danh sách.
  await sys.delete(schema.spaceMember).where(and(eq(schema.spaceMember.spaceId, 's1'), eq(schema.spaceMember.userId, 'u2')))
  try {
    expect(await reviewRecipients(sys, 'k1')).toEqual(['u1'])
    expect((await withTenant(app, u1, (tx) => librarianState(tx, 'k1'))).stewards.map((s) => s.name)).toEqual(['Hà'])
  } finally {
    await sys.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u2', orgId: 'o1', role: 'member' })
  }
})

test('khôi phục chủ đề đã xoá', async () => {
  await sys.insert(schema.kbLibrarian).values({ collectionId: 'k1', orgId: 'o1', spaceId: 's1', dismissedTopics: ['doi-tra', 'gia'] })
  await withTenant(app, u1, (tx) => restoreTopic(tx, { collectionId: 'k1', topicKey: 'doi-tra' }))
  expect((await withTenant(app, u1, (tx) => librarianState(tx, 'k1'))).dismissedTopics).toEqual(['gia'])
})

test('bộ bắt buộc: tự tính vào bot trong phạm vi, không trùng, khách chỉ khi for_guests; gán bỏ qua id bắt buộc', async () => {
  expect((await botCollections(sys, 'b1')).map((c) => [c.id, c.required])).toEqual([['kr', true]])
  expect(await botCollections(sys, 'b2')).toEqual([]) // ngoài phạm vi
  expect(await botCollections(sys, 'b1', { guest: true })).toEqual([])
  await withTenant(app, u1, (tx) => setBotCollections(tx, { botId: 'b1', collectionIds: ['k1', 'kr'] }))
  expect((await sys.select().from(schema.botKbCollection).where(eq(schema.botKbCollection.botId, 'b1'))).map((r) => r.collectionId)).toEqual(['k1'])
  // Thứ tự theo tên như 6a: "Quy chế" trước "Sổ tay".
  expect((await botCollections(sys, 'b1')).map((c) => c.id)).toEqual(['kr', 'k1'])
  // Bỏ hết gán nhưng còn bộ bắt buộc: docs-only giữ nguyên.
  expect(await withTenant(app, u1, (tx) => setBotCollections(tx, { botId: 'b1', collectionIds: [] }))).toEqual({ docsOnlyOff: false })
  // Bỏ "bắt buộc": bot hết bộ thì tắt docs-only.
  await sys.update(schema.kbCollection).set({ required: false }).where(eq(schema.kbCollection.id, 'kr'))
  expect(await docsOnlyOffWithoutCollections(sys, 'o1')).toEqual(['b1'])
  await sys.update(schema.kbCollection).set({ required: true }).where(eq(schema.kbCollection.id, 'kr'))
})
