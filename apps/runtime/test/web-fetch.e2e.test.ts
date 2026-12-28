// web_fetch thật qua runner dsh: tool giữ nguyên tên, mô tả, tham số của dsh; việc tải đi qua runtime với luật egress của aris.
import { mkdtempSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, startMockGateway, type MockGateway, type RecordedRequest, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, runMigrations, schema, seal, type Db } from '@aris/db'
import { isBlockedIp } from '@aris/contracts/model-egress'
import { startRuntime, type Runtime } from '../src/index.ts'
import { privateSession } from '../src/session-key.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>, rt: Runtime, mock: MockGateway
/** `pub`: trang "công khai" ở ::1 (chỉ test này cho phép). `inner`: máy chủ ở 127.0.0.1 đóng vai dịch vụ nội bộ của aris, đếm kết nối. */
let pub: Server, pubPort: number, inner: Server, innerPort: number
let conns = 0
let seq = 0, runSeq = 0

const said = (text: string) => (r: RecordedRequest) => r.lastRole === 'user' && r.lastUserText === text
const until = (f: () => boolean | Promise<boolean>, timeout = 60_000) => vi.waitFor(async () => expect(await f()).toBe(true), { timeout, interval: 100 })
const systemOf = (r: RecordedRequest) => r.messages.filter((m) => m.role === 'system' || m.role === 'developer').map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n')
const textOf = (m: { content: unknown }) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))

async function mkBot() {
  const n = ++seq
  const botId = `b${n}`, threadId = `th${n}`, name = `Bot${n}`
  await db.insert(schema.bot).values({ id: botId, orgId: 'o1', spaceId: 's1', ownerId: 'u1', name, instructions: 'x', modelProvider: 'c1', modelId: 'mock-a' })
  await db.insert(schema.thread).values({ id: threadId, orgId: 'o1', spaceId: 's1', botId })
  return { botId, threadId, name }
}
const statusOf = async (id: string) => (await db.select().from(schema.run).where(eq(schema.run.id, id)))[0]?.status
async function turn(b: Awaited<ReturnType<typeof mkBot>>, text: string) {
  const id = `r${++runSeq}`
  await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: b.threadId, botId: b.botId })
  await rt.supervisor.prompt({ botId: privateSession(b.botId), runId: id, text, mode: 'followup' })
  await until(async () => (await statusOf(id)) === 'completed')
}
/** Kết quả tool web_fetch mà model nhận ở request ngay sau lời gọi. */
const toolResultOf = (b: { name: string }) => {
  const r = mock.requests.filter((x) => systemOf(x).includes(`Bạn là ${b.name},`) && x.lastRole === 'tool').at(-1)
  return r ? textOf(r.messages.filter((m) => m.role === 'tool').at(-1)!) : ''
}

beforeAll(async () => {
  const handler = (req: { url?: string }, res: import('node:http').ServerResponse) => {
    if (req.url === '/redir') { res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data/' }); res.end(); return }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end('<html><body><h1>TIEU-DE-CONG-KHAI</h1><p>Đoạn <a href="/x">liên kết</a></p></body></html>')
  }
  pub = createServer(handler)
  inner = createServer(handler)
  inner.on('connection', () => { conns++ })
  await new Promise<void>((r) => pub.listen(0, '::1', () => r()))
  await new Promise<void>((r) => inner.listen(0, '127.0.0.1', () => r()))
  pubPort = (pub.address() as AddressInfo).port
  innerPort = (inner.address() as AddressInfo).port

  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  mock = await startMockGateway()
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.modelCredential).values({ id: 'c1', orgId: 'o1', ownerId: 'u1', label: 'Mock', baseUrl: mock.url, apiKey: seal(master, 'sk', 'model_credential:c1'), models: ['mock-a'] })
  // Chỉ trang.test.vn được coi là công khai (DNS giả về ::1, chỉ test này mở riêng ::1); mọi địa chỉ khác, kể cả 127.0.0.1, theo luật chặn thật.
  rt = await startRuntime({ db, master, dataDir: mkdtempSync(join(tmpdir(), 'aris-webfetch-')), gatewayUrl: mock.url, internalSecret: 'bi-mat', routineTickMs: 3_600_000,
    testing: { webNet: { lookup: async (h) => (h === 'trang.test.vn' ? ['::1'] : ['93.184.216.34']), ports: [pubPort, innerPort, 80, 443], isBlocked: (ip) => ip !== '::1' && isBlockedIp(ip) } } })
})
afterAll(async () => { await rt?.close(); await mock?.close(); await end?.(); await t?.drop(); for (const s of [pub, inner]) { s?.closeAllConnections(); s?.close() } })

test('web_fetch giữ đúng tên, mô tả và tham số của dsh (phần đầu cache không đổi)', async () => {
  const b = await mkBot()
  await turn(b, 'chào')
  const r = mock.requests.filter((x) => systemOf(x).includes(`Bạn là ${b.name},`)).at(-1)!
  expect(r.toolNames).toContain('web_fetch')
  const tool = (r.body.tools as Array<{ function: { name: string } }>).find((x) => x.function.name === 'web_fetch')
  expect(tool).toEqual({ type: 'function', function: {
    name: 'web_fetch', description: 'Fetch the content of a specific HTTP(S) URL and return it decoded to text.',
    parameters: expect.objectContaining({ type: 'object', properties: { url: { type: 'string', description: 'The HTTP(S) URL to fetch.' } }, required: ['url'] }),
  } })
}, 120_000)

test('web_fetch tới 127.0.0.1 (máy chủ aris): bị từ chối, không có kết nối nào', async () => {
  const b = await mkBot()
  mock.script({ when: said('đọc máy nội bộ'), reply: { toolCall: { name: 'web_fetch', args: { url: `http://127.0.0.1:${innerPort}/` } } } })
  const before = conns
  await turn(b, 'đọc máy nội bộ')
  expect(toolResultOf(b)).toContain('WEB_BLOCKED_URL')
  expect(toolResultOf(b)).not.toContain('TIEU-DE-CONG-KHAI')
  expect(conns).toBe(before)
}, 120_000)

test('web_fetch tới metadata đám mây và redirect sang đó: bị từ chối', async () => {
  const b = await mkBot()
  mock.script({ when: said('đọc metadata'), reply: { toolCall: { name: 'web_fetch', args: { url: 'http://169.254.169.254/latest/meta-data/' } } } })
  await turn(b, 'đọc metadata')
  expect(toolResultOf(b)).toContain('WEB_BLOCKED_URL')
  const b2 = await mkBot()
  mock.script({ when: said('theo redirect'), reply: { toolCall: { name: 'web_fetch', args: { url: `http://trang.test.vn:${pubPort}/redir` } } } })
  await turn(b2, 'theo redirect')
  expect(toolResultOf(b2)).toContain('WEB_REDIRECT_BLOCKED')
}, 120_000)

test('web_fetch tới trang công khai: trả markdown do dsh đổi từ html', async () => {
  const b = await mkBot()
  mock.script({ when: said('đọc trang công khai'), reply: { toolCall: { name: 'web_fetch', args: { url: `http://trang.test.vn:${pubPort}/bai` } } } })
  await turn(b, 'đọc trang công khai')
  const out = toolResultOf(b)
  expect(out).toContain('# TIEU-DE-CONG-KHAI')
  expect(out).not.toContain('<h1>')
}, 120_000)
