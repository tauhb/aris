// NC24 Task 11: bước Gọi kết nối (connector.call). Máy chủ MCP giả cục bộ (https), engine thật, handler thật.
import { randomBytes, randomUUID } from 'node:crypto'
import { createServer } from 'node:https'
import type { AddressInfo } from 'node:net'
import { and, asc, eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { createTestDatabase, selfSigned, startFakeApi, type FakeApi, type TestDatabase } from '@aris/testkit'
import { approvalOfStep, createDb, decideApproval, newWrappedSpaceKey, notifyIn, orgPolicyOf, putConnection, runMigrations, schema, stepRunsOf, writesOf, type Db } from '@aris/db'
import type { Graph, Step, StepKind } from '@aris/contracts/workflows'
import { WorkflowEngine } from '../src/workflows/engine.ts'
import { STEP_HANDLERS } from '../src/workflows/steps/index.ts'
import type { InvokeDeps } from '../src/connectors/invoke.ts'
import type { StepCtx, StepHandler, StepServices } from '../src/workflows/types.ts'

const master = randomBytes(32)
const TOKEN = 'AT-lan-bi-mat-123'
const BIG = 'x'.repeat(100 * 1024)
let t: TestDatabase, db: Db, end: () => Promise<void>, srv: { close(): void }, d: InvokeDeps
let calls: Array<{ name: string; args: Record<string, unknown> }> = []
let lists = 0
let srvMode: { init?: number | 'hang'; list?: number } = {}
const okLookup = async () => ['127.0.0.1']
let mcpLookup: (h: string) => Promise<string[]> = async (h) => (h.startsWith('khong-co') ? [] : ['127.0.0.1'])
let apiLookup: (h: string) => Promise<string[]> = okLookup
let api: FakeApi
let sharedR = ''

const rpc = (res: { writeHead(n: number, h?: Record<string, string>): void; end(b?: string): void }, id: unknown, result: unknown) => {
  res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ jsonrpc: '2.0', id, result }))
}
const RO = { readOnlyHint: true }
const ANY = { type: 'object' }
const TOOLS = [
  { name: 'rd', description: 'Đọc', inputSchema: { type: 'object', properties: { q: { type: 'string' } } }, annotations: RO },
  { name: 'wr', description: 'Ghi', inputSchema: { type: 'object', properties: { n: { type: 'integer' }, ok: { type: 'boolean' }, s: { type: 'string' }, obj: { type: 'object' } } } },
  { name: 'rd_big', description: 'x', inputSchema: ANY, annotations: RO },
  { name: 'wr_rpc', description: 'x', inputSchema: ANY }, { name: 'wr_rpcx', description: 'x', inputSchema: ANY }, { name: 'rd_rpcx', description: 'x', inputSchema: ANY, annotations: RO },
  ...['429', '500', 'drop', 'err'].flatMap((k) => [{ name: `rd_${k}`, description: 'x', inputSchema: ANY, annotations: RO }, { name: `wr_${k}`, description: 'x', inputSchema: ANY }]),
]

