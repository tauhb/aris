import { afterAll, beforeAll, expect, test } from 'vitest'
import { createRoutine, createTable, schema } from '@aris/db'
import { eq } from 'drizzle-orm'
import { rpcClient, runtimeCalls, seedCredential, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi, a: ReturnType<typeof rpcClient>, member: ReturnType<typeof rpcClient>, admin: ReturnType<typeof rpcClient>, outsider: ReturnType<typeof rpcClient>
let spaceId: string, botId: string, orgId: string, memberId: string
const daily = { kind: 'schedule', every: 'day', at: '07:00' }

beforeAll(async () => {
  api = await startTestApi()
  a = rpcClient(api, await api.signUp('a@anphat.vn', 'Minh Anh'))
  outsider = rpcClient(api, await api.signUp('x@khac.vn', 'Khác'))
  await a.members.invite({ email: 'c@anphat.vn', role: 'member' })
  member = rpcClient(api, await api.signUp('c@anphat.vn', 'Bảo'))
  await a.members.invite({ email: 'e@anphat.vn', role: 'member' })
  admin = rpcClient(api, await api.signUp('e@anphat.vn', 'Chị Lan'))
  const b = (await a.bots.list({}))[0]!
  spaceId = b.spaceId; botId = b.id; orgId = (await a.me.get()).org.id
  await seedCredential(api, { id: 'c1', orgId, ownerId: (await a.me.get()).user.id, models: ['m1'] })
  await api.deps.systemDb.update(schema.bot).set({ modelProvider: 'c1', modelId: 'm1' }).where(eq(schema.bot.id, botId))
  memberId = (await member.me.get()).user.id
  await api.deps.systemDb.insert(schema.spaceMember).values([
    { spaceId, userId: memberId, orgId, role: 'member' },
    { spaceId, userId: (await admin.me.get()).user.id, orgId, role: 'admin' },
  ])
})
afterAll(async () => { await api?.close() })

const newRoutine = async (over: Record<string, unknown> = {}) => (await a.routines.create({ botId, name: 'Tin sáng', instruction: 'Tóm tắt tin', trigger: daily, ...over })).routine
const rejects = async (p: Promise<unknown>, code: string) => { await expect(p).rejects.toMatchObject({ code }) }

test('chủ bot tạo, sửa, tắt, xoá; bản xem có mô tả tiếng Việt và lần chạy tới', async () => {
  const { routine: r, key } = await a.routines.create({ botId, name: 'Tin sáng', instruction: 'Tóm tắt tin', trigger: daily, notify: 'when_new' })
  expect(key).toBeNull()
  expect(r).toMatchObject({ name: 'Tin sáng', instruction: 'Tóm tắt tin', notify: 'when_new', describe: 'Mỗi ngày lúc 07:00', timezone: 'Asia/Ho_Chi_Minh', enabled: true, canEdit: true, botName: 'Aris', last: null, hasKey: false })
  expect(new Date(r.nextRunAt!).getUTCHours()).toBe(0)
  const u = await a.routines.update({ id: r.id, name: 'Tin tối', trigger: { kind: 'schedule', every: 'day', at: '19:30' } })
  expect(u.routine).toMatchObject({ name: 'Tin tối', describe: 'Mỗi ngày lúc 19:30', instruction: 'Tóm tắt tin' })
  const off = await a.routines.setEnabled({ id: r.id, enabled: false })
  expect(off).toMatchObject({ enabled: false, nextRunAt: null })
  expect((await a.routines.list({ botId })).items.map((x) => x.id)).toContain(r.id)
  await a.routines.delete({ id: r.id })
  expect((await a.routines.list({ botId })).items.map((x) => x.id)).not.toContain(r.id)
  await rejects(a.routines.get({ id: r.id }), 'NOT_FOUND')
})

test('quyền: thành viên space chỉ xem lịch của mình; quản trị space sửa được; ngoài space không thấy', async () => {
  const r = await newRoutine()
  // A1: thành viên không thấy lịch của người khác; lịch của chính họ thì xem được nhưng không sửa được.
  await rejects(member.routines.get({ id: r.id }), 'NOT_FOUND')
  const mine = await api.deps.systemDb.transaction((tx) => createRoutine(tx, api.deps.env.masterKey, { spaceId, botId, name: 'Của Bảo', instruction: 'Việc của Bảo', trigger: daily, createdBy: `user:${memberId}`, timezone: 'Asia/Ho_Chi_Minh' }))
  expect(await member.routines.get({ id: mine.id })).toMatchObject({ name: 'Của Bảo', canEdit: false })
  const list = await member.routines.list({ spaceId })
  expect(list.canAdd).toBe(false)
  expect(list.items.map((x) => x.id)).toEqual([mine.id])
  expect(list.items[0]).toMatchObject({ canEdit: false, botName: 'Aris' })
  expect((await a.routines.list({ spaceId })).items.find((x) => x.id === r.id)?.canEdit).toBe(true)
  await rejects(member.routines.create({ botId, name: 'x', instruction: 'y', trigger: daily }), 'FORBIDDEN')
  await rejects(member.routines.update({ id: mine.id, name: 'đổi' }), 'FORBIDDEN')
  await rejects(member.routines.setEnabled({ id: mine.id, enabled: false }), 'FORBIDDEN')
  await rejects(member.routines.delete({ id: mine.id }), 'FORBIDDEN')
  await rejects(member.routines.runNow({ id: mine.id }), 'FORBIDDEN')
  await rejects(member.routines.rotateKey({ id: mine.id }), 'FORBIDDEN')
  await rejects(member.routines.update({ id: r.id, name: 'đổi' }), 'NOT_FOUND')
  expect((await admin.routines.update({ id: r.id, name: 'Admin đổi' })).routine.name).toBe('Admin đổi')
  await rejects(outsider.routines.get({ id: r.id }), 'NOT_FOUND')
  await rejects(outsider.routines.list({ botId }), 'NOT_FOUND')
  await rejects(outsider.routines.list({ spaceId }), 'NOT_FOUND')
  await rejects(outsider.routines.runs({ id: r.id }), 'NOT_FOUND')
  await rejects(outsider.routines.create({ botId, name: 'x', instruction: 'y', trigger: daily }), 'NOT_FOUND')
})

test('preview: 5 lần chạy tới đúng múi giờ; mặc định múi giờ của người dùng', async () => {
  const p = await a.routines.preview({ trigger: daily })
  expect(p).toMatchObject({ describe: 'Mỗi ngày lúc 07:00', timezone: 'Asia/Ho_Chi_Minh' })
  expect(p.runs).toHaveLength(5)
  for (const d of p.runs) expect(new Date(d).toISOString()).toMatch(/T00:00:00/)
  expect(new Date(p.runs[1]!).getTime() - new Date(p.runs[0]!).getTime()).toBe(86_400_000)

  const ny = await a.routines.preview({ trigger: daily, timezone: 'Asia/Tokyo' })
  expect(ny.describe).toBe('Mỗi ngày lúc 07:00 (giờ Asia/Tokyo)')
  expect(new Date(ny.runs[0]!).toISOString()).toMatch(/T22:00:00/)

  const uid = (await a.me.get()).user.id
  await api.deps.systemDb.insert(schema.userProfile).values({ userId: uid, orgId, timezone: 'Asia/Tokyo' }).onConflictDoUpdate({ target: schema.userProfile.userId, set: { timezone: 'Asia/Tokyo' } })
  expect((await a.routines.preview({ trigger: daily })).timezone).toBe('Asia/Tokyo')
  await api.deps.systemDb.update(schema.userProfile).set({ timezone: 'Asia/Ho_Chi_Minh' }).where(eq(schema.userProfile.userId, uid))

  expect((await a.routines.preview({ trigger: { kind: 'webhook' } })).runs).toEqual([])
})

test('trigger sai: BAD_REQUEST kèm lời tiếng Việt, cả preview, create lẫn update', async () => {
  const bad = { kind: 'schedule', every: 'cron', cron: '* * *' }
  const msg = /cron phải có đúng 5 trường/
  await expect(a.routines.preview({ trigger: bad })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: expect.stringMatching(msg) })
  await expect(a.routines.create({ botId, name: 'x', instruction: 'y', trigger: bad })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: expect.stringMatching(msg) })
  const r = await newRoutine()
  await expect(a.routines.update({ id: r.id, trigger: bad })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: expect.stringMatching(msg) })
  await expect(a.routines.preview({ trigger: daily, timezone: 'Sao/Hoa' })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Múi giờ không hợp lệ' })
  await expect(a.routines.create({ botId, name: '  ', instruction: 'y', trigger: daily })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: expect.stringMatching(/Tên routine/) })
})

