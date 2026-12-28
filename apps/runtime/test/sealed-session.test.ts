// GĐ 3 đợt 4: phiên mật chạy đúng một model (model chính của bot), không model phụ, không bot con, chỉ thấy tool trong danh sách trắng.
import { mkdtempSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, startMockGateway, type MockGateway, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, runMigrations, schema, seal, type Db } from '@aris/db'
import { startRuntime, type Runtime } from '../src/index.ts'
import { SEALED_TOOL_NAMES } from '../src/sealed/policy.ts'
import { personSession, privateSession } from '../src/session-key.ts'
import { privateChatOf } from '../src/private-chat.ts'

const master = randomBytes(32)
const PRIMARY_DOWN = 'Model chính của bot đang không dùng được. Trò chuyện mật không chuyển sang model khác.'
const key = personSession('b1', 'tm')
let t: TestDatabase, db: Db, end: () => Promise<void>, rt: Runtime, mock: MockGateway
const sent: Array<Record<string, unknown>> = []
const failed: Array<[string, string]> = []

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  mock = await startMockGateway()
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' })
  await db.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.modelCredential).values([
    { id: 'c1', orgId: 'o1', ownerId: 'u1', label: 'Công ty', baseUrl: mock.url, apiKey: seal(master, 'k', 'model_credential:c1'), models: ['mock-a', 'mock-b'] },
    { id: 'c2', orgId: 'o1', ownerId: 'u1', label: 'Chính', baseUrl: mock.url, apiKey: seal(master, 'k', 'model_credential:c2'), models: ['mock-p'] },
  ])
  await db.insert(schema.orgPolicy).values({ orgId: 'o1', helperModel: 'c1/mock-b' })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris', modelProvider: 'c2', modelId: 'mock-p', fleetEnabled: true })
  await db.insert(schema.botModel).values([{ botId: 'b1', orgId: 'o1', position: 1, credentialId: 'c1', modelId: 'mock-a' }, { botId: 'b1', orgId: 'o1', position: 2, credentialId: 'c1', modelId: 'mock-b' }])
  await db.insert(schema.thread).values([
    { id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u1' },
    { id: 'tm', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u1', kind: 'sealed' },
  ])
  rt = await startRuntime({ db, master, dataDir: mkdtempSync(join(tmpdir(), 'aris-rt-')), gatewayUrl: mock.url, internalSecret: 's', idleMs: 60_000 })
  const hub = (rt.supervisor as unknown as { o: { hub: { send(s: string, m: Record<string, unknown>): boolean } } }).o.hub
  const send = hub.send.bind(hub)
  hub.send = (s, m) => { sent.push(m); return send(s, m) }
  const fail = rt.projector.failRun.bind(rt.projector)
  rt.projector.failRun = async (id, error) => { failed.push([id, error]); await fail(id, error) }
}, 60_000)
afterAll(async () => { await rt?.close(); await mock?.close(); await end(); await t?.drop() })

async function say(id: string, threadId: string, session: typeof key, text: string) {
  await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId, botId: 'b1', userId: 'u1' })
  await rt.supervisor.prompt({ botId: session, runId: id, text, mode: 'followup' })
  return vi.waitFor(async () => {
    const s = (await db.select().from(schema.run).where(eq(schema.run.id, id)))[0]!.status
    expect(['completed', 'failed']).toContain(s)
    return s
  }, { timeout: 30_000, interval: 100 })
}
const of = (type: string, botId: string) => sent.filter((m) => m.type === type && m.botId === botId)

test('session.ensure và bot.updated của phiên mật: một model chính, không helper, không bot con; phiên thường giữ đủ chuỗi', { timeout: 60_000 }, async () => {
  expect(await say('r-thuong', 'th1', privateSession('b1'), 'chào')).toBe('completed')
  const normal = of('session.ensure', 'b1')[0]!
  expect(normal).toMatchObject({ chain: ['c2/mock-p', 'c1/mock-a', 'c1/mock-b'], fleet: true })
  expect(normal.sealed).toBeUndefined()

  const before = mock.requests.length
  expect(await say('r-mat', 'tm', key, 'xin chào mật')).toBe('completed')
  const want = { sealed: true, model: 'c2/mock-p', chain: ['c2/mock-p'], helper: null, fleet: false, off: [], connectors: [] }
  expect(of('session.ensure', key)[0]).toMatchObject({ ...want, privateChat: false })
  const reqs = mock.requests.slice(before)
  expect(reqs.length).toBeGreaterThan(0)
  for (const r of reqs) {
    expect(r.model).toBe('c2/mock-p')
    expect(r.toolNames.filter((n) => !(SEALED_TOOL_NAMES as readonly string[]).includes(n))).toEqual([])
  }
  expect(reqs[0]!.toolNames).toContain('read_file')
  expect(await privateChatOf(db, key)).toBeNull()

  await rt.supervisor.botUpdated('b1')
  expect(of('bot.updated', key).at(-1)).toMatchObject(want)
  expect(of('bot.updated', 'b1').at(-1)).toMatchObject({ chain: normal.chain, fleet: true })
})

test('model chính không dùng được: lượt mật lỗi rõ, không sang model thứ hai', { timeout: 60_000 }, async () => {
  await db.update(schema.modelCredential).set({ models: [] }).where(eq(schema.modelCredential.id, 'c2'))
  const before = mock.requests.length, updates = of('bot.updated', key).length
  await rt.supervisor.botUpdated('b1')
  expect(of('bot.updated', key).length).toBe(updates)
  expect(await say('r-mat-2', 'tm', key, 'còn đó không')).toBe('failed')
  expect(failed).toContainEqual(['r-mat-2', PRIMARY_DOWN])
  expect(mock.requests.length).toBe(before)
})

test('bot chạy bằng CLI không nhận lượt trò chuyện mật', async () => {
  await db.update(schema.bot).set({ engine: 'agent' }).where(eq(schema.bot.id, 'b1'))
  expect(await say('r-mat-3', 'tm', key, 'alo')).toBe('failed')
  expect(failed).toContainEqual(['r-mat-3', 'Bot chạy bằng CLI trên máy chưa dùng được trong trò chuyện mật.'])
  await db.update(schema.bot).set({ engine: 'dsh' }).where(eq(schema.bot.id, 'b1'))
}, 40_000)
