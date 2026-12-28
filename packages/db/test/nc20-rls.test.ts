// NC20: RLS của bot_rating (thành viên space đọc, chỉ ghi dòng của mình) và bot_improvement (aris_app chỉ đọc).
import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, runMigrations, schema, withTenant, type Db } from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
const in1 = { userId: 'u1', orgId: 'o1' }

/** drizzle bọc lỗi pg: thông điệp gốc nằm ở cause. */
const failsWith = async (p: PromiseLike<unknown>, re: RegExp) => {
  const e = await Promise.resolve(p).then(() => null, (x: unknown) => x as { message?: string; cause?: { message?: string } })
  expect(e, 'phải bị từ chối').not.toBeNull()
  expect(e?.cause?.message ?? e?.message).toMatch(re)
}

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); const a = createDb(t.appUrl)
  sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values(['u1', 'u3', 'u4'].map((id) => ({ id, name: id, email: `${id}@x.vn` })))
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values([{ id: 's1', orgId: 'o1', name: 'A', ownerId: 'u1' }, { id: 's2', orgId: 'o1', name: 'B', ownerId: 'u3' }])
  await sys.insert(schema.spaceMember).values([
    { spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }, { spaceId: 's2', userId: 'u3', orgId: 'o1', role: 'owner' },
    { spaceId: 's1', userId: 'u4', orgId: 'o1', role: 'member' },
  ])
  await sys.insert(schema.spaceKey).values(['s1', 's2'].map((id) => ({ spaceId: id, orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, id) })))
  await sys.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris' })
  await sys.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1', kind: 'test' })
  await sys.insert(schema.message).values({ id: 'm1', orgId: 'o1', spaceId: 's1', threadId: 'th1', seq: 1, role: 'assistant', blocks: 'x' })
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

test('bot_rating: thành viên space đọc được, space khác không thấy', async () => {
  await sys.insert(schema.botRating).values({ id: 'r1', orgId: 'o1', spaceId: 's1', botId: 'b1', messageId: 'm1', rater: 'user:u1', userId: 'u1', value: -1, surface: 'web' })
  expect(await withTenant(app, { userId: 'u4', orgId: 'o1' }, (tx) => tx.select().from(schema.botRating))).toHaveLength(1)
  expect(await withTenant(app, { userId: 'u3', orgId: 'o1' }, (tx) => tx.select().from(schema.botRating))).toEqual([])
})
test('bot_rating: aris_app chỉ ghi dòng có user_id của mình', async () => {
  await withTenant(app, { userId: 'u4', orgId: 'o1' }, (tx) => tx.insert(schema.botRating).values({ id: 'r2', orgId: 'o1', spaceId: 's1', botId: 'b1', messageId: 'm1', rater: 'user:u4', userId: 'u4', value: 1, surface: 'web' }))
  await failsWith(withTenant(app, { userId: 'u4', orgId: 'o1' }, (tx) => tx.insert(schema.botRating).values({ id: 'r3', orgId: 'o1', spaceId: 's1', botId: 'b1', messageId: 'm1', rater: 'user:u1b', userId: 'u1', value: 1, surface: 'web' })), /row-level security/)
  const n = await withTenant(app, { userId: 'u4', orgId: 'o1' }, (tx) => tx.update(schema.botRating).set({ value: 1 }).where(eq(schema.botRating.id, 'r1')).returning())
  expect(n).toEqual([]) // r1 của u1: USING chặn, không đổi dòng nào
  // đường cho phép: u4 sửa rồi xoá dòng của chính mình (r2)
  const u = await withTenant(app, { userId: 'u4', orgId: 'o1' }, (tx) => tx.update(schema.botRating).set({ value: -1 }).where(eq(schema.botRating.id, 'r2')).returning())
  expect(u).toHaveLength(1)
  const d = await withTenant(app, { userId: 'u4', orgId: 'o1' }, (tx) => tx.delete(schema.botRating).where(eq(schema.botRating.id, 'r2')).returning())
  expect(d).toHaveLength(1)
})
test('bot_rating: ràng buộc một đích và giá trị', async () => {
  await failsWith(sys.insert(schema.botRating).values({ id: 'r4', orgId: 'o1', spaceId: 's1', botId: 'b1', rater: 'user:u1', value: 1, surface: 'web' }), /bot_rating_target_chk/)
  await failsWith(sys.insert(schema.botRating).values({ id: 'r5', orgId: 'o1', spaceId: 's1', botId: 'b1', messageId: 'm1', rater: 'user:u9', value: 2, surface: 'web' }), /bot_rating_value_chk/)
})
test('bot_improvement: aris_app chỉ đọc; một phiên mở mỗi bot', async () => {
  await sys.insert(schema.botImprovement).values({ id: 'i1', orgId: 'o1', spaceId: 's1', botId: 'b1', baseVersion: 1, createdBy: 'user:u1' })
  await failsWith(sys.insert(schema.botImprovement).values({ id: 'i2', orgId: 'o1', spaceId: 's1', botId: 'b1', baseVersion: 1, createdBy: 'user:u1' }), /bot_improvement_open_uidx/)
  expect(await withTenant(app, in1, (tx) => tx.select().from(schema.botImprovement))).toHaveLength(1)
  await failsWith(withTenant(app, in1, (tx) => tx.update(schema.botImprovement).set({ status: 'failed' })), /permission denied/)
})
