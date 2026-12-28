import { afterAll, beforeAll, expect, test } from 'vitest'
import { rpcClient, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi
beforeAll(async () => { api = await startTestApi() })
afterAll(async () => { await api?.close() })

test('đăng ký xong có tổ chức riêng (owner), space Cá nhân và bot Aris', async () => {
  const cookie = await api.signUp('minhanh@anphat.vn', 'Trần Minh Anh')
  const rpc = rpcClient(api, cookie)
  const me = await rpc.me.get()
  expect(me.role).toBe('owner')
  expect(me.org.name).toBe('Trần Minh Anh')
  const spaces = await rpc.spaces.list()
  expect(spaces).toEqual([expect.objectContaining({ name: 'Cá nhân', isPersonal: true })])
  const bots = await rpc.bots.list({})
  expect(bots).toEqual([expect.objectContaining({ name: 'Aris', mascot: 'aris', spaceId: spaces[0].id, approvalMode: 'risky' })])
})

test('gọi RPC không có phiên thì bị từ chối', async () => {
  await expect(rpcClient(api, '').me.get()).rejects.toMatchObject({ code: 'UNAUTHORIZED' })
})
