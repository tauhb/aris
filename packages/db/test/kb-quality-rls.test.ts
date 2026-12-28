import { randomBytes } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, runMigrations, schema, withTenant, type Db } from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
const u1 = { userId: 'u1', orgId: 'o1' }

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); const a = createDb(t.appUrl)
  sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values([{ id: 'u1', name: 'U1', email: 'u1@x.vn' }, { id: 'u2', name: 'U2', email: 'u2@x.vn' }])
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values([{ id: 's1', orgId: 'o1', name: 'Chung', ownerId: 'u1' }, { id: 's2', orgId: 'o1', name: 'Riêng U2', ownerId: 'u2' }])
  await sys.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }, { spaceId: 's2', userId: 'u2', orgId: 'o1', role: 'owner' }])
  for (const s of ['s1', 's2']) await sys.insert(schema.spaceKey).values({ spaceId: s, orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, s) })
  await sys.insert(schema.kbCollection).values([
    { id: 'k-s1', orgId: 'o1', scope: 'space', spaceId: 's1', name: 'Sổ tay', createdBy: 'u1' },
    { id: 'k-org', orgId: 'o1', scope: 'org', spaceId: null, name: 'Quy chế', orgScope: { all: true, spaceIds: [], departmentIds: [] }, createdBy: 'u1' },
  ])
  await sys.insert(schema.kbGapTopic).values([{ id: 'g1', orgId: 'o1', spaceId: 's1', title: 'x' }, { id: 'g2', orgId: 'o1', spaceId: 's2', title: 'y' }])
  await sys.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Lan' })
  await sys.insert(schema.kbSearchLog).values({ id: 'l1', orgId: 'o1', spaceId: 's1', botId: 'b1', query: 'q', collectionIds: ['k-s1'], hits: 0 })
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

test('thành viên chỉ đọc chủ đề lỗ hổng của space mình', async () => {
  const rows = await withTenant(app, u1, (tx) => tx.select().from(schema.kbGapTopic))
  expect(rows.map((r) => r.id)).toEqual(['g1'])
})

test('aris_app không tạo, xoá chủ đề, không đổi centroid; đổi được status', async () => {
  await expect(withTenant(app, u1, (tx) => tx.insert(schema.kbGapTopic).values({ id: 'g9', orgId: 'o1', spaceId: 's1', title: 'z' }))).rejects.toThrow()
  await expect(withTenant(app, u1, (tx) => tx.delete(schema.kbGapTopic).where(eq(schema.kbGapTopic.id, 'g1')))).rejects.toThrow()
  await expect(withTenant(app, u1, (tx) => tx.update(schema.kbGapTopic).set({ memberCount: 5 }).where(eq(schema.kbGapTopic.id, 'g1')))).rejects.toThrow()
  await withTenant(app, u1, (tx) => tx.update(schema.kbGapTopic).set({ status: 'dismissed' }).where(eq(schema.kbGapTopic.id, 'g1')))
  const r = await sys.execute(sql`select status from kb_gap_topic where id = 'g1'`)
  expect((r.rows[0] as { status: string }).status).toBe('dismissed')
})

test('kb_fact: thành viên ghi bộ space mình, không ghi bộ công ty', async () => {
  await withTenant(app, u1, (tx) => tx.insert(schema.kbFact).values({ id: 'f1', orgId: 'o1', collectionId: 'k-s1', spaceId: 's1', position: 0, question: 'q', expected: 'e', keywords: 'k', createdBy: 'u1' }))
  await expect(withTenant(app, u1, (tx) => tx.insert(schema.kbFact).values({ id: 'f2', orgId: 'o1', collectionId: 'k-org', spaceId: null, position: 0, question: 'q', expected: 'e', keywords: 'k', createdBy: 'u1' }))).rejects.toThrow()
  expect((await withTenant(app, u1, (tx) => tx.select({ id: schema.kbFact.id }).from(schema.kbFact))).map((r) => r.id)).toEqual(['f1'])
})

test('aris_app không sửa kb_search_log', async () => {
  await expect(withTenant(app, u1, (tx) => tx.update(schema.kbSearchLog).set({ answerCited: true }))).rejects.toThrow()
})
