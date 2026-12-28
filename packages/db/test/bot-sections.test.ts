import { eq } from 'drizzle-orm'
import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import {
  applyBotChange, createDb, createSection, deleteSection, ensureSection, instructionsVersion, newWrappedSpaceKey, renameSection, runMigrations, schema, SectionError, withTenant, type Db,
} from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
const u1 = { userId: 'u1', orgId: 'o1' }
const u3 = { userId: 'u3', orgId: 'o1' }

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); const a = createDb(t.appUrl)
  sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values([{ id: 'u1', name: 'U1', email: 'u1@x.vn' }, { id: 'u3', name: 'U3', email: 'u3@x.vn' }])
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values([{ id: 's1', orgId: 'o1', name: 'A', ownerId: 'u1' }, { id: 's3', orgId: 'o1', name: 'B', ownerId: 'u3' }])
  await sys.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }, { spaceId: 's3', userId: 'u3', orgId: 'o1', role: 'owner' }])
  await sys.insert(schema.spaceKey).values(['s1', 's3'].map((id) => ({ spaceId: id, orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, id) })))
})
beforeEach(async () => {
  await sys.delete(schema.botSection)
  await sys.delete(schema.bot).where(eq(schema.bot.id, 'b1'))
  await sys.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris' })
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

test('section không trùng tên không phân biệt hoa thường trong một space', async () => {
  await sys.transaction((tx) => createSection(tx, { spaceId: 's1', orgId: 'o1', name: 'Công nợ' }))
  await expect(sys.transaction((tx) => createSection(tx, { spaceId: 's1', orgId: 'o1', name: 'CÔNG NỢ' }))).rejects.toMatchObject({ code: 'DUPLICATE' })
  // space khác thì được trùng
  await sys.transaction((tx) => createSection(tx, { spaceId: 's3', orgId: 'o1', name: 'Công nợ' }))
})

test('tên rỗng hoặc quá dài bị từ chối, khoảng trắng được gọn', async () => {
  await expect(sys.transaction((tx) => createSection(tx, { spaceId: 's1', orgId: 'o1', name: '   ' }))).rejects.toBeInstanceOf(SectionError)
  await expect(sys.transaction((tx) => createSection(tx, { spaceId: 's1', orgId: 'o1', name: 'x'.repeat(41) }))).rejects.toMatchObject({ code: 'INVALID' })
  const s = await sys.transaction((tx) => createSection(tx, { spaceId: 's1', orgId: 'o1', name: '  Bán   hàng ' }))
  expect(s.name).toBe('Bán hàng')
})

test('ensureSection dùng lại section sẵn có', async () => {
  const a = await sys.transaction((tx) => ensureSection(tx, { spaceId: 's1', orgId: 'o1', name: 'Kho' }))
  const b = await sys.transaction((tx) => ensureSection(tx, { spaceId: 's1', orgId: 'o1', name: 'kho' }))
  expect(b.id).toBe(a.id)
})

test('đổi tên section: trùng tên khác thì báo, đổi hoa thường chính nó thì được', async () => {
  const a = await sys.transaction((tx) => createSection(tx, { spaceId: 's1', orgId: 'o1', name: 'Kho' }))
  await sys.transaction((tx) => createSection(tx, { spaceId: 's1', orgId: 'o1', name: 'Thu' }))
  await expect(sys.transaction((tx) => renameSection(tx, { id: a.id, name: 'thu' }))).rejects.toMatchObject({ code: 'DUPLICATE' })
  expect((await sys.transaction((tx) => renameSection(tx, { id: a.id, name: 'KHO' }))).name).toBe('KHO')
  await expect(sys.transaction((tx) => renameSection(tx, { id: 'khong-co', name: 'A' }))).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('xoá section thì bot về chưa xếp', async () => {
  const s = await sys.transaction((tx) => createSection(tx, { spaceId: 's1', orgId: 'o1', name: 'Tạm' }))
  await sys.update(schema.bot).set({ sectionId: s.id }).where(eq(schema.bot.id, 'b1'))
  await sys.transaction((tx) => deleteSection(tx, s.id))
  const [b] = await sys.select().from(schema.bot).where(eq(schema.bot.id, 'b1'))
  expect(b!.sectionId).toBeNull()
})

test('xoá bot cha thì con mất liên kết, không bị xoá', async () => {
  await sys.insert(schema.bot).values({ id: 'cha', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Cha' })
  await sys.insert(schema.bot).values({ id: 'con', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Con', createdByBotId: 'cha' })
  await sys.delete(schema.bot).where(eq(schema.bot.id, 'cha'))
  const [c] = await sys.select().from(schema.bot).where(eq(schema.bot.id, 'con'))
  expect(c!.createdByBotId).toBeNull()
  await sys.delete(schema.bot).where(eq(schema.bot.id, 'con'))
})

test('fleetEnabled mặc định tắt', async () => {
  const [b] = await sys.select().from(schema.bot).where(eq(schema.bot.id, 'b1'))
  expect(b!.fleetEnabled).toBe(false)
})

test('RLS: section chỉ thấy được trong space của mình', async () => {
  await sys.transaction((tx) => createSection(tx, { spaceId: 's1', orgId: 'o1', name: 'Riêng' }))
  expect(await withTenant(app, u1, (tx) => tx.select().from(schema.botSection))).toHaveLength(1)
  expect(await withTenant(app, u3, (tx) => tx.select().from(schema.botSection))).toHaveLength(0)
})

test('instructionsVersion là số revision mới nhất của trường chỉ dẫn, 0 nếu chưa có', async () => {
  expect(await sys.transaction((tx) => instructionsVersion(tx, 'b1'))).toBe(0)
  await sys.transaction((tx) => applyBotChange(tx, master, { botId: 'b1', changes: { description: 'x' }, by: 'user:u1' }))
  expect(await sys.transaction((tx) => instructionsVersion(tx, 'b1'))).toBe(0)
  await sys.transaction((tx) => applyBotChange(tx, master, { botId: 'b1', changes: { instructions: 'y' }, by: 'user:u1' }))
  expect(await sys.transaction((tx) => instructionsVersion(tx, 'b1'))).toBe(2)
})
