// Đổi chỉ dẫn rồi nén: phần đầu của session sau nén nhận bản mới (NC2 mục C, ghim persona thả khi nén).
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
let runSeq = 0
const systemOf = (r: RecordedRequest) => r.messages.filter((m) => m.role === 'system' || m.role === 'developer').map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n')
const textOf = (m: { content: unknown }) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  mock = await startMockGateway()
  mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.startsWith('việc số'), reply: { text: 'Dạ. '.repeat(1500) } })
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.modelCredential).values({ id: 'c1', orgId: 'o1', ownerId: 'u1', label: 'Mock', baseUrl: mock.url, apiKey: seal(master, 'sk', 'model_credential:c1'), models: ['mock-a'] })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'BotNen', instructions: 'CHI-DAN-CU', modelProvider: 'c1', modelId: 'mock-a' })
  await db.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1' })
  rt = await startRuntime({ db, master, dataDir: mkdtempSync(join(tmpdir(), 'aris-persona-')), gatewayUrl: mock.url, internalSecret: 'bi-mat', routineTickMs: 3_600_000, compaction: { thresholdRatio: 0.15, retainTokens: 2048 } })
})
afterAll(async () => { await rt?.close(); await mock?.close(); await end(); await t?.drop() })

async function turn(text: string) {
  const id = `r${++runSeq}`
  await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  await rt.supervisor.prompt({ botId: privateSession('b1'), runId: id, text, mode: 'followup' })
  await vi.waitFor(async () => expect((await db.select().from(schema.run).where(eq(schema.run.id, id)))[0]?.status).toBe('completed'), { timeout: 60_000, interval: 100 })
}
const reqs = () => mock.requests.filter((r) => systemOf(r).includes('Bạn là BotNen,'))

test('đổi chỉ dẫn rồi nén: phần đầu nhận bản mới, các lượt trước nén vẫn giữ bản cũ', async () => {
  await turn('mở đầu')
  await db.update(schema.bot).set({ instructions: 'CHI-DAN-MOI' }).where(eq(schema.bot.id, 'b1'))
  await rt.supervisor.botUpdated('b1')
  await turn('việc số 0')
  expect(systemOf(reqs().at(-1)!)).toContain('CHI-DAN-CU')
  expect(systemOf(reqs().at(-1)!)).not.toContain('CHI-DAN-MOI')
  let compacted = false
  for (let i = 1; i < 15 && !compacted; i++) {
    await turn(`việc số ${i}`)
    compacted = mock.requests.some((r) => r.messages.some((m) => textOf(m).includes('compacted-summary')))
  }
  expect(compacted).toBe(true)
  await turn('sau khi nén')
  const last = reqs().at(-1)!
  expect(systemOf(last)).toContain('CHI-DAN-MOI')
  expect(systemOf(last)).not.toContain('CHI-DAN-CU')
}, 300_000)
