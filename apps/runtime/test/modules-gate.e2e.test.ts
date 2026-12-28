// Lớp Module ở runtime: cổng lời gọi và route modules-changed. Mỗi test dùng một bot riêng.
import { mkdtempSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, startMockGateway, type MockGateway, type RecordedRequest, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, runMigrations, schema, seal, type Db } from '@aris/db'
import { startRuntime, type Runtime } from '../src/index.ts'
import { privateSession } from '../src/session-key.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>, rt: Runtime, mock: MockGateway
let seq = 0, runSeq = 0

const said = (text: string) => (r: RecordedRequest) => r.lastRole === 'user' && r.lastUserText === text
const until = (f: () => boolean | Promise<boolean>, timeout = 60_000) => vi.waitFor(async () => expect(await f()).toBe(true), { timeout, interval: 100 })

async function mkBot(instructions = 'CHI-DAN-GOC') {
  const n = ++seq
  const botId = `b${n}`, threadId = `th${n}`, name = `Bot${n}`
  await db.insert(schema.bot).values({ id: botId, orgId: 'o1', spaceId: 's1', ownerId: 'u1', name, instructions, modelProvider: 'c1', modelId: 'mock-a' })
  await db.insert(schema.thread).values({ id: threadId, orgId: 'o1', spaceId: 's1', botId, userId: 'u1' })
  return { botId, threadId, name }
}
type TBot = Awaited<ReturnType<typeof mkBot>>

const statusOf = async (id: string) => (await db.select().from(schema.run).where(eq(schema.run.id, id)))[0]?.status
/** Gửi một lượt, không chờ xong. */
async function send(b: TBot, text: string, userId?: string) {
  const id = `r${++runSeq}`
  await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: b.threadId, botId: b.botId, ...(userId ? { userId } : {}) })
  await rt.supervisor.prompt({ botId: privateSession(b.botId), runId: id, text, mode: 'followup' })
  return id
}
/** Gửi một lượt rồi chờ run xong. */
async function turn(b: TBot, text: string, userId?: string) {
  const id = await send(b, text, userId)
  await until(async () => (await statusOf(id)) === 'completed')
}

const systemOf = (r: RecordedRequest) => r.messages.filter((m) => m.role === 'system' || m.role === 'developer').map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n')
const textOf = (m: { content: unknown }) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))
/** Request của một bot, theo thứ tự gửi. */
const reqsOf = (b: TBot) => mock.requests.filter((r) => systemOf(r).includes(`Bạn là ${b.name},`))

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  mock = await startMockGateway()
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.member).values({ id: 'm1', organizationId: 'o1', userId: 'u1', role: 'owner' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' })
  await db.insert(schema.modelCredential).values({ id: 'c1', orgId: 'o1', ownerId: 'u1', label: 'Mock', baseUrl: mock.url, apiKey: seal(master, 'sk', 'model_credential:c1'), models: ['mock-a'] })
  rt = await startRuntime({ db, master, dataDir: mkdtempSync(join(tmpdir(), 'aris-modgate-')), gatewayUrl: mock.url, internalSecret: 'bi-mat', routineTickMs: 3_600_000 })
})
afterAll(async () => { await rt?.close(); await mock?.close(); await end(); await t?.drop() })


test('module tắt giữa phiên: lời gọi tool của module bị runtime chặn dù bridge còn hiện tool', async () => {
  const b = await mkBot()
  // Mở phiên trước, rồi tắt chỉ ở DB và đệm runtime, không báo bridge: bridge còn hiện list_tables (cả sau Task 7),
  // nên lời gọi tới được runtime và phải bị cổng chặn.
  await turn(b, 'mở phiên')
  await db.insert(schema.botModule).values({ botId: b.botId, orgId: 'o1', spaceId: 's1', moduleKey: 'tables', enabled: false })
  rt.modules.invalidate('o1')
  mock.script({ when: said('liệt kê bảng'), reply: { toolCall: { name: 'list_tables', args: {} } } })
  await turn(b, 'liệt kê bảng')
  const result = reqsOf(b).at(-1)!.messages.filter((m) => m.role === 'tool').map(textOf).join('\n')
  // Bridge gọi approval.check trước mọi tool, nên lời gọi bị chặn ngay ở đó (nhánh verdict deny); nhánh ok:false trần chỉ có unit test phủ.
  expect(result).toContain('Module Bảng dữ liệu đang tắt cho bot này.')
  expect(result).not.toContain('Chưa kiểm được quyền')
}, 120_000)

test('approval.check của tool module tắt: bridge nhận verdict deny có lời của module', async () => {
  const b = await mkBot()
  await turn(b, 'mở phiên')
  await db.insert(schema.botModule).values({ botId: b.botId, orgId: 'o1', spaceId: 's1', moduleKey: 'tables', enabled: false })
  rt.modules.invalidate('o1')
  mock.script({ when: said('tạo bảng khách'), reply: { toolCall: { name: 'create_table', args: { name: 'Khách', columns: [{ name: 'Tên', type: 'text' }] } } } })
  await turn(b, 'tạo bảng khách')
  const result = reqsOf(b).at(-1)!.messages.filter((m) => m.role === 'tool').map(textOf).join('\n')
  expect(result).toContain('Module Bảng dữ liệu đang tắt cho bot này.')
  expect(result).not.toContain('Chưa kiểm được quyền')
}, 120_000)

test('route modules-changed: xoá đệm module của công ty', async () => {
  const b = await mkBot()
  expect((await rt.modules.bot(b.botId)).has('kb')).toBe(true) // nạp đệm
  await db.insert(schema.botModule).values({ botId: b.botId, orgId: 'o1', spaceId: 's1', moduleKey: 'kb', enabled: false })
  const r = await fetch(`${rt.internalUrl}/internal/modules-changed`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-aris-internal': 'bi-mat' }, body: JSON.stringify({ orgId: 'o1' }) })
  expect(r.status).toBe(200)
  expect((await rt.modules.bot(b.botId)).has('kb')).toBe(false) // chưa hết ttl 5 giây mà đã thấy: đệm bị xoá
}, 120_000)
