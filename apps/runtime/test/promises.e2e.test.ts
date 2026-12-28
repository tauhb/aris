// GĐ 4 đợt 3, qua runtime thật (model giả): hứa suông → nhắc → bot ghi việc có hạn → tới hạn đánh thức → đóng được thì thôi, còn mở thì báo người.
import { randomBytes } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, startMockGateway, type MockGateway, type TestDatabase } from '@aris/testkit'
import { createDb, listOpenWork, newWrappedSpaceKey, runMigrations, schema, seal, setOpenWorkState, upsertOpenWork, type Db } from '@aris/db'
import { startRuntime, type Runtime } from '../src/index.ts'
import { privateSession } from '../src/session-key.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>, rt: Runtime, mock: MockGateway

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  mock = await startMockGateway()
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.member).values({ id: 'm1', organizationId: 'o1', userId: 'u1', role: 'owner' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' })
  await db.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.modelCredential).values({ id: 'c1', orgId: 'o1', ownerId: 'u1', label: 'Mock', baseUrl: mock.url, apiKey: seal(master, 'sk', 'model_credential:c1'), models: ['mock-a'] })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris', modelProvider: 'c1', modelId: 'mock-a' })
  await db.insert(schema.orgPolicy).values({ orgId: 'o1', helperModel: 'c1/mock-a' })
  await db.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1' })
  rt = await startRuntime({ db, master, dataDir: mkdtempSync(join(tmpdir(), 'aris-promise-')), gatewayUrl: mock.url, internalSecret: 'bi-mat', sweepMs: 300, testing: { memoryReview: false } })
}, 60_000)
afterAll(async () => { await rt?.close(); await mock?.close(); await end(); await t?.drop() })

const until = (f: () => Promise<unknown>) => vi.waitFor(f, { timeout: 40_000, interval: 200 })
const open = () => db.transaction((tx) => listOpenWork(tx, master, { spaceId: 's1', botId: 'b1', userId: 'u1' }))
const runsOf = (trigger: string) => db.select().from(schema.run).where(eq(schema.run.trigger, trigger))
const due = new Date(Date.now() + 30 * 86_400_000).toISOString()

/** Người nhờ, bot hứa suông, được nhắc và ghi việc có hạn; trả dòng việc đã ghi. */
async function promised(runId: string, ask: string, task: string) {
  mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText === ask, reply: { text: `Em sẽ ${task} cho anh trước 5 giờ.` } })
  mock.script({ when: (r) => r.lastUserText.includes('<bot>') && r.lastUserText.includes(task), reply: { text: JSON.stringify({ promise: true, task, due }) } })
  mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.includes(task) && !r.lastUserText.includes('<bot>') && !r.lastUserText.includes('[Aris hẹn giờ]') && r.lastUserText !== ask, reply: { toolCall: { name: 'open_work_update', args: { title: task, due } } } })
  await db.insert(schema.run).values({ id: runId, orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', userId: 'u1', startedBy: 'u1' })
  await rt.supervisor.prompt({ botId: privateSession('b1'), runId, text: ask, mode: 'followup' })
  await until(async () => expect((await open()).map((w) => w.title)).toContain(task))
  await until(async () => expect((await runsOf('done_check')).every((r) => r.status === 'completed')).toBe(true))
  return (await open()).find((w) => w.title === task)!
}
const makeDue = (id: string) => db.update(schema.openWork).set({ dueAt: new Date(Date.now() - 1000) }).where(eq(schema.openWork.id, id))

test('tới hạn bot làm xong và đóng việc: không thông báo nào', async () => {
  const w = await promised('r1', 'gửi hợp đồng nhé', 'gửi hợp đồng')
  expect(w.source).toBe('promise')
  mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.includes('[Aris hẹn giờ]') && r.lastUserText.includes(w.id), reply: { toolCall: { name: 'open_work_update', args: { id: w.id, state: 'done' } } } })
  await makeDue(w.id)
  await until(async () => expect((await runsOf('promise_check')).map((r) => r.status)).toEqual(['completed']))
  await until(async () => expect((await open()).find((x) => x.id === w.id)?.state).toBe('done'))
  await new Promise((r) => setTimeout(r, 1_000))
  expect(await db.select().from(schema.notification).where(eq(schema.notification.type, 'promise.overdue'))).toEqual([])
}, 120_000)

test('tới hạn bot không đóng: đúng một thông báo cho người của việc', async () => {
  const w = await promised('r2', 'gửi bảng giá nhé', 'gửi bảng giá')
  await makeDue(w.id)
  await until(async () => expect(await db.select().from(schema.notification).where(eq(schema.notification.type, 'promise.overdue'))).toHaveLength(1))
  await new Promise((r) => setTimeout(r, 1_000))
  const n = await db.select().from(schema.notification).where(eq(schema.notification.type, 'promise.overdue'))
  expect(n.map((x) => [x.userId, x.dedupeKey])).toEqual([['u1', `promise:${w.id}`]])
  expect((await runsOf('promise_check')).filter((r) => r.status === 'completed')).toHaveLength(2)
}, 120_000)

test('việc đóng trong lúc lượt hẹn còn xếp hàng: huỷ lượt, không gọi model', async () => {
  mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText === 'làm việc dài', delayMs: 4_000, reply: { text: 'xong việc dài' } })
  await db.insert(schema.run).values({ id: 'r-dai', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', userId: 'u1', startedBy: 'u1' })
  await rt.supervisor.prompt({ botId: privateSession('b1'), runId: 'r-dai', text: 'làm việc dài', mode: 'followup' })
  const before = (await runsOf('promise_check')).map((r) => r.id)
  const { id } = await db.transaction((tx) => upsertOpenWork(tx, master, { spaceId: 's1', botId: 'b1', userId: 'u1', title: 'VIEC-DONG-SOM', due: new Date(Date.now() - 1000) }))
  const mine = async () => (await runsOf('promise_check')).filter((r) => !before.includes(r.id))
  await until(async () => expect((await mine()).map((r) => r.status)).toEqual(['waiting']))
  await db.transaction((tx) => setOpenWorkState(tx, { spaceId: 's1', botId: 'b1', userId: 'u1', id, state: 'done' }))
  await until(async () => expect((await mine()).map((r) => r.status)).toEqual(['cancelled']))
  expect(mock.requests.some((r) => r.lastUserText.includes('VIEC-DONG-SOM'))).toBe(false)
}, 120_000)