test('key webhook: tạo mới trả key một lần; đọc lại không có key; xoay thì key cũ hết hiệu lực', async () => {
  const { routine: r, key } = await a.routines.create({ botId, name: 'Đơn mới', instruction: 'Xử lý', trigger: { kind: 'webhook' } })
  expect(Buffer.from(key!, 'base64url')).toHaveLength(32)
  expect(r.hasKey).toBe(true)
  const hook = (k: string) => api.request(`/hooks/routines/${r.id}`, { method: 'POST', headers: { 'x-aris-key': k }, body: '{}' })
  expect((await hook(key!)).status).toBe(202)
  expect(JSON.stringify(await a.routines.get({ id: r.id }))).not.toContain(key!)
  expect(JSON.stringify(await a.routines.list({ botId }))).not.toContain(key!)
  expect((await a.routines.update({ id: r.id, name: 'Đơn mới 2' })).key).toBeNull()
  const { key: k2 } = await a.routines.rotateKey({ id: r.id })
  expect(k2).not.toBe(key)
  expect((await hook(key!)).status).toBe(404)
  expect((await hook(k2)).status).toBe(202)
  const plain = await newRoutine()
  await rejects(a.routines.rotateKey({ id: plain.id }), 'BAD_REQUEST')
})

test('đổi sang webhook hoặc GitHub thì cấp key mới; quay lại kiểu cũ không dùng lại key cũ', async () => {
  const r = await newRoutine()
  const toHook = await a.routines.update({ id: r.id, trigger: { kind: 'webhook' } })
  expect(toHook.key).toBeTruthy()
  await a.routines.update({ id: r.id, trigger: daily })
  const again = await a.routines.update({ id: r.id, trigger: { kind: 'webhook' } })
  expect(again.key).toBeTruthy()
  expect(again.key).not.toBe(toHook.key)
  expect((await api.request(`/hooks/routines/${r.id}`, { method: 'POST', headers: { 'x-aris-key': toHook.key! }, body: '{}' })).status).toBe(404)
  const gh = await a.routines.update({ id: r.id, trigger: { kind: 'github', events: ['push'] } })
  expect(gh.key).toBeTruthy()
  expect(gh.routine.hasKey).toBe(true)
})

