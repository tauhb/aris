import { randomBytes } from 'node:crypto'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { appendMessage, createDb, newWrappedSpaceKey, runMigrations, schema, updateMessageBlocks, type Db, type WaitingCardRow } from '@aris/db'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { CardSweeper } from '../src/approvals/card-sweeper.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>
const H = 3_600_000, M = 60_000

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'S', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'B1' })
  await db.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u1', kind: 'bot' })
})
afterAll(async () => { await end(); await t?.drop() })

const post = async () => {
  const card = { kind: 'tool-approval', id: crypto.randomUUID(), botId: 'b1', state: 'waiting' }
  const m = await appendMessage(db as never, master, { threadId: 'th1', role: 'bot', blocks: [{ type: 'card', card }] })
  const [row] = await db.select().from(schema.waitingCard).where(eq(schema.waitingCard.messageId, m.id))
  return { id: m.id, card, created: row!.createdAt }
}
/** expire thật sự đóng thẻ như Gate.expire sẽ làm. */
const closing = (log: string[]) => async (c: WaitingCardRow) => {
  log.push(c.messageId)
  await updateMessageBlocks(db as never, master, { messageId: c.messageId, blocks: [{ type: 'card', card: { kind: 'tool-approval', state: 'timeout' } }] })
}
const make = (at: () => Date, expire: (c: WaitingCardRow) => Promise<void>, remind: (c: WaitingCardRow) => Promise<void>) => new CardSweeper({ db, now: at, expire, remind })

test('3 giờ 59 phút chưa nhắc; 4 giờ 1 phút nhắc đúng một lần dù tick nhiều lần hoặc hai sweeper song song', async () => {
  const a = await post()
  let now = new Date(a.created.getTime() + 4 * H - M)
  const reminded: string[] = []
  const remind = async (c: WaitingCardRow) => { reminded.push(c.messageId) }
  const s1 = make(() => now, async () => {}, remind), s2 = make(() => now, async () => {}, remind)
  await s1.tick()
  expect(reminded).not.toContain(a.id)
  now = new Date(a.created.getTime() + 4 * H + M)
  await Promise.all([s1.tick(), s2.tick()])
  await s1.tick(); await s2.tick()
  expect(reminded.filter((x) => x === a.id)).toHaveLength(1)
})

test('24 giờ 1 phút gọi expire đúng một lần, kể cả khi sweeper được dựng lại giữa chừng (restart)', async () => {
  const a = await post()
  let now = new Date(a.created.getTime() + 24 * H - M)
  const log: string[] = []
  await make(() => now, closing(log), async () => {}).tick()
  expect(log).not.toContain(a.id)
  now = new Date(a.created.getTime() + 24 * H + M)
  await make(() => now, closing(log), async () => {}).tick()
  await make(() => now, closing(log), async () => {}).tick()
  expect(log.filter((x) => x === a.id)).toHaveLength(1)
})

test('nhắc ở 4 giờ rồi restart rồi hết hạn: mỗi việc đúng một lần', async () => {
  const a = await post()
  const reminded: string[] = [], expired: string[] = []
  const remind = async (c: WaitingCardRow) => { reminded.push(c.messageId) }
  await make(() => new Date(a.created.getTime() + 5 * H), closing(expired), remind).tick()
  await make(() => new Date(a.created.getTime() + 25 * H), closing(expired), remind).tick()
  expect(reminded.filter((x) => x === a.id)).toHaveLength(1)
  expect(expired.filter((x) => x === a.id)).toHaveLength(1)
})

test('thẻ lỗi không chặn thẻ sau; thẻ chưa đóng được gọi lại ở lần quét sau', async () => {
  const a = await post(), b = await post()
  const at = () => new Date(Math.max(a.created.getTime(), b.created.getTime()) + 25 * H)
  const seen: string[] = []
  const bad = async (c: WaitingCardRow) => { seen.push(c.messageId); if (c.messageId === a.id) throw new Error('hỏng') }
  vi.spyOn(console, 'error').mockImplementation(() => {})
  await make(at, bad, async () => {}).tick()
  expect(seen).toEqual(expect.arrayContaining([a.id, b.id]))
  seen.length = 0
  await make(at, bad, async () => {}).tick()
  expect(seen).toContain(a.id)
  vi.restoreAllMocks()
})
