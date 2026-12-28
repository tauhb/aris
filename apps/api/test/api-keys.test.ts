import { afterAll, beforeAll, expect, test } from 'vitest'
import { eq } from 'drizzle-orm'
import { schema } from '@aris/db'
import { rpcClient, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi, a: ReturnType<typeof rpcClient>, bao: ReturnType<typeof rpcClient>, khac: ReturnType<typeof rpcClient>
let spaceId: string

/** Đặt reauthAt cho phiên của người này như vừa nhập lại mật khẩu (mỗi người một phiên trong test). */
async function reauth(userId: string) {
  await api.deps.systemDb.update(schema.session).set({ reauthAt: new Date() }).where(eq(schema.session.userId, userId))
}

beforeAll(async () => {
  api = await startTestApi()
  a = rpcClient(api, await api.signUp('a@anphat.vn', 'Minh Anh'))
  await a.members.invite({ email: 'bao@anphat.vn', role: 'member' })
  bao = rpcClient(api, await api.signUp('bao@anphat.vn', 'Phạm Quốc Bảo'))
  khac = rpcClient(api, await api.signUp('khac@khac.vn', 'Người Khác'))
  spaceId = (await a.spaces.create({ name: 'Kế toán' })).id
  await a.spaces.addMembers({ spaceId, userIds: [(await bao.me.get()).user.id], role: 'member' })
})
afterAll(async () => { await api?.close() })

test('tạo khoá cần đăng nhập lại trong 5 phút', async () => {
  // Không phụ thuộc việc đăng ký đã đóng dấu reauthAt hay chưa: xoá hẳn trước khi kiểm.
  const baoId = (await bao.me.get()).user.id
  await api.deps.systemDb.update(schema.session).set({ reauthAt: null }).where(eq(schema.session.userId, baoId))
  await expect(bao.apiKeys.create({ name: 'CI', spaceId, level: 'run', expiresInDays: 90 })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' })
})

test('tạo, liệt kê, khoá chỉ hiện một lần; audit không chứa khoá', async () => {
  await reauth((await bao.me.get()).user.id)
  const r = await bao.apiKeys.create({ name: 'CI báo giá', spaceId, level: 'run', expiresInDays: 90 })
  expect(r.key).toMatch(/^aris_/)
  expect(r.item).toMatchObject({ name: 'CI báo giá', level: 'run', status: 'active', spaceName: 'Kế toán' })
  const list = await bao.apiKeys.list({})
  expect(list).toHaveLength(1)
  expect(JSON.stringify(list)).not.toContain(r.key)
  const audit = await api.deps.systemDb.select().from(schema.auditEvent).where(eq(schema.auditEvent.action, 'api_key.created'))
  expect(audit).toHaveLength(1)
  expect(JSON.stringify(audit)).not.toContain(r.key.slice(14))
})

test('người ngoài space không tạo được; quá 20 khoá thì từ chối', async () => {
  await reauth((await khac.me.get()).user.id)
  await expect(khac.apiKeys.create({ name: 'x', spaceId, level: 'read', expiresInDays: null })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  for (let i = 0; i < 19; i++) await bao.apiKeys.create({ name: `k${i}`, spaceId, level: 'read', expiresInDays: 30 })
  await expect(bao.apiKeys.create({ name: 'k20', spaceId, level: 'read', expiresInDays: 30 })).rejects.toMatchObject({ code: 'CONFLICT' })
})

test('admin space thấy mọi khoá và thu hồi được; member không xem được listSpace', async () => {
  const all = await a.apiKeys.listSpace({ spaceId })
  expect(all.length).toBe(20)
  expect(all[0]!.userName).toBe('Phạm Quốc Bảo')
  await expect(bao.apiKeys.listSpace({ spaceId })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await a.apiKeys.revoke({ id: all[0]!.id })
  expect((await bao.apiKeys.list({})).find((k) => k.id === all[0]!.id)!.status).toBe('revoked')
  await expect(khac.apiKeys.revoke({ id: all[1]!.id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})