beforeAll(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  api = await startFakeApi()
  const tls = selfSigned()
  const s = createServer(tls, (req, res) => {
    let body = ''
    req.on('data', (x) => { body += x })
    req.on('end', () => {
      const m = JSON.parse(body || '{}') as { id?: unknown; method?: string; params?: { name?: string; arguments?: Record<string, unknown> } }
      if (m.id === undefined) { res.writeHead(202); return void res.end() }
      if (m.method === 'initialize' && srvMode.init === 'hang') return
      if (m.method === 'initialize' && typeof srvMode.init === 'number') { res.writeHead(srvMode.init); return void res.end('tạm thời bí mật-init') }
      if (m.method === 'tools/list' && srvMode.list) { res.writeHead(srvMode.list); return void res.end('tạm thời') }
      if (m.method === 'initialize') { res.setHeader('mcp-session-id', 's1'); return rpc(res, m.id, { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'f', version: '1' } }) }
      if (m.method === 'tools/list') { lists++; return rpc(res, m.id, { tools: TOOLS }) }
      const name = String(m.params?.name)
      calls.push({ name, args: m.params?.arguments ?? {} })
      const auth = String(req.headers.authorization ?? '')
      if (name.endsWith('_429')) { res.writeHead(429); return void res.end('quá tải bí mật-máy-chủ') }
      if (name.endsWith('_500')) { res.writeHead(500); return void res.end('hỏng bí mật-máy-chủ') }
      if (name === 'wr_rpc' || name === 'wr_rpcx' || name === 'rd_rpcx') { res.writeHead(200, { 'content-type': 'application/json' }); return void res.end(JSON.stringify({ jsonrpc: '2.0', id: m.id, error: { code: name === 'wr_rpc' ? -32602 : -32000, message: 'máy chủ nói bí mật-rpc' } })) }
      if (name.endsWith('_drop')) return void req.socket.destroy()
      if (name.endsWith('_err')) return rpc(res, m.id, { content: [{ type: 'text', text: `từ chối ${auth} vì kho hết hàng` }], isError: true })
      if (name === 'rd_big') return rpc(res, m.id, { content: [{ type: 'text', text: BIG }], structuredContent: { a: 1 } })
      rpc(res, m.id, { content: [{ type: 'text', text: `ok:${name}:${auth}` }], structuredContent: { n: 7, ten: 'An', auth } })
    })
  })
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()))
  const port = (s.address() as AddressInfo).port
  srv = { close: () => { s.closeAllConnections(); s.close() } }
  for (const [id, e] of [['u1', 'lan@x.vn'], ['u2', 'ba@x.vn'], ['u3', 'ca@x.vn']]) await db.insert(schema.user).values({ id: id!, name: id!, email: e! })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.member).values([{ id: 'm1', organizationId: 'o1', userId: 'u1', role: 'owner' }, { id: 'm2', organizationId: 'o1', userId: 'u2', role: 'member' }, { id: 'm3', organizationId: 'o1', userId: 'u3', role: 'member' }])
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Chung', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.connector).values([
    { id: 'cn-mcp', orgId: 'o1', kind: 'mcp', label: 'Máy chủ MCP', url: `https://api.test.vn:${port}/mcp`, createdBy: 'u1' },
    { id: 'cn-dns', orgId: 'o1', kind: 'mcp', label: 'MCP lạc', url: `https://khong-co.test.vn:${port}/mcp`, createdBy: 'u1' },
    { id: 'cn-sh', orgId: 'o1', kind: 'mcp', label: 'MCP chung', url: `https://api.test.vn:${port}/mcp`, createdBy: 'u1' },
    { id: 'cn-rest', orgId: 'o1', kind: 'openapi', label: 'REST', createdBy: 'u1', spec: { baseUrl: `http://api.thu.test:${api.port}/v1`, auth: { type: 'none' }, operations: [
      { id: 'tra', name: 'tra', description: 'Tra', kind: 'read', enabled: true, method: 'GET', path: '/tra', params: { type: 'object', properties: { h: { type: 'string' } } }, bind: { path: [], query: [], header: ['h'], body: false } },
      { id: 'tao', name: 'tao', description: 'Tạo', kind: 'write', enabled: true, method: 'POST', path: '/tao', params: { type: 'object', properties: { n: { type: 'integer' } } }, bind: { path: [], query: [], header: [], body: true } },
    ] } as never },
    { id: 'cn-none', orgId: 'o1', kind: 'mcp', label: 'Chưa nối', url: `https://api.test.vn:${port}/mcp`, createdBy: 'u1' },
  ])
  const put = (connectorId: string, userId: string, access: string) => db.transaction((tx) => putConnection(tx, master, { orgId: 'o1', connectorId, userId, accountLabel: `${userId}@x`, access, refresh: null, expiresAt: new Date(Date.now() + 3_600_000), scopes: [] })).then((r) => r.id)
  await put('cn-mcp', 'u1', TOKEN)
  await put('cn-mcp', 'u2', 'AT-ba')
  await db.insert(schema.connection).values({ id: 'x', orgId: 'o1', connectorId: 'cn-dns', userId: 'u1', accountLabel: 'dns', accessToken: null })
  sharedR = await put('cn-sh', 'u3', 'AT-chung')
  await db.update(schema.connection).set({ shared: true, permissions: ['read'], connectionAll: true }).where(eq(schema.connection.id, sharedR))
  const net = { timeoutMs: 4000, maxBytes: 1 << 20, lookup: (h: string) => mcpLookup(h), ca: tls.cert, ports: [port], isBlocked: (ip: string) => ip !== '127.0.0.1' }
  await db.insert(schema.orgPolicy).values({ orgId: 'o1', internalAllow: ['127.0.0.1/32'] })
  d = { db, master, net: net as never, sourceNet: async (orgId) => ({ allow: (await orgPolicyOf(db, orgId)).internalAllow, self: { cidrs: [], hostPorts: [] }, alwaysBlocked: () => false, lookup: (h: string) => apiLookup(h) }) }
}, 120_000)
afterAll(async () => { vi.restoreAllMocks(); srv?.close(); await api?.close(); await end?.(); await t?.drop() })
beforeEach(async () => {
  calls = []; srvMode = {}
  mcpLookup = async (h) => (h.startsWith('khong-co') ? [] : ['127.0.0.1']); apiLookup = okLookup
  await db.delete(schema.approvalRule)
  api.calls.length = 0; api.reply(null)
  await db.delete(schema.spaceMember)
  await db.insert(schema.spaceMember).values(['u1', 'u2', 'u3'].map((u) => ({ spaceId: 's1', userId: u, orgId: 'o1', role: u === 'u1' ? 'owner' as const : 'member' as const })))
})

const S = (id: string, kind: string, name: string, config: unknown): Step => ({ id, kind, name, config, pos: { x: 0, y: 0 } }) as Step
const edge = (from: string, port: string, to: string) => ({ from, port, to })
const TRIG = 's_trig0001', RD = 's_read0001', WR = 's_writ0001'
const cc = (id: string, op: string, opKind: 'read' | 'write', args: Record<string, unknown> = {}, extra: Record<string, unknown> = {}, name = id) =>
  S(id, 'connector.call', name, { connectorId: 'cn-mcp', via: { kind: 'mine' }, op, opKind, args, ...extra })
const g = (steps: Step[], edges: ReturnType<typeof edge>[]) => ({ steps: [S(TRIG, 'trigger.manual', 'Kích hoạt', { fields: [] }), ...steps], edges }) as Graph

