import { mkdtempSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, startMockGateway, type MockGateway, type RecordedRequest, type TestDatabase } from '@aris/testkit'
import { appendMessage, createDb, listEvents, listMessages, newWrappedSpaceKey, putSecret, runMigrations, schema, seal, type Db } from '@aris/db'
import { startRuntime, type Runtime } from '../src/index.ts'
import { handBin } from './hand-bin.ts'
import { sessionText } from './helpers/session-text.ts'
import { privateSession } from '../src/session-key.ts'

const master = randomBytes(32)
const VALUE = `LEAK-${randomBytes(8).toString('hex')}`
const OTHER = `OTHER-${randomBytes(8).toString('hex')}`
const half = VALUE.length >> 1
const b64 = (s: string) => Buffer.from(s).toString('base64')
let t: TestDatabase, db: Db, end: () => Promise<void>, rt: Runtime, mock: MockGateway, dataDir: string

async function waitRun(id: string, status: string, ms = 60_000) {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    const [r] = await db.select().from(schema.run).where(eq(schema.run.id, id))
    if (r?.status === status) return r
    await new Promise((x) => setTimeout(x, 100))
  }
  throw new Error(`run ${id} không đạt ${status}`)
}
const prompt = async (id: string, text: string) => {
  await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  await db.transaction((tx) => appendMessage(tx, master, { threadId: 'th1', role: 'user', blocks: [{ type: 'text', text }], runId: id, authorId: 'u1' }))
  await rt.supervisor.prompt({ botId: privateSession('b1'), runId: id, text, mode: 'followup' })
}
const leaked = (s: string) => [VALUE, b64(VALUE).slice(0, 20), encodeURIComponent(VALUE)].filter((f) => s.includes(f))

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  mock = await startMockGateway()
  const said = (text: string) => (r: RecordedRequest) => r.lastRole === 'user' && r.lastUserText === text
  // Lệnh ghép chuỗi để tham số không chứa giá trị, chỉ output có.
  const cmd = `echo ${VALUE.slice(0, half)}""${VALUE.slice(half)}; printf %s ${VALUE.slice(0, half)}""${VALUE.slice(half)} | base64`
  mock.script({ when: said('in bí mật'), reply: { toolCall: { name: 'shell', args: { command: cmd } } } })
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.modelCredential).values({ id: 'c1', orgId: 'o1', ownerId: 'u1', label: 'Mock', baseUrl: mock.url, apiKey: seal(master, 'sk', 'model_credential:c1'), models: ['mock-a'] })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris', modelProvider: 'c1', modelId: 'mock-a', approvalMode: 'never' })
  await db.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1' })
  await db.transaction((tx) => putSecret(tx, master, { spaceId: 's1', name: 'api-key', value: VALUE, createdBy: 'u1' }))
  await db.insert(schema.bot).values({ id: 'b2', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Khác', modelProvider: 'c1', modelId: 'mock-a' })
  await db.transaction((tx) => putSecret(tx, master, { spaceId: 's1', name: 'cua-b2', value: OTHER, createdBy: 'u1', botId: 'b2', kind: 'env', envName: 'X' }))
  dataDir = mkdtempSync(join(tmpdir(), 'aris-redact-'))
  rt = await startRuntime({ db, master, dataDir, gatewayUrl: mock.url, internalSecret: 'bi-mat', computers: { provider: 'process', handListen: '127.0.0.1:0', handBin: handBin() } })
})
afterAll(async () => { await rt?.close(); await mock?.close(); await end(); await t?.drop() })

test('output tool chứa bí mật: model và session log chỉ thấy [bí mật: tên]', async () => {
  await prompt('r1', 'in bí mật')
  await waitRun('r1', 'completed')
  const tools = JSON.stringify(mock.requests.flatMap((r) => r.messages.filter((m) => m.role === 'tool').map((m) => m.content)))
  expect(tools).toContain('[bí mật: api-key]')
  expect(leaked(tools)).toEqual([])
  const ses = sessionText(join(dataDir, 'runners'))
  expect(ses).toContain('[bí mật: api-key]')
  expect(leaked(ses)).toEqual([])
  const ev = await db.transaction((tx) => listEvents(tx, master, { threadId: 'th1', afterSeq: 0, limit: 500 }))
  expect(leaked(JSON.stringify(ev))).toEqual([])
})

test('người dùng tự gõ bí mật: bản vào model đã che, message anh xem vẫn nguyên', async () => {
  await prompt('r2', `token của anh là ${VALUE} nhé`)
  await waitRun('r2', 'completed')
  const seen = mock.requests.at(-1)!
  expect(seen.lastUserText).toContain('[bí mật: api-key]')
  expect(leaked(JSON.stringify(mock.requests))).toEqual([])
  const ses = sessionText(join(dataDir, 'runners'))
  expect(ses).toContain('token của anh là [bí mật: api-key] nhé')
  expect(leaked(ses)).toEqual([])
  const msgs = await db.transaction((tx) => listMessages(tx, master, { threadId: 'th1' }))
  expect(JSON.stringify(msgs.filter((m) => m.role === 'user'))).toContain(VALUE)
})

test('output tool che cả bí mật gắn bot khác trong space (bot có thể đọc được trên máy chung)', async () => {
  const r = await rt.redactors.forBot('b1')
  expect(r(`x ${OTHER} y`)).toBe('x [bí mật: cua-b2] y')
})
