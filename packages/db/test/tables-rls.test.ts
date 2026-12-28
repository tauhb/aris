// NC18: RLS 5 bảng mới và ràng buộc tệp bảng.
import { randomBytes } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, runMigrations, schema, withTenant, type Db } from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
const u1 = { userId: 'u1', orgId: 'o1' }, u2 = { userId: 'u2', orgId: 'o1' }, u3 = { userId: 'u3', orgId: 'o1' }

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl), a = createDb(t.appUrl); sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values([{ id: 'u1', name: 'Lan', email: 'u1@x.vn' }, { id: 'u2', name: 'Minh', email: 'u2@x.vn' }, { id: 'u3', name: 'Hà', email: 'u3@x.vn' }])
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values([{ id: 's1', orgId: 'o1', name: 'A', ownerId: 'u1' }, { id: 's2', orgId: 'o1', name: 'B', ownerId: 'u3' }])
  await sys.insert(schema.spaceMember).values([
    { spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }, { spaceId: 's1', userId: 'u2', orgId: 'o1', role: 'member' },
    { spaceId: 's2', userId: 'u3', orgId: 'o1', role: 'owner' }])
  await sys.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await sys.insert(schema.dataTable).values({ id: 'tb1', orgId: 'o1', spaceId: 's1', name: 'Đơn hàng', columns: [{ id: 'c_code', name: 'Mã', type: 'text' }], createdBy: 'u1' })
  await sys.insert(schema.dataTableRow).values({ id: 'r1', orgId: 'o1', spaceId: 's1', tableId: 'tb1', values: { c_code: 'DH-1' }, position: 1, createdBy: 'user:u1', updatedBy: 'user:u1' })
  await sys.insert(schema.dataTableHistory).values({ orgId: 'o1', spaceId: 's1', tableId: 'tb1', rowId: 'r1', op: 'create', actor: 'user:u1', after: { c_code: 'DH-1' } })
})
afterAll(async () => { for (const e of ends) await e(); await t.drop() })

test('người ngoài space không thấy bảng, dòng, lịch sử', async () => {
  const seen = await withTenant(app, u3, async (tx) => ({
    t: await tx.select().from(schema.dataTable), r: await tx.select().from(schema.dataTableRow), h: await tx.select().from(schema.dataTableHistory) }))
  expect(seen).toEqual({ t: [], r: [], h: [] })
})

test('thành viên đọc, thêm, sửa dòng; không ghi được vào space khác', async () => {
  await withTenant(app, u2, async (tx) => {
    expect(await tx.select().from(schema.dataTableRow)).toHaveLength(1)
    await tx.update(schema.dataTableRow).set({ values: { c_code: 'DH-2' } })
  })
  await expect(withTenant(app, u2, (tx) => tx.insert(schema.dataTable).values({ orgId: 'o1', spaceId: 's2', name: 'Lén', columns: [] }))).rejects.toThrow()
})

test('xoá bảng: thành viên thường không xoá được bảng người khác tạo, người tạo xoá được', async () => {
  await sys.insert(schema.dataTable).values({ id: 'tb2', orgId: 'o1', spaceId: 's1', name: 'Tạm', columns: [], createdBy: 'u1' })
  const n = await withTenant(app, u2, async (tx) => (await tx.delete(schema.dataTable).where(sql`id = 'tb2'`).returning()).length)
  expect(n).toBe(0)
  const m = await withTenant(app, u1, async (tx) => (await tx.delete(schema.dataTable).where(sql`id = 'tb2'`).returning()).length)
  expect(m).toBe(1)
})

test('lịch sử và sự kiện: aris_app chỉ thêm, không sửa, không xoá', async () => {
  await expect(withTenant(app, u1, (tx) => tx.update(schema.dataTableHistory).set({ actor: 'user:u2' }))).rejects.toThrow()
  await expect(withTenant(app, u1, (tx) => tx.delete(schema.dataTableHistory))).rejects.toThrow()
  await withTenant(app, u1, (tx) => tx.insert(schema.dataTableEvent).values({ orgId: 'o1', spaceId: 's1', tableId: 'tb1', rowId: 'r1', kind: 'row_created' }))
  await expect(withTenant(app, u1, (tx) => tx.update(schema.dataTableEvent).set({ dispatchedAt: new Date() }))).rejects.toThrow()
})

test('tệp: bot_id null chỉ được khi folder = bang', async () => {
  await expect(sys.insert(schema.file).values({ orgId: 'o1', spaceId: 's1', botId: null, name: 'a.pdf', mime: 'application/pdf', size: 1, data: 'x' })).rejects.toThrow()
  await sys.insert(schema.file).values({ orgId: 'o1', spaceId: 's1', botId: null, tableId: 'tb1', folder: 'table', name: 'a.pdf', mime: 'application/pdf', size: 1, data: 'x' })
})

test('mẫu Issues: thành viên space đọc được, người space khác không; template thiếu map bị chặn', async () => {
  const columns = [{ id: 'c_t', name: 'Tiêu đề', type: 'text' as const }]
  const templateMap = {
    columns: { title: 'c_t', status: 'c_s', assignee: 'c_a', priority: 'c_p', due: 'c_d', description: 'c_m' },
    statuses: { backlog: 'o_1', todo: 'o_2', in_progress: 'o_3', in_review: 'o_4', done: 'o_5', cancelled: 'o_6' },
  }
  await sys.insert(schema.dataTable).values({ id: 'tb3', orgId: 'o1', spaceId: 's1', name: 'Issues', columns, createdBy: 'u1', template: 'issues', templateMap })
  const read = (who: typeof u1) => withTenant(app, who, (tx) => tx.select().from(schema.dataTable).where(sql`id = 'tb3'`))
  expect((await read(u2))[0]).toMatchObject({ template: 'issues', templateMap })
  expect(await read(u3)).toEqual([])
  await expect(sys.insert(schema.dataTable).values({ orgId: 'o1', spaceId: 's1', name: 'Hỏng', columns, template: 'issues' })).rejects.toThrow()
  await expect(sys.insert(schema.dataTable).values({ orgId: 'o1', spaceId: 's1', name: 'Hỏng 2', columns, templateMap })).rejects.toThrow()
})
