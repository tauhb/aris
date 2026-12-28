import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { eq } from 'drizzle-orm'
import { appendMessage, schema } from '@aris/db'
import { rpcClient, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi
let a: ReturnType<typeof rpcClient>, b: ReturnType<typeof rpcClient>
beforeAll(async () => {
  api = await startTestApi()
  a = rpcClient(api, await api.signUp('a@anphat.vn', 'Minh Anh'))
  b = rpcClient(api, await api.signUp('b@khac.vn', 'Người Khác'))
})
afterAll(async () => { await api?.close() })

test('tạo space mới và bot trong space đó', async () => {
  const sp = await a.spaces.create({ name: 'Chăm sóc khách hàng' })
  expect(sp).toMatchObject({ name: 'Chăm sóc khách hàng', isPersonal: false })
  const lan = await a.bots.create({ spaceId: sp.id, name: 'Lan', mascot: 'tron' })
  // Bot tạo trên web mặc định "Chỉ việc rủi ro" (tạo qua API công khai vẫn "Hỏi", xem public-manage.test).
  expect(lan.approvalMode).toBe('risky')
  expect(lan).toMatchObject({ name: 'Lan', mascot: 'tron', spaceId: sp.id })
  expect((await a.bots.list({ spaceId: sp.id })).map((x) => x.name)).toEqual(['Lan'])
})

test('không đặt được tên bot là everyone, tạo hay đổi tên', async () => {
  const sp = await a.spaces.create({ name: 'Cấm tên' })
  await expect(a.bots.create({ spaceId: sp.id, name: ' EveryOne ' })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: expect.stringContaining('everyone') })
  const lan = await a.bots.create({ spaceId: sp.id, name: 'Lan' })
  await expect(a.bots.update({ id: lan.id, patch: { name: 'everyone' } })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: expect.stringContaining('everyone') })
})

test('sửa instructions và model của bot', async () => {
  const [aris] = await a.bots.list({})
  const updated = await a.bots.update({ id: aris.id, patch: { instructions: 'Luôn trả lời bằng tiếng Việt.', modelProvider: 'aris-gateway', modelId: 'deepseek-flash' } })
  expect(updated).toMatchObject({ instructions: 'Luôn trả lời bằng tiếng Việt.', modelId: 'deepseek-flash' })
})

test('người ở tổ chức khác không thấy và không sửa được bot', async () => {
  const [aris] = await a.bots.list({})
  expect((await b.bots.list({})).map((x) => x.id)).not.toContain(aris.id)
  await expect(b.bots.update({ id: aris.id, patch: { name: 'Bị đổi' } })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('không tạo được bot vào space của tổ chức khác', async () => {
  const [spaceA] = await a.spaces.list()
  await expect(b.bots.create({ spaceId: spaceA.id, name: 'Xâm nhập' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('bots.list có tin cuối, số chưa đọc, ghim; markRead xoá số chưa đọc', async () => {
  const [bot] = await a.bots.list({})
  const [th] = await api.deps.systemDb.select().from(schema.thread).where(eq(schema.thread.botId, bot.id))
  await api.deps.systemDb.transaction(async (tx) => {
    await appendMessage(tx, api.deps.env.masterKey, { threadId: th.id, role: 'bot', blocks: [{ type: 'text', text: 'Dạ, em đã gửi email cho khách.' }] })
    await appendMessage(tx, api.deps.env.masterKey, { threadId: th.id, role: 'bot', blocks: [{ type: 'text', text: 'Khách đã trả lời ạ.' }] })
  })
  let item = (await a.bots.list({})).find((x) => x.id === bot.id)!
  expect(item.last).toMatchObject({ text: 'Khách đã trả lời ạ.', role: 'bot' })
  expect(item.unread).toBeGreaterThanOrEqual(2)
  expect(item.pinned).toBe(false)
  const h = await a.threads.history({ botId: bot.id })
  await a.threads.markRead({ botId: bot.id, seq: h.messages.at(-1)!.seq })
  await a.bots.pin({ id: bot.id, pinned: true })
  item = (await a.bots.list({})).find((x) => x.id === bot.id)!
  expect(item.unread).toBe(0)
  expect(item.pinned).toBe(true)
})

describe('thông báo và trạng thái chờ trong danh sách bot', () => {
  let c: ReturnType<typeof rpcClient>, spaceId: string, botId: string, threadId: string
  beforeAll(async () => {
    const me = await a.me.get()
    spaceId = (await a.spaces.create({ name: 'Kế toán' })).id
    botId = (await a.bots.create({ spaceId, name: 'Kho', mascot: 'lam' })).id
    await a.members.invite({ email: 'c@anphat.vn', role: 'member' })
    c = rpcClient(api, await api.signUp('c@anphat.vn', 'Bảo'))
    await api.deps.systemDb.insert(schema.spaceMember).values({ spaceId, userId: (await c.me.get()).user.id, orgId: me.org.id, role: 'member' })
    threadId = (await api.deps.systemDb.select().from(schema.thread).where(eq(schema.thread.botId, botId)))[0]!.id
  })
  const mine = async (client: typeof a) => (await client.bots.list({ spaceId })).find((x) => x.id === botId)!

  test('mỗi người một giá trị, mặc định "all"', async () => {
    expect((await mine(a)).notify).toBe('all')
    await c.bots.setNotify({ id: botId, notify: 'needs' })
    expect((await mine(c)).notify).toBe('needs')
    expect((await mine(a)).notify).toBe('all')
    await a.bots.setNotify({ id: botId, notify: 'off' })
    expect((await mine(a)).notify).toBe('off')
    expect((await mine(c)).notify).toBe('needs')
    await expect(b.bots.setNotify({ id: botId, notify: 'off' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(a.bots.setNotify({ id: botId, notify: 'la' as never })).rejects.toBeTruthy()
  })

  test('danh sách bot có lượt gần nhất và thẻ đang chờ, không có nội dung thẻ', async () => {
    const before = await mine(a)
    expect(before).toMatchObject({ waiting: null, lastRun: null })
    const sys = api.deps.systemDb
    const orgId = (await a.me.get()).org.id
    await sys.insert(schema.run).values({ id: 'r-cho', orgId, spaceId, threadId, botId, status: 'running' })
    await sys.transaction((tx) => appendMessage(tx, api.deps.env.masterKey, { threadId, role: 'bot', runId: 'r-cho', blocks: [{ type: 'card', card: { kind: 'tool-approval', state: 'waiting', tool: 'shell', summary: 'lệnh-riêng-tư', since: '2026-11-03T01:00:00.000Z' } }] }))
    expect((await mine(a)).lastRun).toEqual({ id: 'r-cho', status: 'running', skipped: false, quiet: false })
    // Lượt ở thread riêng của chủ bot không hiện (và không báo xong) cho người khác.
    expect((await mine(c)).lastRun).toBeNull()
    // Thẻ chờ nằm trong thread riêng của chủ bot: chỉ chủ bot thấy bot đang chờ, người khác không.
    const row = await mine(a)
    expect(row.waiting).toMatchObject({ runId: 'r-cho', kind: 'tool-approval', tool: 'shell' })
    expect(JSON.stringify(row.waiting)).not.toContain('lệnh-riêng-tư')
    expect((await mine(c)).waiting).toBeNull()
    // Lượt của cha xong mà con vẫn chờ duyệt: bot vẫn đang chờ người.
    await sys.update(schema.run).set({ status: 'completed' }).where(eq(schema.run.id, 'r-cho'))
    expect((await mine(a)).waiting).toMatchObject({ runId: 'r-cho', kind: 'tool-approval' })
  })
})
