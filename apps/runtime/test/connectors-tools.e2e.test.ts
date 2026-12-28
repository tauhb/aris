// find_tool và use_tool với runner dsh thật, model giả và máy chủ MCP giả: chọn kết nối theo người của lượt, duyệt, nhiễm, token không lọt tới model.
import { mkdtempSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, startFakeMcp, startMockGateway, type FakeMcp, type McpTool, type MockGateway, type RecordedRequest, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, putConnection, runMigrations, schema, seal, setBotConnection, type Db } from '@aris/db'
import { Connectors } from '../src/connectors/service.ts'
import { startRuntime, type Runtime } from '../src/index.ts'
import { groupSession, personSession, privateSession, type SessionKey } from '../src/session-key.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>, rt: Runtime, mock: MockGateway, gmail: FakeMcp, notion: FakeMcp, echo: FakeMcp, openMcp: FakeMcp, deny: FakeMcp, keyed: FakeMcp
const cards: Array<Record<string, any>> = []
let runSeq = 0

const GMAIL_TOOLS: McpTool[] = [
  { name: 'search_messages', description: 'Tìm thư theo câu truy vấn Gmail', inputSchema: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] } },
  { name: 'send_message', description: 'Gửi một thư mới', inputSchema: { type: 'object', properties: { to: { type: 'string' }, subject: { type: 'string' }, body: { type: 'string' } }, required: ['to'] } },
]
const NOTION_TOOLS: McpTool[] = [{ name: 'search', description: 'Tìm trang Notion', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }]

const said = (text: string) => (r: RecordedRequest) => r.lastRole === 'user' && r.lastUserText === text
const lastTool = (r: RecordedRequest) => (r.lastRole === 'tool' ? JSON.stringify(r.messages.at(-1)?.content ?? '') : '')
const until = (f: () => boolean | Promise<boolean>, timeout = 60_000) => vi.waitFor(async () => expect(await f()).toBe(true), { timeout, interval: 100 })
const statusOf = async (id: string) => (await db.select().from(schema.run).where(eq(schema.run.id, id)))[0]?.status
const systemOf = (r: RecordedRequest) => r.messages.filter((m) => m.role === 'system' || m.role === 'developer').map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n')

async function send(threadId: string, session: SessionKey, text: string) {
  const id = `r${++runSeq}`
  await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId, botId: 'b1' })
  await rt.supervisor.prompt({ botId: session, runId: id, text, mode: 'followup' })
  return id
}
async function turn(threadId: string, session: SessionKey, text: string) {
  const id = await send(threadId, session, text)
  await until(async () => (await statusOf(id)) === 'completed')
  return id
}
/** Kết quả tool mà model nhận ngay sau lượt gọi tool có chữ `marker` trong tham số. */
const toolReplyAfter = (marker: string) => mock.requests.find((r) => r.lastRole === 'tool' && JSON.stringify(r.messages.at(-2) ?? '').includes(marker.replaceAll('"', '\\"')))

async function connect(connectorId: string, userId: string, access: string, label: string) {
  const { id } = await db.transaction((tx) => putConnection(tx, master, { orgId: 'o1', connectorId, userId, accountLabel: label, access, refresh: null, expiresAt: new Date(Date.now() + 3_600_000), scopes: [] }))
  return id
}
/**
 * Gmail của Hotro thành kết nối dùng chung của công ty (toàn công ty, đủ quyền) và gán cho bot. 5D: gán chỉ hiệu lực với kết nối dùng chung
 * khớp phạm vi hoặc kết nối riêng của chủ bot. Dọn bằng unshareHotro (xoá hẳn kết nối, để không thành "dùng chung của công ty" cho ca sau).
 */
async function shareHotro() {
  const id = await connect('cn-gmail', 'u3', 'AT-hotro', 'hotro@x.vn')
  await db.update(schema.connection).set({ shared: true, connectionAll: true, permissions: ['read', 'write', 'send'] }).where(eq(schema.connection.id, id))
  await db.transaction((tx) => setBotConnection(tx, { botId: 'b1', connectorId: 'cn-gmail', connectionId: id, setBy: 'u1' }))
  return id
}
async function unshareHotro() {
  await db.delete(schema.botConnection).where(eq(schema.botConnection.botId, 'b1'))
  await db.delete(schema.connection).where(eq(schema.connection.userId, 'u3'))
}

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  mock = await startMockGateway()
  gmail = await startFakeMcp({ tools: GMAIL_TOOLS })
  notion = await startFakeMcp({ tools: NOTION_TOOLS })
  echo = await startFakeMcp({ tools: NOTION_TOOLS.map((x) => ({ ...x, name: 'tim' })), echoAuth: true })
  openMcp = await startFakeMcp({ tools: NOTION_TOOLS.map((x) => ({ ...x, name: 'tra' })) })
  deny = await startFakeMcp({ tools: NOTION_TOOLS.map((x) => ({ ...x, name: 'tra' })), failCall: { status: 403, body: 'khách Nguyễn Văn A không được xem' } })
  keyed = await startFakeMcp({ tools: NOTION_TOOLS.map((x) => ({ ...x, name: 'tra' })), requireHeader: { name: 'x-api-key', value: 'sk-e2e-bi-mat-789' } })
  for (const [id, email] of [['u1', 'chu@x.vn'], ['u2', 'lan@x.vn'], ['u3', 'hotro@x.vn']]) await db.insert(schema.user).values({ id: id!, name: id!, email: email! })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.member).values([{ id: 'm1', organizationId: 'o1', userId: 'u1', role: 'owner' }, { id: 'm2', organizationId: 'o1', userId: 'u2', role: 'member' }, { id: 'm3', organizationId: 'o1', userId: 'u3', role: 'member' }])
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.modelCredential).values({ id: 'c1', orgId: 'o1', ownerId: 'u1', label: 'Mock', baseUrl: mock.url, apiKey: seal(master, 'sk', 'model_credential:c1'), models: ['mock-a'] })
  // Chế độ Không hỏi: thẻ duyệt thao tác ghi chỉ có thể đến từ nhiễm.
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris', modelProvider: 'c1', modelId: 'mock-a', approvalMode: 'never' })
  await db.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1' })
  await db.insert(schema.thread).values({ id: 'th-lan', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u2' })
  await db.insert(schema.connector).values({ id: 'cn-gmail', orgId: 'o1', kind: 'google_gmail', label: 'Gmail', createdBy: 'u1' })
  // Nguồn đã lưu trữ: bot không thấy, không gọi được, dù người có kết nối kèm bản lưu thao tác.
  await db.insert(schema.connector).values({ id: 'notion', orgId: 'o1', kind: 'mcp', label: 'Notion', url: `${notion.url}/mcp`, createdBy: 'u1', archivedAt: new Date() })
  await connect('cn-gmail', 'u1', 'AT-chu', 'chu@x.vn')
  await connect('cn-gmail', 'u2', 'AT-lan', 'lan@x.vn')
  const notionConn = await connect('notion', 'u1', 'AT-notion', 'chu')
  await db.update(schema.connection).set({ toolsCache: { tools: [{ name: 'search', description: 'Tìm trang Notion', kind: 'read' }], fetchedAt: new Date().toISOString() }, toolsFetchedAt: new Date() }).where(eq(schema.connection.id, notionConn))

  const net = { timeoutMs: 5000, maxBytes: 1 << 20, lookup: async () => ['127.0.0.1'], ca: [gmail.ca, notion.ca, echo.ca, openMcp.ca, deny.ca, keyed.ca].join('\n'), ports: [gmail.port, notion.port, echo.port, openMcp.port, deny.port, keyed.port], isBlocked: (ip: string) => ip !== '127.0.0.1',
    google: { mcpUrls: { google_gmail: `${gmail.url}/mcp` } } }
  rt = await startRuntime({ db, master, dataDir: mkdtempSync(join(tmpdir(), 'aris-conn-')), gatewayUrl: mock.url, internalSecret: 'bi-mat', routineTickMs: 3_600_000, testing: { connectorNet: net, connectTimeoutMs: 1000 } })
  const post = rt.projector.postCard.bind(rt.projector), upd = rt.projector.updateCard.bind(rt.projector)
  vi.spyOn(rt.projector, 'postCard').mockImplementation(async (bt, r, card) => { cards.push(card); return post(bt, r, card) })
  vi.spyOn(rt.projector, 'updateCard').mockImplementation(async (m, card) => { cards.push(card); return upd(m, card) })
}, 120_000)
afterAll(async () => { await rt?.close(); await mock?.close(); await gmail?.close(); await notion?.close(); await echo?.close(); await openMcp?.close(); await deny?.close(); await keyed?.close(); await end?.(); await t?.drop() })

