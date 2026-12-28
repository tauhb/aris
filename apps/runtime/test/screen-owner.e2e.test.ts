// Nối dây thật qua runtime: tool màn hình của bot vào ScreenOwners bằng bot thật và đúng phiên, và hết lượt thì màn hình được nhả.
// Máy `process` trong test không có Chromium nên thao tác trên màn hình trả lỗi; điều kiểm ở đây là đường nối, không phải Chromium.
import { mkdtempSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, startMockGateway, type MockGateway, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, runMigrations, schema, seal, type Db } from '@aris/db'
import { startRuntime, type Runtime } from '../src/index.ts'
import { handBin } from './hand-bin.ts'
import { groupSession, privateSession, type SessionKey } from '../src/session-key.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>, rt: Runtime, mock: MockGateway
const entered: Array<[string, SessionKey]> = []
let enterOnce!: Runtime['screens']['enter']

async function waitRun(id: string, ms = 60_000) {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    const [r] = await db.select().from(schema.run).where(eq(schema.run.id, id))
    if (r && r.status !== 'queued' && r.status !== 'running') return r
    await new Promise((x) => setTimeout(x, 200))
  }
  throw new Error(`run ${id} chưa kết thúc`)
}

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  mock = await startMockGateway({ chunkDelayMs: 5 })
  mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText === 'xem màn hình', reply: { toolCall: { name: 'computer_observe', args: {} } } })
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.modelCredential).values({ id: 'c1', orgId: 'o1', ownerId: 'u1', label: 'Mock', baseUrl: mock.url, apiKey: seal(master, 'sk', 'model_credential:c1'), models: ['mock-a'] })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris', modelProvider: 'c1', modelId: 'mock-a', approvalMode: 'never' })
  await db.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1' })
  rt = await startRuntime({
    db, master, dataDir: mkdtempSync(join(tmpdir(), 'aris-rt-')), gatewayUrl: mock.url, internalSecret: 'bi-mat',
    computers: { provider: 'process', handListen: '127.0.0.1:0', handBin: handBin() },
  })
  // Ghi lại các lần vào màn hình đi qua dây thật (handleBridgeCall giữ cùng đối tượng screens).
  enterOnce = rt.screens.enter.bind(rt.screens)
  rt.screens.enter = (botId, session, signal) => { entered.push([botId, session]); return enterOnce(botId, session, signal) }
})
afterAll(async () => { await rt?.close(); await mock?.close(); await end(); await t?.drop() })

test('tool màn hình của phiên riêng: vào màn hình bằng bot thật và đúng phiên; hết lượt thì phiên khác của bot vào được ngay', async () => {
  await db.insert(schema.run).values({ id: 'm1', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  await rt.supervisor.prompt({ botId: privateSession('b1'), runId: 'm1', text: 'xem màn hình', mode: 'followup' })
  const run = await waitRun('m1')
  expect(['completed', 'failed']).toContain(run.status)
  // enter đã chạy trên đường thật, với bot thật (không phải khoá phiên) và phiên riêng.
  expect(entered).toEqual([['b1', privateSession('b1')]])
  // Lượt đã hết: onTurnEnd đã nhả, nên phiên nhóm của cùng bot vào được ngay thay vì chờ tới BUSY (60 giây).
  const other = groupSession('b1', 'tx')
  const ac = new AbortController()
  const outcome = await Promise.race([
    enterOnce('b1', other, ac.signal).then(() => 'vào được' as const),
    new Promise<'bị chặn'>((r) => setTimeout(() => r('bị chặn'), 1500)),
  ])
  ac.abort()
  expect(outcome).toBe('vào được')
  rt.screens.leave(other)
})
