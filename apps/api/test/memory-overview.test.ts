import { afterAll, beforeAll, expect, test } from 'vitest'
import { schema } from '@aris/db'
import { rpcClient, startTestApi, type TestApi } from './helpers.ts'

// GĐ 7 P1: cột trang Memory — một lời gọi trả mọi sổ người xem đọc được kèm số ghi chú, không nội dung.
let api: TestApi
let a: ReturnType<typeof rpcClient>, b: ReturnType<typeof rpcClient>, c: ReturnType<typeof rpcClient>, e: ReturnType<typeof rpcClient>
let spaceId: string, aBot: string, cBot: string, oldBot: string
beforeAll(async () => {
  api = await startTestApi()
  a = rpcClient(api, await api.signUp('a-ov@anphat.vn', 'Minh Anh'))
  b = rpcClient(api, await api.signUp('b-ov@khac.vn', 'Khác'))
  const orgId = (await a.me.get()).org.id
  const sys = api.deps.systemDb
  spaceId = (await a.spaces.create({ name: 'Phòng Kế toán' })).id
  aBot = (await a.bots.create({ spaceId, name: 'Kiểm Kho', mascot: 'lam' })).id
  oldBot = (await a.bots.create({ spaceId, name: 'Bot Cũ', mascot: 'mai' })).id
  await a.members.invite({ email: 'c-ov@anphat.vn', role: 'member' })
  c = rpcClient(api, await api.signUp('c-ov@anphat.vn', 'Bảo'))
  const cId = (await c.me.get()).user.id
  await sys.insert(schema.spaceMember).values({ spaceId, userId: cId, orgId, role: 'member' })
  cBot = (await sys.insert(schema.bot).values({ orgId, spaceId, ownerId: cId, name: 'Thu Ngân', mascot: 'mai' }).returning())[0]!.id
  // e cùng công ty nhưng không ở Phòng Kế toán.
  await a.members.invite({ email: 'e-ov@anphat.vn', role: 'member' })
  e = rpcClient(api, await api.signUp('e-ov@anphat.vn', 'Chị Lan'))
  await a.memory.update({ scope: 'shared', spaceId, baseRevision: 0, items: [{ text: 'Giờ làm việc 8h–17h30.' }, { text: 'MST 0312 456 789.' }] })
  await a.memory.update({ scope: 'bot', botId: aBot, baseRevision: 0, items: [{ text: 'Chốt sổ ngày 25.' }] })
  await c.memory.update({ scope: 'bot', botId: aBot, baseRevision: 0, items: [{ text: 'Riêng Bảo 1' }, { text: 'Riêng Bảo 2' }, { text: 'Riêng Bảo 3' }] })
  await a.bots.archive({ id: oldBot })
})
afterAll(async () => { await api?.close() })

test('GĐ 7 P1: overview đếm đúng từng sổ của người xem; ghi chú riêng tách theo người; bot lưu trữ không có', async () => {
  const ov = await a.memory.overview({})
  expect(ov.find((x) => x.scope === 'shared' && x.id === spaceId)).toEqual({ scope: 'shared', id: spaceId, name: 'Phòng Kế toán', count: 2, pending: 0 })
  expect(ov.find((x) => x.scope === 'bot' && x.id === aBot)).toEqual({ scope: 'bot', id: aBot, name: 'Kiểm Kho', mascot: 'lam', count: 1, pending: 0 })
  expect(ov.find((x) => x.scope === 'bot' && x.id === cBot)).toEqual({ scope: 'bot', id: cBot, name: 'Thu Ngân', mascot: 'mai', count: 0, pending: 0 })
  expect(ov.some((x) => x.id === oldBot)).toBe(false)
  // Sổ chung trước (theo thứ tự tạo space), rồi tới bot.
  expect(ov.map((x) => x.scope).join(',')).toMatch(/^shared(,shared)*(,bot)*$/)
  // Bảo thấy ghi chú riêng của chính mình với Kiểm Kho, không thấy số của Minh Anh.
  expect((await c.memory.overview({})).find((x) => x.id === aBot)?.count).toBe(3)
})

test('GĐ 7 P1: overview chỉ có tên và số — không có chữ của ghi chú, không có trường khác ngoài số cần xem', async () => {
  const ov = await a.memory.overview({})
  expect(JSON.stringify(ov)).not.toMatch(/Giờ làm việc|MST|Chốt sổ|Riêng Bảo/)
  for (const x of ov) expect(Object.keys(x).sort()).toEqual(x.scope === 'bot' ? ['count', 'id', 'mascot', 'name', 'pending', 'scope'] : ['count', 'id', 'name', 'pending', 'scope'])
})

test('GĐ 7 P1: người công ty khác và thành viên không ở space không thấy sổ chung, bot và số của space đó', async () => {
  const other = await b.memory.overview({})
  expect(other.some((x) => x.id === spaceId || x.id === aBot || x.id === cBot)).toBe(false)
  const lan = await e.memory.overview({})
  expect(lan.some((x) => x.id === spaceId || x.id === aBot || x.id === cBot)).toBe(false)
  // Cùng phạm vi với memory.get: e không đọc được sổ đó.
  await expect(e.memory.get({ scope: 'shared', spaceId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})
