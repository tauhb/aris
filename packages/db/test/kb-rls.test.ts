import { randomBytes } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, runMigrations, schema, withTenant, type Db } from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
const u1 = { userId: 'u1', orgId: 'o1' }, u2 = { userId: 'u2', orgId: 'o1' }, u3 = { userId: 'u3', orgId: 'o2' }, u4 = { userId: 'u4', orgId: 'o1' }

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); const a = createDb(t.appUrl)
  sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values([{ id: 'u1', name: 'U1', email: 'u1@x.vn' }, { id: 'u2', name: 'U2', email: 'u2@x.vn' }, { id: 'u3', name: 'U3', email: 'u3@y.vn' }, { id: 'u4', name: 'U4', email: 'u4@x.vn' }])
  await sys.insert(schema.organization).values([{ id: 'o1', name: 'O1', slug: 'o1' }, { id: 'o2', name: 'O2', slug: 'o2' }])
  await sys.insert(schema.space).values([{ id: 's1', orgId: 'o1', name: 'Chung', ownerId: 'u1' }, { id: 's2', orgId: 'o1', name: 'Riêng U2', ownerId: 'u2' }, { id: 's3', orgId: 'o2', name: 'Khác', ownerId: 'u3' }])
  await sys.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }, { spaceId: 's2', userId: 'u2', orgId: 'o1', role: 'owner' }, { spaceId: 's3', userId: 'u3', orgId: 'o2', role: 'owner' }, { spaceId: 's1', userId: 'u4', orgId: 'o1', role: 'member' }, { spaceId: 's2', userId: 'u4', orgId: 'o1', role: 'member' }])
  for (const s of ['s1', 's2']) await sys.insert(schema.spaceKey).values({ spaceId: s, orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, s) })
  await sys.insert(schema.department).values({ id: 'd1', orgId: 'o1', name: 'Nhân sự' })
  await sys.insert(schema.memberDepartment).values({ orgId: 'o1', userId: 'u2', departmentId: 'd1' })
  await sys.insert(schema.bot).values([{ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Lan' }, { id: 'b2', orgId: 'o1', spaceId: 's2', ownerId: 'u2', name: 'Na' }])
  await sys.insert(schema.kbCollection).values([
    { id: 'k-s1', orgId: 'o1', scope: 'space', spaceId: 's1', name: 'Sổ tay', createdBy: 'u1' },
    { id: 'k-all', orgId: 'o1', scope: 'org', spaceId: null, name: 'Quy chế', orgScope: { all: true, spaceIds: [], departmentIds: [] }, createdBy: 'u1' },
    { id: 'k-d1', orgId: 'o1', scope: 'org', spaceId: null, name: 'Nhân sự', orgScope: { all: false, spaceIds: [], departmentIds: ['d1'] }, createdBy: 'u1' },
  ])
  await sys.insert(schema.kbSource).values({ id: 'src1', orgId: 'o1', collectionId: 'k-s1', spaceId: 's1', kind: 'note', title: 'FAQ', addedBy: 'u1' })
  await sys.execute(sql`insert into kb_chunk (id, org_id, collection_id, source_id, space_id, ord, body, loc, tsv) values ('c1','o1','k-s1','src1','s1',0,'x','{}'::jsonb, to_tsvector('simple','nghi phep'))`)
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

const ids = async (who: typeof u1) => (await withTenant(app, who, (tx) => tx.select({ id: schema.kbCollection.id }).from(schema.kbCollection))).map((r) => r.id).sort()

test('extension vector có, cột embedding 1024 chiều', async () => {
  const r = await sys.execute(sql`select format_type(atttypid, atttypmod) as t from pg_attribute where attrelid = 'kb_chunk'::regclass and attname = 'embedding'`)
  expect((r.rows[0] as { t: string }).t).toBe('vector(1024)')
})

test('bộ space chỉ thành viên space thấy; bộ công ty theo phạm vi', async () => {
  expect(await ids(u1)).toEqual(['k-all', 'k-s1'])
  expect(await ids(u2)).toEqual(['k-all', 'k-d1'])
  expect(await ids(u3)).toEqual([])
})

test('đoạn và nguồn theo quyền của bộ', async () => {
  const c = (who: typeof u1) => withTenant(app, who, (tx) => tx.select({ id: schema.kbChunk.id }).from(schema.kbChunk))
  expect((await c(u1)).map((r) => r.id)).toEqual(['c1'])
  expect(await c(u2)).toEqual([])
})

test('người dùng không ghi được bộ công ty qua aris_app', async () => {
  await expect(withTenant(app, u1, (tx) => tx.insert(schema.kbCollection).values({ orgId: 'o1', scope: 'org', name: 'Lén', orgScope: { all: true, spaceIds: [], departmentIds: [] }, createdBy: 'u1' }))).rejects.toThrow()
  await withTenant(app, u1, (tx) => tx.insert(schema.kbCollection).values({ orgId: 'o1', scope: 'space', spaceId: 's1', name: 'Mới', createdBy: 'u1' }))
  await expect(withTenant(app, u1, (tx) => tx.insert(schema.kbCollection).values({ orgId: 'o1', scope: 'space', spaceId: 's2', name: 'Lạ', createdBy: 'u1' }))).rejects.toThrow()
})

const src = (collectionId: string, spaceId: string | null, title = 'T') => ({ orgId: 'o1', collectionId, spaceId, kind: 'note' as const, title, addedBy: 'u1' })

test('thành viên thêm được nguồn vào bộ space của mình', async () => {
  await withTenant(app, u1, (tx) => tx.insert(schema.kbSource).values(src('k-s1', 's1', 'Ok')))
})

test('không thêm nguồn vào bộ công ty dù đặt space_id là space của mình', async () => {
  await expect(withTenant(app, u1, (tx) => tx.insert(schema.kbSource).values(src('k-all', 's1')))).rejects.toThrow()
})

test('thành viên nhiều space không tạo nguồn của bộ s1 mang space_id s2', async () => {
  await expect(withTenant(app, u4, (tx) => tx.insert(schema.kbSource).values(src('k-s1', 's2')))).rejects.toThrow()
})

test('gán bộ cho bot: không gán sang bot space khác, không gán bộ không thấy', async () => {
  const att = (who: typeof u1, botId: string, collectionId: string, spaceId: string) => withTenant(app, who, (tx) => tx.insert(schema.botKbCollection).values({ botId, collectionId, orgId: 'o1', spaceId }))
  await expect(att(u4, 'b2', 'k-s1', 's2')).rejects.toThrow()
  await expect(att(u4, 'b2', 'k-s1', 's1')).rejects.toThrow()
  await expect(att(u1, 'b1', 'k-d1', 's1')).rejects.toThrow()
  await att(u1, 'b1', 'k-all', 's1')
})

test('aris_app không ghi được kb_chunk, kb_search_log và không đổi scope bộ', async () => {
  await expect(withTenant(app, u1, (tx) => tx.execute(sql`insert into kb_chunk (org_id, collection_id, source_id, space_id, ord, body, tsv) values ('o1','k-s1','src1','s1',1,'y', to_tsvector('simple','y'))`))).rejects.toThrow()
  await expect(withTenant(app, u1, (tx) => tx.insert(schema.kbSearchLog).values({ orgId: 'o1', spaceId: 's1', botId: 'b1', query: 'q', collectionIds: ['k-s1'], hits: 0 }))).rejects.toThrow()
  await expect(withTenant(app, u1, (tx) => tx.execute(sql`update kb_collection set scope = 'org' where id = 'k-s1'`))).rejects.toThrow()
})

test('vector1024 ghi và đọc lại đủ giá trị', async () => {
  const v = Array.from({ length: 1024 }, (_, i) => (i % 7) / 8)
  await sys.update(schema.kbChunk).set({ embedding: v }).where(sql`${schema.kbChunk.id} = 'c1'`)
  const [r] = await sys.select({ e: schema.kbChunk.embedding }).from(schema.kbChunk).where(sql`${schema.kbChunk.id} = 'c1'`)
  expect(r?.e).toHaveLength(1024)
  expect(r?.e).toEqual(v)
})
