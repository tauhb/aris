import { afterAll, beforeAll, expect, test } from 'vitest'
import { and, eq } from 'drizzle-orm'
import { appendMessage, schema } from '@aris/db'
import { rpcClient, runtimeCalls, seedCredential, startTestApi, type TestApi } from './helpers.ts'

type Rpc = ReturnType<typeof rpcClient>
let api: TestApi, minh: Rpc, lan: Rpc, hoa: Rpc, spaceId: string, botId: string, lanId: string

beforeAll(async () => {
  api = await startTestApi()
  minh = rpcClient(api, await api.signUp('minh@anphat.vn', 'Minh Anh'))
  await minh.members.invite({ email: 'lan@anphat.vn', role: 'member' })
  lan = rpcClient(api, await api.signUp('lan@anphat.vn', 'Lan'))
  await minh.members.invite({ email: 'hoa@anphat.vn', role: 'member' })
  hoa = rpcClient(api, await api.signUp('hoa@anphat.vn', 'Hoa'))
  spaceId = (await minh.spaces.create({ name: 'Kho' })).id
  const [{ orgId }] = await api.deps.systemDb.select({ orgId: schema.space.orgId }).from(schema.space).where(eq(schema.space.id, spaceId))
  lanId = (await lan.me.get()).user.id
  await api.deps.systemDb.insert(schema.spaceMember).values([
    { spaceId, userId: lanId, orgId, role: 'member' }, { spaceId, userId: (await hoa.me.get()).user.id, orgId, role: 'member' },
  ])
  botId = (await minh.bots.create({ spaceId, name: 'Kho nhập' })).id
  const me = await minh.me.get()
  await seedCredential(api, { id: 'c', orgId: me.org.id, ownerId: me.user.id, models: ['m'] })
  await api.deps.systemDb.update(schema.bot).set({ modelProvider: 'c', modelId: 'm' }).where(eq(schema.bot.id, botId))
})
afterAll(async () => { await api?.close() })

test('mỗi người thấy thread của mình; tin của Minh Anh không lọt sang Lan', async () => {
  await minh.threads.send({ botId, text: 'Minh: tồn kho?', clientNonce: 'm-1' })
  await lan.threads.send({ botId, text: 'Lan: đơn nhập?', clientNonce: 'l-1' })
  const hm = await minh.threads.history({ botId }), hl = await lan.threads.history({ botId })
  expect(hm.threadId).not.toBe(hl.threadId)
  expect(hm.messages.map((m) => m.blocks[0])).toEqual([{ type: 'text', text: 'Minh: tồn kho?' }])
  expect(hl.messages.map((m) => m.blocks[0])).toEqual([{ type: 'text', text: 'Lan: đơn nhập?' }])
  expect(hl).toMatchObject({ readOnly: false, person: { id: lanId, name: 'Lan' } })
  const [run] = await api.deps.systemDb.select().from(schema.run).where(eq(schema.run.threadId, hl.threadId))
  expect(run?.userId).toBe(lanId)
  // Runtime nhận khoá phiên riêng của Lan; của chủ bot vẫn là id bot.
  const prompts = runtimeCalls(api).filter(([k]) => k === 'prompt').map(([, b]) => b.botId)
  expect(prompts.slice(-2)).toEqual([botId, `${botId}+${hl.threadId}`])
})

test('mở bot lần đầu tạo thread rỗng; danh sách bot tính chưa đọc và tin cuối theo thread của mình', async () => {
  const h = await hoa.threads.history({ botId })
  expect(h.messages).toEqual([])
  const b = (await hoa.bots.list({ spaceId })).find((x) => x.id === botId)!
  expect(b).toMatchObject({ unread: 0, last: null, lastRun: null })
  const l = (await lan.bots.list({ spaceId })).find((x) => x.id === botId)!
  expect(l.last?.text).toBe('Lan: đơn nhập?')
})

