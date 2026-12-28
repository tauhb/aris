// Trang quản trị (GĐ 5D): kiểm quyền mọi RPC admin.*, thành viên, phòng ban, nhật ký cùng giao dịch, tổng quan.
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { schema } from '@aris/db'
import { rpcClient, runtimeCalls, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi
let minh: ReturnType<typeof rpcClient>, lan: ReturnType<typeof rpcClient>, other: ReturnType<typeof rpcClient>
let minhId: string, lanId: string, orgId: string, otherDept: string

const ADMIN_PROCS: Array<[string, (c: ReturnType<typeof rpcClient>) => Promise<unknown>]> = [
  ['overview', (c) => c.admin.overview({})], ['members.list', (c) => c.admin.members.list({})],
  ['members.setRole', (c) => c.admin.members.setRole({ userId: 'x', role: 'admin' })], ['members.setDepartments', (c) => c.admin.members.setDepartments({ userId: 'x', departmentIds: [] })],
  ['departments.list', (c) => c.admin.departments.list({})], ['spaces.list', (c) => c.admin.spaces.list({})], ['departments.create', (c) => c.admin.departments.create({ name: 'X' })],
  ['departments.rename', (c) => c.admin.departments.rename({ id: 'x', name: 'X' })], ['departments.remove', (c) => c.admin.departments.remove({ id: 'x' })],
  ['skills.list', (c) => c.admin.skills.list({})], ['skills.read', (c) => c.admin.skills.read({ id: 'x' })],
  ['skills.save', (c) => c.admin.skills.save({ name: 'x', description: '', body: '#', scope: { all: true, spaceIds: [], departmentIds: [] }, mandatory: false })],
  ['skills.archive', (c) => c.admin.skills.archive({ id: 'x' })],
  ['skills.approvePreview', (c) => c.admin.skills.approvePreview({ requestId: 'x', scope: { all: true, spaceIds: [], departmentIds: [] } })],
  ['skills.approve', (c) => c.admin.skills.approve({ requestId: 'x', scope: { all: true, spaceIds: [], departmentIds: [] }, mandatory: false })],
  ['skills.reject', (c) => c.admin.skills.reject({ requestId: 'x', reason: 'r' })],
  ['skills.promote', (c) => c.admin.skills.promote({ skillId: 'x', scope: { all: true, spaceIds: [], departmentIds: [] }, mandatory: false })],
  ['skills.setDisabled', (c) => c.admin.skills.setDisabled({ id: 'x', disabled: true })],
]

beforeAll(async () => {
  api = await startTestApi()
  minh = rpcClient(api, await api.signUp('minh@anphat.vn', 'Minh'))
  await minh.members.invite({ email: 'lan@anphat.vn', role: 'member' })
  lan = rpcClient(api, await api.signUp('lan@anphat.vn', 'Lan'))
  other = rpcClient(api, await api.signUp('chu@khac.vn', 'Chủ khác'))
  minhId = (await minh.me.get()).user.id; lanId = (await lan.me.get()).user.id
  orgId = (await minh.me.get()).org.id
  otherDept = (await other.admin.departments.create({ name: 'Phòng khác' })).id
}, 120_000)
afterAll(async () => { await api?.close() })

const auditOf = () => api.deps.systemDb.select().from(schema.auditEvent).where(eq(schema.auditEvent.orgId, orgId)).orderBy(schema.auditEvent.createdAt)

test.each(ADMIN_PROCS)('thành viên gọi admin.%s: FORBIDDEN với câu quản trị', async (_, call) => {
  await expect(call(lan)).rejects.toMatchObject({ code: 'FORBIDDEN', message: 'Chỉ chủ sở hữu và quản trị mới vào trang quản trị.' })
})

test('phòng ban: tạo, đổi tên (trùng tên không phân biệt hoa thường: CONFLICT), gán nhiều phòng ban một người, xoá; mỗi thao tác một dòng nhật ký cùng giao dịch', async () => {
  const { id } = await minh.admin.departments.create({ name: 'Kế toán' })
  await expect(minh.admin.departments.create({ name: 'kế toán' })).rejects.toMatchObject({ code: 'CONFLICT', message: 'Đã có phòng ban tên này' })
  await minh.admin.departments.rename({ id, name: 'Kế toán tổng hợp' })
  const kd = await minh.admin.departments.create({ name: 'Kinh doanh' })
  await expect(minh.admin.departments.rename({ id: kd.id, name: 'KẾ TOÁN TỔNG HỢP' })).rejects.toMatchObject({ code: 'CONFLICT' })
  await minh.admin.members.setDepartments({ userId: lanId, departmentIds: [id, kd.id] })
  expect((await minh.admin.members.list({})).find((m) => m.userId === lanId)?.departmentIds.sort()).toEqual([id, kd.id].sort())
  expect(await minh.admin.departments.list({})).toEqual([{ id: id, name: 'Kế toán tổng hợp', members: 1 }, { id: kd.id, name: 'Kinh doanh', members: 1 }])
  const rows = (await auditOf()).filter((r) => r.action !== 'member.invite') // lời mời ở beforeAll
  expect(rows.map((r) => r.action)).toEqual(['department.create', 'department.rename', 'department.create', 'member.departments'])
  expect(rows.every((r) => r.actorUserId === minhId)).toBe(true)
  expect(rows[1]).toMatchObject({ targetKind: 'department', targetId: id, detail: { from: 'Kế toán', to: 'Kế toán tổng hợp' } })
  expect(rows[3]).toMatchObject({ targetKind: 'user', targetId: lanId })
  expect(runtimeCalls(api).some(([k, v]) => k === 'connectors.changed' && v.orgId === orgId)).toBe(true) // đổi phòng ban làm mới cả công ty
  // Xoá phòng ban: người trong phòng ban mất gán.
  await minh.admin.departments.remove({ id: kd.id })
  expect((await minh.admin.members.list({})).find((m) => m.userId === lanId)?.departmentIds).toEqual([id])
  expect((await auditOf()).find((r) => r.action === 'department.remove')).toMatchObject({ targetId: kd.id, detail: { name: 'Kinh doanh' } })
})

test('phòng ban của công ty khác: không gán được, không đổi tên, không xoá được', async () => {
  await expect(minh.admin.members.setDepartments({ userId: lanId, departmentIds: [otherDept] })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await expect(minh.admin.departments.rename({ id: otherDept, name: 'Chiếm' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(minh.admin.departments.remove({ id: otherDept })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  // Người ngoài công ty: không gán được.
  const otherId = (await other.me.get()).user.id
  await expect(minh.admin.members.setDepartments({ userId: otherId, departmentIds: [] })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(minh.admin.members.setRole({ userId: otherId, role: 'admin' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('mời thành viên ghi nhật ký member.invite cùng giao dịch (detail chỉ email, vai trò); thành viên không mời được và không có dòng', async () => {
  await minh.members.invite({ email: 'Moi@AnPhat.vn', role: 'admin' })
  const row = (await auditOf()).filter((r) => r.action === 'member.invite').at(-1)
  expect(row).toMatchObject({ actorUserId: minhId, targetKind: 'user', targetId: 'moi@anphat.vn', detail: { email: 'moi@anphat.vn', role: 'admin' } })
  expect((await minh.admin.audit({ action: 'member.invite', limit: 10 })).items[0]).toMatchObject({ targetName: 'moi@anphat.vn', actorName: 'Minh' })
  const before = (await auditOf()).length
  await expect(lan.members.invite({ email: 'x@anphat.vn', role: 'member' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect((await auditOf()).length).toBe(before)
})

test('admin.spaces.list: mọi space không phải Cá nhân của công ty, kể cả space quản trị chưa vào; không có space công ty khác', async () => {
  const kho = await lan.spaces.create({ name: 'Kho hàng' }) // Minh không phải thành viên
  const ban = await minh.spaces.create({ name: 'Bán hàng' })
  await other.spaces.create({ name: 'Space công ty khác' })
  expect((await minh.spaces.list()).map((s) => s.id)).not.toContain(kho.id) // RLS: đường cũ không thấy
  const list = await minh.admin.spaces.list({})
  expect(list).toEqual(expect.arrayContaining([{ id: kho.id, name: 'Kho hàng' }, { id: ban.id, name: 'Bán hàng' }]))
  expect(list.map((s) => s.name)).not.toContain('Space công ty khác')
  const personal = await api.deps.systemDb.select({ id: schema.space.id }).from(schema.space).where(eq(schema.space.isPersonal, true))
  expect(list.some((s) => personal.some((p) => p.id === s.id))).toBe(false)
})

test('nhật ký cùng giao dịch: thao tác lỗi thì không có dòng nhật ký', async () => {
  const before = (await auditOf()).length
  await expect(minh.admin.departments.rename({ id: 'khong-co', name: 'X' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect((await auditOf()).length).toBe(before)
})

test('vai trò: đổi thành viên ↔ quản trị; không đổi được chủ sở hữu', async () => {
  await minh.admin.members.setRole({ userId: lanId, role: 'admin' })
  expect((await minh.admin.members.list({})).find((m) => m.userId === lanId)?.role).toBe('admin')
  expect((await auditOf()).filter((r) => r.action === 'member.role')).toEqual([expect.objectContaining({ targetKind: 'user', targetId: lanId, detail: { from: 'member', to: 'admin' } })])
  // Quản trị vào được trang quản trị, nhưng không hạ được chủ sở hữu.
  expect(Array.isArray(await lan.admin.members.list({}))).toBe(true)
  await expect(lan.admin.members.setRole({ userId: minhId, role: 'member' })).rejects.toMatchObject({ code: 'FORBIDDEN', message: 'Không đổi được vai trò của chủ sở hữu.' })
  await expect(minh.admin.members.setRole({ userId: minhId, role: 'member' })).rejects.toMatchObject({ code: 'FORBIDDEN', message: 'Không đổi được vai trò của chủ sở hữu.' })
  await minh.admin.members.setRole({ userId: lanId, role: 'member' })
  await expect(lan.admin.members.list({})).rejects.toMatchObject({ code: 'FORBIDDEN' })
})

test('danh sách thành viên: tên, email, vai trò, số bot, ngày vào; chỉ người trong công ty', async () => {
  const list = await minh.admin.members.list({})
  expect(list.map((m) => m.email).sort()).toEqual(['lan@anphat.vn', 'minh@anphat.vn'])
  const m = list.find((x) => x.userId === minhId)!
  expect(m).toMatchObject({ name: 'Minh', role: 'owner' })
  expect(m.bots).toBeGreaterThanOrEqual(1) // bot Aris của space cá nhân
  expect(m.joinedAt).toBeInstanceOf(Date)
})
