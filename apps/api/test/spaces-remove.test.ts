import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createRoutine, privateSessionKey, schema } from '@aris/db'
import { rpcClient, runtimeCalls, startTestApi, type TestApi } from './helpers.ts'

type Rpc = ReturnType<typeof rpcClient>
let api: TestApi, minh: Rpc, lan: Rpc
let minhId: string, lanId: string, spaceId: string, botId: string
const daily = { kind: 'schedule', every: 'day', at: '07:00' }

beforeAll(async () => {
  api = await startTestApi()
  minh = rpcClient(api, await api.signUp('minh@anphat.vn', 'Minh Anh'))
  await minh.members.invite({ email: 'lan@anphat.vn', role: 'member' })
  lan = rpcClient(api, await api.signUp('lan@anphat.vn', 'Lan'))
  ;[minhId, lanId] = await Promise.all([minh, lan].map(async (r) => (await r.me.get()).user.id))
  spaceId = (await minh.spaces.create({ name: 'Kho', userIds: [lanId] })).id
  botId = (await minh.bots.create({ spaceId, name: 'Kho nhập' })).id
})
afterAll(async () => { await api?.close() })

const mk = async (name: string, createdBy: string, userId?: string) => (await api.deps.systemDb.transaction((tx) => createRoutine(tx, api.deps.env.masterKey, {
  spaceId, botId, name, instruction: `Nhắc: ${name}`, trigger: daily, createdBy, userId: userId ?? null, timezone: 'Asia/Ho_Chi_Minh' }))).id
const enabledOf = async (id: string) => (await api.deps.systemDb.select().from(schema.routine).where(eq(schema.routine.id, id)))[0]!.enabled

test('gỡ người: lịch của người đó (tự đặt, bot đặt hộ) tắt, lịch người khác còn; lượt trong thread của họ bị dừng', async () => {
  const own = await mk('Lịch của Lan', `user:${lanId}`)
  const forLan = await mk('Nhắc Lan (bot đặt)', `bot:${botId}`, lanId)
  const minhs = await mk('Lịch của Minh Anh', `user:${minhId}`)
  const botSelf = await mk('Bot tự đặt', `bot:${botId}`)
  const th = (await lan.threads.history({ botId })).threadId
  const [b] = await api.deps.systemDb.select().from(schema.bot).where(eq(schema.bot.id, botId))
  const [thread] = await api.deps.systemDb.select().from(schema.thread).where(eq(schema.thread.id, th))
  await minh.spaces.removeMember({ spaceId, userId: lanId })
  expect(await enabledOf(own)).toBe(false)
  expect(await enabledOf(forLan)).toBe(false)
  expect(await enabledOf(minhs)).toBe(true)
  expect(await enabledOf(botSelf)).toBe(true)
  expect(runtimeCalls(api)).toContainEqual(['cancel', privateSessionKey(thread!, b!), { stop: true }])
  expect(privateSessionKey(thread!, b!)).toBe(`${botId}+${th}`)
})

test('người rời bị chặn bật lại lịch qua API; thêm lại người thì lịch vẫn tắt', async () => {
  const own = await mk('Lịch Lan 2', `user:${lanId}`)
  await minh.spaces.addMembers({ spaceId, userIds: [lanId], role: 'member' })
  await minh.spaces.removeMember({ spaceId, userId: lanId })
  expect(await enabledOf(own)).toBe(false)
  await expect(minh.routines.setEnabled({ id: own, enabled: true })).rejects.toMatchObject({ message: 'Người đặt đã rời space; hãy bật lại sau khi thêm họ' })
  await minh.spaces.addMembers({ spaceId, userIds: [lanId], role: 'member' })
  expect(await enabledOf(own)).toBe(false)
  expect((await minh.routines.setEnabled({ id: own, enabled: true })).enabled).toBe(true)
})

test('gỡ người không có thread nào thì không gọi cancel', async () => {
  await minh.members.invite({ email: 'hoa@anphat.vn', role: 'member' })
  const hoa = rpcClient(api, await api.signUp('hoa@anphat.vn', 'Hoà'))
  const hoaId = (await hoa.me.get()).user.id
  await minh.spaces.addMembers({ spaceId, userIds: [hoaId], role: 'member' })
  const before = runtimeCalls(api).length
  await minh.spaces.removeMember({ spaceId, userId: hoaId })
  expect(runtimeCalls(api).slice(before).filter((c) => c[0] === 'cancel')).toEqual([])
})

test('runtime cancel ném lỗi: việc gỡ người vẫn thành công', async () => {
  await minh.spaces.addMembers({ spaceId, userIds: [lanId], role: 'member' }).catch(() => {})
  await lan.threads.history({ botId })
  const orig = api.deps.runtime.cancel
  api.deps.runtime.cancel = async () => { throw new Error('runtime sập') }
  try {
    await minh.spaces.removeMember({ spaceId, userId: lanId })
  } finally { api.deps.runtime.cancel = orig }
  expect((await lan.spaces.list()).some((s) => s.id === spaceId)).toBe(false)
})

test.each(['work', 'api', 'room'])('gỡ người: phiên %s của họ cũng dừng, phiên của người khác thì không', async (kind) => {
  await minh.spaces.addMembers({ spaceId, userIds: [lanId], role: 'member' }).catch(() => {})
  const [b] = await api.deps.systemDb.select({ orgId: schema.bot.orgId }).from(schema.bot).where(eq(schema.bot.id, botId))
  const [mine, others] = await api.deps.systemDb.insert(schema.thread).values([lanId, minhId].map((userId) => ({ orgId: b!.orgId, spaceId, botId, userId, kind }))).returning()
  const before = runtimeCalls(api).length
  await minh.spaces.removeMember({ spaceId, userId: lanId })
  const cancelled = runtimeCalls(api).slice(before).filter((c) => c[0] === 'cancel').map((c) => c[1])
  expect(cancelled).toContain(`${botId}+${mine!.id}`)
  expect(cancelled).not.toContain(`${botId}+${others!.id}`)
})
