import { afterAll, beforeAll, expect, test } from 'vitest'
import { eq } from 'drizzle-orm'
import { addBotMessage, recordResult, schema } from '@aris/db'
import { rpcClient, startTestApi, type TestApi } from './helpers.ts'

type Rpc = ReturnType<typeof rpcClient>
let api: TestApi, minh: Rpc, lan: Rpc, quan: Rpc, spaceId: string, orgId: string, aris: string, bin: string
let lanRun: string, chainId: string

beforeAll(async () => {
  api = await startTestApi()
  minh = rpcClient(api, await api.signUp('minh@anphat.vn', 'Minh Anh'))
  await minh.members.invite({ email: 'lan@anphat.vn', role: 'member' })
  lan = rpcClient(api, await api.signUp('lan@anphat.vn', 'Lan'))
  await minh.members.invite({ email: 'quan@anphat.vn', role: 'member' })
  quan = rpcClient(api, await api.signUp('quan@anphat.vn', 'Quân'))
  spaceId = (await minh.spaces.create({ name: 'Kho' })).id
  const [{ orgId: o }] = await api.deps.systemDb.select({ orgId: schema.space.orgId }).from(schema.space).where(eq(schema.space.id, spaceId))
  orgId = o
  await api.deps.systemDb.insert(schema.spaceMember).values([
    { spaceId, userId: (await lan.me.get()).user.id, orgId, role: 'member' }, { spaceId, userId: (await quan.me.get()).user.id, orgId, role: 'member' },
  ])
  aris = (await minh.bots.create({ spaceId, name: 'Aris' })).id
  bin = (await minh.bots.create({ spaceId, name: 'Bin' })).id
  // Lan khởi động việc: lượt đầu chuỗi nằm trong thread riêng của Lan.
  const sys = api.deps.systemDb
  const lanId = (await lan.me.get()).user.id
  const [th] = await sys.insert(schema.thread).values({ id: 'th-lan', orgId, spaceId, botId: aris, userId: lanId }).returning()
  const [thBin] = await sys.insert(schema.thread).values({ id: 'th-bin', orgId, spaceId, botId: bin }).returning()
  lanRun = 'run-lan'
  await sys.insert(schema.run).values([
    { id: lanRun, orgId, spaceId, threadId: th!.id, botId: aris, status: 'running', trigger: 'user', userId: lanId },
    { id: 'run-bin', orgId, spaceId, threadId: thBin!.id, botId: bin, status: 'running', trigger: 'bot_message' },
  ])
  const ask = await sys.transaction((tx) => addBotMessage(tx, api.deps.env.masterKey, { orgId, spaceId, hop: 1, kind: 'ask', fromBotId: aris, toBotId: bin, fromRunId: lanRun, toRunId: 'run-bin', text: 'Đọc sổ kho', at: new Date('2026-11-03T10:00:00Z') }))
  chainId = ask.chainId
})
afterAll(async () => { await api?.close() })