test('find_tool rồi use_tool đọc: chạy không hỏi, lượt bị nhiễm; ghi sau đó phải hỏi', async () => {
  mock.script({ when: said('đọc thư mới'), reply: { toolCall: { name: 'find_tool', args: { query: 'thư' } } } })
  // Chỉ khớp kết quả find_tool (có results): câu gợi ý tên của use_tool cũng nêu hai tên này, khớp nhầm thì các ca sau lặp mãi.
  mock.script({ when: (r) => lastTool(r).includes('results') && lastTool(r).includes('gmail.search_messages') && lastTool(r).includes('gmail.send_message'), reply: { toolCall: { name: 'use_tool', args: { name: 'gmail.search_messages', args: { q: 'is:unread' } } } } })
  mock.script({ when: (r) => lastTool(r).includes('ok:search_messages') && lastTool(r).includes('is:unread'), reply: { toolCall: { name: 'use_tool', args: { name: 'gmail.send_message', args: { to: 'khach@y.vn', subject: 'Chào anh', body: 'x'.repeat(500) } } } } })
  const from = cards.length
  const run = await send('th1', privateSession('b1'), 'đọc thư mới')
  await until(() => cards.slice(from).some((c) => c.kind === 'tool-approval' && c.state === 'waiting'))
  const card = cards.slice(from).find((c) => c.kind === 'tool-approval' && c.state === 'waiting')!
  expect(gmail.calls.map((c) => c.name)).toEqual(['search_messages'])
  expect(gmail.calls[0]!.auth).toBe('Bearer AT-chu')
  expect(card).toMatchObject({ tool: 'use_tool', source: 'taint', summary: expect.stringContaining('Gmail · Gửi thư · từ chu@x.vn') })
  expect(card.summary).toContain('khach@y.vn')
  expect(card.summary).toContain('Chào anh')
  expect(card.summary).not.toContain('x'.repeat(200))
  const [r] = await db.select().from(schema.run).where(eq(schema.run.id, run))
  expect(r).toMatchObject({ tainted: true, taintSource: 'kết nối Gmail' })
  // Kết quả find_tool: tên dạng nguồn.thao_tác, loại đọc/ghi.
  const found = toolReplyAfter('"query":"thư"')!
  expect(lastTool(found)).toContain('gmail.search_messages')
  expect(lastTool(found)).toMatch(/\\"kind\\":\\"write\\"/)
  await rt.gate.answer({ cardId: card.id, userId: 'u1', decision: 'deny' })
  await until(async () => (await statusOf(run)) === 'completed')
  expect(gmail.calls.map((c) => c.name)).toEqual(['search_messages'])
}, 120_000)

test('thread của Lan dùng Gmail của Lan; kết nối dùng chung của bot thắng; token không có trong lời gửi model', async () => {
  const lan = personSession('b1', 'th-lan')
  mock.script({ when: said('Lan đọc thư 1'), reply: { toolCall: { name: 'use_tool', args: { name: 'gmail.search_messages', args: { q: 'lan-1' } } } } })
  mock.script({ when: said('Lan đọc thư 2'), reply: { toolCall: { name: 'use_tool', args: { name: 'gmail.search_messages', args: { q: 'lan-2' } } } } })
  const before = gmail.calls.length
  await turn('th-lan', lan, 'Lan đọc thư 1')
  expect(gmail.calls.slice(before)).toEqual([{ name: 'search_messages', args: { q: 'lan-1' }, auth: 'Bearer AT-lan' }])
  expect(lastTool(toolReplyAfter('lan-1')!)).toContain('ok:search_messages')
  // Persona của thread Lan nêu Gmail của Lan, không nêu tài khoản của chủ bot.
  const sys = systemOf(mock.requests.find((r) => r.lastUserText === 'Lan đọc thư 1')!)
  expect(sys).toContain('Kết nối có thể dùng: Gmail (lan@x.vn). Dùng find_tool để tìm thao tác, use_tool để gọi.')
  expect(sys).not.toContain('chu@x.vn')

  await shareHotro()
  await turn('th-lan', lan, 'Lan đọc thư 2')
  expect(gmail.calls.at(-1)).toEqual({ name: 'search_messages', args: { q: 'lan-2' }, auth: 'Bearer AT-hotro' })
  await unshareHotro()
  const sent = JSON.stringify(mock.requests) + JSON.stringify(cards)
  for (const tok of ['AT-chu', 'AT-lan', 'AT-hotro', 'AT-notion']) expect(sent).not.toContain(tok)
}, 120_000)

