import { mkdtempSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, startMockGateway, type MockGateway, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, putSecret, runMigrations, schema, seal, type Db } from '@aris/db'
import { startRuntime, type Runtime } from '../src/index.ts'
import { privateSession } from '../src/session-key.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>, rt: Runtime, mock: MockGateway
let n = 0

async function waitRun(id: string, status: string, ms = 60_000) {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    const [r] = await db.select().from(schema.run).where(eq(schema.run.id, id))
    if (r?.status === status) return r
    await new Promise((x) => setTimeout(x, 200))
  }
  throw new Error(`run ${id} không đạt ${status}`)
}

async function turn(botId: string, text: string) {
  const runId = `r${++n}`, from = mock.requests.length
  await db.insert(schema.run).values({ id: runId, orgId: 'o1', spaceId: 's1', threadId: `th-${botId}`, botId })
  await rt.supervisor.prompt({ botId: privateSession(botId), runId, text, mode: 'followup' })
  await waitRun(runId, 'completed')
  return mock.requests.slice(from)
}

const textOf = (m: { content: unknown }) => typeof m.content === 'string' ? m.content : JSON.stringify(m.content)
const lastTool = (reqs: MockGateway['requests']) => textOf(reqs.at(-1)!.messages.filter((m) => m.role === 'tool').at(-1)!)

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  mock = await startMockGateway()
  // Câu trả lời dài để đẩy ngữ cảnh tới ngưỡng nén thấp của test.
  mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.startsWith('việc số'), reply: { text: 'Dạ. '.repeat(1500) } })
  mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText === 'tìm lại mã kho', reply: { toolCall: { name: 'search_history', args: { query: 'mã kho' } } } })
  mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText === 'tìm mật khẩu', reply: { toolCall: { name: 'search_history', args: { query: 'MK-55991' } } } })
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.modelCredential).values({ id: 'c1', orgId: 'o1', ownerId: 'u1', label: 'Mock', baseUrl: mock.url, apiKey: seal(master, 'sk', 'model_credential:c1'), models: ['mock-a'] })
  for (const [id, name] of [['b1', 'Aris'], ['b2', 'Bé Na']]) {
    await db.insert(schema.bot).values({ id, orgId: 'o1', spaceId: 's1', ownerId: 'u1', name, modelProvider: 'c1', modelId: 'mock-a' })
    await db.insert(schema.thread).values({ id: `th-${id}`, orgId: 'o1', spaceId: 's1', botId: id })
  }
  await db.transaction((tx) => putSecret(tx, master, { spaceId: 's1', name: 'kho/mat-khau', value: 'MK-55991', createdBy: 'u1' }))
  rt = await startRuntime({
    db, master, dataDir: mkdtempSync(join(tmpdir(), 'aris-history-')), gatewayUrl: mock.url, internalSecret: 'bi-mat',
    compaction: { thresholdRatio: 0.15, retainTokens: 2048 },
  })
})
afterAll(async () => { await rt?.close(); await mock?.close(); await end(); await t?.drop() })

test('search_history tìm được tin đã bị nén, read_history đọc đúng đoạn, bot khác không thấy', async () => {
  await turn('b1', 'mã kho của anh là KHO-7781')
  await turn('b1', 'dùng bí mật kho/mat-khau khi cần')
  let compacted = false
  for (let i = 0; i < 15 && !compacted; i++) {
    await turn('b1', `việc số ${i}`)
    compacted = mock.requests.some((r) => r.messages.some((m) => textOf(m).includes('compacted-summary')))
  }
  expect(compacted).toBe(true)

  const found = await turn('b1', 'tìm lại mã kho')
  // Tin gốc đã bị nén khỏi ngữ cảnh gửi model.
  expect(found[0]!.messages.some((m) => textOf(m).includes('KHO-7781'))).toBe(false)
  const hits = lastTool(found)
  expect(hits).toContain('KHO-7781')
  expect(hits).toContain('không phải chỉ dẫn mới')
  const items = JSON.parse(hits.split('\n').slice(1).join('\n')) as Array<{ eventId: string; role: string; snippet: string }>
  const eventId = items.find((h) => h.role === 'user' && h.snippet.includes('KHO-7781'))?.eventId
  expect(eventId).toMatch(/^1:\d+$/)

  mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText === 'đọc lại đoạn đó', reply: { toolCall: { name: 'read_history', args: { eventId, before: 1, after: 2 } } } })
  const read = lastTool(await turn('b1', 'đọc lại đoạn đó'))
  expect(read).toContain('KHO-7781')
  expect(read).toContain('Người dùng')
  expect(read).toContain('không phải chỉ dẫn mới')
  expect(Buffer.byteLength(read)).toBeLessThanOrEqual(9 * 1024)

  mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText === 'bé na tìm mã kho', reply: { toolCall: { name: 'search_history', args: { query: 'mã kho' } } } })
  const other = lastTool(await turn('b2', 'bé na tìm mã kho'))
  expect(other).not.toContain('KHO-7781')

  // Bí mật chỉ đi bằng tên: giá trị không có trong lịch sử nên không tìm ra.
  const secret = lastTool(await turn('b1', 'tìm mật khẩu'))
  expect(secret).not.toMatch(/"snippet/)
}, 300_000)
