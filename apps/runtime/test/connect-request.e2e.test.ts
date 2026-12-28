// Thẻ "Nối …": người của lượt chưa nối (hay cần nối lại) thì thẻ vào thread của người đó, lượt chờ; nối xong (route nội bộ) thì model được báo gọi lại,
// lời gọi lại đi qua cửa duyệt từ đầu. Không bao giờ chạy thao tác trong cùng lời gọi use_tool có chờ nối.
import { mkdtempSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, startFakeMcp, startMockGateway, type FakeMcp, type McpTool, type MockGateway, type RecordedRequest, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, putConnection, readMessage, runMigrations, schema, seal, setBotConnection, type Db } from '@aris/db'
import { startRuntime, type Runtime } from '../src/index.ts'
import { ConnectRequests } from '../src/connectors/connect-requests.ts'
import { groupSession, personSession, privateSession, type SessionKey } from '../src/session-key.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>, rt: Runtime, mock: MockGateway, gmail: FakeMcp, bad: FakeMcp, strict: FakeMcp
const cards: Array<Record<string, any>> = []
let runSeq = 0

const GMAIL_TOOLS: McpTool[] = [
  { name: 'search_messages', description: 'Tìm thư', inputSchema: { type: 'object', properties: { q: { type: 'string' } } } },
  { name: 'send_message', description: 'Gửi một thư mới', inputSchema: { type: 'object', properties: { to: { type: 'string' } }, required: ['to'] } },
]