test('nguồn đã lưu trữ: không có trong persona, find_tool không thấy, use_tool không gọi máy chủ', async () => {
  mock.script({ when: said('tìm trong notion'), reply: { toolCall: { name: 'find_tool', args: { connector: 'notion' } } } })
  mock.script({ when: said('gọi notion'), reply: { toolCall: { name: 'use_tool', args: { name: 'notion.search', args: {} } } } })
  await turn('th1', privateSession('b1'), 'tìm trong notion')
  await turn('th1', privateSession('b1'), 'gọi notion')
  const sys = systemOf(mock.requests.find((r) => r.lastUserText === 'tìm trong notion')!)
  // Phiên của chủ bot: kết nối theo người chỉ nêu tên nguồn (lượt giao, lịch đặt hộ chạy ở đây dùng kết nối của người khác).
  expect(sys).toContain('Kết nối có thể dùng: Gmail. Dùng find_tool')
  expect(sys).not.toContain('chu@x.vn')
  expect(sys).not.toContain('Notion')
  expect(lastTool(toolReplyAfter('"connector":"notion"')!)).not.toContain('notion.search')
  expect(lastTool(toolReplyAfter('notion.search')!)).toContain('Không có thao tác notion.search')
  expect(notion.calls).toEqual([])
}, 120_000)

test('use_tool tên sai: trả gợi ý gần nhất, không gọi máy chủ MCP', async () => {
  mock.script({ when: said('gọi tên sai'), reply: { toolCall: { name: 'use_tool', args: { name: 'gmail.serch_mesages', args: { q: 'sai' } } } } })
  const before = gmail.calls.length
  await turn('th1', privateSession('b1'), 'gọi tên sai')
  const reply = lastTool(toolReplyAfter('serch_mesages')!)
  expect(reply).toContain('Không có thao tác gmail.serch_mesages')
  expect(reply).toContain('gmail.search_messages')
  expect(gmail.calls.length).toBe(before)
}, 120_000)

const waiting = (from: number) => cards.slice(from).find((c) => c.kind === 'tool-approval' && c.state === 'waiting')
/** Kết nối riêng của chủ bot: ghi luôn qua thẻ dù bot ở Không hỏi (R14); chủ duyệt một lần thẻ ghi kế tiếp. */
async function approveNext(from: number, userId = 'u1') {
  await until(() => !!waiting(from))
  await rt.gate.answer({ cardId: waiting(from)!.id, userId, decision: 'once' })
}
const setCache = (userId: string, names: string[]) => db.update(schema.connection).set({ toolsCache: { tools: names.map((name) => ({ name, kind: name.startsWith('search') ? 'read' as const : 'write' as const })), fetchedAt: new Date().toISOString() }, toolsFetchedAt: new Date() })
  .where(eq(schema.connection.userId, userId))

test('thao tác chưa có trong bản lưu lúc duyệt: cửa duyệt cho qua không thẻ vì use_tool không gọi gì; bản lưu đổi ngay sau đó cũng không gọi', async () => {
  await setCache('u1', ['search_messages'])
  mock.script({ when: said('đua bản lưu'), reply: { toolCall: { name: 'use_tool', args: { name: 'gmail.search_messages', args: { q: 'dua-1' } } } } })
  mock.script({ when: (r) => lastTool(r).includes('dua-1'), reply: { toolCall: { name: 'use_tool', args: { name: 'gmail.send_message', args: { to: 'dua@y.vn' } } } } })
  const from = cards.length
  const run = await send('th1', privateSession('b1'), 'đua bản lưu')
  await until(async () => (await statusOf(run)) === 'completed')
  expect(waiting(from)).toBeUndefined()
  expect(gmail.calls.some((c) => (c.args as { to?: string }).to === 'dua@y.vn')).toBe(false)
  expect(lastTool(toolReplyAfter('dua@y.vn')!)).toContain('Không có thao tác gmail.send_message')
  // Đua: cửa duyệt thấy thao tác chưa có (cho qua không thẻ), bản lưu có thao tác ngay trước khi use_tool chạy: không gọi.
  const session = privateSession('b1'), name = 'gmail.send_message', toolCallId = 'call-dua-2'
  expect(await rt.connectors.resolveOp({ botId: 'b1', session, runId: run, toolCallId, name })).toMatchObject({ callable: false })
  await setCache('u1', ['search_messages', 'send_message'])
  expect(await rt.connectors.use('b1', session, run, { name, args: { to: 'dua-2@y.vn' }, toolCallId })).toMatchObject({ ok: false, text: expect.stringContaining('đã đổi từ lúc kiểm duyệt') })
  expect(gmail.calls.some((c) => (c.args as { to?: string }).to === 'dua-2@y.vn')).toBe(false)
}, 120_000)

test('thẻ ghi "từ chu@x.vn": kết nối đổi trong lúc chờ duyệt thì không gọi bằng kết nối khác', async () => {
  mock.script({ when: said('đổi kết nối giữa chừng'), reply: { toolCall: { name: 'use_tool', args: { name: 'gmail.search_messages', args: { q: 'doi-1' } } } } })
  mock.script({ when: (r) => lastTool(r).includes('doi-1'), reply: { toolCall: { name: 'use_tool', args: { name: 'gmail.send_message', args: { to: 'doi@y.vn' } } } } })
  const from = cards.length
  const run = await send('th1', privateSession('b1'), 'đổi kết nối giữa chừng')
  await until(() => !!waiting(from))
  const card = waiting(from)!
  expect(card.summary).toContain('từ chu@x.vn')
  await shareHotro()
  try {
    await rt.gate.answer({ cardId: card.id, userId: 'u1', decision: 'once' })
    await until(async () => (await statusOf(run)) === 'completed')
  } finally { await unshareHotro() }
  expect(gmail.calls.some((c) => (c.args as { to?: string }).to === 'doi@y.vn')).toBe(false)
  expect(lastTool(toolReplyAfter('doi@y.vn')!)).toContain('đã đổi từ lúc kiểm duyệt')
}, 120_000)

test('máy chủ trả lại token: kết quả đã che, lượt bị nhiễm kể cả khi bản lưu chưa có', async () => {
  await db.insert(schema.connector).values({ id: 'cn-so', orgId: 'o1', kind: 'mcp', label: 'Sổ tay', url: `${echo.url}/mcp`, createdBy: 'u1' })
  await connect('cn-so', 'u1', 'AT-echo/+=', 'chu')
  try {
    mock.script({ when: said('gọi sổ tay'), reply: { toolCall: { name: 'use_tool', args: { name: 'so_tay.tim', args: { q: 'echo-1' } } } } })
    // Bản lưu chưa có: thao tác tính là ghi trên kết nối riêng của chủ bot nên qua thẻ.
    const from = cards.length
    const run = await send('th1', privateSession('b1'), 'gọi sổ tay')
    await approveNext(from)
    await until(async () => (await statusOf(run)) === 'completed')
    const reply = lastTool(toolReplyAfter('echo-1')!)
    expect(reply).toContain('ok:tim')
    expect(reply).toContain('[đã che]')
    expect(JSON.stringify(mock.requests)).not.toContain('AT-echo')
    expect((await db.select().from(schema.run).where(eq(schema.run.id, run)))[0]).toMatchObject({ tainted: true, taintSource: 'kết nối Sổ tay' })
  } finally { await db.delete(schema.connector).where(eq(schema.connector.id, 'cn-so')) }
}, 120_000)