test('runNow gọi runtime; bot chưa có model thì báo trước', async () => {
  const r = await newRoutine()
  const out = await a.routines.runNow({ id: r.id })
  expect(out.routineRunId).toBe('noop')
  const uid = (await a.me.get()).user.id
  expect(runtimeCalls(api).filter(([n]) => n === 'runRoutine').at(-1)![1]).toEqual({ routineId: r.id, by: `user:${uid}` })
  await api.deps.systemDb.update(schema.bot).set({ modelId: null }).where(eq(schema.bot.id, botId))
  await rejects(a.routines.runNow({ id: r.id }), 'PRECONDITION_FAILED')
  await api.deps.systemDb.update(schema.bot).set({ modelId: 'm1' }).where(eq(schema.bot.id, botId))
})

test('lịch sử phân trang theo con trỏ, kèm tổng; danh sách có lượt gần nhất; link trỏ tới tin của lượt', async () => {
  const r = await newRoutine()
  const base = Date.parse('2026-10-01T00:00:00Z')
  const rows = Array.from({ length: 25 }, (_, i) => ({ orgId, spaceId, routineId: r.id, scheduledFor: new Date(base + i * 3_600_000), trigger: 'schedule', status: 'done' }))
  await api.deps.systemDb.insert(schema.routineRun).values(rows)
  const p1 = await a.routines.runs({ id: r.id, limit: 20 })
  expect(p1.total).toBe(25)
  expect(p1.items).toHaveLength(20)
  expect(new Date(p1.items[0]!.scheduledFor).getTime()).toBe(base + 24 * 3_600_000)
  const p2 = await admin.routines.runs({ id: r.id, limit: 20, before: p1.items.at(-1)!.scheduledFor })
  expect(p2.items).toHaveLength(5)
  expect(p2.total).toBe(25)
  expect(new Date(p2.items.at(-1)!.scheduledFor).getTime()).toBe(base)
  expect(p1.items[0]).toMatchObject({ status: 'done', trigger: 'schedule', missedCount: 0, messageId: null })
  const item = (await a.routines.list({ botId })).items.find((x) => x.id === r.id)!
  expect(item.last).toMatchObject({ status: 'done', trigger: 'schedule' })
})

