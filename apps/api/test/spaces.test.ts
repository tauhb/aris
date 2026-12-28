import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { schema } from '@aris/db'
import { rpcClient, runtimeCalls, startTestApi, type TestApi } from './helpers.ts'

type Rpc = ReturnType<typeof rpcClient>
let api: TestApi, minh: Rpc, lan: Rpc, hoa: Rpc, ngoai: Rpc
let minhId: string, lanId: string, hoaId: string, outsiderId: string, spaceId: string

beforeAll(async () => {
  api = await startTestApi()
  minh = rpcClient(api, await api.signUp('minh@anphat.vn', 'Minh Anh'))
  await minh.members.invite({ email: 'lan@anphat.vn', role: 'member' })
  lan = rpcClient(api, await api.signUp('lan@anphat.vn', 'Lan'))
  await minh.members.invite({ email: 'hoa@anphat.vn', role: 'member' })
  hoa = rpcClient(api, await api.signUp('hoa@anphat.vn', 'Hoà'))
  ngoai = rpcClient(api, await api.signUp('x@khac.vn', 'Người Ngoài'))
  ;[minhId, lanId, hoaId, outsiderId] = await Promise.all([minh, lan, hoa, ngoai].map(async (r) => (await r.me.get()).user.id))
})
afterAll(async () => { await api?.close() })