const said = (text: string) => (r: RecordedRequest) => r.lastRole === 'user' && r.lastUserText === text
const lastTool = (r: RecordedRequest) => (r.lastRole === 'tool' ? JSON.stringify(r.messages.at(-1)?.content ?? '') : '')
const until = (f: () => boolean | Promise<boolean>, timeout = 60_000) => vi.waitFor(async () => expect(await f()).toBe(true), { timeout, interval: 100 })
const statusOf = async (id: string) => (await db.select().from(schema.run).where(eq(schema.run.id, id)))[0]?.status
const toolReplyAfter = (marker: string) => mock.requests.find((r) => r.lastRole === 'tool' && JSON.stringify(r.messages.at(-2) ?? '').includes(marker.replaceAll('"', '\\"')))
const internal = (path: string, body: unknown, secret = 'bi-mat') => fetch(`${rt.internalUrl}/internal/connectors${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-aris-internal': secret }, body: JSON.stringify(body) })

async function send(threadId: string, session: SessionKey, text: string) {
  const id = `r${++runSeq}`
  await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId, botId: 'b1' })
  await rt.supervisor.prompt({ botId: session, runId: id, text, mode: 'followup' })
  return id
}
async function connect(connectorId: string, userId: string, access: string, label: string, refresh: string | null = null) {
  const { id } = await db.transaction((tx) => putConnection(tx, master, { orgId: 'o1', connectorId, userId, accountLabel: label, access, refresh, expiresAt: new Date(Date.now() + 3_600_000), scopes: [] }))
  return id
}
/** Tin chứa thẻ: thread nào, lượt nào. */
async function messageOf(cardId: string) {
  const rows = await db.select().from(schema.message)
  for (const r of rows) {
    const m = await db.transaction((tx) => readMessage(tx, master, r.id))
    if (m?.blocks.some((b) => b.type === 'card' && b.card.id === cardId)) return { threadId: r.threadId, runId: r.runId, card: (m.blocks.find((b) => b.type === 'card') as { card: Record<string, unknown> }).card }
  }
  return null
}

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  mock = await startMockGateway()
  gmail = await startFakeMcp({ tools: GMAIL_TOOLS })
  bad = await startFakeMcp({ tools: [], failList: 'máy chủ hỏng, token RT-xau-123 và AT-xau' })
  strict = await startFakeMcp({ tools: GMAIL_TOOLS, requireBearer: 'AT-dung' })
  for (const [id, email] of [['u1', 'chu@x.vn'], ['u2', 'lan@x.vn'], ['u3', 'hotro@x.vn']]) await db.insert(schema.user).values({ id: id!, name: id!, email: email! })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.member).values([{ id: 'm1', organizationId: 'o1', userId: 'u1', role: 'owner' }, { id: 'm2', organizationId: 'o1', userId: 'u2', role: 'member' }, { id: 'm3', organizationId: 'o1', userId: 'u3', role: 'member' }])
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' })
  await db.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u2', orgId: 'o1', role: 'member' }).onConflictDoNothing()
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.modelCredential).values({ id: 'c1', orgId: 'o1', ownerId: 'u1', label: 'Mock', baseUrl: mock.url, apiKey: seal(master, 'sk', 'model_credential:c1'), models: ['mock-a'] })
  // Chế độ Hỏi: thao tác ghi luôn có thẻ duyệt, nên thấy được lời gọi lại có qua cửa duyệt hay không.
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris', modelProvider: 'c1', modelId: 'mock-a', approvalMode: 'ask' })
  await db.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1' })
  await db.insert(schema.thread).values({ id: 'th-lan', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u2' })
  await db.insert(schema.connector).values({ id: 'cn-gmail', orgId: 'o1', kind: 'google_gmail', label: 'Gmail', createdBy: 'u1' })
  await connect('cn-gmail', 'u1', 'AT-chu', 'chu@x.vn')

  const net = { timeoutMs: 5000, maxBytes: 1 << 20, lookup: async () => ['127.0.0.1'], ca: [gmail.ca, bad.ca, strict.ca].join('\n'), ports: [gmail.port, bad.port, strict.port], isBlocked: (ip: string) => ip !== '127.0.0.1',
    google: { mcpUrls: { google_gmail: `${gmail.url}/mcp` } } }
  rt = await startRuntime({ db, master, dataDir: mkdtempSync(join(tmpdir(), 'aris-noi-')), gatewayUrl: mock.url, internalSecret: 'bi-mat', routineTickMs: 3_600_000, testing: { connectorNet: net } })
  const post = rt.projector.postCard.bind(rt.projector), upd = rt.projector.updateCard.bind(rt.projector)
  vi.spyOn(rt.projector, 'postCard').mockImplementation(async (...a) => { const id = await post(...a); cards.push(a[2]); return id })
  vi.spyOn(rt.projector, 'updateCard').mockImplementation(async (m, card) => { cards.push(card); return upd(m, card) })
}, 120_000)
afterAll(async () => { await rt?.close(); await mock?.close(); await gmail?.close(); await bad?.close(); await strict?.close(); await end?.(); await t?.drop() })

test('Lan chưa nối: thẻ Nối Gmail vào thread của Lan, không thẻ duyệt; nối xong thì lượt chạy tiếp, lời gọi lại qua cửa duyệt từ đầu', async () => {
  const lan = personSession('b1', 'th-lan')
  mock.script({ when: said('Lan gửi thư'), reply: { toolCall: { name: 'use_tool', args: { name: 'gmail.send_message', args: { to: 'khach@y.vn' } } } } })
  mock.script({ when: (r) => lastTool(r).includes('đã nối Gmail'), reply: { toolCall: { name: 'use_tool', args: { name: 'gmail.send_message', args: { to: 'lan-goi-lai@y.vn' } } } } })
  const updated = vi.spyOn(rt.supervisor, 'botUpdated')
  const from = cards.length
  const run = await send('th-lan', lan, 'Lan gửi thư')
  await until(() => cards.slice(from).some((c) => c.kind === 'connect' && c.state === 'waiting'))
  const card = cards.slice(from).find((c) => c.kind === 'connect' && c.state === 'waiting')!
  // Thẻ mang loại nguồn để web chọn biểu tượng và câu mô tả, không đoán theo nhãn.
  expect(card).toMatchObject({ kind: 'connect', botId: 'b1', connectorId: 'cn-gmail', personId: 'u2', label: 'Gmail', connectorKind: 'google_gmail', state: 'waiting', since: expect.any(String) })
  // Cửa duyệt không đặt thẻ duyệt trước thẻ nối: thao tác chưa gọi được thì không có gì để duyệt.
  expect(cards.slice(from).some((c) => c.kind === 'tool-approval')).toBe(false)
  expect(await messageOf(card.id)).toMatchObject({ threadId: 'th-lan', runId: run })
  expect(gmail.calls).toEqual([])

  // Route nội bộ cần mã bí mật.
  expect((await internal('/connected', { connectionId: 'x' }, 'sai')).status).toBe(403)
  const conn = await connect('cn-gmail', 'u2', 'AT-lan', 'lan@x.vn')
  expect((await internal('/connected', { connectionId: conn })).status).toBe(200)
  const [row] = await db.select().from(schema.connection).where(eq(schema.connection.id, conn))
  expect(row!.toolsFetchedAt).not.toBeNull()
  expect(row!.toolsCache?.tools.map((x) => x.name)).toEqual(['search_messages', 'send_message'])
  expect(updated).toHaveBeenCalledWith('b1')
  await until(() => cards.slice(from).some((c) => c.kind === 'connect' && c.id === card.id && c.state === 'connected'))

  // Lời gọi đầu không chạy gì; model được báo đã nối và gọi lại. Lời gọi lại là ghi nên cửa duyệt hỏi, chưa có gì chạy.
  await until(() => !!toolReplyAfter('khach@y.vn'))
  expect(lastTool(toolReplyAfter('khach@y.vn')!)).toContain('đã nối Gmail')
  await until(() => cards.slice(from).some((c) => c.kind === 'tool-approval' && c.state === 'waiting'))
  const approval = cards.slice(from).find((c) => c.kind === 'tool-approval' && c.state === 'waiting')!
  expect(approval.summary).toContain('lan-goi-lai@y.vn')
  expect(approval.summary).toContain('từ lan@x.vn')
  // Thẻ mang khoá luật "Luôn cho phép" (nguồn:thao tác, kết nối riêng gắn tên người sở hữu — R14) và nhãn để web hiện đúng cái sẽ lưu.
  expect(approval).toMatchObject({ ruleKey: 'cn-gmail:send_message@u2', ruleLabel: 'Gmail · Gửi thư' })
  expect(gmail.calls).toEqual([])
  await rt.gate.answer({ cardId: approval.id, userId: 'u2', decision: 'once' })
  await until(async () => (await statusOf(run)) === 'completed')
  expect(gmail.calls).toEqual([{ name: 'send_message', args: { to: 'lan-goi-lai@y.vn' }, auth: 'Bearer AT-lan' }])
  expect(gmail.calls.some((c) => (c.args as { to?: string }).to === 'khach@y.vn')).toBe(false)
  updated.mockRestore()
}, 180_000)

test('cùng mã lời gọi được kiểm lại sau khi nối (runner khởi động lại): cửa duyệt hỏi từ đầu, use_tool không gọi khi chưa kiểm', async () => {
  await db.delete(schema.connection).where(eq(schema.connection.userId, 'u2'))
  const lan = personSession('b1', 'th-lan')
  await db.insert(schema.run).values({ id: 'r-lap', orgId: 'o1', spaceId: 's1', threadId: 'th-lan', botId: 'b1', status: 'running' })
  const call = { botId: 'b1', session: lan, runId: 'r-lap', toolCallId: 'call-lap', tool: 'use_tool', args: { name: 'gmail.send_message', args: { to: 'lap@y.vn' } } }
  const from = cards.length
  expect(await rt.gate.check(call)).toEqual({ verdict: 'allow' })
  const pending = rt.connectors.use('b1', lan, 'r-lap', { ...call.args, toolCallId: call.toolCallId })
  await until(() => cards.slice(from).some((c) => c.kind === 'connect' && c.state === 'waiting'))
  const conn = await connect('cn-gmail', 'u2', 'AT-lan', 'lan@x.vn')
  expect((await internal('/connected', { connectionId: conn })).status).toBe(200)
  expect(await pending).toMatchObject({ ok: false, text: expect.stringContaining('đã nối Gmail') })
  // Lời gọi lặp chưa qua cửa duyệt lần nữa: không gọi.
  expect(await rt.connectors.use('b1', lan, 'r-lap', { ...call.args, toolCallId: call.toolCallId })).toMatchObject({ ok: false, text: expect.stringContaining('chưa qua cửa duyệt') })
  // Kiểm lại cùng mã lời gọi: quyết định cho qua lúc chưa nối không được dùng lại, thao tác ghi phải hỏi.
  const verdict = rt.gate.check(call)
  await until(() => cards.slice(from).some((c) => c.kind === 'tool-approval' && c.state === 'waiting'))
  const approval = cards.slice(from).find((c) => c.kind === 'tool-approval' && c.state === 'waiting')!
  await rt.gate.answer({ cardId: approval.id, userId: 'u2', decision: 'deny' })
  expect((await verdict).verdict).toBe('deny')
  expect(gmail.calls.some((c) => (c.args as { to?: string }).to === 'lap@y.vn')).toBe(false)
}, 60_000)

test('lượt nhóm do Lan nhắn: thẻ vào thread riêng của Lan; Dừng phiên nhóm thì trả "Người dùng chưa nối"', async () => {
  await db.delete(schema.connection).where(eq(schema.connection.userId, 'u2'))
  await db.insert(schema.thread).values({ id: 'th-g', orgId: 'o1', spaceId: 's1', botId: null, kind: 'group' })
  await db.insert(schema.run).values({ id: 'r-nhom', orgId: 'o1', spaceId: 's1', threadId: 'th-g', botId: 'b1', startedBy: 'u2', status: 'running' })
  const session = groupSession('b1', 'th-g'), name = 'gmail.search_messages', toolCallId = 'call-nhom'
  await rt.connectors.resolveOp({ botId: 'b1', session, runId: 'r-nhom', toolCallId, name })
  const from = cards.length
  const pending = rt.connectors.use('b1', session, 'r-nhom', { name, args: { q: 'nhom' }, toolCallId })
  await until(() => cards.slice(from).some((c) => c.kind === 'connect' && c.state === 'waiting'))
  const card = cards.slice(from).find((c) => c.kind === 'connect')!
  expect(card.personId).toBe('u2')
  expect(await messageOf(card.id)).toMatchObject({ threadId: 'th-lan', runId: 'r-nhom' })
  // Dừng ở phiên riêng của Lan không đụng lượt nhóm; Dừng phiên nhóm thì bỏ thẻ.
  rt.connectRequests.cancelBot(personSession('b1', 'th-lan'))
  rt.connectRequests.cancelBot(session)
  const r = await pending
  expect(r).toMatchObject({ ok: false, text: expect.stringContaining('Người dùng chưa nối Gmail') })
  await until(() => cards.slice(from).some((c) => c.id === card.id && c.state === 'cancelled'))
  expect(gmail.calls.some((c) => (c.args as { q?: string }).q === 'nhom')).toBe(false)
}, 60_000)

test('quá giờ, runner mất, thẻ mồ côi sau khởi động lại', async () => {
  const posted: Array<Record<string, unknown>> = [], updates: Array<Record<string, unknown>> = [], firstArgs: string[] = []
  const projector = { postCard: async (s: string, _r: string | undefined, card: Record<string, unknown>) => { firstArgs.push(s); posted.push(card); return `m${posted.length}` }, updateCard: async (_m: string, card: Record<string, unknown>) => { updates.push(card) } }
  const reqs = new ConnectRequests({ db, master, projector, timeoutMs: 50 })
  expect(await reqs.request('b1', undefined, privateSession('b1'), { connectorId: 'cn-gmail', personId: 'u2' })).toBe('timeout')
  // Thẻ đăng vào thread riêng của người; tham số đầu của postCard là bot của thẻ, không phải khoá phiên.
  expect(firstArgs).toEqual(['b1'])
  expect(updates.at(-1)).toMatchObject({ kind: 'connect', state: 'timeout', doneAt: expect.any(String) })
  expect(reqs.hasWaitingOf('b1')).toBe(false)

  const long = new ConnectRequests({ db, master, projector })
  const p = long.request('b1', undefined, privateSession('b1'), { connectorId: 'cn-gmail', personId: 'u2' })
  await until(() => long.hasWaitingOf('b1'))
  long.runnerLost('s-khac')
  expect(long.hasWaitingOf('b1')).toBe(true)
  long.runnerLost('s1')
  expect(await p).toBe('cancelled')
  expect(updates.at(-1)).toMatchObject({ kind: 'connect', state: 'stale' })

  // Thẻ còn chờ của lượt đã kết thúc (runtime chết giữa chừng): đóng lúc khởi động.
  await db.insert(schema.run).values({ id: 'r-mo-coi', orgId: 'o1', spaceId: 's1', threadId: 'th-lan', botId: 'b1', status: 'failed' })
  const id = crypto.randomUUID()
  await rt.projector.postCard(personSession('b1', 'th-lan'), 'r-mo-coi', { kind: 'connect', id, botId: 'b1', connectorId: 'cn-gmail', personId: 'u2', label: 'Gmail', state: 'waiting', since: new Date().toISOString() })
  await rt.projector.closeOrphanCards()
  expect((await messageOf(id))!.card).toMatchObject({ state: 'stale', cancelReason: 'restart' })
}, 60_000)

test('route refresh nạp lại bản lưu thao tác; nối xong không có lượt chờ vẫn trả ok', async () => {
  const conn = await connect('cn-gmail', 'u2', 'AT-lan-2', 'lan@x.vn')
  await db.update(schema.connection).set({ toolsCache: null, toolsFetchedAt: null }).where(eq(schema.connection.id, conn))
  expect((await internal('/refresh', { connectionId: conn })).status).toBe(200)
  const [row] = await db.select().from(schema.connection).where(eq(schema.connection.id, conn))
  expect(row!.toolsCache?.tools.length).toBe(2)
  // Nối xong: persona của bot người đó dùng (Lan có thread riêng với b1) được làm mới.
  const spy = vi.spyOn(rt.supervisor, 'botUpdated')
  try {
    expect((await internal('/connected', { connectionId: conn })).status).toBe(200)
    expect(spy.mock.calls.map((c) => c[0])).toContain('b1')
  } finally { spy.mockRestore() }
  expect((await internal('/connected', { connectionId: 'khong-co' })).status).toBe(404)
}, 60_000)

test('route changed (kết nối hay nguồn bị gỡ): làm mới persona của bot người đó dùng, bot gắn dùng chung, hay cả tổ chức; bot tổ chức khác bị bỏ', async () => {
  const spy = vi.spyOn(rt.supervisor, 'botUpdated')
  try {
    expect((await internal('/changed', { orgId: 'o1', userId: 'u1', botIds: ['b1', 'khong-co'] })).status).toBe(200)
    expect(spy.mock.calls.map((c) => c[0])).toEqual(['b1'])
    spy.mockClear()
    expect((await internal('/changed', { orgId: 'o1' })).status).toBe(200)
    expect(spy.mock.calls.map((c) => c[0])).toContain('b1')
    spy.mockClear()
    expect((await internal('/changed', { orgId: 'o-khac', botIds: ['b1'] })).status).toBe(200)
    expect(spy).not.toHaveBeenCalled()
    // only: gắn hay bỏ kết nối dùng chung của một bot, chỉ làm mới đúng bot đó.
    expect((await internal('/changed', { orgId: 'o1', botIds: ['b1'], only: true })).status).toBe(200)
    expect(spy.mock.calls.map((c) => c[0])).toEqual(['b1'])
    spy.mockClear()
    expect((await internal('/changed', { orgId: 'o1', botIds: [], only: true })).status).toBe(200)
    expect(spy).not.toHaveBeenCalled()
    expect((await internal('/changed', {})).status).toBe(400)
    expect((await internal('/changed', { orgId: 'o1' }, 'sai')).status).toBe(403)
  } finally { spy.mockRestore() }
}, 60_000)

test('tools/list lỗi mang token của kết nối: model nhận lỗi đã che', async () => {
  await db.insert(schema.connector).values({ id: 'cn-xau', orgId: 'o1', kind: 'mcp', label: 'Xấu', url: `${bad.url}/mcp`, createdBy: 'u1' })
  await connect('cn-xau', 'u1', 'AT-xau', 'chu', 'RT-xau-123')
  try {
    const session = privateSession('b1'), name = 'xau.tim', toolCallId = 'call-xau'
    await db.insert(schema.run).values({ id: 'r-xau', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', status: 'running' })
    await rt.connectors.resolveOp({ botId: 'b1', session, runId: 'r-xau', toolCallId, name })
    const r = await rt.connectors.use('b1', session, 'r-xau', { name, args: {}, toolCallId })
    expect(r.ok).toBe(false)
    expect(r.text).toContain('máy chủ hỏng')
    expect(r.text).not.toContain('RT-xau-123')
    expect(r.text).not.toContain('AT-xau')
  } finally { await db.delete(schema.connector).where(eq(schema.connector.id, 'cn-xau')) }
}, 60_000)

test('kết nối dùng chung của người khác cần nối lại: không thẻ cho người của lượt, báo người gắn nối lại', async () => {
  await db.delete(schema.connection).where(eq(schema.connection.userId, 'u2'))
  const lan = personSession('b1', 'th-lan')
  await db.insert(schema.run).values({ id: 'r-chung', orgId: 'o1', spaceId: 's1', threadId: 'th-lan', botId: 'b1', status: 'running' })
  const call = async (name: string, toolCallId: string) => {
    await rt.connectors.resolveOp({ botId: 'b1', session: lan, runId: 'r-chung', toolCallId, name })
    return rt.connectors.use('b1', lan, 'r-chung', { name, args: { q: toolCallId }, toolCallId })
  }
  // Trạng thái needs_reauth sẵn trong DB.
  const hotro = await connect('cn-gmail', 'u3', 'AT-hotro', 'hotro@x.vn')
  // 5D: gán chỉ hiệu lực với kết nối dùng chung của công ty khớp phạm vi (hay kết nối riêng của chủ bot).
  const share = (id: string) => db.update(schema.connection).set({ shared: true, connectionAll: true, permissions: ['read', 'write', 'send'] }).where(eq(schema.connection.id, id))
  await share(hotro)
  await db.update(schema.connection).set({ status: 'needs_reauth' }).where(eq(schema.connection.id, hotro))
  await db.transaction((tx) => setBotConnection(tx, { botId: 'b1', connectorId: 'cn-gmail', connectionId: hotro, setBy: 'u1' }))
  const from = cards.length
  try {
    expect(await call('gmail.search_messages', 'chung-1')).toEqual({ ok: false, text: expect.stringContaining('Kết nối dùng chung Gmail của bot cần u3 nối lại') })
    // Máy chủ trả 401 với kết nối dùng chung (ném NEEDS_REAUTH khi nạp bản lưu): cũng không thẻ, kết nối thành needs_reauth.
    await db.insert(schema.connector).values({ id: 'cn-chat', orgId: 'o1', kind: 'mcp', label: 'Sổ chặt', url: `${strict.url}/mcp`, createdBy: 'u1' })
    const sai = await connect('cn-chat', 'u3', 'AT-sai', 'hotro')
    await share(sai)
    await db.transaction((tx) => setBotConnection(tx, { botId: 'b1', connectorId: 'cn-chat', connectionId: sai, setBy: 'u1' }))
    expect(await call('so_chat.search_messages', 'chung-2')).toEqual({ ok: false, text: expect.stringContaining('Kết nối dùng chung Sổ chặt của bot cần u3 nối lại') })
    expect((await db.select().from(schema.connection).where(eq(schema.connection.id, sai)))[0]!.status).toBe('needs_reauth')
    expect(cards.slice(from).some((c) => c.kind === 'connect')).toBe(false)
    expect(strict.calls).toEqual([])
    expect(gmail.calls.some((c) => String((c.args as { q?: string }).q).startsWith('chung-'))).toBe(false)
  } finally {
    await db.delete(schema.botConnection).where(eq(schema.botConnection.botId, 'b1'))
    await db.delete(schema.connector).where(eq(schema.connector.id, 'cn-chat'))
    await db.delete(schema.connection).where(eq(schema.connection.userId, 'u3'))
  }
}, 60_000)

test('lời gọi song song cho cùng nguồn thiếu dùng chung một thẻ; API báo đúng kết nối thì giải thẻ chờ kết nối đó', async () => {
  const posted: Array<Record<string, unknown>> = []
  const projector = { postCard: async (_s: string, _r: string | undefined, card: Record<string, unknown>) => { posted.push(card); return `m${posted.length}` }, updateCard: async () => {} }
  const reqs = new ConnectRequests({ db, master, projector })
  const s = privateSession('b1')
  const a = reqs.request('b1', 'r-song', s, { connectorId: 'cn-gmail', personId: 'u2' })
  const b = reqs.request('b1', 'r-song', s, { connectorId: 'cn-gmail', personId: 'u2' })
  await until(() => reqs.hasWaitingOf('b1'))
  expect(posted.length).toBe(1)
  expect(reqs.connected('u2', 'cn-gmail')).toBe(1)
  expect(await Promise.all([a, b])).toEqual(['connected', 'connected'])
  // Lượt khác thì thẻ khác.
  const c = reqs.request('b1', 'r-khac', s, { connectorId: 'cn-gmail', personId: 'u2', connectionId: 'conn-x' })
  await until(() => posted.length === 2)
  expect(reqs.connected('u9', 'nguon-khac')).toBe(0)
  expect(reqs.connected('u9', 'nguon-khac', 'conn-x')).toBe(1)
  expect(await c).toBe('connected')
}, 60_000)

test('Không nối: chỉ người của thẻ đóng được, thẻ thành declined, lượt nhận chưa nối; route decline 400/403/404', async () => {
  const posted: Array<Record<string, unknown>> = [], updates: Array<Record<string, unknown>> = []
  const projector = { postCard: async (_s: string, _r: string | undefined, card: Record<string, unknown>) => { posted.push(card); return `m${posted.length}` }, updateCard: async (_m: string, card: Record<string, unknown>) => { updates.push(card) } }
  const reqs = new ConnectRequests({ db, master, projector })
  const p = reqs.request('b1', undefined, privateSession('b1'), { connectorId: 'cn-gmail', personId: 'u2' })
  await until(() => reqs.hasWaitingOf('b1'))
  const id = posted[0]!.id as string
  expect(reqs.decline('khong-co', 'u2')).toBe('not_found')
  expect(reqs.decline(id, 'u1')).toBe('forbidden')
  expect(reqs.hasWaitingOf('b1')).toBe(true)
  expect(reqs.decline(id, 'u2')).toBe('ok')
  expect(await p).toBe('cancelled')
  expect(updates.at(-1)).toMatchObject({ kind: 'connect', id, state: 'declined', doneAt: expect.any(String) })

  expect((await internal('/decline', { cardId: id })).status).toBe(400)
  expect((await internal('/decline', { cardId: 'khong-co', userId: 'u2' })).status).toBe(404)
  // Thẻ thật của runtime: người khác bấm thì 403, đúng người thì ok.
  const run = rt.connectRequests.request('b1', undefined, privateSession('b1'), { connectorId: 'cn-gmail', personId: 'u3' })
  await until(() => rt.connectRequests.hasWaitingOf('b1'))
  const card = cards.findLast((c) => c.kind === 'connect' && c.personId === 'u3' && c.state === 'waiting')!
  expect((await internal('/decline', { cardId: card.id, userId: 'u2' })).status).toBe(403)
  expect((await internal('/decline', { cardId: card.id, userId: 'u3' })).status).toBe(200)
  expect(await run).toBe('cancelled')
}, 60_000)