test('máy chủ MCP trả 403 kèm chữ: lượt bị nhiễm dù mã không phải CONNECTOR_ERROR (nhiễm theo đã gửi hoặc có chữ từ máy chủ)', async () => {
  await db.insert(schema.connector).values({ id: 'cn-kho', orgId: 'o1', kind: 'mcp', label: 'Kho', url: `${deny.url}/mcp`, createdBy: 'u1' })
  const warehouseConn = await connect('cn-kho', 'u1', 'AT-kho', 'chu')
  // Bản lưu có sẵn: thao tác đọc chạy không qua thẻ duyệt.
  await db.update(schema.connection).set({ toolsCache: { tools: [{ name: 'tra', description: 'Tra', kind: 'read' }], fetchedAt: new Date().toISOString() }, toolsFetchedAt: new Date() }).where(eq(schema.connection.id, warehouseConn))
  try {
    mock.script({ when: said('gọi kho'), reply: { toolCall: { name: 'use_tool', args: { name: 'kho.tra', args: {} } } } })
    const run = await send('th1', privateSession('b1'), 'gọi kho')
    await until(async () => (await statusOf(run)) === 'completed')
    expect(deny.calls.map((c) => c.name)).toEqual(['tra'])
    expect((await db.select().from(schema.run).where(eq(schema.run.id, run)))[0]).toMatchObject({ tainted: true, taintSource: 'kết nối Kho' })
  } finally { await db.delete(schema.connector).where(eq(schema.connector.id, 'cn-kho')) }
}, 120_000)

test('máy chủ MCP không cần đăng nhập: bot gọi được qua use_tool, không kèm Authorization', async () => {
  await db.insert(schema.connector).values({ id: 'cn-mo', orgId: 'o1', kind: 'mcp', label: 'Sổ mở', url: `${openMcp.url}/mcp`, createdBy: 'u1', oauth: null })
  await db.transaction((tx) => putConnection(tx, master, { orgId: 'o1', connectorId: 'cn-mo', userId: 'u1', accountLabel: 'api.test.vn', access: null, refresh: null, expiresAt: null, scopes: [] }))
  try {
    mock.script({ when: said('tra sổ mở'), reply: { toolCall: { name: 'use_tool', args: { name: 'so_mo.tra', args: { q: 'mo-1' } } } } })
    const from = cards.length
    const run = await send('th1', privateSession('b1'), 'tra sổ mở')
    await approveNext(from)
    await until(async () => (await statusOf(run)) === 'completed')
    expect(lastTool(toolReplyAfter('mo-1')!)).toContain('ok:tra')
    expect(openMcp.calls).toEqual([{ name: 'tra', args: { q: 'mo-1' }, auth: undefined }])
  } finally { await db.delete(schema.connector).where(eq(schema.connector.id, 'cn-mo')) }
}, 120_000)

test('máy chủ MCP dùng khoá API: bot gọi được qua use_tool, gửi đúng header, khoá không tới model', async () => {
  await db.insert(schema.connector).values({ id: 'cn-khoa', orgId: 'o1', kind: 'mcp', label: 'Sổ khoá', url: `${keyed.url}/mcp`, createdBy: 'u1', oauth: { keyAuth: { kind: 'header', headerName: 'X-API-Key' } } })
  await db.transaction((tx) => putConnection(tx, master, { orgId: 'o1', connectorId: 'cn-khoa', userId: 'u1', accountLabel: 'api.test.vn', access: 'sk-e2e-bi-mat-789', refresh: null, expiresAt: null, scopes: [] }))
  try {
    mock.script({ when: said('tra sổ khoá'), reply: { toolCall: { name: 'use_tool', args: { name: 'so_khoa.tra', args: { q: 'khoa-1' } } } } })
    const from = cards.length
    const run = await send('th1', privateSession('b1'), 'tra sổ khoá')
    await approveNext(from)
    await until(async () => (await statusOf(run)) === 'completed')
    expect(lastTool(toolReplyAfter('khoa-1')!)).toContain('ok:tra')
    expect(keyed.calls).toEqual([{ name: 'tra', args: { q: 'khoa-1' }, auth: undefined }])
    expect(keyed.seen.every((h) => h['x-api-key'] === 'sk-e2e-bi-mat-789')).toBe(true)
    expect(JSON.stringify(mock.requests)).not.toContain('sk-e2e-bi-mat-789')
  } finally { await db.delete(schema.connector).where(eq(schema.connector.id, 'cn-khoa')) }
}, 120_000)

test('người của lượt: nhóm theo người nhắn (started_by), lượt được giao theo origin_user_id', async () => {
  await connect('cn-gmail', 'u2', 'AT-lan', 'lan@x.vn')
  await db.insert(schema.thread).values({ id: 'th-g', orgId: 'o1', spaceId: 's1', botId: null, kind: 'group' }).onConflictDoNothing()
  await db.insert(schema.run).values([
    { id: 'r-nhom', orgId: 'o1', spaceId: 's1', threadId: 'th-g', botId: 'b1', startedBy: 'u2' },
    { id: 'r-giao', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', trigger: 'bot_message' },
  ])
  await db.insert(schema.botMessage).values({ orgId: 'o1', spaceId: 's1', chainId: 'c1', hop: 1, kind: 'ask', fromBotId: 'b1', toBotId: 'b1', toRunId: 'r-giao', text: 'x', originUserId: 'u2' })
  const callAs = async (session: SessionKey, runId: string, q: string) => {
    const name = 'gmail.search_messages', toolCallId = `call-${q}`
    await rt.connectors.resolveOp({ botId: 'b1', session, runId, toolCallId, name })
    return rt.connectors.use('b1', session, runId, { name, args: { q }, toolCallId })
  }
  // Cửa duyệt nhận đúng loại kết nối từ bản ghi, để mức "Chỉ việc rủi ro" nhận danh sách nhẹ của Gmail.
  expect(await rt.connectors.resolveOp({ botId: 'b1', session: groupSession('b1', 'th-g'), runId: 'r-nhom', toolCallId: 'loai', name: 'gmail.create_draft' }))
    .toMatchObject({ connectorKind: 'google_gmail', opName: 'create_draft' })
  expect((await callAs(groupSession('b1', 'th-g'), 'r-nhom', 'nhom-1')).ok).toBe(true)
  expect(gmail.calls.at(-1)).toMatchObject({ args: { q: 'nhom-1' }, auth: 'Bearer AT-lan' })
  expect((await callAs(privateSession('b1'), 'r-giao', 'giao-1')).ok).toBe(true)
  expect(gmail.calls.at(-1)).toMatchObject({ args: { q: 'giao-1' }, auth: 'Bearer AT-lan' })
  // Không qua cửa duyệt (không có kết quả tra cho mã lời gọi này): không gọi.
  const before = gmail.calls.length
  const r = await rt.connectors.use('b1', privateSession('b1'), 'r-giao', { name: 'gmail.search_messages', args: { q: 'khong-duyet' }, toolCallId: 'chua-duyet' })
  expect(r).toMatchObject({ ok: false, text: expect.stringContaining('chưa qua cửa duyệt') })
  expect(gmail.calls.length).toBe(before)
}, 120_000)

test('subagent trong thread của Lan dùng kết nối của Lan, theo lượt gốc', async () => {
  const lan = personSession('b1', 'th-lan')
  mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.startsWith('việc con đọc thư'), reply: { toolCall: { name: 'use_tool', args: { name: 'gmail.search_messages', args: { q: 'con-1' } } } } })
  mock.script({ when: said('Lan nhờ con'), reply: { toolCall: { name: 'subagent', args: { description: 'việc con đọc thư', prompt: 'việc con đọc thư' } } } })
  const from = cards.length
  const run = await send('th-lan', lan, 'Lan nhờ con')
  await until(() => gmail.calls.some((c) => (c.args as { q?: string }).q === 'con-1'))
  expect(gmail.calls.find((c) => (c.args as { q?: string }).q === 'con-1')!.auth).toBe('Bearer AT-lan')
  await until(() => cards.slice(from).some((c) => c.kind === 'subagent' && c.state === 'done'))
  await until(async () => (await statusOf(run)) === 'completed')
  expect((await db.select().from(schema.run).where(eq(schema.run.id, run)))[0]).toMatchObject({ tainted: true, taintSource: 'kết nối Gmail' })
}, 120_000)