test('reminder đã nhắc xong không còn trong danh sách; xoá bot thì routine của bot ngừng', async () => {
  const r = await newRoutine({ name: 'Nhắc: uống nước', trigger: { kind: 'once', at: new Date(Date.now() + 3_600_000).toISOString(), remind: true } })
  await api.deps.systemDb.update(schema.routine).set({ enabled: false, lastRunAt: new Date(), nextRunAt: null }).where(eq(schema.routine.id, r.id))
  expect((await a.routines.list({ botId })).items.map((x) => x.id)).not.toContain(r.id)

  const other = await a.bots.create({ spaceId, name: 'Lan' })
  const { routine: o } = await a.routines.create({ botId: other.id, name: 'Của Lan', instruction: 'x', trigger: daily })
  await a.bots.remove({ id: other.id, memory: 'delete' })
  const [row] = await api.deps.systemDb.select().from(schema.routine).where(eq(schema.routine.id, o.id))
  expect(row).toMatchObject({ enabled: false, nextRunAt: null })
  expect(row!.archivedAt).toBeTruthy()
  expect((await a.routines.list({ spaceId })).items.map((x) => x.id)).not.toContain(o.id)
})

test('trigger table_row: bảng cùng space đi qua create/update, mô tả có tên bảng; bảng lạ BAD_REQUEST; không cấp key', async () => {
  const tableId = (await api.deps.systemDb.transaction((tx) => createTable(tx, { orgId, spaceId, name: 'Đơn hàng', actor: `user:${memberId}` }))).id
  const { routine: r, key } = await a.routines.create({ botId, name: 'Đơn mới', instruction: 'Xử lý', trigger: { kind: 'table_row', tableId, filters: [{ column: 'c_total', op: 'gt', value: 5 }] } })
  expect(key).toBeNull()
  expect(r).toMatchObject({ describe: 'Khi có dòng mới trong bảng Đơn hàng', trigger: { kind: 'table_row', tableId }, nextRunAt: null, hasKey: false })
  expect((await a.routines.list({ botId })).items.find((x) => x.id === r.id)!.describe).toBe('Khi có dòng mới trong bảng Đơn hàng')
  const u = await a.routines.update({ id: r.id, trigger: { kind: 'table_row', tableId } })
  expect(u.routine.trigger).toEqual({ kind: 'table_row', tableId })
  await rejects(a.routines.create({ botId, name: 'X', instruction: 'Y', trigger: { kind: 'table_row', tableId: 'khong-co' } }), 'BAD_REQUEST')
  await rejects(a.routines.update({ id: r.id, trigger: { kind: 'table_row' } }), 'BAD_REQUEST')
})