let hook: ((ctx: StepCtx) => Promise<void>) | null = null
/** Chen một việc vào khoảng giữa `run` (đã qua cửa) và `call` (gọi thật): quyền bị gỡ giữa chừng. */
const real = STEP_HANDLERS['connector.call']!
const wrapped: StepHandler = {
  ...real,
  async run(ctx) {
    const r = await real.run(ctx)
    if ('call' in r && hook) { const f = r.call; const h = hook; return { ...r, call: async () => { await h(ctx); return f() } } }
    return r
  },
}
const svc = { notify: notifyIn, publicUrl: 'https://aris.test', linkSecret: randomBytes(32), get connectors() { return d } } as unknown as StepServices
let engine: WorkflowEngine
let n = 0
async function start(graph: Graph, o: { mode?: 'real' | 'test'; tainted?: boolean; consent?: boolean | Array<{ key: string; sig: string | null }>; input?: unknown; runAs?: string; handlers?: Partial<Record<StepKind, StepHandler>> } = {}) {
  engine ??= new WorkflowEngine({ db, master, svc, handlers: { 'connector.call': wrapped } })
  const e = o.handlers ? new WorkflowEngine({ db, master, svc, handlers: o.handlers }) : engine
  const id = `w${++n}-${randomUUID().slice(0, 6)}`
  await db.insert(schema.workflow).values({ id, orgId: 'o1', spaceId: 's1', name: 'Quy trình', draft: graph, createdBy: 'u1', status: 'on', runAs: o.runAs ?? 'u1' })
  await db.insert(schema.workflowVersion).values({ id: `v-${id}`, orgId: 'o1', spaceId: 's1', workflowId: id, version: 1, graph, publishedBy: 'u1' })
  await db.update(schema.workflow).set({ currentVersionId: `v-${id}` }).where(eq(schema.workflow.id, id))
  const consent = o.consent === false ? undefined : Array.isArray(o.consent) ? o.consent : writesOf(graph).map((w) => ({ key: w.key, sig: w.sig }))
  const r = await e.start({ workflowId: id, mode: o.mode ?? 'real', trigger: 'manual', input: o.input ?? {}, tainted: o.tainted ?? false, runAs: o.runAs ?? 'u1', ...(consent ? { consent } : {}) })
  await e.idle()
  return r.runId
}
const runOf = async (runId: string) => (await db.select().from(schema.workflowRun).where(eq(schema.workflowRun.id, runId)))[0]!
const stepOf = async (runId: string, stepId: string) => (await db.select().from(schema.workflowStepRun).where(and(eq(schema.workflowStepRun.runId, runId), eq(schema.workflowStepRun.stepId, stepId))).orderBy(asc(schema.workflowStepRun.seq))).at(-1)!
const outOf = async (runId: string, stepId: string) => db.transaction(async (tx) => (await stepRunsOf(tx, master, await runOf(runId))).filter((x) => x.stepId === stepId).at(-1)?.outputData) as Promise<Record<string, any> | null>
const noToken = async (runId: string) => {
  const rows = await db.transaction(async (tx) => stepRunsOf(tx, master, await runOf(runId)))
  const blob = JSON.stringify([rows, await runOf(runId)])
  expect(blob).not.toContain(TOKEN)
  expect(blob).not.toContain('AT-chung')
}

describe('thành công', () => {
  test('đọc: đầu ra {text, data}, lần chạy nhiễm, token bị che ở mọi nơi', async () => {
    const runId = await start(g([cc(RD, 'rd', 'read')], [edge(TRIG, 'next', RD)]))
    const sr = await stepOf(runId, RD)
    expect(sr.status).toBe('succeeded'); expect(sr.port).toBe('done')
    const out = await outOf(runId, RD)
    expect(out!.data.n).toBe(7); expect(out!.text).toContain('ok:rd:')
    const run = await runOf(runId)
    expect(run.tainted).toBe(true); expect(run.taintSeq).toBe(sr.seq)
    await noToken(runId)
  })

  test('ghi: biến đúng kiểu ở lá đơn, ép theo schema, chữ ghép; giá trị khách không đổi op hay tên tham số', async () => {
    const args = { n: `{{${TRIG}.n}}`, ok: `{{${TRIG}.flag}}`, s: `xin chào {{${TRIG}.ten}}`, obj: `{{${TRIG}.obj}}` }
    const runId = await start(g([cc(WR, 'wr', 'write', args)], [edge(TRIG, 'next', WR)]), { input: { n: '12', flag: 'true', ten: 'wr", "x":"rd', obj: { a: 1 } } })
    expect((await stepOf(runId, WR)).status).toBe('succeeded')
    expect(calls).toEqual([{ name: 'wr', args: { n: 12, ok: true, s: 'xin chào wr", "x":"rd', obj: { a: 1 } } }])
    expect((await runOf(runId)).tainted).toBe(true)
  })

  test('giá trị giải ra 20.000 ký tự vẫn gửi (trần chỉ áp ở mẫu, không áp lúc chạy)', async () => {
    const long = 'x'.repeat(20_000)
    const runId = await start(g([cc(WR, 'wr', 'write', { s: `{{${TRIG}.ten}}` })], [edge(TRIG, 'next', WR)]), { input: { ten: long } })
    expect((await stepOf(runId, WR)).status).toBe('succeeded')
    expect(calls).toHaveLength(1)
    expect((calls[0]!.args as { s: string }).s).toHaveLength(20_000)
  })

  test('kết quả 100 KB: cắt text, bỏ data, truncated', async () => {
    const runId = await start(g([cc(RD, 'rd_big', 'read')], [edge(TRIG, 'next', RD)]))
    expect((await stepOf(runId, RD)).status).toBe('succeeded')
    const out = await outOf(runId, RD)
    expect(out!.truncated).toBe(true); expect(out!.data).toBeUndefined()
    expect(Buffer.byteLength(out!.text)).toBeLessThanOrEqual(64 * 1024)
    expect(out!.text.length).toBeGreaterThan(30_000)
  })

  test('chạy thử vẫn kiểm quyền và gọi thật; không có kết nối thì lỗi', async () => {
    const ok = await start(g([cc(WR, 'wr', 'write', { n: '1' })], [edge(TRIG, 'next', WR)]), { mode: 'test', consent: false })
    expect((await stepOf(ok, WR)).status).toBe('succeeded'); expect(calls).toHaveLength(1)
    calls = []
    const bad = await start(g([cc(WR, 'wr', 'write', {}, { connectorId: 'cn-none' })], [edge(TRIG, 'next', WR)]), { mode: 'test', consent: false })
    expect(await stepOf(bad, WR)).toMatchObject({ status: 'failed', errorCode: 'CONNECTOR_MISSING' }); expect(calls).toHaveLength(0)
  })
})

