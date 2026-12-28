import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, runMigrations, schema, withTenant, type Db } from '../src/index.ts'

let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []

async function seedUserOrgSpace(n: string) {
  await sys.insert(schema.user).values({ id: `u${n}`, name: `U${n}`, email: `u${n}@x.vn` })
  await sys.insert(schema.organization).values({ id: `o${n}`, name: `O${n}`, slug: `o${n}` })
  await sys.insert(schema.member).values({ id: `m${n}`, organizationId: `o${n}`, userId: `u${n}`, role: 'owner' })
  await sys.insert(schema.space).values({ id: `s${n}`, orgId: `o${n}`, name: 'Cá nhân', ownerId: `u${n}` })
  await sys.insert(schema.spaceMember).values({ spaceId: `s${n}`, userId: `u${n}`, orgId: `o${n}`, role: 'owner' })
  await sys.insert(schema.bot).values({ id: `b${n}`, orgId: `o${n}`, spaceId: `s${n}`, ownerId: `u${n}`, name: `Bot${n}` })
}

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); const a = createDb(t.appUrl)
  sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await seedUserOrgSpace('1'); await seedUserOrgSpace('2')
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

test('người dùng 1 chỉ thấy bot trong space của mình', async () => {
  const bots = await withTenant(app, { userId: 'u1', orgId: 'o1' }, (tx) => tx.select().from(schema.bot))
  expect(bots.map((b) => b.id)).toEqual(['b1'])
})

test('khai sai org vẫn không đọc được dữ liệu tổ chức khác', async () => {
  const bots = await withTenant(app, { userId: 'u1', orgId: 'o2' }, (tx) => tx.select().from(schema.bot))
  expect(bots).toEqual([])
})

test('không có tenant thì không đọc được gì', async () => {
  expect(await app.select().from(schema.bot)).toEqual([])
})

test('không ghi được bot vào space không thuộc mình', async () => {
  // Drizzle bọc lỗi Postgres trong "Failed query"; thông báo RLS nằm ở cause.
  const err = await withTenant(app, { userId: 'u1', orgId: 'o1' }, (tx) =>
    tx.insert(schema.bot).values({ orgId: 'o2', spaceId: 's2', ownerId: 'u1', name: 'X' })).catch((e) => e)
  expect(String(err?.cause?.message ?? err)).toMatch(/row-level security/)
  const still = await sys.select().from(schema.bot).where(eq(schema.bot.spaceId, 's2'))
  expect(still).toHaveLength(1)
})

test('thành viên space khác không đọc được máy Private', async () => {
  await sys.insert(schema.computer).values({ orgId: 'o2', spaceId: 's2', kind: 'private', botId: 'b2' })
  const own = await withTenant(app, { userId: 'u2', orgId: 'o2' }, (tx) => tx.select().from(schema.computer))
  expect(own.map((c) => c.botId)).toEqual(['b2'])
  expect(await withTenant(app, { userId: 'u1', orgId: 'o1' }, (tx) => tx.select().from(schema.computer))).toEqual([])
  expect(await withTenant(app, { userId: 'u1', orgId: 'o2' }, (tx) => tx.select().from(schema.computer))).toEqual([])
})

test('thành viên space khác không đọc được máy ngoài, luật và mã ghép đôi', async () => {
  const [c] = await sys.insert(schema.computer).values({ orgId: 'o2', spaceId: 's2', kind: 'team', target: 'remote', provider: 'external' }).returning()
  await sys.insert(schema.computerDevice).values({ computerId: c!.id, orgId: 'o2', spaceId: 's2', name: 'vps', os: 'linux', arch: 'amd64', hostname: 'h' })
  await sys.insert(schema.computerRule).values({ orgId: 'o2', spaceId: 's2', computerId: c!.id, botId: 'b2', kind: 'dir', pattern: '/tmp', createdBy: 'u2' })
  await sys.insert(schema.computerPairCode).values({ orgId: 'o2', spaceId: 's2', userId: 'u2', target: 'remote', codeHash: 'x', expiresAt: new Date() })
  await sys.insert(schema.spaceComputerPolicy).values({ spaceId: 's2', orgId: 'o2', allowRemote: true })
  for (const tbl of [schema.computerDevice, schema.computerRule, schema.computerPairCode, schema.spaceComputerPolicy]) {
    expect(await withTenant(app, { userId: 'u2', orgId: 'o2' }, (tx) => tx.select().from(tbl))).toHaveLength(1)
    expect(await withTenant(app, { userId: 'u1', orgId: 'o1' }, (tx) => tx.select().from(tbl))).toEqual([])
    expect(await withTenant(app, { userId: 'u1', orgId: 'o2' }, (tx) => tx.select().from(tbl))).toEqual([])
  }
})

test('thành viên space khác không đọc được skill, skill_bot và phiên dạy', async () => {
  const [c] = await sys.insert(schema.computer).values({ orgId: 'o2', spaceId: 's2', kind: 'team' }).returning()
  await sys.insert(schema.teachSession).values({ orgId: 'o2', spaceId: 's2', botId: 'b2', computerId: c!.id, userId: 'u2' })
  const [sk] = await sys.insert(schema.skill).values({ orgId: 'o2', spaceId: 's2', ownerUserId: 'u2', name: 'bao-cao', description: '', body: 'v1.x.y', source: 'manual' }).returning()
  await sys.insert(schema.skillBot).values({ skillId: sk!.id, botId: 'b2', orgId: 'o2' })
  for (const tbl of [schema.skill, schema.skillBot, schema.teachSession]) {
    expect(await withTenant(app, { userId: 'u2', orgId: 'o2' }, (tx) => tx.select().from(tbl))).toHaveLength(1)
    expect(await withTenant(app, { userId: 'u1', orgId: 'o1' }, (tx) => tx.select().from(tbl))).toEqual([])
    expect(await withTenant(app, { userId: 'u1', orgId: 'o2' }, (tx) => tx.select().from(tbl))).toEqual([])
  }
})