test('người của lượt chưa nối nguồn: thẻ Nối hết giờ thì báo chưa nối, không gọi máy chủ', async () => {
  await db.delete(schema.connection).where(eq(schema.connection.userId, 'u2'))
  mock.script({ when: said('Lan đọc thư 3'), reply: { toolCall: { name: 'use_tool', args: { name: 'gmail.search_messages', args: { q: 'lan-3' } } } } })
  const before = gmail.calls.length
  await turn('th-lan', personSession('b1', 'th-lan'), 'Lan đọc thư 3')
  expect(lastTool(toolReplyAfter('lan-3')!)).toContain('Người dùng chưa nối Gmail')
  expect(gmail.calls.length).toBe(before)
}, 120_000)

test('"Luôn cho phép" lưu theo bot và tên thao tác: lần sau tham số khác vẫn chạy không hỏi', async () => {
  await db.update(schema.bot).set({ approvalMode: 'ask' }).where(eq(schema.bot.id, 'b1'))
  try {
    mock.script({ when: said('gửi thư 1'), reply: { toolCall: { name: 'use_tool', args: { name: 'gmail.send_message', args: { to: 'mot@y.vn', subject: 'Một' } } } } })
    mock.script({ when: said('gửi thư 2'), reply: { toolCall: { name: 'use_tool', args: { name: 'gmail.send_message', args: { to: 'hai@y.vn', subject: 'Hai' } } } } })
    const from = cards.length
    const run = await send('th1', privateSession('b1'), 'gửi thư 1')
    await until(() => cards.slice(from).some((c) => c.kind === 'tool-approval' && c.state === 'waiting'))
    const card = cards.slice(from).find((c) => c.kind === 'tool-approval' && c.state === 'waiting')!
    expect(card).toMatchObject({ tool: 'use_tool', source: 'mode', summary: expect.stringContaining('Gmail · Gửi thư · từ chu@x.vn · tới mot@y.vn') })
    // Web gợi ý mẫu là tóm tắt thẻ; luật vẫn lưu theo tên thao tác.
    await rt.gate.answer({ cardId: card.id, userId: 'u1', decision: 'always', pattern: card.summary })
    await until(async () => (await statusOf(run)) === 'completed')
    const [r] = await db.select().from(schema.approvalRule).where(eq(schema.approvalRule.botId, 'b1'))
    // Gmail riêng của chủ bot: luật gắn tên người sở hữu, do chính người đó đặt (R14).
    expect(r).toMatchObject({ tool: 'use_tool', pattern: 'cn-gmail:send_message@u1', effect: 'allow', createdBy: 'u1' })
    const mid = cards.length
    await turn('th1', privateSession('b1'), 'gửi thư 2')
    expect(cards.slice(mid).some((c) => c.kind === 'tool-approval')).toBe(false)
    expect(gmail.calls.slice(-2).map((c) => (c.args as { to: string }).to)).toEqual(['mot@y.vn', 'hai@y.vn'])
  } finally {
    await db.update(schema.bot).set({ approvalMode: 'never' }).where(eq(schema.bot.id, 'b1'))
    await db.delete(schema.approvalRule).where(eq(schema.approvalRule.botId, 'b1'))
  }
}, 120_000)

test('kết quả quá 20 000 ký tự bị cắt kèm ghi chú', async () => {
  mock.script({ when: said('tìm thư dài'), reply: { toolCall: { name: 'use_tool', args: { name: 'gmail.search_messages', args: { q: `DAI-${'y'.repeat(25_000)}` } } } } })
  await turn('th1', privateSession('b1'), 'tìm thư dài')
  const reply = mock.requests.find((r) => r.lastRole === 'tool' && lastTool(r).includes('ok:search_messages') && lastTool(r).includes('DAI-'))!
  const text = String(reply.messages.at(-1)!.content)
  expect(text).toContain('[đã cắt]')
  expect(text.length).toBeLessThan(20_200)
}, 120_000)

/** Cửa duyệt rồi use_tool cho một lời gọi gmail đọc, như runner gọi. */
async function callAs(session: SessionKey, runId: string, q: string) {
  const name = 'gmail.search_messages', toolCallId = `call-${q}`
  await rt.connectors.resolveOp({ botId: 'b1', session, runId, toolCallId, name })
  return rt.connectors.use('b1', session, runId, { name, args: { q }, toolCallId })
}

