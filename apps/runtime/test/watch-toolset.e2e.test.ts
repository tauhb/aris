// NC21b: lượt Theo dõi chỉ để bot thấy bốn tool (find_tool, use_tool, watch_report, routine_skip); lượt thường sau đó lại thấy đủ.
import { mkdtempSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, startMockGateway, type MockGateway, type RecordedRequest, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, runMigrations, schema, seal, WATCH_TOOL_DENIED_TEXT, type Db } from '@aris/db'
// @ts-expect-error bridge là JS thuần chạy trong dsh
import { WATCH_ALLOWED, WATCH_DENIED } from '../bridge/index.js'
import { startRuntime, type Runtime } from '../src/index.ts'
import { privateSession } from '../src/session-key.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>, rt: Runtime, mock: MockGateway
let runSeq = 0
const until = (f: () => boolean | Promise<boolean>) => vi.waitFor(async () => expect(await f()).toBe(true), { timeout: 60_000, interval: 100 })
const systemOf = (r: RecordedRequest) => r.messages.filter((m) => m.role === 'system' || m.role === 'developer').map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n')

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
  await db.insert(schema.bot).values({ id: 'bw', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'BotWatch', modelProvider: 'c1', modelId: 'mock-a' })
  await db.insert(schema.thread).values({ id: 'thw', orgId: 'o1', spaceId: 's1', botId: 'bw' })
  rt = await startRuntime({ db, master, dataDir: mkdtempSync(join(tmpdir(), 'aris-wt-')), gatewayUrl: mock.url, internalSecret: 'bi-mat', routineTickMs: 3_600_000 })
})
afterAll(async () => { await rt?.close(); await mock?.close(); await end(); await t?.drop() })

async function turn(text: string, toolset?: 'watch') {
  const id = `wt${++runSeq}`
  await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: 'thw', botId: 'bw' })
  await rt.supervisor.prompt({ botId: privateSession('bw'), runId: id, text, mode: 'followup', ...(toolset ? { toolset } : {}) })
  await until(async () => (await db.select().from(schema.run).where(eq(schema.run.id, id)))[0]?.status === 'completed')
}
const reqOf = (text: string) => mock.requests.find((r) => systemOf(r).includes('Bạn là BotWatch,') && r.lastRole === 'user' && r.lastUserText === text)!

test('hằng bridge khớp câu cố định của runtime', () => {
  expect(WATCH_DENIED).toBe(WATCH_TOOL_DENIED_TEXT)
  expect([...WATCH_ALLOWED].sort()).toEqual(['find_tool', 'routine_skip', 'use_tool', 'watch_report'])
})

test('toolset watch: model chỉ thấy bốn tool; lượt thường kế tiếp thấy lại đủ; lượt Theo dõi sau đó lại bị ẩn', async () => {
  await turn('lượt thường một')
  const full = reqOf('lượt thường một').toolNames
  expect(full).toEqual(expect.arrayContaining(['shell', 'remember', 'web_fetch', 'find_tool', 'use_tool', 'watch_report', 'routine_skip', 'search_history']))
  await turn('lượt theo dõi một', 'watch')
  expect([...reqOf('lượt theo dõi một').toolNames].sort()).toEqual(['find_tool', 'routine_skip', 'use_tool', 'watch_report'])
  await turn('lượt thường hai')
  expect(reqOf('lượt thường hai').toolNames).toEqual(full)
  await turn('lượt theo dõi hai', 'watch')
  expect([...reqOf('lượt theo dõi hai').toolNames].sort()).toEqual(['find_tool', 'routine_skip', 'use_tool', 'watch_report'])
}, 180_000)
