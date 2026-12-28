import { afterAll, beforeAll, expect, test } from 'vitest'
import { eq } from 'drizzle-orm'
import { schema } from '@aris/db'
import { rpcClient, runtimeCalls, seedCredential, startTestApi, type TestApi } from './helpers.ts'

type Rpc = ReturnType<typeof rpcClient>
let api: TestApi, a: Rpc, bao: Rpc, other: Rpc
let groupId: string, threadId: string, b1: string, orgId: string, spaceId: string

const skips = () => runtimeCalls(api).filter(([k]) => k === 'skipModel')
const mkRun = async (status: 'running' | 'completed', thread = threadId) => {
  const [run] = await api.deps.systemDb.insert(schema.run).values({ orgId, spaceId, threadId: thread, botId: b1, status }).returning()
  return run!.id
}

beforeAll(async () => {
  api = await startTestApi()
  a = rpcClient(api, await api.signUp('a@anphat.vn', 'Minh Anh'))
  other = rpcClient(api, await api.signUp('x@khac.vn', 'Người Khác'))
  await a.members.invite({ email: 'bao@anphat.vn', role: 'member' })
  bao = rpcClient(api, await api.signUp('bao@anphat.vn', 'Phạm Quốc Bảo'))
  const me = await a.me.get()
  await seedCredential(api, { id: 'c', orgId: me.org.id, ownerId: me.user.id, models: ['m'] })
  spaceId = (await a.spaces.create({ name: 'Nhóm việc' })).id
  orgId = me.org.id
  await api.deps.systemDb.insert(schema.spaceMember).values({ spaceId, userId: (await bao.me.get()).user.id, orgId, role: 'member' })
  const mk = async (name: string) => {
    const id = (await a.bots.create({ spaceId, name })).id
    await a.bots.update({ id, patch: { modelProvider: 'c', modelId: 'm' } })
    return id
  }
  b1 = await mk('An')
  const g = await a.groups.create({ spaceId, name: 'Đội', botIds: [b1, await mk('Bình')] })
  groupId = g.id
  threadId = g.threadId
}, 60_000)
afterAll(async () => { await api?.close() })

test('NC5 groups.skipModel: lượt đang chạy của nhóm thì runtime nhận skipModel, kết quả trả về nguyên', async () => {
  const runId = await mkRun('running')
  expect(await a.groups.skipModel({ groupId, runId })).toEqual({ skipped: true })
  expect(skips().at(-1)).toEqual(['skipModel', runId])
})

test('NC5 groups.skipModel: lượt đã xong, không tồn tại hay thuộc thread khác thì skipped=false và không gọi runtime', async () => {
  const n = skips().length
  const done = await mkRun('completed')
  expect(await a.groups.skipModel({ groupId, runId: done })).toEqual({ skipped: false })
  expect(await a.groups.skipModel({ groupId, runId: 'khong-ton-tai' })).toEqual({ skipped: false })
  // Lượt đang chạy nhưng ở thread riêng của bot, không phải thread nhóm.
  const [priv] = await api.deps.systemDb.select().from(schema.thread).where(eq(schema.thread.botId, b1))
  const elsewhere = await mkRun('running', priv!.id)
  expect(await a.groups.skipModel({ groupId, runId: elsewhere })).toEqual({ skipped: false })
  expect(skips().length).toBe(n)
})

test('NC5 groups.skipModel: người ngoài tổ chức bị từ chối; thành viên space không điều khiển được bot thì FORBIDDEN', async () => {
  const runId = await mkRun('running')
  const n = skips().length
  await expect(other.groups.skipModel({ groupId, runId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(bao.groups.skipModel({ groupId, runId })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect(skips().length).toBe(n)
})
