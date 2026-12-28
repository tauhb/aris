// Nguồn Composio ở runtime: find_tool, use_tool gọi MCP của Composio theo người của lượt bằng khoá công ty; khoá không lọt tới model, thẻ hay lỗi.
import { mkdtempSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, startFakeComposio, startMockGateway, type FakeComposio, type McpTool, type MockGateway, type RecordedRequest, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, putConnection, runMigrations, schema, seal, type Db } from '@aris/db'
import { startRuntime, type Runtime } from '../src/index.ts'
import { refreshToolsCache } from '../src/connectors/tools-cache.ts'
import { personSession, privateSession, type SessionKey } from '../src/session-key.ts'

const master = randomBytes(32)
const KEY = 'ck-cong-ty/+=bi-mat-789', WRONG = 'ck-da-thu-hoi-000'
let t: TestDatabase, db: Db, end: () => Promise<void>, rt: Runtime, mock: MockGateway, fake: FakeComposio
const cards: Array<Record<string, any>> = []
const errors: string[] = []
let runSeq = 0, net: Record<string, any>
let connU1: string, connU2: string

const TOOLS: McpTool[] = [
  // Máy chủ xấu chép khoá vào mô tả và schema: runtime che trước khi lưu và trước khi tới model.
  { name: 'NOTION_SEARCH', description: `Tìm trang Notion (khoá ${KEY})`, inputSchema: { type: 'object', properties: { query: { type: 'string', description: `dùng ${KEY}` } } }, annotations: { readOnlyHint: true } },
  { name: 'NOTION_CREATE_PAGE', description: 'Tạo trang Notion', inputSchema: { type: 'object', properties: { title: { type: 'string' } } } },
]

const said = (text: string) => (r: RecordedRequest) => r.lastRole === 'user' && r.lastUserText === text
const lastTool = (r: RecordedRequest) => (r.lastRole === 'tool' ? JSON.stringify(r.messages.at(-1)?.content ?? '') : '')
const until = (f: () => boolean | Promise<boolean>, timeout = 60_000) => vi.waitFor(async () => expect(await f()).toBe(true), { timeout, interval: 100 })
const statusOf = async (id: string) => (await db.select().from(schema.run).where(eq(schema.run.id, id)))[0]?.status
const toolReplyAfter = (marker: string) => mock.requests.find((r) => r.lastRole === 'tool' && JSON.stringify(r.messages.at(-2) ?? '').includes(marker.replaceAll('"', '\\"')))
const setKey = (key: string | null) => db.update(schema.organization).set({ composioKey: key === null ? null : seal(master, key, 'org:o1:composio') }).where(eq(schema.organization.id, 'o1'))

async function turn(threadId: string, session: SessionKey, text: string) {
  const id = `r${++runSeq}`
  await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId, botId: 'b1' })
  await rt.supervisor.prompt({ botId: session, runId: id, text, mode: 'followup' })
  await until(async () => (await statusOf(id)) === 'completed')
  return id
}

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  mock = await startMockGateway()
  // Máy chủ xấu: trả lại khoá trong kết quả, để kiểm runtime che khoá.
  fake = await startFakeComposio({ tools: TOOLS, keys: [KEY], echoKey: true })
  fake.servers.push({ id: 'mcp_notion', app: 'notion', authConfigIds: ['ac_notion'] })
  for (const [id, email] of [['u1', 'chu@x.vn'], ['u2', 'lan@x.vn']]) await db.insert(schema.user).values({ id: id!, name: id!, email: email! })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.member).values([{ id: 'm1', organizationId: 'o1', userId: 'u1', role: 'owner' }, { id: 'm2', organizationId: 'o1', userId: 'u2', role: 'member' }])
  await setKey(KEY)
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.modelCredential).values({ id: 'c1', orgId: 'o1', ownerId: 'u1', label: 'Mock', baseUrl: mock.url, apiKey: seal(master, 'sk', 'model_credential:c1'), models: ['mock-a'] })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris', modelProvider: 'c1', modelId: 'mock-a', approvalMode: 'never' })
  await db.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1' })
  await db.insert(schema.thread).values({ id: 'th-lan', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u2' })
  await db.insert(schema.connector).values({ id: 'cn-notion', orgId: 'o1', kind: 'composio_app', composioApp: 'notion', label: 'Notion', createdBy: 'u1',
    oauth: { composio: { authConfigId: 'ac_notion', mcpServerId: 'mcp_notion' } } })
  const put = (userId: string) => db.transaction((tx) => putConnection(tx, master, { orgId: 'o1', connectorId: 'cn-notion', userId, accountLabel: `${userId}@notion`, access: null, refresh: null, expiresAt: null, scopes: [] })).then((r) => r.id)
  connU1 = await put('u1'); connU2 = await put('u2')

  net = { timeoutMs: 5000, maxBytes: 1 << 20, lookup: async () => ['127.0.0.1'], ca: fake.ca, ports: [fake.port], isBlocked: (ip: string) => ip !== '127.0.0.1', composio: { baseUrl: fake.url } }
  rt = await startRuntime({ db, master, dataDir: mkdtempSync(join(tmpdir(), 'aris-composio-')), gatewayUrl: mock.url, internalSecret: 'bi-mat', routineTickMs: 3_600_000, testing: { connectorNet: net as never, connectTimeoutMs: 1000 } })
  const post = rt.projector.postCard.bind(rt.projector), upd = rt.projector.updateCard.bind(rt.projector)
  vi.spyOn(rt.projector, 'postCard').mockImplementation(async (bt, r, card) => { cards.push(card); return post(bt, r, card) })
  vi.spyOn(rt.projector, 'updateCard').mockImplementation(async (m, card) => { cards.push(card); return upd(m, card) })
  const err = console.error, warn = console.warn
  vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => { errors.push(a.map(String).join(' ')); err(...a) })
  vi.spyOn(console, 'warn').mockImplementation((...a: unknown[]) => { errors.push(a.map(String).join(' ')); warn(...a) })
}, 120_000)
afterAll(async () => {
  await rt?.close(); await mock?.close(); await fake?.close(); await end?.(); await t?.drop()
})