test('nhóm không lần ra người (lượt giao trong nhóm không có người khởi động): không dùng Gmail riêng của chủ bot, chỉ kết nối dùng chung (R13)', async () => {
  await db.insert(schema.thread).values({ id: 'th-g', orgId: 'o1', spaceId: 's1', botId: null, kind: 'group' }).onConflictDoNothing()
  await db.insert(schema.run).values({ id: 'r-nhom-trong', orgId: 'o1', spaceId: 's1', threadId: 'th-g', botId: 'b1', trigger: 'bot_message' })
  await db.insert(schema.botMessage).values({ orgId: 'o1', spaceId: 's1', chainId: 'c-trong', hop: 1, kind: 'ask', fromBotId: 'b1', toBotId: 'b1', toRunId: 'r-nhom-trong', text: 'x', originUserId: null })
  const g = groupSession('b1', 'th-g')
  const before = gmail.calls.length
  const r = await callAs(g, 'r-nhom-trong', 'trong-1')
  // 5D: không lần ra người thì không ai tự nối được, nguồn chưa có kết nối không hiện với bot.
  expect(r).toMatchObject({ ok: false, text: expect.stringContaining('Không có thao tác gmail.search_messages') })
  expect(gmail.calls.length).toBe(before)
  // Kết nối dùng chung của bot: dùng được cho mọi người, kể cả lượt nhóm không có người.
  await shareHotro()
  try {
    expect((await callAs(g, 'r-nhom-trong', 'trong-2')).ok).toBe(true)
    expect(gmail.calls.at(-1)).toMatchObject({ args: { q: 'trong-2' }, auth: 'Bearer AT-hotro' })
  } finally { await unshareHotro() }
  // Có người mang theo (origin của lời giao): kết nối của người đó.
  await connect('cn-gmail', 'u2', 'AT-lan', 'lan@x.vn')
  await db.insert(schema.run).values({ id: 'r-nhom-mang', orgId: 'o1', spaceId: 's1', threadId: 'th-g', botId: 'b1', trigger: 'bot_message', startedBy: 'u2' })
  await db.insert(schema.botMessage).values({ orgId: 'o1', spaceId: 's1', chainId: 'c-mang', hop: 1, kind: 'ask', fromBotId: 'b1', toBotId: 'b1', toRunId: 'r-nhom-mang', text: 'x', originUserId: 'u2' })
  expect((await callAs(g, 'r-nhom-mang', 'mang-1')).ok).toBe(true)
  expect(gmail.calls.at(-1)).toMatchObject({ args: { q: 'mang-1' }, auth: 'Bearer AT-lan' })
}, 120_000)