test('tạo space kèm người; danh sách có vai trò, số người, bot, nhóm', async () => {
  spaceId = (await minh.spaces.create({ name: 'Kế toán', userIds: [lanId, minhId] })).id
  expect((await minh.spaces.list()).find((s) => s.id === spaceId)).toMatchObject({ name: 'Kế toán', isPersonal: false, role: 'owner', people: 2, bots: 0, groups: 0 })
  expect((await lan.spaces.list()).find((s) => s.id === spaceId)).toMatchObject({ role: 'member', people: 2 })
  expect((await minh.spaces.list()).find((s) => s.isPersonal)).toMatchObject({ role: 'owner', people: 1, bots: 1 })
  await expect(minh.spaces.create({ name: 'Ngoài', userIds: [outsiderId] })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Chỉ thêm được người đã ở trong công ty.' })
})

test('thêm người và đặt vai trò: chủ, quản trị được; thành viên không; người ngoài công ty không thêm được', async () => {
  await expect(lan.spaces.addMembers({ spaceId, userIds: [hoaId], role: 'member' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(minh.spaces.addMembers({ spaceId, userIds: [outsiderId], role: 'member' })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Chỉ thêm được người đã ở trong công ty.' })
  const before = runtimeCalls(api).length
  await minh.spaces.addMembers({ spaceId, userIds: [hoaId], role: 'admin' })
  // Người mới có thể mang skill (all_spaces, skill đã gán) vào space: runner làm mới danh mục.
  expect(runtimeCalls(api).slice(before)).toContainEqual(['skillsChanged', spaceId])
  expect((await minh.spaces.members({ spaceId })).map((m) => [m.name, m.role])).toEqual([['Minh Anh', 'owner'], ['Hoà', 'admin'], ['Lan', 'member']])
  await hoa.spaces.setRole({ spaceId, userId: lanId, role: 'admin' })
  await hoa.spaces.setRole({ spaceId, userId: lanId, role: 'member' })
  await expect(hoa.spaces.setRole({ spaceId, userId: minhId, role: 'member' })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED', message: 'Không đổi được vai trò của chủ space.' })
  await expect(hoa.spaces.setRole({ spaceId, userId: hoaId, role: 'member' })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED', message: 'Không tự đổi vai trò của mình được.' })
  await expect(lan.spaces.members({ spaceId })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(ngoai.spaces.members({ spaceId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(ngoai.spaces.addMembers({ spaceId, userIds: [outsiderId], role: 'member' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('space Cá nhân không thêm người, không đổi tên', async () => {
  const personal = (await minh.spaces.list()).find((s) => s.isPersonal)!
  await expect(minh.spaces.addMembers({ spaceId: personal.id, userIds: [lanId], role: 'member' })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED', message: 'Space Cá nhân chỉ có bạn, không thêm người được.' })
  await expect(minh.spaces.rename({ spaceId: personal.id, name: 'Khác' })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' })
})

test('đổi tên: quản trị được, thành viên không', async () => {
  await expect(lan.spaces.rename({ spaceId, name: 'Sổ sách' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect((await hoa.spaces.rename({ spaceId, name: 'Kế toán' })).name).toBe('Kế toán')
})

test('gỡ người: chặn chủ space và người còn là chủ bot; gỡ xong mất quyền đọc, thread giữ, thêm lại thấy lại', async () => {
  await expect(hoa.spaces.removeMember({ spaceId, userId: minhId })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED', message: 'Không gỡ được chủ space.' })
  const ha = (await lan.bots.create({ spaceId, name: 'Hà' })).id
  await expect(minh.spaces.removeMember({ spaceId, userId: lanId })).rejects.toMatchObject({
    code: 'PRECONDITION_FAILED', message: 'Lan còn là chủ của Hà trong Kế toán. Chuyển Hà cho người khác hoặc xoá Hà trước, rồi mới gỡ được Lan.',
  })
  expect((await minh.spaces.members({ spaceId })).find((m) => m.userId === lanId)?.bots).toEqual(['Hà'])
  await lan.bots.archive({ id: ha })
  await expect(minh.spaces.removeMember({ spaceId, userId: lanId })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' })   // bot lưu trữ vẫn tính
  await lan.bots.remove({ id: ha, memory: 'delete' })
  const tin = (await minh.bots.create({ spaceId, name: 'Tín' })).id
  const mine = await lan.threads.history({ botId: tin })
  await minh.spaces.removeMember({ spaceId, userId: lanId })
  expect((await lan.spaces.list()).some((s) => s.id === spaceId)).toBe(false)
  await expect(lan.threads.history({ botId: tin })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect((await minh.threads.history({ botId: tin, userId: lanId })).threadId).toBe(mine.threadId)
  await minh.spaces.addMembers({ spaceId, userIds: [lanId], role: 'member' })
  expect((await lan.threads.history({ botId: tin })).threadId).toBe(mine.threadId)
})

test('quản trị space ở tổ chức khác (đang đăng nhập tổ chức của mình) không quản lý được space đó; người thêm vào mang tổ chức của space', async () => {
  const [sp] = await api.deps.systemDb.select().from(schema.space).where(eq(schema.space.id, spaceId))
  // Người Ngoài là quản trị space Kế toán (tổ chức An Phát) nhưng phiên đang ở tổ chức riêng của mình.
  await api.deps.systemDb.insert(schema.spaceMember).values({ spaceId, userId: outsiderId, orgId: sp!.orgId, role: 'admin' })
  await expect(ngoai.spaces.rename({ spaceId, name: 'Bị đổi' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(ngoai.spaces.members({ spaceId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(ngoai.spaces.addMembers({ spaceId, userIds: [outsiderId], role: 'admin' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(ngoai.spaces.setRole({ spaceId, userId: hoaId, role: 'member' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(ngoai.spaces.removeMember({ spaceId, userId: hoaId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await api.deps.systemDb.delete(schema.spaceMember).where(and(eq(schema.spaceMember.spaceId, spaceId), eq(schema.spaceMember.userId, outsiderId)))
  const [after] = await api.deps.systemDb.select().from(schema.space).where(eq(schema.space.id, spaceId))
  expect(after!.name).toBe(sp!.name)
  expect((await minh.spaces.members({ spaceId })).find((m) => m.userId === hoaId)?.role).toBe('admin')
  const rows = await api.deps.systemDb.select({ orgId: schema.spaceMember.orgId }).from(schema.spaceMember).where(eq(schema.spaceMember.spaceId, spaceId))
  expect(new Set(rows.map((r) => r.orgId))).toEqual(new Set([sp!.orgId]))
})
