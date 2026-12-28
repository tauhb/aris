// GĐ 2 §2.2, §3.4: lái vào lượt đang có hay mở lượt mới, và bot đang giữ lượt nói.
import { randomBytes } from 'node:crypto'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { appendMessage, askingBots, createDb, createGroup, groupFloor, hasOpenCardOfRun, newWrappedSpaceKey, openWake, runMigrations, schema, type Db } from '../src/index.ts'

let t: TestDatabase, sys: Db, end: () => Promise<void>
let threadId = ''
const master = randomBytes(32)

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); sys = s.db; end = () => s.pool.end()
  await sys.insert(schema.user).values(['u1', 'u2'].map((id) => ({ id, name: id, email: `${id}@x.vn` })))
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.member).values(['u1', 'u2'].map((userId) => ({ id: `m-${userId}`, organizationId: 'o1', userId, role: 'member' })))
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Nhóm', ownerId: 'u1' })
  await sys.insert(schema.spaceMember).values(['u1', 'u2'].map((userId) => ({ spaceId: 's1', userId, orgId: 'o1', role: 'member' })))
  await sys.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await sys.insert(schema.bot).values([{ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Lan' }, { id: 'b2', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Minh' }])
  threadId = (await sys.transaction((tx) => createGroup(tx, { orgId: 'o1', spaceId: 's1', name: 'Đội', createdBy: 'u1', botIds: ['b1', 'b2'] }))).threadId
})
afterAll(async () => { await end?.(); await t?.drop() })

const open = (o: Partial<Parameters<typeof openWake>[1]> = {}) => sys.transaction((tx) => openWake(tx, {
  orgId: 'o1', spaceId: 's1', threadId, botId: 'b1', userId: 'u2', direct: false, mayPass: true, hasOpenCard: async () => false, ...o }))
const addRun = async (o: Partial<typeof schema.run.$inferInsert>) =>
  (await sys.insert(schema.run).values({ orgId: 'o1', spaceId: 's1', threadId, botId: 'b1', startedBy: 'u1', status: 'running', ...o }).returning())[0]!
const runOf = async (id: string) => (await sys.select().from(schema.run).where(eq(schema.run.id, id)))[0]!
beforeEach(async () => { await sys.delete(schema.run) })

test('không có lượt: mở lượt mới của người gửi, mang may_pass', async () => {
  const w = await open()
  expect(w.mode).toBe('new')
  expect(await runOf(w.runId)).toMatchObject({ status: 'waiting', startedBy: 'u2', mayPass: true })
})
test('lượt của người khác đang chạy: không gọi đích danh thì xếp lượt mới, không bật others_joined', async () => {
  const live = await addRun({})
  expect(await open()).toMatchObject({ mode: 'new' })
  expect((await runOf(live.id)).othersJoined).toBe(false)
})
test('lượt của người khác đang chạy: gọi đích danh thì lái, bật others_joined, tắt may_pass', async () => {
  const live = await addRun({ mayPass: true, quiet: true })
  expect(await open({ direct: true, mayPass: false })).toEqual({ botId: 'b1', runId: live.id, mode: 'steer', waitsCard: false })
  expect(await runOf(live.id)).toMatchObject({ othersJoined: true, mayPass: false, quiet: false })
})
test('gọi đích danh lúc lượt của người khác chờ thẻ: xếp lượt mới', async () => {
  const live = await addRun({})
  expect(await open({ direct: true, mayPass: false, hasOpenCard: async () => true })).toMatchObject({ mode: 'new' })
  expect((await runOf(live.id)).othersJoined).toBe(false)
})
test('waitsCard: chỉ khi gọi đích danh, mở lượt mới vì lượt đang chạy của người khác còn thẻ', async () => {
  const hasOpenCard = vi.fn(async () => true)
  const call = (o: Parameters<typeof open>[0] = {}) => { hasOpenCard.mockClear(); return open({ direct: true, mayPass: false, hasOpenCard, ...o }) }
  expect(await call()).toMatchObject({ mode: 'new', waitsCard: false }) // không có lượt nào
  await sys.delete(schema.run)
  await addRun({})
  expect(await call()).toMatchObject({ mode: 'new', waitsCard: true })
  expect(hasOpenCard).toHaveBeenCalledTimes(1)
  // Nhắn thêm lúc lượt chờ của mình đã có: không báo lại.
  expect(await call()).toMatchObject({ mode: 'none', waitsCard: false })
  expect(await call({ userId: 'u1' })).toMatchObject({ mode: 'steer', waitsCard: false }) // người khởi động
  await sys.delete(schema.run)
  await addRun({})
  expect(await call({ direct: false, mayPass: true })).toMatchObject({ mode: 'new', waitsCard: false }) // floor hay router
  await sys.delete(schema.run)
  await addRun({ status: 'waiting' })
  expect(await call()).toMatchObject({ mode: 'new', waitsCard: false }) // lượt chưa chạy của người khác
})
test('lượt nối lại đang waiting không đọc nhóm: tin không dùng chung với nó', async () => {
  const resumed = await addRun({ startedBy: 'u2', status: 'waiting', parkedMs: 60_000 })
  const live = await addRun({})
  expect(await open({ direct: true, mayPass: false })).toEqual({ botId: 'b1', runId: live.id, mode: 'steer', waitsCard: false })
  const w = await open({ direct: false })
  expect(w.mode).toBe('new')
  expect(w.runId).not.toBe(resumed.id)
  await sys.delete(schema.run)
  await addRun({ startedBy: 'u2', status: 'waiting', parkedMs: 60_000 })
  expect(await open({ direct: true, mayPass: false })).toMatchObject({ mode: 'new' })
})
test('lượt chờ do floor hay router, rồi mới gọi đích danh: báo phải chờ đúng một lần', async () => {
  await addRun({})
  const card = { hasOpenCard: async () => true }
  const first = await open({ ...card, direct: false })
  expect(first).toMatchObject({ mode: 'new', waitsCard: false })
  expect(await open({ ...card, direct: true, mayPass: false })).toEqual({ botId: 'b1', runId: first.runId, mode: 'none', waitsCard: true })
  expect(await open({ ...card, direct: true, mayPass: false })).toMatchObject({ mode: 'none', waitsCard: false })
})
test('lượt của chính người gửi: đang chạy thì lái, chưa chạy thì dùng chung', async () => {
  const live = await addRun({ startedBy: 'u2' })
  expect(await open({ hasOpenCard: async () => true })).toEqual({ botId: 'b1', runId: live.id, mode: 'steer', waitsCard: false })
  await sys.delete(schema.run)
  const queued = await addRun({ startedBy: 'u2', status: 'waiting' })
  expect(await open()).toEqual({ botId: 'b1', runId: queued.id, mode: 'none', waitsCard: false })
})
test('lượt chưa chạy của người khác: có lượt riêng', async () => {
  await addRun({ status: 'waiting' })
  expect(await open({ direct: true, mayPass: false })).toMatchObject({ mode: 'new' })
})

