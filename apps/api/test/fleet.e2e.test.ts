import { afterAll, beforeAll, expect, test } from 'vitest'
import { eq } from 'drizzle-orm'
import { createRoutine, schema } from '@aris/db'
import { RuntimeError } from '../src/runtime-client.ts'
import { rpcClient, runtimeCalls, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi
let owner: ReturnType<typeof rpcClient>, bao: ReturnType<typeof rpcClient>
let spaceId: string, ownerBotId: string, childId: string

beforeAll(async () => {
  api = await startTestApi()
  owner = rpcClient(api, await api.signUp('owner@anphat.vn', 'Minh Anh'))
  await owner.members.invite({ email: 'bao@anphat.vn', role: 'member' })
  bao = rpcClient(api, await api.signUp('bao@anphat.vn', 'Phạm Quốc Bảo'))
  spaceId = (await owner.spaces.create({ name: 'Kế toán' })).id
  const baoUser = (await bao.me.get()).user.id
  const [{ orgId }] = await api.deps.systemDb.select({ orgId: schema.space.orgId }).from(schema.space).where(eq(schema.space.id, spaceId))
  await api.deps.systemDb.insert(schema.spaceMember).values({ spaceId, userId: baoUser, orgId, role: 'member' })
  ownerBotId = (await owner.bots.create({ spaceId, name: 'Aris' })).id
  await bao.bots.create({ spaceId, name: 'Hà' })
  childId = (await owner.bots.create({ spaceId, name: 'Tín' })).id
  await api.deps.systemDb.update(schema.bot).set({ createdByBotId: ownerBotId }).where(eq(schema.bot.id, childId))
})
afterAll(async () => { await api?.close() })

const botOf = async (id: string) => (await owner.bots.list({ spaceId })).find((b) => b.id === id)!

test('chủ bot bật được: lưu cờ, báo runtime botUpdated, chưa gọi fleetOff', async () => {
  const before = runtimeCalls(api).length
  const b = await owner.bots.update({ id: ownerBotId, patch: { fleetEnabled: true } })
  expect(b).toMatchObject({ fleetEnabled: true, linked: false })
  expect((await botOf(ownerBotId)).fleetEnabled).toBe(true)
  const calls = runtimeCalls(api).slice(before)
  expect(calls).toContainEqual(['botUpdated', ownerBotId])
  expect(calls.map((c) => c[0])).not.toContain('fleetOff')
})

test('member không phải chủ bot bật fleet bị FORBIDDEN', async () => {
  await expect(bao.bots.update({ id: ownerBotId, patch: { fleetEnabled: false } })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(bao.bots.update({ id: ownerBotId, patch: { fleetEnabled: true } })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect((await botOf(ownerBotId)).fleetEnabled).toBe(true)
})

test('bot con (còn parent) bật fleet bị FORBIDDEN có lời; bot.list báo linked và parent', async () => {
  await expect(owner.bots.update({ id: childId, patch: { fleetEnabled: true } })).rejects.toMatchObject({ code: 'FORBIDDEN', message: 'Bot con không quản lý được bot khác' })
  const c = await botOf(childId)
  expect(c).toMatchObject({ fleetEnabled: false, linked: true, parent: { id: ownerBotId, name: 'Aris' } })
  // Đổi trường khác của bot con vẫn bình thường.
  await owner.bots.update({ id: childId, patch: { description: 'Tín làm công nợ' } })
})

test('cha đã lưu trữ: con vẫn linked, parent null, vẫn không bật được', async () => {
  const gone = (await owner.bots.create({ spaceId, name: 'Cha cũ' })).id
  const kid = (await owner.bots.create({ spaceId, name: 'Con mồ côi' })).id
  await api.deps.systemDb.update(schema.bot).set({ createdByBotId: gone }).where(eq(schema.bot.id, kid))
  await api.deps.systemDb.update(schema.bot).set({ archivedAt: new Date() }).where(eq(schema.bot.id, gone))
  expect(await botOf(kid)).toMatchObject({ linked: true, parent: null })
  await expect(owner.bots.update({ id: kid, patch: { fleetEnabled: true } })).rejects.toMatchObject({ code: 'FORBIDDEN', message: 'Bot con không quản lý được bot khác' })
  // Con đã lỡ có fleetEnabled thì tắt được.
  await api.deps.systemDb.update(schema.bot).set({ fleetEnabled: true }).where(eq(schema.bot.id, kid))
  const off = await owner.bots.update({ id: kid, patch: { fleetEnabled: false } })
  expect(off.fleetEnabled).toBe(false)
})

test('tắt từ bật thì gọi runtime.fleetOff rồi botUpdated; tắt khi đã tắt thì không gọi fleetOff', async () => {
  let before = runtimeCalls(api).length
  const b = await owner.bots.update({ id: ownerBotId, patch: { fleetEnabled: false } })
  expect(b.fleetEnabled).toBe(false)
  let calls = runtimeCalls(api).slice(before)
  expect(calls).toContainEqual(['fleetOff', ownerBotId])
  expect(calls).toContainEqual(['botUpdated', ownerBotId])
  before = runtimeCalls(api).length
  await owner.bots.update({ id: ownerBotId, patch: { fleetEnabled: false } })
  calls = runtimeCalls(api).slice(before)
  expect(calls.map((c) => c[0])).not.toContain('fleetOff')
})

test('đổi trường khác không đụng fleetEnabled và không gọi fleetOff', async () => {
  await owner.bots.update({ id: ownerBotId, patch: { fleetEnabled: true } })
  const before = runtimeCalls(api).length
  await owner.bots.update({ id: ownerBotId, patch: { description: 'Trưởng nhóm' } })
  expect((await botOf(ownerBotId)).fleetEnabled).toBe(true)
  expect(runtimeCalls(api).slice(before).map((c) => c[0])).not.toContain('fleetOff')
})

test('routine do bot đặt có createdByName là tên bot; do người đặt thì null', async () => {
  const mk = (name: string, createdBy: string) => api.deps.systemDb.transaction((tx) => createRoutine(tx, api.deps.env.masterKey, {
    spaceId, botId: childId, name, instruction: 'Việc', trigger: { kind: 'schedule', every: 'day', at: '07:30' }, createdBy }))
  await mk('Bảng công nợ sáng', `bot:${ownerBotId}`)
  await mk('Tự đặt', `user:${(await owner.me.get()).user.id}`)
  const items = (await owner.routines.list({ botId: childId })).items
  expect(items.find((x) => x.name === 'Bảng công nợ sáng')?.createdByName).toBe('Aris')
  expect(items.find((x) => x.name === 'Tự đặt')?.createdByName).toBeNull()
})

test('runtime huỷ thẻ lỗi: cờ vẫn lưu, bridge vẫn được báo, người dùng nhận lỗi có lời', async () => {
  await owner.bots.update({ id: ownerBotId, patch: { fleetEnabled: true } })
  const rt = api.deps.runtime
  const orig = rt.fleetOff
  rt.fleetOff = async () => { throw new RuntimeError('INTERNAL', 'runtime không huỷ được thẻ', 500) }
  const before = runtimeCalls(api).length
  try {
    await expect(owner.bots.update({ id: ownerBotId, patch: { fleetEnabled: false } })).rejects.toMatchObject({ message: 'runtime không huỷ được thẻ' })
  } finally { rt.fleetOff = orig }
  expect((await botOf(ownerBotId)).fleetEnabled).toBe(false)
  expect(runtimeCalls(api).slice(before)).toContainEqual(['botUpdated', ownerBotId])
})

test('bots.list trả approvalMode của từng bot', async () => {
  expect((await botOf(ownerBotId)).approvalMode).toBe('risky')
  await api.deps.systemDb.update(schema.bot).set({ approvalMode: 'never' }).where(eq(schema.bot.id, childId))
  expect((await botOf(childId)).approvalMode).toBe('never')
})

test('tên bot: tạo mới và đổi tên không trùng bot đang hoạt động cùng space, không phân biệt hoa thường', async () => {
  await expect(owner.bots.create({ spaceId, name: 'tÍN' })).rejects.toMatchObject({ code: 'CONFLICT', message: expect.stringContaining('trùng') })
  const dat = await owner.bots.create({ spaceId, name: 'Đạt' })
  await expect(owner.bots.update({ id: dat.id, patch: { name: 'HÀ' } })).rejects.toMatchObject({ code: 'CONFLICT', message: expect.stringContaining('trùng') })
  // Đổi kiểu chữ tên của chính nó thì được.
  expect((await owner.bots.update({ id: dat.id, patch: { name: 'ĐẠT' } })).name).toBe('ĐẠT')
  // Sửa trường khác của bot đang trùng tên (dữ liệu cũ) không bị chặn.
  await api.deps.systemDb.update(schema.bot).set({ name: 'Hà' }).where(eq(schema.bot.id, dat.id))
  expect((await owner.bots.update({ id: dat.id, patch: { description: 'kế toán' } })).description).toBe('kế toán')
  await owner.bots.update({ id: dat.id, patch: { name: 'Đạt' } })
  // Bot đã lưu trữ và bot khác space không tính.
  await owner.bots.remove({ id: dat.id, memory: 'delete' })
  expect((await owner.bots.create({ spaceId, name: 'Đạt' })).name).toBe('Đạt')
  const other = (await owner.spaces.create({ name: 'Space riêng' })).id
  expect((await owner.bots.create({ spaceId: other, name: 'Tín' })).name).toBe('Tín')
})
