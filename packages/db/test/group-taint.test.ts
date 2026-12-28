import { randomBytes } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { appendMessage, createDb, createGroup, groupInherit, newWrappedSpaceKey, runMigrations, schema, type Db } from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>, threadId: string

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  for (const u of ['u1', 'u2']) await db.insert(schema.user).values({ id: u, name: u, email: `${u}@x.vn` })
  await db.insert(schema.organization).values({ id: 'o1', name: 'o', slug: 'o' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 's', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.bot).values([
    { id: 'a', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'A', approvalMode: 'never' },
    { id: 'b', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'B', approvalMode: 'never' },
    { id: 'c', orgId: 'o1', spaceId: 's1', ownerId: 'u2', name: 'C', approvalMode: 'never' },
    { id: 'd', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'D', approvalMode: 'auto' },
  ])
  ;({ threadId } = await db.transaction((tx) => createGroup(tx, { orgId: 'o1', spaceId: 's1', name: 'N', createdBy: 'u1', botIds: ['a', 'b', 'c', 'd'] })))
})
afterAll(async () => { await end(); await t.drop() })

/** Một lượt của bot rồi một tin gắn lượt đó vào thread nhóm; trả về seq của tin. Tin người cũng mang runId của lượt đang chạy. */
async function post(botId: string, o: { tainted?: boolean; source?: string; floor?: string; role?: 'bot' | 'user' } = {}) {
  const [r] = await db.insert(schema.run).values({ orgId: 'o1', spaceId: 's1', threadId, botId, status: 'completed', tainted: !!o.tainted, taintSource: o.source ?? null, approvalFloor: o.floor ?? null }).returning()
  const m = await db.transaction((tx) => appendMessage(tx, master, { threadId, role: o.role ?? 'bot', blocks: [{ type: 'text', text: 'x' }], runId: r!.id }))
  return m.seq
}

test('tin sạch không nhiễm, sàn là chế độ không hỏi', async () => {
  const before = await post('a') - 1
  expect(await db.transaction((tx) => groupInherit(tx, { threadId, afterSeq: before, readerBotId: 'b' }))).toEqual({ tainted: false, taintSource: null, floor: 'never' })
})

test('đọc tin của bot nhiễm thì nhiễm theo, giữ nguồn', async () => {
  const before = await post('a', { tainted: true, source: 'web:evil.test' }) - 1
  expect(await db.transaction((tx) => groupInherit(tx, { threadId, afterSeq: before, readerBotId: 'b' }))).toMatchObject({ tainted: true, taintSource: 'web:evil.test' })
})

test('tin nhiễm trước điểm đã đọc thì không tính', async () => {
  const seq = await post('a', { tainted: true, source: 'web:cu.test' })
  expect((await db.transaction((tx) => groupInherit(tx, { threadId, afterSeq: seq, readerBotId: 'b' }))).tainted).toBe(false)
})

test('tin nhiễm của chính mình đã nằm trong lịch sử của mình: không nhận lại', async () => {
  const before = await post('b', { tainted: true, source: 'web:toi.test' }) - 1
  expect((await db.transaction((tx) => groupInherit(tx, { threadId, afterSeq: before, readerBotId: 'b' }))).tainted).toBe(false)
})

test('sàn lấy chặt nhất: lượt có sàn hỏi, bot ở chế độ tự động', async () => {
  const b1 = await post('a', { floor: 'ask' }) - 1
  expect((await db.transaction((tx) => groupInherit(tx, { threadId, afterSeq: b1, readerBotId: 'b' }))).floor).toBe('ask')
  const b2 = await post('d') - 1
  expect((await db.transaction((tx) => groupInherit(tx, { threadId, afterSeq: b2, readerBotId: 'b' }))).floor).toBe('auto')
})

test('tin từ bot khác chủ: sàn luôn là hỏi', async () => {
  const before = await post('c') - 1
  expect((await db.transaction((tx) => groupInherit(tx, { threadId, afterSeq: before, readerBotId: 'b' }))).floor).toBe('ask')
})

test('tin của người gắn runId của lượt bot nhiễm có sàn hỏi: không tính, vì chỉ tin của bot mới truyền', async () => {
  const before = await post('a', { tainted: true, source: 'web:nguoi.test', floor: 'ask', role: 'user' }) - 1
  expect(await db.transaction((tx) => groupInherit(tx, { threadId, afterSeq: before, readerBotId: 'b' }))).toEqual({ tainted: false, taintSource: null, floor: 'never' })
})

test('hai nguồn nhiễm trong cùng khoảng đọc: lấy nguồn của tin nhiễm đầu tiên theo seq, không theo thứ tự lưu', async () => {
  const s1 = await post('a', { tainted: true, source: 'web:luu-truoc.test' })
  const s2 = await post('d', { tainted: true, source: 'web:seq-nho.test' })
  // Đảo seq của hai tin để thứ tự lưu trong bảng ngược với thứ tự seq: tin của d được lưu sau nhưng có seq nhỏ hơn.
  const at = (seq: number) => and(eq(schema.message.threadId, threadId), eq(schema.message.seq, seq))
  await db.update(schema.message).set({ seq: -1 }).where(at(s2))
  await db.update(schema.message).set({ seq: s2 }).where(at(s1))
  await db.update(schema.message).set({ seq: s1 }).where(at(-1))
  expect(await db.transaction((tx) => groupInherit(tx, { threadId, afterSeq: s1 - 1, readerBotId: 'b' }))).toMatchObject({ tainted: true, taintSource: 'web:seq-nho.test' })
})

test('uptoSeq chỉ tính phần trong khoảng', async () => {
  // Hai tin bot liền nhau: tin đầu của lượt sạch, tin sau của lượt nhiễm.
  const first = await post('a')
  const second = await post('a', { tainted: true, source: 'web:khoang.test' })
  const inherit = (o: { uptoSeq: number }) => db.transaction((tx) => groupInherit(tx, { threadId, afterSeq: first - 1, readerBotId: 'b', ...o }))
  expect((await inherit({ uptoSeq: first })).tainted).toBe(false)
  expect((await inherit({ uptoSeq: second })).tainted).toBe(true)
})