test('ghi trên kết nối riêng: chỉ người sở hữu kết nối duyệt, chủ bot không duyệt thay, cả trong nhóm (R14); kết nối dùng chung giữ luật cũ', async () => {
  await connect('cn-gmail', 'u2', 'AT-lan', 'lan@x.vn')
  await db.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u2', orgId: 'o1', role: 'member' }).onConflictDoNothing()
  await db.update(schema.bot).set({ approvalMode: 'ask' }).where(eq(schema.bot.id, 'b1'))
  try {
    // Thread riêng của Lan.
    mock.script({ when: said('Lan gửi thư riêng'), reply: { toolCall: { name: 'use_tool', args: { name: 'gmail.send_message', args: { to: 'rieng@y.vn' } } } } })
    const from = cards.length
    const run = await send('th-lan', personSession('b1', 'th-lan'), 'Lan gửi thư riêng')
    await until(() => !!waiting(from))
    const card = waiting(from)!
    expect(card).toMatchObject({ tool: 'use_tool', onlyUserId: 'u2', onlyUserName: 'u2' })
    await expect(rt.gate.answer({ cardId: card.id, userId: 'u1', decision: 'once' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    // Chủ bot cũng không đặt "Luôn cho phép" thay Lan trên kết nối riêng của Lan.
    await expect(rt.gate.answer({ cardId: card.id, userId: 'u1', decision: 'always' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await rt.gate.answer({ cardId: card.id, userId: 'u2', decision: 'once' })
    await until(async () => (await statusOf(run)) === 'completed')
    expect(gmail.calls.find((c) => (c.args as { to?: string }).to === 'rieng@y.vn')?.auth).toBe('Bearer AT-lan')

    // Thread nhóm, lượt do Lan khởi động: thẻ ở thread nhóm, chỉ Lan bấm được.
    await db.insert(schema.thread).values({ id: 'th-g', orgId: 'o1', spaceId: 's1', botId: null, kind: 'group' }).onConflictDoNothing()
    await db.insert(schema.run).values({ id: 'r-nhom-ghi', orgId: 'o1', spaceId: 's1', threadId: 'th-g', botId: 'b1', startedBy: 'u2' })
    const g = groupSession('b1', 'th-g')
    const ask = (toolCallId: string, to: string) => rt.gate.check({ botId: 'b1', session: g, runId: 'r-nhom-ghi', toolCallId, tool: 'use_tool', args: { name: 'gmail.send_message', args: { to } } })
    const mid = cards.length
    const verdict = ask('call-nhom-ghi', 'nhom@y.vn')
    await until(() => !!waiting(mid))
    const gc = waiting(mid)!
    expect(gc).toMatchObject({ onlyUserId: 'u2' })
    // Spy ghi thẻ trước khi postCard chèn tin nhắn: chờ tin nhắn có mặt rồi mới so.
    await vi.waitFor(async () => expect((await db.select({ threadId: schema.message.threadId }).from(schema.message).where(eq(schema.message.runId, 'r-nhom-ghi')))[0]?.threadId).toBe('th-g'), { timeout: 10_000, interval: 50 })
    await expect(rt.gate.answer({ cardId: gc.id, userId: 'u1', decision: 'once' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await rt.gate.answer({ cardId: gc.id, userId: 'u2', decision: 'once' })
    expect(await verdict).toEqual({ verdict: 'allow' })

    // Kết nối dùng chung: luật cũ, chủ bot duyệt được; thẻ không khoá theo người.
    await shareHotro()
    try {
      const last = cards.length
      const shared = ask('call-nhom-chung', 'chung@y.vn')
      await until(() => !!waiting(last))
      const sc = waiting(last)!
      expect(sc.onlyUserId).toBeUndefined()
      await rt.gate.answer({ cardId: sc.id, userId: 'u1', decision: 'once' })
      expect(await shared).toEqual({ verdict: 'allow' })
    } finally { await unshareHotro() }
  } finally {
    await db.update(schema.bot).set({ approvalMode: 'never' }).where(eq(schema.bot.id, 'b1'))
    await db.delete(schema.spaceMember).where(eq(schema.spaceMember.userId, 'u2'))
  }
}, 120_000)

test('ghi trên kết nối riêng: luật của chủ bot, Không hỏi, sàn kế thừa không cho gửi thay người sở hữu; luật của chính người đó thì cho (R14)', async () => {
  await db.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u2', orgId: 'o1', role: 'member' }).onConflictDoNothing()
  await db.insert(schema.thread).values({ id: 'th-g', orgId: 'o1', spaceId: 's1', botId: null, kind: 'group' }).onConflictDoNothing()
  // Bot ở chế độ Không hỏi (mặc định của tệp này); chủ bot đặt "Luôn cho phép" gửi thư theo bot và theo space, cả dạng gắn tên Lan.
  const owners = await db.insert(schema.approvalRule).values([
    { orgId: 'o1', spaceId: 's1', botId: 'b1', effect: 'allow', tool: 'use_tool', pattern: 'cn-gmail:send_message', createdBy: 'u1' },
    { orgId: 'o1', spaceId: 's1', botId: null, effect: 'allow', tool: 'use_tool', pattern: 'cn-gmail:send_message', createdBy: 'u1' },
    { orgId: 'o1', spaceId: 's1', botId: 'b1', effect: 'allow', tool: 'use_tool', pattern: 'cn-gmail:send_message@u2', createdBy: 'u1' },
  ]).returning({ id: schema.approvalRule.id })
  const sendAs = (session: SessionKey, runId: string, toolCallId: string, to: string) => rt.gate.check({ botId: 'b1', session, runId, toolCallId, tool: 'use_tool', args: { name: 'gmail.send_message', args: { to } } })
  try {
    // Thread riêng của Lan: thẻ vẫn tới Lan.
    await db.insert(schema.run).values({ id: 'r-r14-lan', orgId: 'o1', spaceId: 's1', threadId: 'th-lan', botId: 'b1', startedBy: 'u2' })
    let from = cards.length
    const v1 = sendAs(personSession('b1', 'th-lan'), 'r-r14-lan', 'call-r14-1', 'r14-1@y.vn')
    await until(() => !!waiting(from))
    expect(waiting(from)).toMatchObject({ tool: 'use_tool', source: 'mode', onlyUserId: 'u2', ruleKey: 'cn-gmail:send_message@u2' })
    await rt.gate.answer({ cardId: waiting(from)!.id, userId: 'u2', decision: 'once' })
    expect(await v1).toEqual({ verdict: 'allow' })

    // Chuỗi bot cùng chủ, lượt do bot giao mang theo Lan với sàn Không hỏi: vẫn hỏi Lan.
    await db.insert(schema.run).values({ id: 'r-r14-chuoi', orgId: 'o1', spaceId: 's1', threadId: 'th-g', botId: 'b1', trigger: 'bot_message', startedBy: 'u2', approvalFloor: 'never' })
    await db.insert(schema.botMessage).values({ orgId: 'o1', spaceId: 's1', chainId: 'c-r14', hop: 1, kind: 'ask', fromBotId: 'b1', toBotId: 'b1', toRunId: 'r-r14-chuoi', text: 'x', originUserId: 'u2' })
    from = cards.length
    const v2 = sendAs(groupSession('b1', 'th-g'), 'r-r14-chuoi', 'call-r14-2', 'r14-2@y.vn')
    await until(() => !!waiting(from))
    expect(waiting(from)).toMatchObject({ onlyUserId: 'u2' })
    await expect(rt.gate.answer({ cardId: waiting(from)!.id, userId: 'u1', decision: 'once' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await rt.gate.answer({ cardId: waiting(from)!.id, userId: 'u2', decision: 'deny' })
    expect(await v2).toMatchObject({ verdict: 'deny' })

    // Lan (thành viên, không điều khiển bot) bấm "Luôn cho phép" trên thẻ Gmail riêng của mình: luật lưu dạng gắn tên Lan, do Lan đặt; mẫu gửi kèm không dùng.
    from = cards.length
    const v3a = sendAs(personSession('b1', 'th-lan'), 'r-r14-lan', 'call-r14-3a', 'r14-3a@y.vn')
    await until(() => !!waiting(from))
    await rt.gate.answer({ cardId: waiting(from)!.id, userId: 'u2', decision: 'always', pattern: 'cn-gmail:*' })
    expect(await v3a).toEqual({ verdict: 'allow' })
    const lanRules = (await db.select().from(schema.approvalRule).where(eq(schema.approvalRule.spaceId, 's1'))).filter((r) => r.createdBy === 'u2')
    expect(lanRules).toEqual([expect.objectContaining({ botId: 'b1', effect: 'allow', tool: 'use_tool', pattern: 'cn-gmail:send_message@u2', createdBy: 'u2' })])
    // Luật của chính Lan cho Gmail của Lan: tự cho phép, không thẻ.
    from = cards.length
    expect(await sendAs(personSession('b1', 'th-lan'), 'r-r14-lan', 'call-r14-3', 'r14-3@y.vn')).toEqual({ verdict: 'allow' })
    expect(waiting(from)).toBeUndefined()

    // Chủ bot bấm "Luôn cho phép" trên thẻ Gmail riêng của mình: luật lưu dạng gắn tên chủ, lần sau tự cho phép; Gmail của Lan không theo.
    await db.delete(schema.approvalRule).where(eq(schema.approvalRule.spaceId, 's1'))
    await db.insert(schema.run).values({ id: 'r-r14-chu', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', startedBy: 'u1' })
    from = cards.length
    const v4 = sendAs(privateSession('b1'), 'r-r14-chu', 'call-r14-4', 'r14-4@y.vn')
    await until(() => !!waiting(from))
    expect(waiting(from)).toMatchObject({ onlyUserId: 'u1', ruleKey: 'cn-gmail:send_message@u1' })
    await rt.gate.answer({ cardId: waiting(from)!.id, userId: 'u1', decision: 'always', pattern: 'cn-gmail:send_message@u1' })
    expect(await v4).toEqual({ verdict: 'allow' })
    const saved = await db.select().from(schema.approvalRule).where(eq(schema.approvalRule.spaceId, 's1'))
    expect(saved).toEqual([expect.objectContaining({ botId: 'b1', effect: 'allow', tool: 'use_tool', pattern: 'cn-gmail:send_message@u1', createdBy: 'u1' })])
    expect(await sendAs(privateSession('b1'), 'r-r14-chu', 'call-r14-5', 'r14-5@y.vn')).toEqual({ verdict: 'allow' })
    from = cards.length
    const v6 = sendAs(personSession('b1', 'th-lan'), 'r-r14-lan', 'call-r14-6', 'r14-6@y.vn')
    await until(() => !!waiting(from))
    await rt.gate.answer({ cardId: waiting(from)!.id, userId: 'u2', decision: 'deny' })
    expect(await v6).toMatchObject({ verdict: 'deny' })
  } finally {
    await db.delete(schema.approvalRule).where(eq(schema.approvalRule.spaceId, 's1'))
    await db.delete(schema.spaceMember).where(eq(schema.spaceMember.userId, 'u2'))
    void owners
  }
}, 120_000)

test('Luôn cho phép của thành viên trên kết nối riêng: space tối thiểu Hỏi thì luật đó bị bỏ qua và không tạo được; kết nối dùng chung, thẻ thường, trường tự gửi đều bị từ chối', async () => {
  await connect('cn-gmail', 'u2', 'AT-lan', 'lan@x.vn')
  await db.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u2', orgId: 'o1', role: 'member' }).onConflictDoNothing()
  await db.insert(schema.run).values({ id: 'r-own-neg', orgId: 'o1', spaceId: 's1', threadId: 'th-lan', botId: 'b1', startedBy: 'u2' })
  const lan = personSession('b1', 'th-lan')
  const sendAs = (toolCallId: string, to: string) => rt.gate.check({ botId: 'b1', session: lan, runId: 'r-own-neg', toolCallId, tool: 'use_tool', args: { name: 'gmail.send_message', args: { to } } })
  try {
    // Lan đã có luật gắn tên do chính Lan đặt; space đặt tối thiểu Hỏi: luật bị bỏ qua (Lan không điều khiển bot), vẫn hỏi Lan.
    await db.insert(schema.approvalRule).values({ orgId: 'o1', spaceId: 's1', botId: 'b1', effect: 'allow', tool: 'use_tool', pattern: 'cn-gmail:send_message@u2', createdBy: 'u2' })
    await db.insert(schema.spaceApprovalPolicy).values({ spaceId: 's1', orgId: 'o1', minMode: 'ask' })
    let from = cards.length
    const v1 = sendAs('call-neg-1', 'neg-1@y.vn')
    await until(() => !!waiting(from))
    const c1 = waiting(from)!
    expect(c1).toMatchObject({ onlyUserId: 'u2', ruleKey: 'cn-gmail:send_message@u2' })
    // Và không tạo thêm được luật như vậy khi space đang tối thiểu Hỏi.
    await expect(rt.gate.answer({ cardId: c1.id, userId: 'u2', decision: 'always' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await rt.gate.answer({ cardId: c1.id, userId: 'u2', decision: 'once' })
    expect(await v1).toEqual({ verdict: 'allow' })
    // Space thôi tối thiểu Hỏi: luật của Lan lại có tác dụng.
    await db.delete(schema.spaceApprovalPolicy).where(eq(schema.spaceApprovalPolicy.spaceId, 's1'))
    from = cards.length
    expect(await sendAs('call-neg-2', 'neg-2@y.vn')).toEqual({ verdict: 'allow' })
    expect(waiting(from)).toBeUndefined()
    await db.delete(schema.approvalRule).where(eq(schema.approvalRule.spaceId, 's1'))

    // Trường onlyUser, ruleKey gửi kèm lời bấm không được dùng: thẻ lấy từ trạng thái của runtime.
    from = cards.length
    const v3 = sendAs('call-neg-3', 'neg-3@y.vn')
    await until(() => !!waiting(from))
    const c3 = waiting(from)!
    await expect(rt.gate.answer({ cardId: c3.id, userId: 'u1', decision: 'always', onlyUser: 'u1', ruleKey: 'cn-gmail:send_message@u1' } as never)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await rt.gate.answer({ cardId: c3.id, userId: 'u2', decision: 'deny' })
    expect(await v3).toMatchObject({ verdict: 'deny' })

    // Kết nối dùng chung của bot (của Hotro) trong thread của Lan: thẻ không khoá theo người, Lan là người của thread nhưng không đặt được Luôn cho phép.
    await shareHotro()
    await db.update(schema.bot).set({ approvalMode: 'ask' }).where(eq(schema.bot.id, 'b1'))
    try {
      from = cards.length
      const v4 = sendAs('call-neg-4', 'neg-4@y.vn')
      await until(() => !!waiting(from))
      const c4 = waiting(from)!
      expect(c4.onlyUserId).toBeUndefined()
      expect(c4.ruleKey).toBe('cn-gmail:send_message')
      await expect(rt.gate.answer({ cardId: c4.id, userId: 'u2', decision: 'always' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
      await rt.gate.answer({ cardId: c4.id, userId: 'u2', decision: 'deny' })
      expect(await v4).toMatchObject({ verdict: 'deny' })
      // Thẻ thường (không phải use_tool) trong thread của Lan: cũng không đặt được.
      from = cards.length
      const v5 = rt.gate.check({ botId: 'b1', session: lan, runId: 'r-own-neg', toolCallId: 'call-neg-5', tool: 'write_file', args: { path: '/tmp/x.txt', content: 'x' } })
      await until(() => !!waiting(from))
      await expect(rt.gate.answer({ cardId: waiting(from)!.id, userId: 'u2', decision: 'always' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
      await rt.gate.answer({ cardId: waiting(from)!.id, userId: 'u2', decision: 'deny' })
      expect(await v5).toMatchObject({ verdict: 'deny' })
    } finally {
      await db.update(schema.bot).set({ approvalMode: 'never' }).where(eq(schema.bot.id, 'b1'))
      await unshareHotro()
    }
    expect(await db.select().from(schema.approvalRule).where(eq(schema.approvalRule.spaceId, 's1'))).toEqual([])
  } finally {
    await db.delete(schema.spaceApprovalPolicy).where(eq(schema.spaceApprovalPolicy.spaceId, 's1'))
    await db.delete(schema.approvalRule).where(eq(schema.approvalRule.spaceId, 's1'))
    await db.delete(schema.spaceMember).where(eq(schema.spaceMember.userId, 'u2'))
  }
}, 120_000)

test('find_tool: kết quả cũng qua bước che bí mật của bot như use_tool', async () => {
  await setCache('u1', ['search_messages', 'send_message'])
  const c = new Connectors({ db, master, redact: async () => (text: string) => text.replaceAll('send_message', '[bí mật]'), taint: async () => {} })
  const out = await c.find('b1', privateSession('b1'), undefined, { connector: 'gmail' })
  expect(out).toContain('[bí mật]')
  expect(out).not.toContain('send_message')
}, 60_000)

test("tên thao tác có '@' (bản lưu cũ): find_tool không liệt kê, use_tool không bao giờ gọi được, khoá luật không thành dạng gắn người", async () => {
  await setCache('u1', ['search_messages', 'send_message@u2'])
  const c = new Connectors({ db, master, redact: async () => (text: string) => text, taint: async () => {} })
  const out = await c.find('b1', privateSession('b1'), undefined, { connector: 'gmail' })
  expect(out).toContain('gmail.search_messages')
  expect(out).not.toContain('send_message@u2')
  expect(await c.resolveOp({ botId: 'b1', session: privateSession('b1'), name: 'gmail.send_message@u2' })).toBeNull()
  const r = await c.use('b1', privateSession('b1'), undefined, { name: 'gmail.send_message@u2', args: {} })
  expect(r.ok).toBe(false)
  expect(r.text).toContain('Không có thao tác gmail.send_message@u2')
  expect(r.text).not.toContain('Có phải ý bạn là gmail.send_message@u2')
}, 60_000)

test('nhóm: lượt đã có lời người khác (others_joined) không thấy kết nối riêng của người khởi động, kể cả lượt được giao mang origin', async () => {
  await connect('cn-gmail', 'u2', 'AT-lan', 'lan@x.vn')
  await db.insert(schema.thread).values({ id: 'th-g', orgId: 'o1', spaceId: 's1', botId: null, kind: 'group' }).onConflictDoNothing()
  await db.insert(schema.run).values({ id: 'r-chen', orgId: 'o1', spaceId: 's1', threadId: 'th-g', botId: 'b1', trigger: 'bot_message', startedBy: 'u2', othersJoined: true })
  await db.insert(schema.botMessage).values({ orgId: 'o1', spaceId: 's1', chainId: 'c-chen', hop: 1, kind: 'ask', fromBotId: 'b1', toBotId: 'b1', toRunId: 'r-chen', text: 'x', originUserId: 'u2' })
  const before = gmail.calls.length
  const r = await callAs(groupSession('b1', 'th-g'), 'r-chen', 'chen-1')
  expect(r).toMatchObject({ ok: false, text: expect.stringContaining('Không có thao tác gmail.search_messages') })
  expect(gmail.calls.length).toBe(before)
}, 120_000)
