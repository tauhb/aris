import { afterAll, beforeAll, expect, test } from 'vitest'
import { rpcClient, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi, a: ReturnType<typeof rpcClient>

beforeAll(async () => {
  api = await startTestApi()
  a = rpcClient(api, await api.signUp(`tz-${Date.now()}@x.vn`, 'Múi Giờ'))
})
afterAll(async () => { await api?.close() })

test('me: múi giờ mặc định, đổi được, giá trị sai bị từ chối, tên giữ nguyên', async () => {
  expect((await a.me.get()).timezone).toBe('Asia/Ho_Chi_Minh')
  const r = await a.me.update({ timezone: 'Asia/Tokyo' })
  expect(r).toMatchObject({ timezone: 'Asia/Tokyo', user: { name: 'Múi Giờ' } })
  await expect(a.me.update({ timezone: 'Sao/Hoa' })).rejects.toThrow(/Múi giờ/)
  expect((await a.me.update({ name: 'Tên Mới' }))).toMatchObject({ timezone: 'Asia/Tokyo', user: { name: 'Tên Mới' } })
})