describe('lỗi trước cửa: không gọi, không nhiễm', () => {
  const cases: Array<[string, Step, string, Parameters<typeof start>[1]?]> = [
    ['thiếu kết nối', cc(WR, 'wr', 'write', {}, { connectorId: 'cn-none' }), 'CONNECTOR_MISSING'],
    ['kết nối của người khác', cc(WR, 'wr', 'write', {}, { connectorId: 'cn-mcp' }), 'CONNECTOR_MISSING', { runAs: 'u3' }],
    ['dùng chung chỉ cho đọc, thao tác ghi', cc(WR, 'wr', 'write', {}, { connectorId: 'cn-sh', via: { kind: 'shared', connectionId: 'ID' } }), 'CONNECTOR_DENIED'],
    ['thao tác không còn', cc(WR, 'khong_co', 'write'), 'CONNECTOR_CHANGED'],
    ['đọc đổi thành ghi', cc(WR, 'wr', 'read'), 'CONNECTOR_CHANGED'],
    ['ghi chưa được đồng ý', cc(WR, 'wr', 'write'), 'CONNECTOR_DENIED', { consent: false }],
    ['đồng ý của khoá khác', cc(WR, 'wr', 'write'), 'CONNECTOR_DENIED', { consent: [{ key: 'abc', sig: 'abc' }] }],
    ['tham số không ép được', cc(WR, 'wr', 'write', { n: 'abc' }), 'INVALID_VALUE'],
    ['thiếu biến', cc(WR, 'wr', 'write', { s: `{{${TRIG}.khong_co}}` }), 'VAR_MISSING'],
  ]
  test.each(cases)('%s', async (_name, step, code, o) => {
    const c = step.config as { via?: { kind: string; connectionId?: string } }
    if (c.via?.kind === 'shared') c.via.connectionId = sharedR
    const runId = await start(g([step], [edge(TRIG, 'next', WR)]), o)
    expect(await stepOf(runId, WR)).toMatchObject({ status: 'failed', errorCode: code })
    expect(calls).toHaveLength(0)
    expect((await runOf(runId)).tainted).toBe(false)
  })

  test('luật chặn cấp space', async () => {
    await db.insert(schema.approvalRule).values({ orgId: 'o1', spaceId: 's1', botId: null, effect: 'block', tool: 'use_tool', pattern: 'cn-mcp:wr', createdBy: 'u1' })
    const runId = await start(g([cc(WR, 'wr', 'write')], [edge(TRIG, 'next', WR)]))
    expect(await stepOf(runId, WR)).toMatchObject({ status: 'failed', errorCode: 'CONNECTOR_DENIED' })
    expect(calls).toHaveLength(0); expect((await runOf(runId)).tainted).toBe(false)
  })

  test('chưa tải được danh sách thao tác vì không phân giải được tên miền (DENIED): CONNECTOR_DENIED, không thử lại, không nhiễm', async () => {
    const runId = await start(g([cc(WR, 'wr', 'write', {}, { connectorId: 'cn-dns' })], [edge(TRIG, 'next', WR)]))
    expect(await stepOf(runId, WR)).toMatchObject({ status: 'failed', errorCode: 'CONNECTOR_DENIED' })
    expect((await runOf(runId)).tainted).toBe(false)
  })

  test('NEEDS_APPROVAL: lần chạy nhiễm, chưa duyệt → không gọi và không nhiễm thêm', async () => {
    const runId = await start(g([cc(WR, 'wr', 'write')], [edge(TRIG, 'next', WR)]), { tainted: true })
    const before = (await runOf(runId)).taintSeq
    expect(await stepOf(runId, WR)).toMatchObject({ status: 'failed', errorCode: 'NEEDS_APPROVAL' })
    expect(calls).toHaveLength(0)
    expect((await runOf(runId)).taintSeq).toBe(before)
  })

  test('quyền bị gỡ giữa run và call: không gọi, không INTERRUPTED, không nhiễm', async () => {
    hook = async () => { await db.delete(schema.spaceMember).where(eq(schema.spaceMember.userId, 'u1')) }
    try {
      for (const kind of ['write', 'read'] as const) {
        await db.delete(schema.spaceMember)
        await db.insert(schema.spaceMember).values(['u1', 'u2', 'u3'].map((u) => ({ spaceId: 's1', userId: u, orgId: 'o1', role: 'member' as const })))
        const runId = await start(g([cc(WR, kind === 'write' ? 'wr' : 'rd', kind)], [edge(TRIG, 'next', WR)]))
        const sr = await stepOf(runId, WR)
        expect(sr.status).toBe('failed'); expect(['CONNECTOR_DENIED', 'CONNECTOR_MISSING']).toContain(sr.errorCode)
        expect(calls).toHaveLength(0); expect((await runOf(runId)).tainted).toBe(false)
      }
    } finally { hook = null }
  })
})

describe('phân loại lỗi khi gọi', () => {
  const retry = ['429', '500', 'drop']
  test.each(retry)('đọc: %s → thử lại', async (k) => {
    const runId = await start(g([cc(RD, `rd_${k}`, 'read')], [edge(TRIG, 'next', RD)]))
    const sr = await stepOf(runId, RD)
    expect(sr).toMatchObject({ status: 'waiting', waitReason: 'retry' })
    expect(sr.error).not.toContain('bí mật-máy-chủ')
    await noToken(runId)
  })
  test('ghi: 429 → thử lại (chắc chưa chạy), lời cố định', async () => {
    const runId = await start(g([cc(WR, 'wr_429', 'write')], [edge(TRIG, 'next', WR)]))
    const sr = await stepOf(runId, WR)
    expect(sr).toMatchObject({ status: 'waiting', waitReason: 'retry' })
    expect(sr.error).not.toContain('bí mật-máy-chủ')
  })
  test.each(['500', 'drop'])('ghi: %s → INTERRUPTED, không thử lại', async (k) => {
    const runId = await start(g([cc(WR, `wr_${k}`, 'write')], [edge(TRIG, 'next', WR)]))
    const sr = await stepOf(runId, WR)
    expect(sr).toMatchObject({ status: 'failed', errorCode: 'INTERRUPTED' })
    expect(sr.error).not.toContain('bí mật-máy-chủ'); expect(calls).toHaveLength(1)
  })
  test.each([['read', 'rd_err', RD], ['write', 'wr_err', WR]] as const)('%s: máy chủ báo lỗi → CONNECTOR_ERROR lời cố định, chữ máy chủ (cắt 200, đã che) ở đầu ra, lần chạy nhiễm', async (kind, op, id) => {
    const runId = await start(g([cc(id, op, kind)], [edge(TRIG, 'next', id)]))
    const sr = await stepOf(runId, id)
    expect(sr).toMatchObject({ status: 'failed', errorCode: 'CONNECTOR_ERROR' })
    expect(sr.error).not.toContain('kho hết hàng') // lời cố định; chữ máy chủ chỉ ở đầu ra (cột mã hoá)
    expect((await outOf(runId, id))!.server_text).toContain('kho hết hàng'); expect((await outOf(runId, id))!.server_text.length).toBeLessThanOrEqual(201)
    const run = await runOf(runId)
    expect(run.tainted).toBe(true); expect(run.taintSeq).toBe(sr.seq)
    await noToken(runId)
  })
})

