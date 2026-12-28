import { eq } from 'drizzle-orm'
import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import {
  applyBotChange, BotRevisionError, createDb, listBotRevisions, newWrappedSpaceKey, runMigrations, schema, undoBotChange, withTenant, type Db,
} from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
const u1 = { userId: 'u1', orgId: 'o1' }
const bot = async () => (await sys.select().from(schema.bot).where(eq(schema.bot.id, 'b1')))[0]!
const apply = (changes: Record<string, string>, by = 'bot:b1') => withTenant(app, u1, (tx) => applyBotChange(tx, master, { botId: 'b1', changes, by }))
const undo = (revisionId: string, by = 'user:u1') => withTenant(app, u1, (tx) => undoBotChange(tx, master, { revisionId, by }))
const revs = (o: { field?: 'name' | 'instructions'; limit?: number } = {}) => withTenant(app, u1, (tx) => listBotRevisions(tx, master, { botId: 'b1', limit: 100, ...o }))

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
  await sys.delete(schema.bot).where(eq(schema.bot.id, 'b1'))
  await sys.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris', instructions: 'Trả lời ngắn', modelProvider: 'c1', modelId: 'deepseek/chat' })
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

test('đổi nhiều trường: mỗi trường một revision, bot cập nhật, giá trị trong revision đã mã hoá', async () => {
  const { revisionIds } = await apply({ name: 'Lan', instructions: 'Trả lời bằng bảng' })
  expect(revisionIds).toHaveLength(2)
  expect(await bot()).toMatchObject({ name: 'Lan', instructions: 'Trả lời bằng bảng' })
  const rows = await sys.select().from(schema.botRevision).where(eq(schema.botRevision.botId, 'b1'))
  expect(JSON.stringify(rows)).not.toContain('bằng bảng')
  const list = await revs()
  expect(list.map((r) => r.revision)).toEqual([2, 1])
  expect(list.find((r) => r.field === 'instructions')).toMatchObject({ before: 'Trả lời ngắn', after: 'Trả lời bằng bảng', by: 'bot:b1' })
  expect((await revs({ field: 'name' })).map((r) => r.field)).toEqual(['name'])
})

test('giá trị không đổi thì không có revision', async () => {
  expect((await apply({ name: 'Aris' })).revisionIds).toEqual([])
  expect(await revs()).toEqual([])
})

test('trường không được phép thì báo lỗi, không đổi gì', async () => {
  await expect(apply({ name: 'Lan', approvalMode: 'never' })).rejects.toBeInstanceOf(BotRevisionError)
  expect((await bot()).name).toBe('Aris')
  expect((await bot()).approvalMode).toBe('ask')
  expect(await revs()).toEqual([])
})

test('model: tách nhà cung cấp và tên model tại dấu / đầu tiên; hoàn tác trả về đúng', async () => {
  const { revisionIds } = await apply({ model: 'c2/vendor/model-x' })
  expect(await bot()).toMatchObject({ modelProvider: 'c2', modelId: 'vendor/model-x' })
  await undo(revisionIds[0]!)
  expect(await bot()).toMatchObject({ modelProvider: 'c1', modelId: 'deepseek/chat' })
  await expect(apply({ model: 'khong-co-gach' })).rejects.toBeInstanceOf(BotRevisionError)
})

test('hoàn tác trả giá trị cũ và tạo revision mới, lịch sử còn nguyên', async () => {
  const { revisionIds } = await apply({ name: 'Lan' })
  expect(await undo(revisionIds[0]!)).toMatchObject({ ok: true })
  expect((await bot()).name).toBe('Aris')
  const list = await revs()
  expect(list).toHaveLength(2)
  expect(list[0]).toMatchObject({ revision: 2, field: 'name', before: 'Lan', after: 'Aris', by: 'user:u1', undoOf: revisionIds[0] })
})

test('hoàn tác giá trị rỗng: mô tả cũ là chuỗi rỗng', async () => {
  const { revisionIds } = await apply({ description: 'Trợ lý' })
  await undo(revisionIds[0]!)
  expect((await bot()).description).toBe('')
})

test('trường đã đổi tiếp thì NEWER_CHANGE, không ghi đè', async () => {
  const first = await apply({ name: 'Lan' })
  await apply({ name: 'Mai' })
  expect(await undo(first.revisionIds[0]!)).toEqual({ ok: false, reason: 'NEWER_CHANGE' })
  expect((await bot()).name).toBe('Mai')
  expect(await revs()).toHaveLength(2)
})

test('đổi trường khác không chặn hoàn tác', async () => {
  const first = await apply({ name: 'Lan' })
  await apply({ description: 'x' })
  expect(await undo(first.revisionIds[0]!)).toMatchObject({ ok: true })
})

test('hoàn tác hai lần: lần sau báo NEWER_CHANGE', async () => {
  const { revisionIds } = await apply({ name: 'Lan' })
  await undo(revisionIds[0]!)
  expect(await undo(revisionIds[0]!)).toEqual({ ok: false, reason: 'NEWER_CHANGE' })
})

test('người dùng sửa thẳng ở màn bot (không qua revision) cũng là thay đổi mới hơn', async () => {
  const { revisionIds } = await apply({ name: 'Lan' })
  await sys.update(schema.bot).set({ name: 'Tự sửa' }).where(eq(schema.bot.id, 'b1'))
  expect(await undo(revisionIds[0]!)).toEqual({ ok: false, reason: 'NEWER_CHANGE' })
  expect((await bot()).name).toBe('Tự sửa')
})

test('revision không có thì báo NOT_FOUND', async () => {
  await expect(undo('khong-co')).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('chỉ giữ 50 bản gần nhất mỗi bot', async () => {
  for (let i = 1; i <= 53; i++) await apply({ description: `v${i}` })
  const list = await revs()
  expect(list).toHaveLength(50)
  expect(list[0]!.revision).toBe(53)
  expect(list.at(-1)!.revision).toBe(4)
})

test('hai lần đổi cùng lúc không trùng số revision', async () => {
  await Promise.all([apply({ name: 'A1' }), apply({ description: 'A2' }), apply({ instructions: 'A3' })])
  expect((await revs()).map((r) => r.revision)).toEqual([3, 2, 1])
})

test('RLS: space khác không đọc, không đổi, không hoàn tác được', async () => {
  const { revisionIds } = await apply({ name: 'Lan' })
  const u3 = { userId: 'u3', orgId: 'o1' }
  expect(await withTenant(app, u3, (tx) => listBotRevisions(tx, master, { botId: 'b1', limit: 10 }))).toEqual([])
  await expect(withTenant(app, u3, (tx) => undoBotChange(tx, master, { revisionId: revisionIds[0]!, by: 'user:u3' }))).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(withTenant(app, u3, (tx) => applyBotChange(tx, master, { botId: 'b1', changes: { name: 'X' }, by: 'user:u3' }))).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect((await bot()).name).toBe('Lan')
})
