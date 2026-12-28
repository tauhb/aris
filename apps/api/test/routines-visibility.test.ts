import { afterAll, beforeAll, expect, test } from 'vitest'
import { createRoutine, schema } from '@aris/db'
import { eq } from 'drizzle-orm'
import { rpcClient, startTestApi, type TestApi } from './helpers.ts'

type Rpc = ReturnType<typeof rpcClient>
let api: TestApi, minh: Rpc, lan: Rpc, quan: Rpc, spaceId: string, botId: string, minhId: string, lanId: string
let lanRoutineId: string, botForLanId: string, botOwnId: string, botSelfId: string, admin: Rpc
const daily = { kind: 'schedule', every: 'day', at: '07:00' }

beforeAll(async () => {
  api = await startTestApi()
  minh = rpcClient(api, await api.signUp('minh@anphat.vn', 'Minh Anh'))
  await minh.members.invite({ email: 'lan@anphat.vn', role: 'member' })
  lan = rpcClient(api, await api.signUp('lan@anphat.vn', 'Lan'))
  await minh.members.invite({ email: 'quan@anphat.vn', role: 'member' })
  quan = rpcClient(api, await api.signUp('quan@anphat.vn', 'Quân'))
  await minh.members.invite({ email: 'qt@anphat.vn', role: 'member' })
  admin = rpcClient(api, await api.signUp('qt@anphat.vn', 'Quản Trị'))
  spaceId = (await minh.spaces.create({ name: 'Kho' })).id
  const [{ orgId }] = await api.deps.systemDb.select({ orgId: schema.space.orgId }).from(schema.space).where(eq(schema.space.id, spaceId))
  minhId = (await minh.me.get()).user.id
  lanId = (await lan.me.get()).user.id
  await api.deps.systemDb.insert(schema.spaceMember).values([
    { spaceId, userId: lanId, orgId, role: 'member' }, { spaceId, userId: (await quan.me.get()).user.id, orgId, role: 'member' }, { spaceId, userId: (await admin.me.get()).user.id, orgId, role: 'admin' },
  ])
  botId = (await minh.bots.create({ spaceId, name: 'Kho nhập' })).id
  const mk = async (name: string, createdBy: string, userId?: string) => (await api.deps.systemDb.transaction((tx) => createRoutine(tx, api.deps.env.masterKey, {
    spaceId, botId, name, instruction: name === 'Lịch của Lan' ? 'Nhắc: kiểm hàng' : `Nhắc: ${name}`, trigger: daily, createdBy, userId: userId ?? null, timezone: 'Asia/Ho_Chi_Minh' }))).id
  botOwnId = await mk('Lịch của Minh Anh', `user:${minhId}`)
  lanRoutineId = await mk('Lịch của Lan', `user:${lanId}`)
  botSelfId = await mk('Bot tự đặt', `bot:${botId}`)
  botForLanId = await mk('Nhắc Lan (bot đặt)', `bot:${botId}`, lanId)
})
afterAll(async () => { await api?.close() })

const names = (x: { items: { name: string }[] }) => x.items.map((r) => r.name).sort()

test('thành viên chỉ thấy lịch của mình; chủ bot và quản trị thấy hết', async () => {
  expect(names(await lan.routines.list({ botId }))).toEqual(['Lịch của Lan', 'Nhắc Lan (bot đặt)'])
  expect(names(await lan.routines.list({ spaceId }))).toEqual(['Lịch của Lan', 'Nhắc Lan (bot đặt)'])
  // Lịch bot tự đặt (không có người) Lan không thấy; quản trị space không phải chủ bot thấy đủ.
  expect(names(await lan.routines.list({ botId }))).not.toContain('Bot tự đặt')
  expect(names(await admin.routines.list({ botId }))).toEqual(['Bot tự đặt', 'Lịch của Lan', 'Lịch của Minh Anh', 'Nhắc Lan (bot đặt)'])
  expect(names(await admin.routines.list({ spaceId }))).toHaveLength(4)
  await expect(lan.routines.get({ id: botSelfId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect((await quan.routines.list({ botId })).items).toEqual([])
  expect((await quan.routines.list({ spaceId })).items).toEqual([])
  expect((await minh.routines.list({ botId })).items).toHaveLength(4)
  expect((await minh.routines.list({ spaceId })).items).toHaveLength(4)
})

test('routines.get và routines.runs: người không thấy lịch nhận NOT_FOUND, không lộ instruction', async () => {
  await expect(quan.routines.get({ id: lanRoutineId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(quan.routines.runs({ id: lanRoutineId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(lan.routines.get({ id: botOwnId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect((await lan.routines.get({ id: lanRoutineId })).instruction).toBe('Nhắc: kiểm hàng')
  expect((await lan.routines.get({ id: botForLanId })).name).toBe('Nhắc Lan (bot đặt)')
  expect((await minh.routines.get({ id: lanRoutineId })).instruction).toBe('Nhắc: kiểm hàng')
  expect((await minh.routines.runs({ id: lanRoutineId })).total).toBe(0)
})

test('chủ bot chỉ là thành viên thường: thấy mọi lịch của bot mình, không thấy lịch của bot khác', async () => {
  const quanBot = (await quan.bots.create({ spaceId, name: 'Bot của Quân' })).id
  const mk = async (bot: string, name: string, createdBy: string, userId: string | null = null) => (await api.deps.systemDb.transaction((tx) => createRoutine(tx, api.deps.env.masterKey, {
    spaceId, botId: bot, name, instruction: `Nhắc: ${name}`, trigger: daily, createdBy, userId, timezone: 'Asia/Ho_Chi_Minh' }))).id
  const quanId = (await quan.me.get()).user.id
  await mk(quanBot, 'Q-của Quân', `user:${quanId}`)
  await mk(quanBot, 'Q-bot tự đặt', `bot:${quanBot}`)
  await mk(quanBot, 'Q-của Lan', `user:${lanId}`)
  const qNames = (x: { items: { name: string }[] }) => names(x).filter((n) => n.startsWith('Q-'))
  expect(qNames(await quan.routines.list({ botId: quanBot }))).toEqual(['Q-bot tự đặt', 'Q-của Lan', 'Q-của Quân'])
  expect(qNames(await quan.routines.list({ spaceId }))).toEqual(['Q-bot tự đặt', 'Q-của Lan', 'Q-của Quân'])
  // Lịch của bot khác (Kho nhập, chủ là Minh) Quân vẫn không thấy.
  expect(names(await quan.routines.list({ botId })).filter((n) => !n.startsWith('Q-'))).toEqual([])
  expect(names(await quan.routines.list({ spaceId })).filter((n) => !n.startsWith('Q-'))).toEqual([])
  // Lan không phải chủ bot của Quân nên chỉ thấy lịch của mình ở đó.
  expect(qNames(await lan.routines.list({ botId: quanBot }))).toEqual(['Q-của Lan'])
})