test('quản trị xem thread của Lan chỉ đọc; thành viên thường không xem được thread người khác', async () => {
  const p = await minh.threads.people({ botId })
  expect(p.canView).toBe(true)
  expect(p.people.map((x) => [x.name, x.messages])).toEqual([['Lan', 1], ['Hoa', 0]])   // tin cuối mới nhất trước, chưa có tin xếp cuối
  const v = await minh.threads.history({ botId, userId: lanId })
  expect(v).toMatchObject({ readOnly: true, person: { id: lanId, name: 'Lan' } })
  expect(v.messages.map((m) => m.blocks[0])).toEqual([{ type: 'text', text: 'Lan: đơn nhập?' }])
  await expect(hoa.threads.history({ botId, userId: lanId })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect(await hoa.threads.people({ botId })).toEqual({ canView: false, people: [] })
  // Xem không tạo thread hộ người chưa có thread.
  await expect(minh.threads.history({ botId, userId: 'khong-co' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect(await api.deps.systemDb.select().from(schema.thread).where(and(eq(schema.thread.botId, botId), eq(schema.thread.userId, 'khong-co')))).toEqual([])
})

test('Dừng chỉ dừng thread của mình; bot CLI chỉ nhận tin của chủ bot', async () => {
  await lan.threads.stop({ botId })
  // Noop runtime ghi `cancel` là chuỗi khoá phiên, hoặc { botId, all } khi dừng cả bot.
  const c = runtimeCalls(api).filter(([k]) => k === 'cancel').at(-1)![1]
  const cancel = typeof c === 'string' ? { botId: c } : c
  expect(cancel.botId).toMatch(new RegExp(`^${botId}\\+`))
  expect(cancel.all).toBeUndefined()
  await api.deps.systemDb.update(schema.bot).set({ engine: 'agent' }).where(eq(schema.bot.id, botId))
  await expect(lan.threads.send({ botId, text: 'chào', clientNonce: 'l-cli' })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED', message: 'Bot chạy bằng CLI trên máy chỉ nhận tin của chủ bot.' })
  await api.deps.systemDb.update(schema.bot).set({ engine: 'dsh' }).where(eq(schema.bot.id, botId))
})

test('danh sách người kèm số tin, giờ tin cuối và số thẻ đang chờ của từng thread', async () => {
  const { threadId } = await minh.threads.history({ botId, userId: lanId })
  const [run] = await api.deps.systemDb.select().from(schema.run).where(eq(schema.run.threadId, threadId))
  const m = await api.deps.systemDb.transaction((tx) => appendMessage(tx, api.deps.env.masterKey, {
    threadId, role: 'bot', runId: run!.id, blocks: [{ type: 'card', card: { kind: 'tool-approval', state: 'waiting', tool: 'write_file' } }],
  }))
  const [lanRow] = (await minh.threads.people({ botId })).people
  expect(lanRow).toMatchObject({ userId: lanId, name: 'Lan', messages: 2, waiting: 1 })
  expect(lanRow!.lastAt?.getTime()).toBe(m.createdAt.getTime())
})

test('tin hệ thống của nhà cung cấp vào thread chủ bot, không vào thread Lan', async () => {
  // models.connect chặn địa chỉ không phải https công khai: chèn nhà cung cấp công ty như models.test.ts.
  const me = await minh.me.get()
  await seedCredential(api, { id: 'tam', orgId: me.org.id, ownerId: me.user.id, models: ['t'] })
  await api.deps.systemDb.update(schema.modelCredential).set({ label: 'Tạm' }).where(eq(schema.modelCredential.id, 'tam'))
  const cred = { id: 'tam' }
  await api.deps.systemDb.update(schema.bot).set({ modelProvider: cred.id, modelId: 't' }).where(eq(schema.bot.id, botId))
  await minh.models.remove({ credentialId: cred.id, detach: true })
  const hm = await minh.threads.history({ botId }), hl = await lan.threads.history({ botId })
  expect(hm.messages.some((m) => m.role === 'bot' && JSON.stringify(m.blocks).includes('Tạm'))).toBe(true)
  expect(hl.messages.some((m) => JSON.stringify(m.blocks).includes('Tạm'))).toBe(false)
  await api.deps.systemDb.update(schema.bot).set({ modelProvider: 'c', modelId: 'm' }).where(eq(schema.bot.id, botId))
})

test('chủ bot không phải quản trị xem thread người khác với bot của mình, chỉ đọc; bot người khác thì không', async () => {
  const ha = (await hoa.bots.create({ spaceId, name: 'Hà' })).id
  await lan.threads.history({ botId: ha })
  const p = await hoa.threads.people({ botId: ha })
  expect(p.canView).toBe(true)
  expect(p.people.map((x) => x.name)).toEqual(['Lan'])
  const v = await hoa.threads.history({ botId: ha, userId: lanId })
  expect(v).toMatchObject({ readOnly: true, person: { id: lanId, name: 'Lan' } })
  // Bot Kho nhập của Minh Anh: Hoa vẫn chỉ là thành viên thường.
  expect(await hoa.threads.people({ botId })).toEqual({ canView: false, people: [] })
  await expect(hoa.threads.history({ botId, userId: lanId })).rejects.toMatchObject({ code: 'FORBIDDEN', message: 'Chỉ chủ bot hoặc quản trị space xem được thread của người khác' })
  // Lan không phải chủ Hà: không xem thread của Hoa với Hà.
  await hoa.threads.history({ botId: ha })
  const hoaId = (await hoa.me.get()).user.id
  await expect(lan.threads.history({ botId: ha, userId: hoaId })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect(await lan.threads.people({ botId: ha })).toEqual({ canView: false, people: [] })
})

test('Dừng lượt đang chạy rồi nhắn ngay: tin thành lượt mới chờ lượt cũ, không lái vào lượt đang dừng; bot CLI báo bận', async () => {
  const sys = api.deps.systemDb, runOf = async (id: string) => (await sys.select().from(schema.run).where(eq(schema.run.id, id)))[0]!
  const first = await hoa.threads.send({ botId, text: 'làm đi', clientNonce: 'h-1' })
  await sys.update(schema.run).set({ status: 'running', startedAt: new Date() }).where(eq(schema.run.id, first.runId))
  expect((await hoa.threads.send({ botId, text: 'thêm nữa', clientNonce: 'h-2' }))).toMatchObject({ runId: first.runId, mode: 'steer' })
  expect(await hoa.threads.stop({ botId })).toEqual({ stopped: true })
  expect(await runOf(first.runId)).toMatchObject({ status: 'running', endReason: 'stopped' })
  const next = await hoa.threads.send({ botId, text: 'đổi ý rồi', clientNonce: 'h-3' })
  expect(next.runId).not.toBe(first.runId)
  expect((await runOf(next.runId)).status).toBe('waiting')
  expect(runtimeCalls(api).filter(([k]) => k === 'prompt').at(-1)![1]).toMatchObject({ runId: next.runId, mode: 'queue', text: 'đổi ý rồi' })
  // Tin được giữ ở DB cho tới khi lượt chạy.
  expect(await sys.select().from(schema.runPrompt).where(eq(schema.runPrompt.runId, next.runId))).toHaveLength(1)

  const mine = await minh.threads.send({ botId, text: 'việc của chủ', clientNonce: 'm-cli-1' })
  await sys.update(schema.run).set({ status: 'running' }).where(eq(schema.run.id, mine.runId))
  await minh.threads.stop({ botId })
  await sys.update(schema.bot).set({ engine: 'agent' }).where(eq(schema.bot.id, botId))
  try {
    await expect(minh.threads.send({ botId, text: 'nhắn tiếp', clientNonce: 'm-cli-2' })).rejects.toMatchObject({ code: 'CONFLICT' })
  } finally { await sys.update(schema.bot).set({ engine: 'dsh' }).where(eq(schema.bot.id, botId)) }
})