test('đồng ý ứng với tham số khác (sig khác) thì CONNECTOR_DENIED, không gọi ra ngoài', async () => {
  const asked = g([cc(WR, 'wr', 'write', { n: '1' })], [edge(TRIG, 'next', WR)])
  const actual = g([cc(WR, 'wr', 'write', { n: '2' })], [edge(TRIG, 'next', WR)])
  const runId = await start(actual, { consent: writesOf(asked).map((w) => ({ key: w.key, sig: w.sig })) })
  expect(await stepOf(runId, WR)).toMatchObject({ status: 'failed', errorCode: 'CONNECTOR_DENIED' })
  expect(calls).toHaveLength(0)
})

describe('sập giữa chừng', () => {
  test('đang ghi → INTERRUPTED; đang đọc → chạy lại', async () => {
    const mk = async (kind: 'read' | 'write') => {
      const graph = g([cc(WR, kind === 'write' ? 'wr' : 'rd', kind)], [edge(TRIG, 'next', WR)])
      const id = `w${++n}-${randomUUID().slice(0, 6)}`
      await db.insert(schema.workflow).values({ id, orgId: 'o1', spaceId: 's1', name: 'Q', draft: graph, createdBy: 'u1', status: 'on', runAs: 'u1' })
      await db.insert(schema.workflowVersion).values({ id: `v-${id}`, orgId: 'o1', spaceId: 's1', workflowId: id, version: 1, graph, publishedBy: 'u1' })
      await db.update(schema.workflow).set({ currentVersionId: `v-${id}` }).where(eq(schema.workflow.id, id))
      // handler treo: bước 'running' và không bao giờ xong, như tiến trình chết giữa chừng
      const hang: StepHandler = { ...real, run: async (ctx) => { const r = await real.run(ctx); if ('call' in r) return { call: () => new Promise(() => {}) as never } ; return r } }
      const e = new WorkflowEngine({ db, master, svc, handlers: { 'connector.call': hang } })
      const r = await e.start({ workflowId: id, mode: 'real', trigger: 'manual', input: {}, tainted: false, runAs: 'u1', consent: writesOf(graph).map((w) => ({ key: w.key, sig: w.sig })), background: true })
      await vi.waitFor(async () => { expect((await stepOf(r.runId, WR))?.status).toBe('running') })
      return r.runId
    }
    const w = await mk('write'); const rd = await mk('read')
    const e2 = new WorkflowEngine({ db, master, svc, handlers: { 'connector.call': wrapped } })
    await e2.recoverStaleSteps(0); await e2.recoverOrphans(0); await e2.idle()
    expect(await stepOf(w, WR)).toMatchObject({ status: 'failed', errorCode: 'INTERRUPTED' }); expect(calls.map((x) => x.name)).not.toContain('wr')
    await vi.waitFor(async () => { await e2.recoverStaleSteps(0); await e2.recoverOrphans(0); await e2.idle(); expect(await stepOf(rd, WR)).toMatchObject({ status: 'succeeded', port: 'done' }) }, { timeout: 15_000 }); expect(calls.map((x) => x.name)).toEqual(['rd'])
  }, 30_000)
})

describe('engine: ghi kết quả hỏng sau việc có tác dụng', () => {
  const big: StepHandler = { kind: 'send.message', run: async () => ({ call: async () => () => ({ port: 'done', output: { x: 1n } }) }) }
  test('bước có tác dụng → INTERRUPTED "chưa rõ đã làm xong chưa"', async () => {
    const runId = await start(g([S(WR, 'send.message', 'Gửi', { to: 'member', userIds: ['u1'], text: 'x' })], [edge(TRIG, 'next', WR)]), { handlers: { 'send.message': big } })
    const sr = await stepOf(runId, WR)
    expect(sr).toMatchObject({ status: 'failed', errorCode: 'INTERRUPTED' }); expect(sr.error).toContain('chưa rõ đã làm xong chưa')
  })
  test('bước chỉ đọc giữ OTHER_ERROR', async () => {
    const h: StepHandler = { kind: 'table.read', run: async () => ({ call: async () => () => ({ port: 'done', output: { x: 1n } }) }) }
    const runId = await start(g([S(WR, 'table.read', 'Đọc', { tableId: 't', match: 'all', filters: [], sort: [], limit: 1, columns: [] })], [edge(TRIG, 'next', WR)]), { handlers: { 'table.read': h } })
    expect(await stepOf(runId, WR)).toMatchObject({ status: 'failed', errorCode: 'OTHER_ERROR' })
  })
})

