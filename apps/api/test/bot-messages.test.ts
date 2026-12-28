import { afterAll, beforeAll, expect, test } from 'vitest'
import { eq } from 'drizzle-orm'
import { addBotMessage, appendMessage, recordResult, schema } from '@aris/db'
import { rpcClient, seedCredential, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi, a: ReturnType<typeof rpcClient>, outsider: ReturnType<typeof rpcClient>
let spaceId: string, orgId: string, aris: string, bin: string

beforeAll(async () => {
  api = await startTestApi()
  a = rpcClient(api, await api.signUp('a@anphat.vn', 'Minh Anh'))
  outsider = rpcClient(api, await api.signUp('x@khac.vn', 'Khác'))
  const first = (await a.bots.list({}))[0]!
  spaceId = first.spaceId; aris = first.id; orgId = (await a.me.get()).org.id
  bin = (await a.bots.create({ spaceId, name: 'Bin', mascot: 'lam' })).id
})
afterAll(async () => { await api?.close() })

async function seedChain() {
  const base = { orgId, spaceId }
  const ask = await api.deps.systemDb.transaction((tx) => addBotMessage(tx, api.deps.env.masterKey, { ...base, hop: 1, kind: 'ask', fromBotId: aris, toBotId: bin, fromRunId: null, toRunId: null, text: 'Tóm tắt giúp', at: new Date('2026-11-03T10:00:00Z') }))
  await api.deps.systemDb.transaction((tx) => addBotMessage(tx, api.deps.env.masterKey, { ...base, chainId: ask.chainId, hop: 2, kind: 'reply', fromBotId: bin, toBotId: aris, fromRunId: null, toRunId: null, text: 'Xong rồi', at: new Date('2026-11-03T10:01:00Z') }))
  return ask.chainId
}

test('chain: thành viên space đọc được cả chuỗi theo thứ tự; người ngoài space nhận danh sách rỗng', async () => {
  const chainId = await seedChain()
  const r = await a.botMessages.chain({ chainId })
  expect(r.items.map((x) => [x.hop, x.kind, x.from.name])).toEqual([[1, 'ask', 'Aris'], [2, 'reply', 'Bin']])
  expect(r.items.every((x) => 'finishedAt' in x)).toBe(true)
  expect((await outsider.botMessages.chain({ chainId })).items).toEqual([])
})

/** Aris giao ba việc: Bin xong, Mai đang chạy, Tín có thẻ duyệt đang chờ. */
async function seedTeam() {
  const sys = api.deps.systemDb, master = api.deps.env.masterKey
  // Tên bot không được trùng trong space: gọi lại thì dùng lại đúng bot đó.
  const named = async (name: string, mascot: 'mai' | 'tin') => (await a.bots.list({ spaceId })).find((b) => b.name === name)?.id ?? (await a.bots.create({ spaceId, name, mascot })).id
  const mai = await named('Mai', 'mai')
  const tin = await named('Tín', 'tin')
  const th = async (botId: string) => (await sys.select().from(schema.thread).where(eq(schema.thread.botId, botId)))[0]!.id
  const mk = async (id: string, botId: string, status: string, trigger = 'bot_message') =>
    sys.insert(schema.run).values({ id, orgId, spaceId, threadId: await th(botId), botId, status, trigger })
  const tag = crypto.randomUUID().slice(0, 6)
  await mk(`from-${tag}`, aris, 'running', 'user')
  await mk(`bin-${tag}`, bin, 'completed'); await mk(`mai-${tag}`, mai, 'running'); await mk(`tin-${tag}`, tin, 'running')
  const ask = (toBotId: string, toRunId: string, text: string, at: string) => sys.transaction((t) => addBotMessage(t, master, { orgId, spaceId, hop: 1, kind: 'ask', fromBotId: aris, toBotId, fromRunId: `from-${tag}`, toRunId, text, at: new Date(at) }))
  const m1 = await ask(bin, `bin-${tag}`, 'Đọc sổ công nợ', '2026-11-03T10:00:00Z')
  await ask(mai, `mai-${tag}`, 'Đối soát hoá đơn tháng 10', '2026-11-03T10:00:01Z')
  await ask(tin, `tin-${tag}`, 'Lập bảng ra tệp', '2026-11-03T10:00:02Z')
  await sys.update(schema.botMessage).set({ resultStatus: 'completed', finishedAt: new Date('2026-11-03T10:02:00Z') }).where(eq(schema.botMessage.id, m1.id))
  await sys.transaction(async (t) => appendMessage(t, master, { threadId: await th(tin), role: 'bot', runId: `tin-${tag}`, blocks: [{ type: 'card', card: { kind: 'tool-approval', state: 'waiting', tool: 'write_file', summary: 'x' } }] }))
  return { fromRunId: `from-${tag}`, mai, tin }
}

test('team: đúng trạng thái từng bot; người ngoài space nhận danh sách rỗng', async () => {
  const { fromRunId } = await seedTeam()
  const r = await a.botMessages.team({ fromRunId })
  expect(r.items.map((x) => [x.name, x.state])).toEqual([['Bin', 'done'], ['Mai', 'working'], ['Tín', 'needs_you']])
  expect(r.items[2]).toMatchObject({ waitingKind: 'tool-approval', summary: 'Lập bảng ra tệp' })
  expect(r.items[0]!.finishedAt).toBeTruthy()
  expect(r.chainId).toBeTruthy()
  expect((await outsider.botMessages.team({ fromRunId })).items).toEqual([])
})

test('bots.list: assignedBy là tên bot đã giao lượt đang chạy; reply thì để trống', async () => {
  const { mai } = await seedTeam()
  const row = (await a.bots.list({})).find((b) => b.id === mai)!
  expect(row.assignedBy).toBe('Aris')
  expect((await a.bots.list({})).find((b) => b.id === aris)!.assignedBy).toBeNull()
})

test('tin người dùng vào lượt quiet: lượt thôi quiet để họ được báo khi xong', async () => {
  const sys = api.deps.systemDb
  const [th] = await sys.select().from(schema.thread).where(eq(schema.thread.botId, bin))
  const id = `quiet-${crypto.randomUUID().slice(0, 6)}`
  await seedCredential(api, { id: 'c', orgId, ownerId: (await a.me.get()).user.id, models: ['m'] })
  await sys.update(schema.bot).set({ modelProvider: 'c', modelId: 'm' }).where(eq(schema.bot.id, bin))
  await sys.insert(schema.run).values({ id, orgId, spaceId, threadId: th!.id, botId: bin, status: 'running', trigger: 'bot_message', quiet: true })
  try {
    const r = await a.threads.send({ botId: bin, text: 'chen vào', clientNonce: crypto.randomUUID() })
    expect(r.runId).toBe(id)
    expect((await sys.select().from(schema.run).where(eq(schema.run.id, id)))[0]!.quiet).toBe(false)
  } finally {
    await sys.update(schema.run).set({ status: 'completed' }).where(eq(schema.run.id, id))
  }
})

test('thành viên cùng tổ chức nhưng khác space: chain và team đều rỗng', async () => {
  await a.members.invite({ email: 'khac-space@anphat.vn', role: 'member' })
  const other = rpcClient(api, await api.signUp('khac-space@anphat.vn', 'Khác Space'))
  expect((await other.me.get()).org.id).toBe(orgId)
  const chainId = await seedChain()
  const { fromRunId } = await seedTeam()
  expect((await a.botMessages.chain({ chainId })).items.length).toBeGreaterThan(0)
  expect((await other.botMessages.chain({ chainId })).items).toEqual([])
  expect((await other.botMessages.team({ fromRunId })).items).toEqual([])
})

async function lastOf(blocks: Array<Record<string, unknown>>) {
  const sys = api.deps.systemDb
  const [th] = await sys.select().from(schema.thread).where(eq(schema.thread.botId, bin))
  await sys.transaction((t) => appendMessage(t, api.deps.env.masterKey, { threadId: th!.id, role: 'system', blocks: blocks as never }))
  return (await a.bots.list({})).find((b) => b.id === bin)!.last!.text
}

test('xem trước ở sidebar cho bot-message, bot-team, subagent, chuyển model, biểu đồ, tìm kiếm', async () => {
  const peers = [{ botId: 'x', name: 'Bin', mascot: 'lam' }, { botId: 'y', name: 'Mai', mascot: 'mai' }]
  const msg = (o: object) => [{ type: 'card', card: { kind: 'bot-message', chainId: 'c', peers: peers.slice(0, 1), summary: 's', ...o } }]
  expect(await lastOf(msg({ direction: 'reply' }))).toBe('Bin đã trả lời')
  expect(await lastOf(msg({ direction: 'reply', peers }))).toBe('Bin và Mai đã trả lời')
  expect(await lastOf(msg({ direction: 'in' }))).toBe('Bin giao việc')
  expect(await lastOf(msg({ direction: 'stopped', reason: 'hop' }))).toBe('Đã dừng giao việc')
  expect(await lastOf(msg({ direction: 'stopped', reason: 'wakes' }))).toBe('Đã tạm dừng các lượt tự chạy')
  expect(await lastOf(msg({ direction: 'stopped', reason: 'wakes_other' }))).toBe('Đang tạm dừng nhận việc')
  expect(await lastOf([{ type: 'card', card: { kind: 'bot-team', fromRunId: 'r', chainId: 'c' } }])).toBe('Đã giao việc')
  expect(await lastOf([{ type: 'card', card: { kind: 'subagent', childId: 'c', task: 'Tra cứu', state: 'running' } }])).toBe('Subagent: Tra cứu')
  expect(await lastOf([{ type: 'card', card: { kind: 'model_switch', to: 'ca/chat-b', causes: [], noImage: false } }])).toBe('Đã chuyển model')
  expect(await lastOf([{ type: 'card', card: { kind: 'plot', id: 'p', title: 'Doanh thu quý 3', plotKind: 'bar', x: 'a', y: ['b'], rows: [], rowCount: 0 } }])).toBe('Biểu đồ: Doanh thu quý 3')
  expect(await lastOf([{ type: 'card', card: { kind: 'search', id: 's', queries: ['a', 'b'], source: 'Brave', resultCount: 3, results: [] } }])).toBe('Đã tìm 2 câu')
  expect(await lastOf([{ type: 'card', card: { kind: 'model_failed', failures: [] } }])).toBe('Chưa trả lời được')
  expect(await lastOf([{ type: 'card', card: { kind: 'unverified', text: 'x', runId: 'r' } }])).toBe('Bot báo xong nhưng chưa có kết quả')
  expect(await lastOf([{ type: 'card', card: { kind: 'unverified-note', state: 'open', text: 'x', runId: 'r' } }])).toBe('Chưa có kết quả')
})

test('bots.list: thẻ chuyển model không tăng số chưa đọc, thẻ hết chuỗi vẫn tăng', async () => {
  const sys = api.deps.systemDb, master = api.deps.env.masterKey
  const nam = (await a.bots.create({ spaceId, name: 'Nam', mascot: 'tin' })).id
  const [th] = await sys.select().from(schema.thread).where(eq(schema.thread.botId, nam))
  const post = (role: 'bot' | 'system', blocks: Array<Record<string, unknown>>) => sys.transaction((t) => appendMessage(t, master, { threadId: th!.id, role, blocks: blocks as never }))
  const unread = async () => (await a.bots.list({})).find((b) => b.id === nam)!.unread
  await post('system', [{ type: 'card', card: { kind: 'model_switch', to: 'ca/chat-b', causes: [{ kind: 'limit', name: 'chat-a' }], noImage: false } }])
  expect(await unread()).toBe(0)
  await post('bot', [{ type: 'text', text: 'Dạ, em xong rồi ạ.' }])
  expect(await unread()).toBe(1)
  await post('system', [{ type: 'card', card: { kind: 'model_failed', failures: [{ model: 'ca/chat-a', kind: 'auth' }] } }])
  expect(await unread()).toBe(2)
})

test('bots.list: lastRun bỏ qua lượt đang chờ trong hàng', async () => {
  const sys = api.deps.systemDb
  const lan = (await a.bots.create({ spaceId, name: 'Lan', mascot: 'lam' })).id
  const [th] = await sys.select().from(schema.thread).where(eq(schema.thread.botId, lan))
  const base = { orgId, spaceId, threadId: th!.id, botId: lan }
  await sys.insert(schema.run).values({ ...base, id: 'lan-xong', status: 'completed', createdAt: new Date('2026-11-03T10:00:00Z') })
  await sys.insert(schema.run).values({ ...base, id: 'lan-cho', status: 'waiting', trigger: 'bot_message', createdAt: new Date('2026-11-03T11:00:00Z') })
  expect((await a.bots.list({})).find((b) => b.id === lan)!.lastRun).toMatchObject({ id: 'lan-xong', status: 'completed' })
})

test('lỗi 6: bot nhận việc chờ duyệt ở lượt kết quả: khối phối hợp của bot giao ghi cần duyệt, không ghi đang làm', async () => {
  const sys = api.deps.systemDb, master = api.deps.env.masterKey
  const tag = crypto.randomUUID().slice(0, 6)
  const mai = (await a.bots.create({ spaceId, name: `Mai ${tag}`, mascot: 'mai' })).id
  const th = async (botId: string) => (await sys.select().from(schema.thread).where(eq(schema.thread.botId, botId)))[0]!.id
  const mk = async (id: string, botId: string, status: string) => sys.insert(schema.run).values({ id, orgId, spaceId, threadId: await th(botId), botId, status, trigger: 'bot_message' })
  // Aris giao Bin, Bin giao Mai. Mai xong, kết quả mở lượt kết quả của Bin; lượt đó có thẻ chờ duyệt.
  await mk(`a-${tag}`, aris, 'completed'); await mk(`b-${tag}`, bin, 'completed'); await mk(`m-${tag}`, mai, 'completed'); await mk(`p-${tag}`, bin, 'running')
  const ask = (fromBotId: string, toBotId: string, fromRunId: string, toRunId: string) => sys.transaction((t) => addBotMessage(t, master, { orgId, spaceId, hop: 1, kind: 'ask', fromBotId, toBotId, fromRunId, toRunId, text: 'việc', at: new Date() }))
  await ask(aris, bin, `a-${tag}`, `b-${tag}`)
  const inner = await ask(bin, mai, `b-${tag}`, `m-${tag}`)
  await sys.update(schema.botMessage).set({ resultStatus: 'completed', finishedAt: new Date(), deliveredRunId: `p-${tag}` }).where(eq(schema.botMessage.id, inner.id))
  await sys.transaction(async (t) => appendMessage(t, master, { threadId: await th(bin), role: 'bot', runId: `p-${tag}`, blocks: [{ type: 'card', card: { kind: 'tool-approval', state: 'waiting', tool: 'write_file', summary: 'x' } }] }))
  const r = await a.botMessages.team({ fromRunId: `a-${tag}` })
  expect(r.items).toMatchObject([{ botId: bin, state: 'needs_you', waitingKind: 'tool-approval' }])
})

test('chain: lời giao và kết quả dài được rút gọn, kèm độ dài thật', async () => {
  const base = { orgId, spaceId }, master = api.deps.env.masterKey
  const long = 'x'.repeat(60_000)
  const ask = await api.deps.systemDb.transaction((tx) => addBotMessage(tx, master, { ...base, hop: 1, kind: 'ask', fromBotId: aris, toBotId: bin, fromRunId: null, toRunId: null, text: long }))
  await api.deps.systemDb.transaction((tx) => recordResult(tx, master, { id: ask.id, spaceId, status: 'completed', result: 'y'.repeat(70_000), at: new Date() }))
  const [row] = (await a.botMessages.chain({ chainId: ask.chainId })).items
  expect(row!.text.length).toBeLessThan(3000)
  expect(row!.result!.length).toBeLessThan(3000)
  expect(row).toMatchObject({ textLength: 60_000, resultLength: 70_000 })
  const short = await a.botMessages.chain({ chainId: (await seedChain()) })
  expect(short.items[0]).toMatchObject({ text: 'Tóm tắt giúp', textLength: 12 })
})
