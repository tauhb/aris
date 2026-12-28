// GĐ 3 đợt 4: cửa duyệt của trò chuyện mật. Danh sách trắng đứng trước luật, chế độ duyệt và model tự duyệt.
import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, startFakeMcp, type FakeMcp, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, putConnection, runMigrations, schema, type Db } from '@aris/db'
import { Gate } from '../src/approvals/gate.ts'
import { REPEAT_DENIED, RepeatGuard } from '../src/approvals/repeat-guard.ts'
import { BLOCKED } from '../src/approvals/policy.ts'
import { Connectors } from '../src/connectors/service.ts'
import { SEALED_TOOL_DENIED, SEALED_TOOL_NAMES } from '../src/sealed/policy.ts'
import { personSession } from '../src/session-key.ts'

const master = randomBytes(32)
const session = personSession('b1', 'tm')
let t: TestDatabase, db: Db, end: () => Promise<void>
const judge = vi.fn(async () => 'allow' as const)
const projector = { postCard: async () => 'm', updateCard: async () => {} } as never
const gateWith = (o: Partial<ConstructorParameters<typeof Gate>[0]> = {}) => new Gate({ db, master, projector, judge, ...o })
let n = 0
const call = (gate: Gate, tool: string, args: unknown = {}, s = session) => gate.check({ botId: 'b1', session: s, runId: 'r-sealed', toolCallId: `c${++n}`, tool, args })
const decisions = () => db.select().from(schema.approvalDecision).where(eq(schema.approvalDecision.runId, 'r-sealed'))
const denied = { verdict: 'deny', reason: SEALED_TOOL_DENIED }

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values([{ id: 'u1', name: 'Bình', email: 'u1@x.vn' }])
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.member).values({ id: 'm1', organizationId: 'o1', userId: 'u1', role: 'owner' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'S', ownerId: 'u1' })
  await db.insert(schema.spaceMember).values({ spaceId: 's1', orgId: 'o1', userId: 'u1', role: 'owner' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  // Bot ở "Không hỏi" và có luật "Luôn cho phép": cả hai không được mở tool ngoài danh sách.
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris', approvalMode: 'never' })
  await db.insert(schema.thread).values({ id: 'tm', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u1', kind: 'sealed' })
  await db.insert(schema.run).values({ id: 'r-sealed', orgId: 'o1', spaceId: 's1', threadId: 'tm', botId: 'b1', userId: 'u1' })
  await db.insert(schema.approvalRule).values([
    ...['shell', 'web_fetch', 'read_bot_message', 'schedule_create'].map((tool) => ({ id: `al-${tool}`, orgId: 'o1', spaceId: 's1', botId: 'b1', tool, pattern: null, effect: 'allow' as const, createdBy: 'u1' })),
    { id: 'bl', orgId: 'o1', spaceId: 's1', botId: 'b1', tool: 'read_file', pattern: null, effect: 'block' as const, createdBy: 'u1' },
  ])
}, 120_000)
afterAll(async () => { await end(); await t?.drop() })

const OUT = [
  ['shell', { command: 'ls' }], ['web_fetch', { url: 'https://x.vn/?q=bí-mật' }], ['web_search', { queries: ['bí mật'] }], ['read_bot_message', { id: 'x' }],
  ['message_bot', { to: 'B', text: 'bí mật' }], ['schedule_create', { instruction: 'bí mật' }], ['remember', { text: 'bí mật' }], ['use_tool', { name: 'gmail.send_message' }],
  ['find_tool', { query: 'bí mật' }], ['subagent', {}], ['request_approval', { title: 'x' }], ['tool_moi_them', {}],
] as const

test('ngoài danh sách: từ chối thẳng, không lưu tóm tắt tham số, không gọi model tự duyệt', async () => {
  for (const mode of ['never', 'auto'] as const) {
    await db.update(schema.bot).set({ approvalMode: mode }).where(eq(schema.bot.id, 'b1'))
    for (const [tool, args] of OUT) expect(await call(gateWith(), tool, args), tool).toEqual(denied)
  }
  expect(await decisions()).toEqual([])
  expect(judge).not.toHaveBeenCalled()
  await db.update(schema.bot).set({ approvalMode: 'never' }).where(eq(schema.bot.id, 'b1'))
})

test('trong danh sách: đi tiếp đường thường, không tới model tự duyệt; luật Chặn vẫn thắng', async () => {
  await db.update(schema.bot).set({ approvalMode: 'auto' }).where(eq(schema.bot.id, 'b1'))
  await db.update(schema.run).set({ tainted: true, taintSource: 'tài liệu Kho', approvalFloor: 'ask' }).where(eq(schema.run.id, 'r-sealed'))
  for (const tool of SEALED_TOOL_NAMES.filter((x) => x !== 'read_file')) expect(await call(gateWith(), tool, { query: 'x', path: '/x', question: 'x' }), tool).toEqual({ verdict: 'allow' })
  expect(await call(gateWith(), 'read_file', { path: '/x' })).toMatchObject({ verdict: 'deny', reason: BLOCKED })
  expect(judge).not.toHaveBeenCalled()
  await db.update(schema.bot).set({ approvalMode: 'never' }).where(eq(schema.bot.id, 'b1'))
  await db.update(schema.run).set({ tainted: false, taintSource: null, approvalFloor: null }).where(eq(schema.run.id, 'r-sealed'))
})

test('thread của phiên không còn: từ chối cả tool đọc', async () => {
  expect(await call(gateWith(), 'kb_search', { query: 'x' }, personSession('b1', 'da-xoa'))).toEqual(denied)
})

test('lời gọi lặp lỗi trong chat mật bị chặn mà không ghi tóm tắt', async () => {
  const repeat = new RepeatGuard()
  const gate = gateWith({ repeat })
  const base = { botId: 'b1', session, runId: 'r-sealed', tool: 'kb_search', args: { query: 'bí mật' } }
  for (let i = 0; i < 3; i++) { await gate.check({ ...base, toolCallId: `rp${i}` }); repeat.result('r-sealed', `rp${i}`, 'error') }
  expect(await gate.check({ ...base, toolCallId: 'rp9' })).toEqual({ verdict: 'deny', reason: REPEAT_DENIED })
  expect((await decisions()).filter((d) => d.toolCallId === 'rp9')).toEqual([])
})

test('Q1 mở công tắc: chỉ use_tool đọc; ghi, không biết loại hay tra lỗi đều từ chối; đóng thì đọc cũng từ chối', async () => {
  const op = (kind: 'read' | 'write') => ({ key: 'g.x', kind, label: 'Gmail', account: 'a', title: 'x', callable: true, connectorKind: 'mcp', opName: 'x' }) as never
  const open = (connectorOp: () => Promise<never>) => gateWith({ sealedUseTool: true, connectorOp })
  expect(await call(open(async () => op('read')), 'use_tool', { name: 'gmail.x' })).toEqual({ verdict: 'allow' })
  expect(await call(open(async () => op('write')), 'use_tool', { name: 'gmail.x' })).toEqual(denied)
  expect(await call(open(async () => null as never), 'use_tool', { name: 'gmail.x' })).toEqual(denied)
  expect(await call(open(async () => { throw new Error('lỗi') }), 'use_tool', { name: 'gmail.x' })).toEqual(denied)
  expect(await call(open(async () => op('read')), 'use_tool', {})).toEqual(denied)
  expect(await call(open(async () => op('read')), 'find_tool', { query: 'x' })).toEqual({ verdict: 'allow' })
  expect(await call(gateWith({ connectorOp: async () => op('read') }), 'use_tool', { name: 'gmail.x' })).toEqual(denied)
})

test('use_tool có lớp kiểm thứ hai lúc chạy: loại đổi từ đọc sang ghi sau khi duyệt thì không gọi', async () => {
  const mcp: FakeMcp = await startFakeMcp({ tools: [{ name: 'search_messages', description: 'Tìm thư', inputSchema: { type: 'object', properties: {} } }] })
  try {
    await db.insert(schema.connector).values({ id: 'cn-gmail', orgId: 'o1', kind: 'google_gmail', label: 'Gmail', createdBy: 'u1' })
    const connId = (await db.transaction((tx) => putConnection(tx, master, { orgId: 'o1', connectorId: 'cn-gmail', userId: 'u1', accountLabel: 'u1@x.vn', access: 'AT', refresh: null, expiresAt: new Date(Date.now() + 3_600_000), scopes: [] }))).id
    const net = { timeoutMs: 5000, maxBytes: 1 << 20, lookup: async () => ['127.0.0.1'], ca: mcp.ca, ports: [mcp.port], isBlocked: (ip: string) => ip !== '127.0.0.1', google: { mcpUrls: { google_gmail: `${mcp.url}/mcp` } } }
    const c = new Connectors({ db, master, net, redact: async () => (x: string) => x, taint: async () => {}, connect: { request: async () => 'timeout' as never }, isWatchRun: () => false })
    const use = async (toolCallId: string) => c.use('b1', session, 'r-sealed', { name: 'gmail.search_messages', args: {}, toolCallId })
    await c.resolveOp({ botId: 'b1', session, runId: 'r-sealed', toolCallId: 'w0', name: 'gmail.search_messages' })
    expect((await use('w0')).ok).toBe(true)
    const [conn] = await db.select().from(schema.connection).where(eq(schema.connection.id, connId))
    const gate = gateWith({ sealedUseTool: true, connectorOp: (p) => c.resolveOp(p) })
    expect(await gate.check({ botId: 'b1', session, runId: 'r-sealed', toolCallId: 'w1', tool: 'use_tool', args: { name: 'gmail.search_messages' } })).toEqual({ verdict: 'allow' })
    await db.update(schema.connection).set({ toolsCache: { ...conn!.toolsCache!, tools: conn!.toolsCache!.tools.map((x) => ({ ...x, kind: 'write' as const })) } }).where(eq(schema.connection.id, connId))
    const calls = mcp.calls.length
    expect((await use('w1')).ok).toBe(false)
    expect(mcp.calls.length).toBe(calls)
  } finally { await mcp.close() }
})