describe('vòng 1', () => {
  const nullCache = () => db.update(schema.connection).set({ toolsCache: null, toolsFetchedAt: null })
  const warm = async () => { await start(g([cc(RD, 'rd', 'read')], [edge(TRIG, 'next', RD)])) }
  const APR = 's_apr00001'
  const apr = (): Step => S(APR, 'wait.approval', 'Duyệt', { approvers: ['u2', 'u3'], proposal: 'Ghi?' })
  const decide = async (runId: string, userId: string) => {
    const sr = await stepOf(runId, APR)
    const a = await db.transaction((tx) => approvalOfStep(tx, master, sr.id))
    await db.transaction((tx) => decideApproval(tx, master, { id: a!.id, userId, choice: 'approve', proposal: null, now: new Date() }))
    await engine.wake(sr.id, { kind: 'approval', choice: 'approve', proposal: '', by: userId })
    await engine.idle()
  }

  test('C1: pool 4, 8 lần chạy song song không kẹt (run chỉ dùng giao dịch của bước)', async () => {
    await warm()
    const small = createDb(t.ownerUrl, 4)
    try {
      const dSmall = { ...d, db: small.db }
      const e = new WorkflowEngine({ db: small.db, master, svc: { ...svc, connectors: dSmall } as never })
      const graph = g([cc(RD, 'rd', 'read'), cc(WR, 'wr', 'write', { n: '1' })], [edge(TRIG, 'next', RD), edge(RD, 'done', WR)])
      const id = `w${++n}-${randomUUID().slice(0, 6)}`
      await db.insert(schema.workflow).values({ id, orgId: 'o1', spaceId: 's1', name: 'Q', draft: graph, createdBy: 'u1', status: 'on', runAs: 'u1' })
      await db.insert(schema.workflowVersion).values({ id: `v-${id}`, orgId: 'o1', spaceId: 's1', workflowId: id, version: 1, graph, publishedBy: 'u1' })
      await db.update(schema.workflow).set({ currentVersionId: `v-${id}` }).where(eq(schema.workflow.id, id))
      const clean = g([cc(RD, 'rd', 'read')], [edge(TRIG, 'next', RD)])
      const id2 = `w${++n}-${randomUUID().slice(0, 6)}`
      await db.insert(schema.workflow).values({ id: id2, orgId: 'o1', spaceId: 's1', name: 'Q', draft: clean, createdBy: 'u1', status: 'on', runAs: 'u1' })
      await db.insert(schema.workflowVersion).values({ id: `v-${id2}`, orgId: 'o1', spaceId: 's1', workflowId: id2, version: 1, graph: clean, publishedBy: 'u1' })
      await db.update(schema.workflow).set({ currentVersionId: `v-${id2}` }).where(eq(schema.workflow.id, id2))
      const t0 = Date.now()
      const rs = await Promise.all(Array.from({ length: 8 }, () => e.start({ workflowId: id2, mode: 'real', trigger: 'manual', input: {}, tainted: false, runAs: 'u1' })))
      await e.idle()
      expect(Date.now() - t0).toBeLessThan(20_000)
      for (const r of rs) expect((await stepOf(r.runId, RD)).status).toBe('succeeded')
    } finally { await small.pool.end() }
  }, 40_000)

  test('I1: chưa có danh sách thao tác lưu: run không gọi mạng (NEEDS_APPROVAL trước khi nạp); call nạp rồi mới kiểm kind', async () => {
    await nullCache(); lists = 0
    const a = await start(g([cc(WR, 'wr', 'write')], [edge(TRIG, 'next', WR)]), { tainted: true })
    expect(await stepOf(a, WR)).toMatchObject({ errorCode: 'NEEDS_APPROVAL' }); expect(lists).toBe(0)
    await nullCache(); lists = 0
    const b = await start(g([cc(WR, 'wr', 'read')], [edge(TRIG, 'next', WR)]))
    expect(await stepOf(b, WR)).toMatchObject({ status: 'failed', errorCode: 'CONNECTOR_CHANGED' }); expect(calls).toHaveLength(0); expect(lists).toBeGreaterThan(0)
    await nullCache()
    const c = await start(g([cc(WR, 'wr', 'write', { n: 'abc' })], [edge(TRIG, 'next', WR)]))
    expect(await stepOf(c, WR)).toMatchObject({ status: 'failed', errorCode: 'INVALID_VALUE' }); expect(calls).toHaveLength(0)
    expect((await runOf(c)).tainted).toBe(false)
  })

  test('I2 (a): lần chạy bị huỷ giữa run và call → không gửi', async () => {
    await warm(); calls = []
    hook = async (ctx) => { await db.update(schema.workflowRun).set({ status: 'cancelled' }).where(eq(schema.workflowRun.id, ctx.run.id)) }
    try {
      const runId = await start(g([cc(WR, 'wr', 'write', { n: '1' })], [edge(TRIG, 'next', WR)]))
      expect(calls).toHaveLength(0)
      expect((await stepOf(runId, WR)).status).not.toBe('succeeded')
      expect((await runOf(runId)).status).toBe('cancelled')
    } finally { hook = null }
  })
  test('I2 (a2): quá hạn 60 giây từ lúc vào call → không gửi', async () => {
    await warm(); calls = []
    d.sendBudgetMs = -1 // hạn đã qua ngay từ lúc vào call: không phụ thuộc tốc độ máy
    try {
      const runId = await start(g([cc(WR, 'wr', 'write', { n: '1' })], [edge(TRIG, 'next', WR)]))
      expect(calls).toHaveLength(0)
      expect(await stepOf(runId, WR)).toMatchObject({ status: 'waiting', waitReason: 'retry' }) // chắc chưa gửi: thử lại được
      expect((await runOf(runId)).tainted).toBe(false)
    } finally { hook = null; d.sendBudgetMs = undefined }
  })
  test('I2 (b): người duyệt mất quyền giữa run và call → không gửi', async () => {
    await warm()
    const graph = g([cc(RD, 'rd', 'read'), apr(), cc(WR, 'wr', 'write', { n: '1' })], [edge(TRIG, 'next', RD), edge(RD, 'done', APR), edge(APR, 'approve', WR)])
    const runId = await start(graph)
    calls = []
    hook = async () => { await db.delete(schema.spaceMember).where(eq(schema.spaceMember.userId, 'u3')) }
    try {
      await decide(runId, 'u3')
      expect(calls.map((x) => x.name)).not.toContain('wr')
      expect(await stepOf(runId, WR)).toMatchObject({ status: 'failed', errorCode: 'NEEDS_APPROVAL' })
    } finally { hook = null }
  })
  test('luật chặn hoặc kind đổi giữa run và call → không gửi', async () => {
    await warm(); calls = []
    hook = async () => { await db.insert(schema.approvalRule).values({ orgId: 'o1', spaceId: 's1', botId: null, effect: 'block', tool: 'use_tool', pattern: 'cn-mcp:wr', createdBy: 'u1' }) }
    try {
      const a = await start(g([cc(WR, 'wr', 'write', { n: '1' })], [edge(TRIG, 'next', WR)]))
      expect(await stepOf(a, WR)).toMatchObject({ status: 'failed', errorCode: 'CONNECTOR_DENIED' }); expect(calls).toHaveLength(0)
    } finally { hook = null; await db.delete(schema.approvalRule) }
    // đọc đổi thành ghi: bỏ readOnlyHint của rd trong bản lưu giữa run và call
    await warm(); calls = []
    hook = async () => {
      for (const row of await db.select({ id: schema.connection.id, cache: schema.connection.toolsCache }).from(schema.connection).where(eq(schema.connection.connectorId, 'cn-mcp'))) {
        const cache = row.cache as { tools: Array<{ name: string; kind: string }> } | null
        if (!cache) continue
        await db.update(schema.connection).set({ toolsCache: { ...cache, tools: cache.tools.map((x) => (x.name === 'rd' ? { ...x, kind: 'write' } : x)) } as never }).where(eq(schema.connection.id, row.id))
      }
    }
    try {
      const b = await start(g([cc(RD, 'rd', 'read')], [edge(TRIG, 'next', RD)]))
      expect(await stepOf(b, RD)).toMatchObject({ status: 'failed', errorCode: 'CONNECTOR_CHANGED' }); expect(calls).toHaveLength(0)
    } finally { hook = null; await nullCache() }
  })

  test('I3: JSON-RPC lỗi trong HTTP 200: protocol (-32602) của ghi là từ chối; mã khác là INTERRUPTED; đọc không thử lại', async () => {
    const a = await start(g([cc(WR, 'wr_rpc', 'write')], [edge(TRIG, 'next', WR)]))
    expect(await stepOf(a, WR)).toMatchObject({ status: 'failed', errorCode: 'CONNECTOR_ERROR' })
    const b = await start(g([cc(WR, 'wr_rpcx', 'write')], [edge(TRIG, 'next', WR)]))
    expect(await stepOf(b, WR)).toMatchObject({ status: 'failed', errorCode: 'INTERRUPTED' })
    const c = await start(g([cc(RD, 'rd_rpcx', 'read')], [edge(TRIG, 'next', RD)]))
    expect(await stepOf(c, RD)).toMatchObject({ status: 'failed', errorCode: 'CONNECTOR_ERROR' })
    for (const r of [a, b, c]) expect((await stepOf(r, r === c ? RD : WR)).error).not.toContain('bí mật-rpc')
  })

  test('I3/OpenAPI: đọc, ghi ép số, tham số header sai là INVALID_VALUE không thử lại; 429 ghi thử lại', async () => {
    const rest = (id: string, op: string, kind: 'read' | 'write', args: Record<string, unknown> = {}) => cc(id, op, kind, args, { connectorId: 'cn-rest' })
    const a = await start(g([rest(RD, 'tra', 'read')], [edge(TRIG, 'next', RD)]))
    expect((await stepOf(a, RD)).status).toBe('succeeded'); expect((await runOf(a)).tainted).toBe(true)
    const b = await start(g([rest(WR, 'tao', 'write', { body: { n: 1 } })], [edge(TRIG, 'next', WR)]))
    expect((await stepOf(b, WR)).status).toBe('succeeded')
    const c = await start(g([rest(RD, 'tra', 'read', { h: 'ký tự 世' })], [edge(TRIG, 'next', RD)]))
    expect(await stepOf(c, RD)).toMatchObject({ status: 'failed', errorCode: 'INVALID_VALUE' })
    api.reply(() => ({ status: 429, body: 'qua tai bí mật-api' }))
    const e = await start(g([rest(WR, 'tao', 'write', { body: { n: 1 } })], [edge(TRIG, 'next', WR)]))
    expect(await stepOf(e, WR)).toMatchObject({ status: 'waiting', waitReason: 'retry' })
    api.reply(() => ({ status: 500, body: 'hỏng bí mật-api' }))
    const f = await start(g([rest(WR, 'tao', 'write', { body: { n: 1 } })], [edge(TRIG, 'next', WR)]))
    expect(await stepOf(f, WR)).toMatchObject({ status: 'failed', errorCode: 'INTERRUPTED' })
    api.reply(() => ({ status: 400, body: 'sai dữ liệu bí mật-api' }))
    const h = await start(g([rest(WR, 'tao', 'write', { body: { n: 1 } })], [edge(TRIG, 'next', WR)]))
    const sh = await stepOf(h, WR)
    expect(sh).toMatchObject({ status: 'failed', errorCode: 'CONNECTOR_ERROR' }); expect(sh.error).not.toContain('bí mật-api')
    expect((await outOf(h, WR))!.server_text).toContain('bí mật-api')
  })

  test('shared (chỉ đọc): đọc qua kết nối dùng chung chạy được, token chung không lưu', async () => {
    const step = cc(RD, 'rd', 'read', {}, { connectorId: 'cn-sh', via: { kind: 'shared', connectionId: sharedR } })
    const runId = await start(g([step], [edge(TRIG, 'next', RD)]))
    expect((await stepOf(runId, RD)).status).toBe('succeeded')
    await noToken(runId)
  })

  test('I4: lỗi CONNECTOR_ERROR qua cổng error mang server_text ở đầu ra; lời lỗi cố định', async () => {
    const LOI = 's_loi00001'
    const runId = await start(g([cc(WR, 'wr_err', 'write'), S(LOI, 'send.message', 'Báo', { to: 'member', userIds: ['u1'], text: 'lỗi' })], [edge(TRIG, 'next', WR), edge(WR, 'error', LOI)]))
    const out = await outOf(runId, WR)
    expect(out).toMatchObject({ error_code: 'CONNECTOR_ERROR' }); expect(out!.server_text).toContain('kho hết hàng'); expect(out!.error).not.toContain('kho hết hàng')
  })

  test('engine: failStep spread err.output trước error_code/error (output không đè được)', async () => {
    const LOI = 's_loi00002'
    const h: StepHandler = { kind: 'send.message', run: async () => ({ error: { code: 'CHANNEL_ERROR', message: 'LỜI THẬT', output: { error: 'giả', error_code: 'GIẢ', extra: 1 } } }) }
    const runId = await start(g([S(WR, 'send.message', 'Gửi', { to: 'member', userIds: ['u1'], text: 'x' }), S(LOI, 'send.message', 'Báo', { to: 'member', userIds: ['u1'], text: 'l' })], [edge(TRIG, 'next', WR), edge(WR, 'error', LOI)]), { handlers: { 'send.message': h } })
    expect(await outOf(runId, WR)).toMatchObject({ error_code: 'CHANNEL_ERROR', error: 'LỜI THẬT', extra: 1 })
  })

  test('engine: bước chỉ đọc khai pure (wait.email pha đọc) ghi hỏng giữ OTHER_ERROR', async () => {
    const h: StepHandler = { kind: 'wait.email', run: async () => ({ call: Object.assign(async () => () => ({ port: 'replied', output: { x: 1n } }), { pure: true }) }) as never }
    const runId = await start(g([S(WR, 'wait.email', 'Chờ', { to: 'a@b.vn', subject: 's', body: 'b', hours: 1 })], [edge(TRIG, 'next', WR)]), { handlers: { 'wait.email': h } })
    expect(await stepOf(runId, WR)).toMatchObject({ status: 'failed', errorCode: 'OTHER_ERROR' })
  })
})