test('chain: chuỗi Lan khởi động chỉ người đọc được thread của Lan đọc được', async () => {
  expect((await lan.botMessages.chain({ chainId })).items).toHaveLength(1)
  expect((await minh.botMessages.chain({ chainId })).items).toHaveLength(1)
  await expect(quan.botMessages.chain({ chainId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('team: cùng luật; Quân không thấy cả việc lẫn thẻ chờ', async () => {
  expect((await lan.botMessages.team({ fromRunId: lanRun })).items).toHaveLength(1)
  expect((await minh.botMessages.team({ fromRunId: lanRun })).items).toHaveLength(1)
  await expect(quan.botMessages.team({ fromRunId: lanRun })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('team: run không có giao việc trong thread của Lan cũng NOT_FOUND như run có giao việc, không dò được', async () => {
  await api.deps.systemDb.insert(schema.run).values({ id: 'run-lan-trong', orgId, spaceId, threadId: 'th-lan', botId: aris, status: 'running', trigger: 'user', userId: (await lan.me.get()).user.id })
  expect((await lan.botMessages.team({ fromRunId: 'run-lan-trong' })).items).toEqual([])
  await expect(quan.botMessages.team({ fromRunId: 'run-lan-trong' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(quan.botMessages.team({ fromRunId: lanRun })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

// Thread API (hay phòng, việc ngầm, khách) ẩn cả lượt với người khác, không chỉ ẩn thread.
test('lượt bị ẩn: chỉ người xem được lượt đọc được chain và team, quản trị cũng không', async () => {
  const sys = api.deps.systemDb
  const lanId = (await lan.me.get()).user.id
  await sys.insert(schema.thread).values({ id: 'th-lan-api', orgId, spaceId, botId: aris, userId: lanId, kind: 'api' })
  await sys.insert(schema.run).values({ id: 'run-lan-api', orgId, spaceId, threadId: 'th-lan-api', botId: aris, status: 'running', trigger: 'user', userId: lanId })
  const ask = await sys.transaction((tx) => addBotMessage(tx, api.deps.env.masterKey, { orgId, spaceId, hop: 1, kind: 'ask', fromBotId: aris, toBotId: bin, fromRunId: 'run-lan-api', toRunId: 'run-bin', text: 'Việc riêng của Lan' }))
  expect((await lan.botMessages.chain({ chainId: ask.chainId })).items.map((i) => i.text)).toEqual(['Việc riêng của Lan'])
  expect((await lan.botMessages.team({ fromRunId: 'run-lan-api' })).items.map((i) => i.summary)).toEqual(['Việc riêng của Lan'])
  for (const other of [quan, minh]) {
    expect(await other.botMessages.chain({ chainId: ask.chainId })).toEqual({ items: [] })
    expect(await other.botMessages.team({ fromRunId: 'run-lan-api' })).toEqual({ chainId: null, items: [] })
  }
})

test('chain: chặng sau do một lượt người xem không xem được viết ra thì không trả cho họ', async () => {
  const sys = api.deps.systemDb
  const lanId = (await lan.me.get()).user.id
  // Lượt gốc ở thread chung (ai trong space cũng đọc), chặng sau ở thread riêng của Lan.
  await sys.insert(schema.run).values([
    { id: 'run-shared', orgId, spaceId, threadId: 'th-bin', botId: bin, status: 'running', trigger: 'user' },
    { id: 'run-lan-hop', orgId, spaceId, threadId: 'th-lan', botId: aris, status: 'running', trigger: 'bot_message', userId: lanId },
  ])
  const root = await sys.transaction((tx) => addBotMessage(tx, api.deps.env.masterKey, { orgId, spaceId, hop: 1, kind: 'ask', fromBotId: bin, toBotId: aris, fromRunId: 'run-shared', toRunId: 'run-lan-hop', text: 'Hỏi chung', at: new Date('2026-11-03T11:00:00Z') }))
  await sys.transaction((tx) => addBotMessage(tx, api.deps.env.masterKey, { orgId, spaceId, chainId: root.chainId, hop: 2, kind: 'ask', fromBotId: aris, toBotId: bin, fromRunId: 'run-lan-hop', toRunId: 'run-bin', text: 'Chuyện riêng', at: new Date('2026-11-03T11:01:00Z') }))
  expect((await lan.botMessages.chain({ chainId: root.chainId })).items.map((i) => i.text)).toEqual(['Hỏi chung', 'Chuyện riêng'])
  expect((await quan.botMessages.chain({ chainId: root.chainId })).items.map((i) => i.text)).toEqual(['Hỏi chung'])
})

test('chain: lượt gốc bị ẩn thì vẫn còn các chặng do lượt người xem đọc được viết ra', async () => {
  const sys = api.deps.systemDb
  await sys.insert(schema.run).values({ id: 'run-hop-shared', orgId, spaceId, threadId: 'th-bin', botId: bin, status: 'running', trigger: 'bot_message' })
  const root = await sys.transaction((tx) => addBotMessage(tx, api.deps.env.masterKey, { orgId, spaceId, hop: 1, kind: 'ask', fromBotId: aris, toBotId: bin, fromRunId: 'run-lan-api', toRunId: 'run-hop-shared', text: 'Gốc ẩn', at: new Date('2026-11-03T12:00:00Z') }))
  await sys.transaction((tx) => addBotMessage(tx, api.deps.env.masterKey, { orgId, spaceId, chainId: root.chainId, hop: 2, kind: 'ask', fromBotId: bin, toBotId: aris, fromRunId: 'run-hop-shared', toRunId: 'run-bin', text: 'Chặng chung', at: new Date('2026-11-03T12:01:00Z') }))
  expect((await quan.botMessages.chain({ chainId: root.chainId })).items.map((i) => i.text)).toEqual(['Chặng chung'])
  expect((await lan.botMessages.chain({ chainId: root.chainId })).items.map((i) => i.text)).toEqual(['Gốc ẩn', 'Chặng chung'])
})

// Câu trả lời được giao về thread của lượt đã hỏi, nên ai đọc được lượt hỏi thì đọc được nó.
test('chain: kết quả của lời giao theo quyền xem lượt giao, kể cả khi lượt nhận ở thread người xem không đọc được', async () => {
  const sys = api.deps.systemDb
  const m = await sys.transaction((tx) => addBotMessage(tx, api.deps.env.masterKey, { orgId, spaceId, hop: 1, kind: 'ask', fromBotId: bin, toBotId: aris, fromRunId: 'run-shared', toRunId: 'run-lan-hop', text: 'Hỏi' }))
  await sys.transaction((tx) => recordResult(tx, api.deps.env.masterKey, { id: m.id, spaceId, status: 'completed', result: 'Trả lời về lượt hỏi', at: new Date() }))
  expect((await quan.botMessages.chain({ chainId: m.chainId })).items.map((i) => i.result)).toEqual(['Trả lời về lượt hỏi'])
})