test('lượt chờ do bot khác giao việc mang tên người gửi: không dùng chung, mở lượt mới', async () => {
  const asked = await addRun({ startedBy: 'u2', status: 'waiting', trigger: 'bot_message' })
  const w = await open()
  expect(w.mode).toBe('new')
  expect(w.runId).not.toBe(asked.id)
})
/** Chờ tới khi có đúng một câu lệnh của DB này đang đợi khoá. */
const blocked = () => vi.waitFor(async () => {
  const r = await sys.execute<{ n: number }>(sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`)
  expect(r.rows[0]!.n).toBe(1)
}, { timeout: 5000, interval: 20 })
/** Đổi trạng thái lượt trong một transaction còn mở, để openWake đọc bản cũ rồi đợi ở khoá; sau đó mới commit. */
async function openDuring(runId: string, status: string) {
  let wake!: ReturnType<typeof open>
  await sys.transaction(async (tx) => {
    await tx.update(schema.run).set({ status }).where(eq(schema.run.id, runId))
    wake = open()
    await blocked()
  })
  return wake
}
test('lượt chờ của người gửi rời hàng ngay trước khi openWake khoá: lái vào lượt đó, không trả none', async () => {
  const mine = await addRun({ startedBy: 'u2', status: 'waiting' })
  expect(await openDuring(mine.id, 'queued')).toEqual({ botId: 'b1', runId: mine.id, mode: 'steer', waitsCard: false })
})
test('lượt chờ của người gửi bị huỷ ngay trước khi openWake khoá: mở lượt mới', async () => {
  const mine = await addRun({ startedBy: 'u2', status: 'waiting' })
  const w = await openDuring(mine.id, 'cancelled')
  expect(w.mode).toBe('new')
  expect(w.runId).not.toBe(mine.id)
})
test('openWake đang giữ lượt chờ: lượt chỉ rời hàng được sau khi transaction gửi tin commit', async () => {
  const mine = await addRun({ startedBy: 'u2', status: 'waiting' })
  const order: string[] = []
  let leave!: Promise<unknown>
  await sys.transaction(async (tx) => {
    expect(await openWake(tx, { orgId: 'o1', spaceId: 's1', threadId, botId: 'b1', userId: 'u2', direct: false, mayPass: true, hasOpenCard: async () => false })).toMatchObject({ runId: mine.id, mode: 'none' })
    leave = sys.update(schema.run).set({ status: 'queued' }).where(eq(schema.run.id, mine.id)).then(() => order.push('rời hàng'))
    await blocked()
    order.push('sắp commit')
  })
  await leave
  expect(order).toEqual(['sắp commit', 'rời hàng'])
  expect((await runOf(mine.id)).status).toBe('queued')
})
test('hasOpenCardOfRun: chỉ tính thẻ chưa đóng của đúng lượt', async () => {
  const r = await addRun({}), other = await addRun({ botId: 'b2' })
  const m = await appendMessage(sys as never, master, { threadId, role: 'bot', runId: r.id, blocks: [{ type: 'card', card: { kind: 'tool-approval', id: 'k', state: 'waiting' } }] })
  expect([await hasOpenCardOfRun(sys, r.id), await hasOpenCardOfRun(sys, other.id)]).toEqual([true, false])
  await sys.update(schema.waitingCard).set({ closedAt: new Date() }).where(eq(schema.waitingCard.messageId, m.id))
  expect(await hasOpenCardOfRun(sys, r.id)).toBe(false)
})

/** Tin của người kèm dòng log, như groups.send ghi. */
async function said(userId: string, selected: string[], run: Partial<typeof schema.run.$inferInsert> = {}) {
  const r = await addRun({ startedBy: userId, status: 'completed', endedAt: new Date(), ...run })
  const m = await appendMessage(sys as never, master, { threadId, role: 'user', authorId: userId, blocks: [{ type: 'text', text: 'hỏi' }] })
  await sys.insert(schema.groupRoute).values({ messageId: m.id, orgId: 'o1', spaceId: 's1', threadId, status: 'decided', stage: 'rule', reason: 'direct', selectedBotIds: selected, runIds: [r.id] })
  return r
}
const floor = (userId: string, now?: Date) => sys.transaction((tx) => groupFloor(tx, master, { threadId, userId, now, hasOpenQuestion: (runId) => hasOpenCardOfRun(tx, runId, 'ask') }))
test('floor: tin người gần nhất là của mình và gọi đúng một bot', async () => {
  const r = await said('u2', ['b1'])
  await appendMessage(sys as never, master, { threadId, role: 'bot', runId: r.id, blocks: [{ type: 'text', text: 'Anh muốn gửi luôn không?' }] })
  expect(await floor('u2')).toEqual({ botId: 'b1', asked: true })
  expect(await floor('u1')).toBeNull()
  expect(await floor('u2', new Date(Date.now() + 11 * 60_000))).toBeNull()
})
test('floor: câu hỏi ở cuối câu trả lời dài vẫn tính là đang hỏi', async () => {
  const r = await said('u2', ['b1'])
  await appendMessage(sys as never, master, { threadId, role: 'bot', runId: r.id, blocks: [{ type: 'text', text: `${'số liệu '.repeat(400)}Gửi luôn không?` }] })
  expect(await floor('u2')).toEqual({ botId: 'b1', asked: true })
})
test('floor mất khi người khác chen vào, khi gọi hai bot, khi bot đã pass', async () => {
  await said('u2', ['b1']); await said('u1', ['b1'])
  expect(await floor('u2')).toBeNull()
  await said('u2', ['b1', 'b2'])
  expect(await floor('u2')).toBeNull()
  await said('u2', ['b1'], { skipped: true })
  expect(await floor('u2')).toBeNull()
})
test('floor còn khi lượt chưa xong, dù đã quá 10 phút', async () => {
  await said('u2', ['b1'], { status: 'running', endedAt: null })
  expect(await floor('u2', new Date(Date.now() + 60 * 60_000))).toEqual({ botId: 'b1', asked: false })
})
test('floor: thẻ hỏi đang mở là bot đang hỏi; thẻ duyệt hay thẻ hỏi đã đóng thì không', async () => {
  const card = async (kind: string) => {
    await sys.delete(schema.run)
    const r = await said('u2', ['b1'], { status: 'running', endedAt: null })
    return appendMessage(sys as never, master, { threadId, role: 'bot', runId: r.id, blocks: [{ type: 'card', card: { kind, id: kind, state: 'waiting' } }] })
  }
  const ask = await card('ask')
  // Thẻ giao cho chủ bot, không phải người đang nhắn.
  expect((await sys.select().from(schema.waitingCard).where(eq(schema.waitingCard.messageId, ask.id)))[0]!.assigneeUserId).toBe('u1')
  expect(await floor('u2')).toEqual({ botId: 'b1', asked: true })
  await sys.update(schema.waitingCard).set({ closedAt: new Date() }).where(eq(schema.waitingCard.messageId, ask.id))
  expect(await floor('u2')).toEqual({ botId: 'b1', asked: false })
  await card('tool-approval')
  expect(await floor('u2')).toEqual({ botId: 'b1', asked: false })
})
test('floor: thẻ hỏi mở trong lượt người khác khởi động thì không tính là bot đang hỏi mình', async () => {
  const r = await said('u2', ['b1'], { startedBy: 'u1', status: 'running', endedAt: null })
  await appendMessage(sys as never, master, { threadId, role: 'bot', runId: r.id, blocks: [{ type: 'card', card: { kind: 'ask', id: 'other', state: 'waiting' } }] })
  expect(await floor('u2')).toEqual({ botId: 'b1', asked: false })
})

const askCard = (runId: string, kind = 'ask') => appendMessage(sys as never, master, { threadId, role: 'bot', runId, blocks: [{ type: 'card', card: { kind, id: `${kind}-${runId}`, state: 'waiting' } }] })
/** "cảm ơn" không đánh thức ai: dòng log ack, không bot, không lượt. */
async function thanked(userId: string) {
  const m = await appendMessage(sys as never, master, { threadId, role: 'user', authorId: userId, blocks: [{ type: 'text', text: 'cảm ơn' }] })
  await sys.insert(schema.groupRoute).values({ messageId: m.id, orgId: 'o1', spaceId: 's1', threadId, status: 'decided', stage: 'rule', reason: 'ack', selectedBotIds: [], runIds: [] })
}
const asking = { status: 'running', endedAt: null } as const
test('floor sau cảm ơn: còn thẻ hỏi mở thì "ok" tới được bot, một hay hai lần cảm ơn', async () => {
  const r = await said('u2', ['b1'], asking)
  await askCard(r.id)
  const hasOpenQuestion = vi.fn((runId: string) => hasOpenCardOfRun(sys, runId, 'ask'))
  const call = () => sys.transaction((tx) => groupFloor(tx, master, { threadId, userId: 'u2', hasOpenQuestion }))
  await thanked('u2')
  expect(await call()).toEqual({ botId: 'b1', asked: true })
  expect(hasOpenQuestion).toHaveBeenCalledTimes(1)
  await thanked('u2')
  expect(await call()).toEqual({ botId: 'b1', asked: true })
})
test('floor sau cảm ơn: không có thẻ hỏi mở thì như cũ, kể cả khi bot vừa hỏi bằng chữ', async () => {
  const r = await said('u2', ['b1'])
  await appendMessage(sys as never, master, { threadId, role: 'bot', runId: r.id, blocks: [{ type: 'text', text: 'Gửi luôn không?' }] })
  await thanked('u2')
  expect(await floor('u2')).toBeNull()
  const approval = await said('u2', ['b1'], asking)
  await askCard(approval.id, 'tool-approval')
  await thanked('u2')
  expect(await floor('u2')).toBeNull()
})
test('floor sau cảm ơn: người khác chen vào thì mất, dù chỉ cảm ơn', async () => {
  const r = await said('u2', ['b1'], asking)
  await askCard(r.id)
  await thanked('u2'); await thanked('u1')
  expect(await floor('u2')).toBeNull()
  await thanked('u2')
  expect(await floor('u2')).toBeNull()
})
test('floor sau cảm ơn: thẻ hỏi ở lượt người khác khởi động không tính', async () => {
  const r = await said('u2', ['b1'], { ...asking, startedBy: 'u1' })
  await askCard(r.id)
  await thanked('u2')
  expect(await floor('u2')).toBeNull()
})
test('askingBots: chỉ lượt đang sống do chính người này khởi động, còn thẻ hỏi mở', async () => {
  const list = () => sys.transaction((tx) => askingBots(tx, { threadId, userId: 'u2', hasOpenQuestion: (runId) => hasOpenCardOfRun(tx, runId, 'ask') }))
  const mine = await addRun({ startedBy: 'u2' })
  expect(await list()).toEqual([])
  await askCard(mine.id)
  expect(await list()).toEqual(['b1'])
  await sys.update(schema.run).set({ status: 'queued' }).where(eq(schema.run.id, mine.id))
  expect(await list()).toEqual(['b1'])
  await sys.update(schema.run).set({ status: 'completed' }).where(eq(schema.run.id, mine.id))
  expect(await list()).toEqual([])
  await askCard((await addRun({ botId: 'b2', startedBy: 'u1' })).id)
  await askCard((await addRun({ botId: 'b2', startedBy: 'u2' })).id, 'tool-approval')
  expect(await list()).toEqual([])
})
