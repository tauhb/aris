import { randomBytes } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, runMigrations, schema, withTenant, type Db } from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
const u1 = { userId: 'u1', orgId: 'o1' }, u2 = { userId: 'u2', orgId: 'o1' }, u3 = { userId: 'u3', orgId: 'o2' }
const err = (p: Promise<unknown>) => p.then(() => 'ok', (e) => String(e?.cause?.message ?? e?.message ?? e))

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl), a = createDb(t.appUrl); sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values([{ id: 'u1', name: 'U1', email: 'u1@x.vn' }, { id: 'u2', name: 'U2', email: 'u2@x.vn' }, { id: 'u3', name: 'U3', email: 'u3@y.vn' }])
  await sys.insert(schema.organization).values([{ id: 'o1', name: 'O1', slug: 'o1' }, { id: 'o2', name: 'O2', slug: 'o2' }])
  await sys.insert(schema.space).values([{ id: 's1', orgId: 'o1', name: 'Chung', ownerId: 'u1' }, { id: 's2', orgId: 'o1', name: 'Riêng', ownerId: 'u2' }])
  await sys.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }, { spaceId: 's2', userId: 'u2', orgId: 'o1', role: 'owner' }])
  for (const s of ['s1', 's2']) await sys.insert(schema.spaceKey).values({ spaceId: s, orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, s) })
  await sys.insert(schema.kbCollection).values([
    { id: 'k1', orgId: 'o1', scope: 'space', spaceId: 's1', name: 'Sổ tay', createdBy: 'u1' },
    { id: 'kc', orgId: 'o1', scope: 'org', spaceId: null, name: 'Quy chế', orgScope: { all: true, spaceIds: [], departmentIds: [] }, createdBy: 'u1', required: true },
  ])
  await sys.insert(schema.kbSource).values([
    { id: 'p1', orgId: 'o1', collectionId: 'k1', spaceId: 's1', kind: 'page', title: 'Đổi trả', addedBy: 'librarian' },
    { id: 'pc', orgId: 'o1', collectionId: 'kc', spaceId: null, kind: 'page', title: 'Nghỉ phép', addedBy: 'librarian' },
  ])
  await sys.insert(schema.kbPage).values([
    { sourceId: 'p1', orgId: 'o1', collectionId: 'k1', spaceId: 's1', topicKey: 'doi-tra' },
    { sourceId: 'pc', orgId: 'o1', collectionId: 'kc', spaceId: null, topicKey: 'nghi-phep' },
  ])
  await sys.insert(schema.kbPageProposal).values({ id: 'pp1', pageId: 'p1', orgId: 'o1', collectionId: 'k1', spaceId: 's1', baseRevision: 1, title: 'x', body: 'x', reason: 'stale' })
  await sys.insert(schema.kbLintIssue).values({ id: 'li1', orgId: 'o1', collectionId: 'k1', spaceId: 's1', kind: 'stale', subjectId: 'p1', dedupeKey: 'stale:p1' })
  await sys.insert(schema.kbReview).values({ id: 'r1', orgId: 'o1', collectionId: 'k1', spaceId: 's1', week: '2026-11-23', sections: {} })
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

test('kind page nhận được; required chỉ ở bộ công ty', async () => {
  expect(await err(sys.insert(schema.kbCollection).values({ orgId: 'o1', scope: 'space', spaceId: 's1', name: 'X', createdBy: 'u1', required: true }))).toMatch(/kb_collection_required_chk/)
  expect(await err(sys.insert(schema.kbSource).values({ orgId: 'o1', collectionId: 'k1', spaceId: 's1', kind: 'wiki' as never, title: 'x', addedBy: 'u1' }))).toMatch(/kb_source_kind_chk/)
})

test('một đề xuất pending mỗi trang', async () => {
  expect(await err(sys.insert(schema.kbPageProposal).values({ pageId: 'p1', orgId: 'o1', collectionId: 'k1', spaceId: 's1', baseRevision: 1, title: 'y', body: 'y', reason: 'stale' }))).toMatch(/kb_page_proposal_pending_uidx/)
})

test('đọc: thành viên space thấy, space khác và công ty khác không', async () => {
  const pages = (who: typeof u1) => withTenant(app, who, (tx) => tx.select({ id: schema.kbPage.sourceId }).from(schema.kbPage)).then((r) => r.map((x) => x.id).sort())
  expect(await pages(u1)).toEqual(['p1', 'pc'])
  expect(await pages(u2)).toEqual(['pc'])
  expect(await pages(u3)).toEqual([])
  expect((await withTenant(app, u2, (tx) => tx.select().from(schema.kbReview))).length).toBe(0)
  expect((await withTenant(app, u1, (tx) => tx.select().from(schema.kbReview))).length).toBe(1)
})

test('ghi: thành viên sửa trang bộ space; không ai ghi được bộ công ty qua RLS; không tạo đề xuất, vấn đề, review', async () => {
  expect(await err(withTenant(app, u1, (tx) => tx.update(schema.kbPage).set({ humanEditedBy: 'u1' }).where(sql`source_id = 'p1'`)))).toBe('ok')
  const n = await withTenant(app, u1, (tx) => tx.update(schema.kbPage).set({ humanEditedBy: 'u1' }).where(sql`source_id = 'pc'`).returning({ id: schema.kbPage.sourceId }))
  expect(n).toEqual([])
  expect((await withTenant(app, u2, (tx) => tx.update(schema.kbPageProposal).set({ status: 'rejected' }).where(sql`id = 'pp1'`).returning({ id: schema.kbPageProposal.id })))).toEqual([])
  expect((await withTenant(app, u1, (tx) => tx.update(schema.kbLintIssue).set({ status: 'dismissed' }).where(sql`id = 'li1'`).returning({ id: schema.kbLintIssue.id })))).toEqual([{ id: 'li1' }])
  expect(await err(withTenant(app, u1, (tx) => tx.insert(schema.kbPageProposal).values({ pageId: 'p1', orgId: 'o1', collectionId: 'k1', spaceId: 's1', baseRevision: 2, title: 'z', body: 'z', reason: 'stale', status: 'rejected' })))).toMatch(/permission denied/)
  expect(await err(withTenant(app, u1, (tx) => tx.insert(schema.kbReview).values({ orgId: 'o1', collectionId: 'k1', spaceId: 's1', week: '2026-11-30', sections: {} })))).toMatch(/permission denied/)
  expect(await err(withTenant(app, u1, (tx) => tx.select().from(schema.kbLinkCheck)))).toMatch(/permission denied/)
})

test('xoá nguồn trang thì xoá kb_page, đề xuất theo khoá ngoại', async () => {
  await sys.insert(schema.kbSource).values({ id: 'p9', orgId: 'o1', collectionId: 'k1', spaceId: 's1', kind: 'page', title: 'Tạm', addedBy: 'librarian' })
  await sys.insert(schema.kbPage).values({ sourceId: 'p9', orgId: 'o1', collectionId: 'k1', spaceId: 's1', topicKey: 'tam' })
  await sys.insert(schema.kbPageRevision).values({ pageId: 'p9', orgId: 'o1', collectionId: 'k1', spaceId: 's1', revision: 1, title: 'Tạm', body: 'x', author: 'librarian' })
  await withTenant(app, u1, (tx) => tx.delete(schema.kbSource).where(sql`id = 'p9'`))
  expect((await sys.select().from(schema.kbPage).where(sql`source_id = 'p9'`)).length).toBe(0)
  expect((await sys.select().from(schema.kbPageRevision).where(sql`page_id = 'p9'`)).length).toBe(0)
})