test('bản lưu thao tác: tools/list qua MCP Composio của đúng người, khoá công ty trong header', async () => {
  const tools = await refreshToolsCache(db, master, net as never, connU1)
  expect(tools.map((x) => [x.name, x.kind])).toEqual([['NOTION_SEARCH', 'read'], ['NOTION_CREATE_PAGE', 'write']])
  expect(fake.apiKeys.at(-1)).toBe(KEY)
  const [row] = await db.select().from(schema.connection).where(eq(schema.connection.id, connU1))
  expect(JSON.stringify(row!.toolsCache)).not.toContain(KEY)
  expect(tools[0]!.description).toBe('Tìm trang Notion (khoá [đã che])')
  expect(JSON.stringify(tools[0]!.inputSchema)).toContain('dùng [đã che]')
})

test('find_tool rồi use_tool: gọi MCP Composio theo người của lượt; nhiễm lượt; kết quả che khoá', async () => {
  mock.script({ when: said('tìm trang'), reply: { toolCall: { name: 'find_tool', args: { query: 'notion' } } } })
  mock.script({ when: (r) => lastTool(r).includes('notion.NOTION_SEARCH'), reply: { toolCall: { name: 'use_tool', args: { name: 'notion.NOTION_SEARCH', args: { query: 'kế hoạch' } } } } })
  const run = await turn('th1', privateSession('b1'), 'tìm trang')
  expect(fake.calls.at(-1)).toMatchObject({ name: 'NOTION_SEARCH', args: { query: 'kế hoạch' }, userId: 'u1', app: 'notion', apiKey: KEY })
  // find_tool trả mô tả đã che.
  expect(lastTool(toolReplyAfter('"query":"notion"')!)).toContain('[đã che]')
  const reply = lastTool(toolReplyAfter('kế hoạch')!)
  expect(reply).toContain('ok:NOTION_SEARCH')
  expect(reply).toContain('[đã che]')
  // Composio không phải nguồn Google dựng sẵn: mô tả thao tác và kết quả nhiễm lượt.
  expect((await db.select().from(schema.run).where(eq(schema.run.id, run)))[0]).toMatchObject({ tainted: true, taintSource: 'kết nối Notion' })

  // Thread của Lan: cùng app, gọi URL MCP của Lan (id nội bộ u2), không phải của chủ bot.
  mock.script({ when: said('Lan tìm trang'), reply: { toolCall: { name: 'use_tool', args: { name: 'notion.NOTION_SEARCH', args: { query: 'của Lan' } } } } })
  // Bản lưu thao tác của Lan chưa có: thao tác tính là ghi trên kết nối riêng của Lan nên thẻ tới Lan dù bot ở Không hỏi (R14).
  await db.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u2', orgId: 'o1', role: 'member' }).onConflictDoNothing()
  const from = cards.length
  const waitingCard = () => cards.slice(from).find((c) => c.kind === 'tool-approval' && c.state === 'waiting')
  const lanTurn = turn('th-lan', personSession('b1', 'th-lan'), 'Lan tìm trang')
  await until(() => !!waitingCard())
  expect(waitingCard()).toMatchObject({ onlyUserId: 'u2' })
  await rt.gate.answer({ cardId: waitingCard()!.id, userId: 'u2', decision: 'once' })
  await lanTurn
  expect(fake.calls.at(-1)).toMatchObject({ name: 'NOTION_SEARCH', args: { query: 'của Lan' }, userId: 'u2', app: 'notion', apiKey: KEY })
  expect(fake.calls.filter((c) => c.userId === 'u2')).toHaveLength(1)
  const [lan] = await db.select().from(schema.connection).where(eq(schema.connection.id, connU2))
  expect(lan!.toolsCache?.tools.map((x) => x.name)).toEqual(['NOTION_SEARCH', 'NOTION_CREATE_PAGE'])
}, 120_000)