describe('vòng 2: lỗi tạm thật phải thử lại', () => {
  const setNet = (patch: Record<string, unknown>) => { d.net = { ...d.net, ...patch } as never }
  const retries = async (graphOf: (kind: 'read' | 'write') => Graph, why: string) => {
    for (const kind of ['read', 'write'] as const) {
      const runId = await start(graphOf(kind))
      const sr = await stepOf(runId, kind === 'read' ? RD : WR)
      expect(sr, `${why} (${kind})`).toMatchObject({ status: 'waiting', waitReason: 'retry' })
      expect(sr.error).not.toContain('bí mật')
      expect((await runOf(runId)).tainted).toBe(false); expect(calls).toHaveLength(0)
    }
  }
  const mcp = (kind: 'read' | 'write') => g([cc(kind === 'read' ? RD : WR, kind === 'read' ? 'rd' : 'wr', kind, {}, kind === 'write' ? {} : {})], [edge(TRIG, 'next', kind === 'read' ? RD : WR)])
  const warmCache = async () => { await start(g([cc(RD, 'rd', 'read')], [edge(TRIG, 'next', RD)])); calls = [] }

  test.each([503, 429])('MCP: HTTP %i ở initialize → thử lại (chắc chưa gửi)', async (code) => {
    await warmCache(); srvMode = { init: code }
    await retries(mcp, `initialize ${code}`)
  })
  test('MCP: HTTP 503 ở tools/list (chưa có bản lưu) → thử lại', async () => {
    await db.update(schema.connection).set({ toolsCache: null, toolsFetchedAt: null }); srvMode = { list: 503 }
    await retries(mcp, 'tools/list 503')
  })
  test('MCP: máy chủ treo ở initialize, hạn ngắn → thử lại', async () => {
    await warmCache(); srvMode = { init: 'hang' }
    const old = d.net; setNet({ timeoutMs: 300 })
    try { await retries(mcp, 'init treo') } finally { d.net = old }
  })
  test('MCP: lookup ném lỗi (ENOTFOUND) → thử lại', async () => {
    await warmCache()
    mcpLookup = async () => { throw Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' }) }
    await retries(mcp, 'lookup ném')
  })
  test('MCP: máy chủ treo SAU khi đã gửi tools/call: đọc thử lại, ghi INTERRUPTED', async () => {
    await warmCache()
    const old = d.net; setNet({ timeoutMs: 300 })
    // dùng tool rd_drop/wr_drop đã đứt kết nối sau khi nhận: ghi không bao giờ thử lại
    try {
      const w = await start(g([cc(WR, 'wr_drop', 'write')], [edge(TRIG, 'next', WR)]))
      expect(await stepOf(w, WR)).toMatchObject({ status: 'failed', errorCode: 'INTERRUPTED' })
      const r = await start(g([cc(RD, 'rd_drop', 'read')], [edge(TRIG, 'next', RD)]))
      expect(await stepOf(r, RD)).toMatchObject({ status: 'waiting', waitReason: 'retry' })
    } finally { d.net = old }
  })
  const rest = (kind: 'read' | 'write') => g([cc(kind === 'read' ? RD : WR, kind === 'read' ? 'tra' : 'tao', kind, kind === 'write' ? { body: { n: 1 } } : {}, { connectorId: 'cn-rest' })], [edge(TRIG, 'next', kind === 'read' ? RD : WR)])
  test('API: lookup ném lỗi (DNS không phân giải) → thử lại', async () => {
    apiLookup = async () => { throw new Error('ENOTFOUND') }
    await retries(rest, 'API DNS')
    expect(api.calls).toHaveLength(0)
  })
  test('API: địa chỉ bị chính sách chặn thật vẫn CONNECTOR_DENIED, không thử lại', async () => {
    apiLookup = async () => ['10.0.0.9']
    for (const kind of ['read', 'write'] as const) {
      const runId = await start(rest(kind))
      expect(await stepOf(runId, kind === 'read' ? RD : WR)).toMatchObject({ status: 'failed', errorCode: 'CONNECTOR_DENIED' })
    }
    expect(api.calls).toHaveLength(0)
  })
  test('beforeSend hỏng (lỗi DB) ở nguồn API → phase before, không gửi', async () => {
    const { invokeOp, targetFor } = await import('../src/connectors/invoke.ts')
    const r = await targetFor(db, { orgId: 'o1', spaceId: 's1', userId: 'u1', connectorId: 'cn-rest', via: { kind: 'mine' } })
    if (!r.ok) throw new Error('target')
    const res = await invokeOp(d, r.target, 'tra', {}, { expectKind: 'read', beforeSend: async () => { throw new Error('db down') } })
    expect(res).toMatchObject({ ok: false, phase: 'before' }); expect(api.calls).toHaveLength(0)
  })
})
