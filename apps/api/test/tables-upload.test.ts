// NC18: tải tệp vào ô bảng và mở tệp không gắn bot.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { eq } from 'drizzle-orm'
import { schema } from '@aris/db'
import { rpcClient, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi, cookieA: string, cookieB: string, cookieC: string
let a: ReturnType<typeof rpcClient>
let spaceId: string, tableId: string

const upload = (cookie: string | null, table: string, name: string, body: string, type = 'text/plain') => {
  const fd = new FormData(); fd.set('file', new File([body], name, { type }))
  return api.request(`/api/tables/${table}/files`, { method: 'POST', headers: { ...(cookie ? { cookie } : {}), origin: 'http://localhost:3100' }, body: fd })
}

beforeAll(async () => {
  api = await startTestApi()
  cookieA = await api.signUp('a@anphat.vn', 'Minh Anh'); cookieB = await api.signUp('b@khac.vn', 'Khác')
  a = rpcClient(api, cookieA)
  const me = await a.me.get()
  spaceId = (await a.spaces.create({ name: 'Phòng Kho' })).id
  await a.members.invite({ email: 'c@anphat.vn', role: 'member' })
  cookieC = await api.signUp('c@anphat.vn', 'Bảo')
  const c = rpcClient(api, cookieC)
  await api.deps.systemDb.insert(schema.spaceMember).values({ spaceId, userId: (await c.me.get()).user.id, orgId: me.org.id, role: 'member' })
  tableId = (await a.tables.create({ spaceId, name: 'Hồ sơ', columns: [{ id: 'c_file', name: 'Tệp', type: 'file' }] })).id
})
afterAll(async () => { await api?.close() })

test('tải lên, gắn vào ô, mở lại qua /api/files; thành viên space mở được, người ngoài 404', async () => {
  const res = await upload(cookieA, tableId, 'bao-gia.txt', 'giá 1.280.000 đ')
  expect(res.status).toBe(201)
  const meta = await res.json()
  expect(meta).toEqual({ id: expect.any(String), name: 'bao-gia.txt', mime: 'text/plain', size: 17 })
  const row = await a.tables.rows.create({ tableId, values: { c_file: [meta.id] } })
  expect(row).toBeTruthy()
  const dl = await api.request(`/api/files/${meta.id}`, { headers: { cookie: cookieA } })
  expect(dl.status).toBe(200)
  expect(await dl.text()).toBe('giá 1.280.000 đ')
  expect((await api.request(`/api/files/${meta.id}`, { headers: { cookie: cookieC } })).status).toBe(200)
  expect((await api.request(`/api/files/${meta.id}`, { headers: { cookie: cookieB } })).status).toBe(404)
  const [f] = await api.deps.systemDb.select().from(schema.file).where(eq(schema.file.id, meta.id))
  expect(f).toMatchObject({ botId: null, tableId, folder: 'table', createdBy: expect.any(String) })
})

test('chưa đăng nhập 401; bảng không thấy 404; thiếu tệp 400', async () => {
  expect((await upload(null, tableId, 'x.txt', 'x')).status).toBe(401)
  expect((await upload(cookieB, tableId, 'x.txt', 'x')).status).toBe(404)
  expect((await upload(cookieA, crypto.randomUUID(), 'x.txt', 'x')).status).toBe(404)
  expect((await upload(cookieA, 'khong-phai-uuid', 'x.txt', 'x')).status).toBe(404)
  const res = await api.request(`/api/tables/${tableId}/files`, { method: 'POST', headers: { cookie: cookieA, origin: 'http://localhost:3100' }, body: new FormData() })
  expect(res.status).toBe(400)
})

test('tệp 11 MB bị từ chối 413; bảng đã lưu trữ 404', async () => {
  const big = await upload(cookieA, tableId, 'lon.bin', 'x'.repeat(11 * 1024 * 1024), 'application/octet-stream')
  expect(big.status).toBe(413)
  expect(await big.json()).toEqual({ message: 'Tệp tối đa 10 MB.' })
  const { id } = await a.tables.create({ spaceId, name: 'Cũ' })
  await a.tables.archive({ tableId: id })
  expect((await upload(cookieA, id, 'x.txt', 'x')).status).toBe(404)
})

test('tệp của bảng không lọt vào danh sách tệp bot và không xoá được qua DELETE /api/files', async () => {
  const meta = await (await upload(cookieA, tableId, 'rieng.txt', 'r')).json()
  const botId = (await a.bots.list({}))[0].id
  const bf = await api.deps.systemDb.select({ id: schema.file.id }).from(schema.file).where(eq(schema.file.botId, botId))
  expect(bf.some((x) => x.id === meta.id)).toBe(false)
  const del = await api.request(`/api/files/${meta.id}`, { method: 'DELETE', headers: { cookie: cookieA, origin: 'http://localhost:3100' } })
  expect(del.status).toBe(404)
})

test('tables.files trả tên, kiểu, cỡ (không nội dung); mã lạ bị bỏ; người ngoài NOT_FOUND', async () => {
  const meta = await (await upload(cookieA, tableId, 'meta.txt', 'abc')).json()
  const other = (await a.tables.create({ spaceId, name: 'Bảng khác' })).id
  expect(await a.tables.files({ tableId, ids: [meta.id, 'khong-co'] })).toEqual([{ id: meta.id, name: 'meta.txt', mime: 'text/plain', size: 3 }])
  expect(await a.tables.files({ tableId: other, ids: [meta.id] })).toEqual([])
  expect(await a.tables.files({ tableId, ids: [] })).toEqual([])
  await expect(rpcClient(api, cookieB).tables.files({ tableId, ids: [meta.id] })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})