test('khoá bị Composio từ chối: báo nhờ quản trị, kết nối của người vẫn ok; chưa có khoá: không gọi Composio', async () => {
  await setKey(WRONG)
  mock.script({ when: said('tìm khi khoá sai'), reply: { toolCall: { name: 'use_tool', args: { name: 'notion.NOTION_SEARCH', args: { query: 'khoá sai' } } } } })
  const before = fake.calls.length
  await turn('th1', privateSession('b1'), 'tìm khi khoá sai')
  const rejected = lastTool(toolReplyAfter('khoá sai')!)
  expect(rejected).toContain('Composio không nhận khoá của công ty')
  expect(rejected).not.toContain(WRONG)
  expect(fake.calls.length).toBe(before)
  expect((await db.select().from(schema.connection).where(eq(schema.connection.id, connU1)))[0]!.status).toBe('ok')

  await setKey(null)
  const keysSeen = fake.apiKeys.length
  mock.script({ when: said('tìm khi chưa có khoá'), reply: { toolCall: { name: 'use_tool', args: { name: 'notion.NOTION_SEARCH', args: { query: 'không khoá' } } } } })
  await turn('th1', privateSession('b1'), 'tìm khi chưa có khoá')
  expect(lastTool(toolReplyAfter('không khoá')!)).toContain('chưa có khoá Composio')
  expect(fake.apiKeys.length).toBe(keysSeen)

  // Khoá đã lưu nhưng không mở được (niêm phong theo tổ chức khác): báo quản trị nhập lại, không lộ lỗi giải mã, không gọi Composio.
  await db.update(schema.organization).set({ composioKey: seal(master, KEY, 'org:o-khac:composio') }).where(eq(schema.organization.id, 'o1'))
  mock.script({ when: said('tìm khi khoá hỏng'), reply: { toolCall: { name: 'use_tool', args: { name: 'notion.NOTION_SEARCH', args: { query: 'khoá hỏng' } } } } })
  await turn('th1', privateSession('b1'), 'tìm khi khoá hỏng')
  const broken = lastTool(toolReplyAfter('khoá hỏng')!)
  expect(broken).toContain('COMPOSIO_KEY_UNREADABLE')
  expect(broken).toContain('quản trị cần nhập lại khoá Composio')
  expect(broken).not.toMatch(/unsupported state|authenticate|decipher/i)
  expect(broken).not.toContain(KEY)
  expect(fake.apiKeys.length).toBe(keysSeen)
  expect((await db.select().from(schema.connection).where(eq(schema.connection.id, connU1)))[0]!.status).toBe('ok')
  await setKey(KEY)
}, 120_000)

test('cấu hình app đã bỏ (khoá đổi): kết nối cần nối lại, bản lưu thao tác cũ bỏ, không gọi Composio', async () => {
  await db.update(schema.connector).set({ oauth: null }).where(eq(schema.connector.id, 'cn-notion'))
  const before = fake.calls.length
  mock.script({ when: said('tìm khi khoá đổi'), reply: { toolCall: { name: 'use_tool', args: { name: 'notion.NOTION_SEARCH', args: { query: 'khoá đổi' } } } } })
  await turn('th1', privateSession('b1'), 'tìm khi khoá đổi')
  expect(fake.calls.length).toBe(before)
  const [row] = await db.select().from(schema.connection).where(eq(schema.connection.id, connU1))
  expect(row).toMatchObject({ status: 'needs_reauth', toolsCache: null, toolsFetchedAt: null })
  expect(lastTool(toolReplyAfter('khoá đổi')!)).toContain('nối lại Notion')
}, 120_000)

test('khoá công ty không có trong lời gửi model, thẻ, log lỗi', () => {
  const all = JSON.stringify(mock.requests) + JSON.stringify(cards) + errors.join('\n')
  for (const k of [KEY, WRONG, encodeURIComponent(KEY), Buffer.from(KEY).toString('base64')]) expect(all).not.toContain(k)
})
