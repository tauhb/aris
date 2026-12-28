import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, findFolderFile, listBotFiles, listFolderFiles, newWrappedSpaceKey, putFile, readFile, runMigrations, schema, withTenant, type Db } from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); const a = createDb(t.appUrl)
  sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values([{ id: 'u1', name: 'U1', email: 'u1@x.vn' }, { id: 'u2', name: 'U2', email: 'u2@x.vn' }])
  await sys.insert(schema.organization).values([{ id: 'o1', name: 'O1', slug: 'o1' }, { id: 'o2', name: 'O2', slug: 'o2' }])
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' })
  await sys.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' })
  await sys.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await sys.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris' })
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

test('putFile mã hoá, readFile giải mã đúng; người ngoài space không đọc được', async () => {
  const data = Buffer.from('xin chào, đây là báo giá')
  const meta = await withTenant(app, { userId: 'u1', orgId: 'o1' }, (tx) => putFile(tx, master, { botId: 'b1', name: 'bao-gia.txt', mime: 'text/plain', data, createdBy: 'u1' }))
  expect(meta).toEqual({ id: expect.any(String), name: 'bao-gia.txt', mime: 'text/plain', size: data.length })
  const [row] = await sys.select().from(schema.file).where(eq(schema.file.id, meta.id))
  expect(row.data).not.toContain('báo giá')
  const back = await withTenant(app, { userId: 'u1', orgId: 'o1' }, (tx) => readFile(tx, master, meta.id))
  expect(back?.data.equals(data)).toBe(true)
  expect(await withTenant(app, { userId: 'u2', orgId: 'o2' }, (tx) => readFile(tx, master, meta.id))).toBeNull()
})

test('tệp thư mục guest-docs: không có trong listBotFiles, có trong listFolderFiles, findFolderFile tìm đúng tên', async () => {
  const tn = { userId: 'u1', orgId: 'o1' }
  await withTenant(app, tn, async (tx) => {
    await putFile(tx, master, { botId: 'b1', name: 'bang-gia.pdf', mime: 'application/pdf', data: Buffer.from('gia'), createdBy: null, folder: 'guest-docs' })
    await putFile(tx, master, { botId: 'b1', name: 'rieng.txt', mime: 'text/plain', data: Buffer.from('x'), createdBy: null })
  })
  const bot = await withTenant(app, tn, (tx) => listBotFiles(tx, { botId: 'b1', limit: 50 }))
  expect(bot.items.map((i) => i.name)).toContain('rieng.txt'); expect(bot.items.map((i) => i.name)).not.toContain('bang-gia.pdf')
  const folder = await withTenant(app, tn, (tx) => listFolderFiles(tx, { botId: 'b1', folder: 'guest-docs' }))
  expect(folder.map((i) => i.name)).toEqual(['bang-gia.pdf'])
  expect((await withTenant(app, tn, (tx) => findFolderFile(tx, { botId: 'b1', folder: 'guest-docs', name: 'bang-gia.pdf' })))?.name).toBe('bang-gia.pdf')
  expect(await withTenant(app, tn, (tx) => findFolderFile(tx, { botId: 'b1', folder: 'guest-docs', name: 'rieng.txt' }))).toBeNull()
})

test('putFile cho bảng: botId null lấy org/space từ bảng, folder bang; bảng lưu trữ và bot khác space bị từ chối', async () => {
  const tn = { userId: 'u1', orgId: 'o1' }
  await sys.insert(schema.space).values({ id: 's2', orgId: 'o1', name: 'Khác', ownerId: 'u1' })
  await sys.insert(schema.spaceMember).values({ spaceId: 's2', userId: 'u1', orgId: 'o1', role: 'owner' })
  await sys.insert(schema.spaceKey).values({ spaceId: 's2', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's2') })
  await sys.insert(schema.bot).values({ id: 'b2', orgId: 'o1', spaceId: 's2', ownerId: 'u1', name: 'Khác' })
  await sys.insert(schema.dataTable).values([
    { id: '00000000-0000-4000-8000-0000000000a1', orgId: 'o1', spaceId: 's1', name: 'T1', columns: [], createdBy: 'u1' },
    { id: '00000000-0000-4000-8000-0000000000a2', orgId: 'o1', spaceId: 's1', name: 'T2', columns: [], createdBy: 'u1', archivedAt: new Date() },
  ])
  const T1 = '00000000-0000-4000-8000-0000000000a1', T2 = '00000000-0000-4000-8000-0000000000a2'
  const data = Buffer.from('bảng')
  const meta = await withTenant(app, tn, (tx) => putFile(tx, master, { botId: null, tableId: T1, name: 'a.txt', mime: 'text/plain', data, createdBy: 'u1', folder: 'table' }))
  const [row] = await sys.select().from(schema.file).where(eq(schema.file.id, meta.id))
  expect(row).toMatchObject({ botId: null, tableId: T1, orgId: 'o1', spaceId: 's1', folder: 'table' })
  expect((await withTenant(app, tn, (tx) => readFile(tx, master, meta.id)))?.data.equals(data)).toBe(true)
  const withBot = await withTenant(app, tn, (tx) => putFile(tx, master, { botId: 'b1', tableId: T1, name: 'b.txt', mime: 'text/plain', data, createdBy: null, folder: 'table' }))
  expect((await sys.select().from(schema.file).where(eq(schema.file.id, withBot.id)))[0]).toMatchObject({ botId: 'b1', tableId: T1 })
  await expect(withTenant(app, tn, (tx) => putFile(tx, master, { botId: 'b2', tableId: T1, name: 'c.txt', mime: 'text/plain', data, createdBy: null, folder: 'table' }))).rejects.toThrow('không cùng space')
  await expect(withTenant(app, tn, (tx) => putFile(tx, master, { botId: null, tableId: T2, name: 'd.txt', mime: 'text/plain', data, createdBy: 'u1', folder: 'table' }))).rejects.toThrow('không tìm thấy bảng')
  await expect(withTenant(app, tn, (tx) => putFile(tx, master, { botId: null, name: 'e.txt', mime: 'text/plain', data, createdBy: 'u1' }))).rejects.toThrow('thiếu bot hoặc bảng')
})

test('tệp bảng gắn bot (folder table): không hiện ở listBotFiles và listFolderFiles guest-docs', async () => {
  const tn = { userId: 'u1', orgId: 'o1' }
  const T = '00000000-0000-4000-8000-0000000000b9'
  await sys.insert(schema.dataTable).values({ id: T, orgId: 'o1', spaceId: 's1', name: 'T9', columns: [], createdBy: 'u1' })
  await withTenant(app, tn, (tx) => putFile(tx, master, { botId: 'b1', tableId: T, name: 'o-bang.pdf', mime: 'application/pdf', data: Buffer.from('b'), createdBy: null, folder: 'table' }))
  const bot = await withTenant(app, tn, (tx) => listBotFiles(tx, { botId: 'b1', limit: 100 }))
  expect(bot.items.map((i) => i.name)).not.toContain('o-bang.pdf')
  const folder = await withTenant(app, tn, (tx) => listFolderFiles(tx, { botId: 'b1', folder: 'guest-docs' }))
  expect(folder.map((i) => i.name)).not.toContain('o-bang.pdf')
})
