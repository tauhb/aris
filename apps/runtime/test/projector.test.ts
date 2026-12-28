import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, listEvents, listMessages, newWrappedSpaceKey, runBotText, runMigrations, schema, TURN_LIMIT_MARK, waitingCardsOfRuns, type Db } from '@aris/db'
import { redactKeys } from '@aris/contracts'
import { carryStart, Projector, streamCut } from '../src/projector.ts'
import { buildRedactor, withKeys } from '../src/secrets/redact.ts'
import { RepeatGuard } from '../src/approvals/repeat-guard.ts'
import { groupSession, privateSession } from '../src/session-key.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>, p: Projector

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris' })
  await db.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1' })
  p = new Projector(db, master, { flushMs: 20 })
})
afterAll(async () => { await end(); await t?.drop() })

const run = async (id: string) => (await db.select().from(schema.run).where(eq(schema.run.id, id)))[0]

test('một lượt hoàn chỉnh: run.started → progress → tin bot → run.completed, có usage', async () => {
  await db.insert(schema.run).values({ id: 'r1', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  await p.handle({ type: 'event.durable', botId: 'b1', runId: 'r1', eventType: 'turn/start', data: { turn: 1 } })
  await p.handle({ type: 'stream.chunk', botId: 'b1', runId: 'r1', text: 'Dạ, ' })
  await p.handle({ type: 'stream.chunk', botId: 'b1', runId: 'r1', text: 'chào chị' })
  await p.handle({ type: 'event.durable', botId: 'b1', runId: 'r1', eventType: 'assistant/message', data: {
    turn: 1, step: 1, message: { content: [{ type: 'text', text: 'Dạ, chào chị' }], source: { model: 'c1/mock-a' } },
  } })
  await p.handle({ type: 'usage', botId: 'b1', runId: 'r1', kind: 'turn', model: 'c1/mock-a', usage: { inputTokens: 120, outputTokens: 8, cacheReadTokens: 100, cacheWriteTokens: 5 } })
  await p.handle({ type: 'event.durable', botId: 'b1', runId: 'r1', eventType: 'turn/end', data: { reason: { kind: 'completed' } } })
  await p.flushAll()

  expect(await run('r1')).toMatchObject({ status: 'completed' })
  expect((await run('r1')).firstResponseAt).toBeInstanceOf(Date)
  const evs = await db.transaction((tx) => listEvents(tx, master, { threadId: 'th1', afterSeq: 0 }))
  expect(evs.map((e) => e.event.type)).toEqual(['run.started', 'thread.progress', 'thread.message.created', 'run.cost', 'run.completed'])
  const prog = evs[1].event
  expect(prog.type === 'thread.progress' && prog.delta).toBe('Dạ, chào chị')
  const [u] = await db.select().from(schema.usageRecord)
  expect(u).toMatchObject({ botId: 'b1', runId: 'r1', kind: 'turn', model: 'c1/mock-a', inputTokens: 120, outputTokens: 8, cacheReadTokens: 100, cacheWriteTokens: 5 })
})

test('tin assistant/message còn usage cũng không tự ghi sổ: chỉ tin usage mới ghi', async () => {
  await db.insert(schema.run).values({ id: 'r-u', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  await p.handle({ type: 'event.durable', botId: 'b1', runId: 'r-u', eventType: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'x' }], source: { model: 'c1/mock-a' } }, usage: { inputTokens: 1, outputTokens: 1 } } })
  await p.flushAll()
  expect(await db.select().from(schema.usageRecord).where(eq(schema.usageRecord.runId, 'r-u'))).toHaveLength(0)
})

test('assistant/message không có text (chỉ gọi tool) thì không tạo tin bot', async () => {
  await db.insert(schema.run).values({ id: 'r2', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  await p.handle({ type: 'event.durable', botId: 'b1', runId: 'r2', eventType: 'assistant/message', data: { message: { content: [{ type: 'tool-call', name: 'bash' }], source: { model: 'm' } } } })
  await p.flushAll()
  const msgs = await db.select().from(schema.message).where(eq(schema.message.runId, 'r2'))
  expect(msgs).toHaveLength(0)
})

test('đã yêu cầu dừng thì turn/end chuyển run sang cancelled', async () => {
  await db.insert(schema.run).values({ id: 'r3', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', status: 'running' })
  p.markCancelRequested('r3')
  await p.handle({ type: 'event.durable', botId: 'b1', runId: 'r3', eventType: 'turn/end', data: { reason: { kind: 'interrupted' } } })
  expect((await run('r3')).status).toBe('cancelled')
})

test('lượt đã cancelled: turn/end muộn (completed, blocked) không ghi đè, không bắn thêm sự kiện', async () => {
  await db.insert(schema.run).values({ id: 'r3b', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  await p.handle({ type: 'event.durable', botId: 'b1', runId: 'r3b', eventType: 'turn/start', data: { turn: 1 } })
  p.markCancelRequested('r3b')
  await p.handle({ type: 'event.durable', botId: 'b1', runId: 'r3b', eventType: 'turn/end', data: { turn: 1, reason: { kind: 'aborted' } } })
  expect((await run('r3b')).status).toBe('cancelled')
  for (const kind of ['completed', 'blocked']) await p.handle({ type: 'event.durable', botId: 'b1', runId: 'r3b', eventType: 'turn/end', data: { turn: 2, reason: { kind } } })
  expect(await run('r3b')).toMatchObject({ status: 'cancelled', error: null })
  const events = await db.transaction((tx) => listEvents(tx, master, { threadId: 'th1', afterSeq: 0, limit: 1000 }))
  expect(events.filter((e) => 'runId' in e.event && e.event.runId === 'r3b' && e.event.type.startsWith('run.') && e.event.type !== 'run.started').map((e) => e.event.type)).toEqual(['run.cancelled'])
})

test('lượt bị lái cắt ngang rồi người dùng bấm Dừng: vẫn là cancelled, turn/end muộn không ghi đè', async () => {
  await db.insert(schema.run).values({ id: 'r3e', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  await p.handle({ type: 'event.durable', botId: 'b1', runId: 'r3e', eventType: 'turn/start', data: { turn: 1 } })
  await p.handle({ type: 'steer.interrupted', botId: 'b1', runId: 'r3e', partial: '' })
  p.markCancelRequested('r3e')
  await p.handle({ type: 'event.durable', botId: 'b1', runId: 'r3e', eventType: 'turn/end', data: { turn: 1, reason: { kind: 'aborted' } } })
  await p.handle({ type: 'event.durable', botId: 'b1', runId: 'r3e', eventType: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } })
  expect((await run('r3e')).status).toBe('cancelled')
})

test('lượt quá giờ đã đánh lỗi: turn/end aborted do chính lần huỷ đó sinh ra không đổi thành cancelled', async () => {
  await db.insert(schema.run).values({ id: 'r3d', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  await p.handle({ type: 'event.durable', botId: 'b1', runId: 'r3d', eventType: 'turn/start', data: { turn: 1 } })
  p.markCancelRequested('r3d')
  await p.failRun('r3d', 'quá thời gian cho một lượt')
  await p.handle({ type: 'event.durable', botId: 'b1', runId: 'r3d', eventType: 'turn/end', data: { turn: 1, reason: { kind: 'aborted' } } })
  expect((await run('r3d')).status).toBe('failed')
})

const runEvents = async (id: string) => (await db.transaction((tx) => listEvents(tx, master, { threadId: 'th1', afterSeq: 0, limit: 1000 })))
  .filter((e) => 'runId' in e.event && e.event.runId === id && e.event.type.startsWith('run.')).map((e) => e.event.type)

test('lượt quá giờ đã đánh lỗi, con xong đánh thức cha: lượt đánh thức chạy lại (chịu sweep, có Dừng), kết thúc vẫn failed giữ lỗi, không có run.completed', async () => {
  await db.insert(schema.run).values({ id: 'r3f', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  await p.handle({ type: 'event.durable', botId: 'b1', runId: 'r3f', eventType: 'turn/start', data: { turn: 1 } })
  p.markCancelRequested('r3f')
  await p.failRun('r3f', 'quá thời gian cho một lượt')
  await p.handle({ type: 'event.durable', botId: 'b1', runId: 'r3f', eventType: 'turn/end', data: { turn: 1, reason: { kind: 'aborted' } } })
  expect((await run('r3f')).status).toBe('failed')
  // Con xong: cha chạy một lượt nữa trong cùng run.
  await p.handle({ type: 'event.durable', botId: 'b1', runId: 'r3f', eventType: 'turn/start', data: { turn: 2 } })
  const mid = await run('r3f')
  expect(mid.status).toBe('running')
  expect(mid.endedAt).toBeNull()
  expect(mid.startedAt!.getTime()).toBeGreaterThan(Date.now() - 60_000)
  expect(mid.error).toEqual({ message: 'quá thời gian cho một lượt' })
  await p.handle({ type: 'event.durable', botId: 'b1', runId: 'r3f', eventType: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } })
  expect(await run('r3f')).toMatchObject({ status: 'failed', error: { message: 'quá thời gian cho một lượt' } })
  const types = await runEvents('r3f')
  expect(types).not.toContain('run.completed')
  expect(types.at(-1)).toBe('run.failed')
})

test('lượt đánh thức sau khi bị đánh lỗi mà người dùng bấm Dừng: thành cancelled như mọi lượt đang chạy', async () => {
  await db.insert(schema.run).values({ id: 'r3g', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  await p.handle({ type: 'event.durable', botId: 'b1', runId: 'r3g', eventType: 'turn/start', data: { turn: 1 } })
  await p.failRun('r3g', 'quá thời gian cho một lượt')
  await p.handle({ type: 'event.durable', botId: 'b1', runId: 'r3g', eventType: 'turn/start', data: { turn: 2 } })
  p.markCancelRequested('r3g')
  await p.handle({ type: 'event.durable', botId: 'b1', runId: 'r3g', eventType: 'turn/end', data: { turn: 2, reason: { kind: 'aborted' } } })
  expect(await run('r3g')).toMatchObject({ status: 'cancelled', error: null })
})

test('lượt đã failed: turn/end completed muộn mà không có turn/start mới không đổi lỗi thành completed', async () => {
  await db.insert(schema.run).values({ id: 'r3h', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  await p.handle({ type: 'event.durable', botId: 'b1', runId: 'r3h', eventType: 'turn/start', data: { turn: 1 } })
  await p.failRun('r3h', 'model không tồn tại')
  await p.handle({ type: 'event.durable', botId: 'b1', runId: 'r3h', eventType: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  expect(await run('r3h')).toMatchObject({ status: 'failed', error: { message: 'model không tồn tại' } })
  expect(await runEvents('r3h')).not.toContain('run.completed')
})

test('mở lại lượt đã completed: giờ của lượt tính lại từ đầu, chưa có giờ kết thúc; sweep không coi là quá giờ', async () => {
  const old = new Date(Date.now() - 60 * 60_000)
  await db.insert(schema.run).values({ id: 'r3c', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', status: 'completed', startedAt: old, endedAt: old })
  await p.handle({ type: 'event.durable', botId: 'b1', runId: 'r3c', eventType: 'turn/start', data: { turn: 2 } })
  const r = await run('r3c')
  expect(r.status).toBe('running')
  expect(r.startedAt!.getTime()).toBeGreaterThan(Date.now() - 60_000)
  expect(r.endedAt).toBeNull()
  expect((await p.runningLongerThan(60_000)).map((x) => x.id)).not.toContain('r3c')
  await p.handle({ type: 'event.durable', botId: 'b1', runId: 'r3c', eventType: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } })
  expect((await run('r3c')).status).toBe('completed')
})

test('lỗi 2: mở lại lượt đã xong hoặc đã lỗi phát run.started: web đã xoá lượt khỏi chỗ đang chạy nên không có nút Dừng', async () => {
  const old = new Date(Date.now() - 60 * 60_000)
  const startedOf = async (id: string) => (await db.transaction((tx) => listEvents(tx, master, { threadId: 'th1', afterSeq: 0 }))).filter((e) => e.event.type === 'run.started' && e.event.runId === id)
  for (const status of ['completed', 'failed'] as const) {
    const id = `r-mo-${status}`
    await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', status, startedAt: old, endedAt: old })
    await p.handle({ type: 'event.durable', botId: 'b1', runId: id, eventType: 'turn/start', data: { turn: 2 } })
    expect((await run(id)).status).toBe('running')
    expect(await startedOf(id)).toHaveLength(1)
    // Lượt đang chạy thì không phát lại.
    await p.handle({ type: 'event.durable', botId: 'b1', runId: id, eventType: 'turn/start', data: { turn: 3 } })
    expect(await startedOf(id)).toHaveLength(1)
  }
})

test('rotated cập nhật segment; error có runId thì run failed', async () => {
  await p.handle({ type: 'rotated', botId: 'b1', segment: 2 })
  expect((await db.select().from(schema.bot).where(eq(schema.bot.id, 'b1')))[0].segment).toBe(2)
  await db.insert(schema.run).values({ id: 'r4', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  await p.handle({ type: 'error', botId: 'b1', runId: 'r4', message: 'hỏng' })
  expect(await run('r4')).toMatchObject({ status: 'failed' })
})

test('turn/end lỗi: chat và lượt chạy nhận câu lỗi, không phải JSON thô của dsh', async () => {
  await db.insert(schema.run).values({ id: 'r-loi', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  await p.handle({ type: 'event.durable', botId: 'b1', runId: 'r-loi', eventType: 'turn/end', data: { reason: { kind: 'error', error: { message: 'model không tồn tại', code: 'UNKNOWN_MODEL' } } } })
  expect(await run('r-loi')).toMatchObject({ status: 'failed', error: { message: 'model không tồn tại' } })
  await db.insert(schema.run).values({ id: 'r-la', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  await p.handle({ type: 'event.durable', botId: 'b1', runId: 'r-la', eventType: 'turn/end', data: { reason: { kind: 'la' } } })
  expect(await run('r-la')).toMatchObject({ status: 'failed', error: { message: '{"kind":"la"}' } })
})

test('steer.interrupted: lưu phần đã viết thành tin bot, run vẫn chạy', async () => {
  await db.insert(schema.run).values({ id: 'rs', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  await p.handle({ type: 'event.durable', botId: 'b1', runId: 'rs', eventType: 'turn/start', data: { turn: 1 } })
  await p.handle({ type: 'stream.chunk', botId: 'b1', runId: 'rs', text: 'Ngày xửa ' })
  await p.handle({ type: 'steer.interrupted', botId: 'b1', runId: 'rs', partial: 'Ngày xửa ngày xưa' })
  await p.flushAll()
  const bots = await db.select().from(schema.message).where(eq(schema.message.runId, 'rs'))
  expect(bots).toHaveLength(1)
  const evs = await db.transaction((tx) => listEvents(tx, master, { threadId: 'th1', afterSeq: 0 }))
  const last = evs.at(-1)!.event
  expect(last.type === 'thread.message.created' && last.message.blocks).toEqual([{ type: 'text', text: 'Ngày xửa ngày xưa' }])
  expect(await run('rs')).toMatchObject({ status: 'running' })
})

test('lượt routine đã routine_skip: run.completed mang cờ skipped, run ghi skipped', async () => {
  await db.insert(schema.run).values({ id: 'r-skip', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', status: 'running', trigger: 'routine' })
  p.skipRun('r-skip')
  await p.handle({ type: 'event.durable', botId: 'b1', runId: 'r-skip', eventType: 'turn/end', data: { reason: { kind: 'completed' } } })
  expect(await run('r-skip')).toMatchObject({ status: 'completed', skipped: true })
  const evs = await db.transaction((tx) => listEvents(tx, master, { threadId: 'th1', afterSeq: 0 }))
  expect(evs.map((e) => e.event).filter((e) => 'runId' in e && e.runId === 'r-skip' && e.type === 'run.completed')).toEqual([{ type: 'run.completed', runId: 'r-skip', skipped: true }])

  await db.insert(schema.run).values({ id: 'r-noskip', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', status: 'running' })
  await p.handle({ type: 'event.durable', botId: 'b1', runId: 'r-noskip', eventType: 'turn/end', data: { reason: { kind: 'completed' } } })
  expect(await run('r-noskip')).toMatchObject({ status: 'completed', skipped: false })
  const all = await db.transaction((tx) => listEvents(tx, master, { threadId: 'th1', afterSeq: 0 }))
  expect(all.map((e) => e.event).filter((e) => 'runId' in e && e.runId === 'r-noskip' && e.type === 'run.completed')).toEqual([{ type: 'run.completed', runId: 'r-noskip' }])
})

test('NC21b: lượt Theo dõi chạm trần lượt model (turn/end lỗi dạng reason.failure) kết thúc như xong, lặng lẽ, không run.failed', async () => {
  const limit = { kind: 'error', failure: { code: 'BAD_REQUEST', message: `${TURN_LIMIT_MARK} lượt này đã dùng hết 3 lượt model` } }
  await db.insert(schema.run).values({ id: 'r-cap', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', status: 'running', trigger: 'routine', maxModelCalls: 3 })
  p.holdText('r-cap'); p.skipRun('r-cap')
  await p.handle({ type: 'event.durable', botId: 'b1', runId: 'r-cap', eventType: 'turn/end', data: { reason: limit } })
  expect(await run('r-cap')).toMatchObject({ status: 'completed', skipped: true, error: null })
  const evs = (await db.transaction((tx) => listEvents(tx, master, { threadId: 'th1', afterSeq: 0 }))).map((e) => e.event).filter((e) => 'runId' in e && e.runId === 'r-cap')
  expect(evs.some((e) => e.type === 'run.failed')).toBe(false)
  expect(evs.filter((e) => e.type === 'run.completed')).toEqual([{ type: 'run.completed', runId: 'r-cap', skipped: true }])

  // Lượt thường (không có trần) gặp cùng câu lỗi vẫn là lỗi; lỗi khác của lượt Theo dõi cũng vẫn là lỗi.
  await db.insert(schema.run).values({ id: 'r-nocap', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', status: 'running' })
  await p.handle({ type: 'event.durable', botId: 'b1', runId: 'r-nocap', eventType: 'turn/end', data: { reason: limit } })
  expect(await run('r-nocap')).toMatchObject({ status: 'failed' })
  await db.insert(schema.run).values({ id: 'r-cap-other', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', status: 'running', trigger: 'routine', maxModelCalls: 3 })
  await p.handle({ type: 'event.durable', botId: 'b1', runId: 'r-cap-other', eventType: 'turn/end', data: { reason: { kind: 'error', failure: { message: 'mạng đứt' } } } })
  expect(await run('r-cap-other')).toMatchObject({ status: 'failed', error: { message: 'mạng đứt' } })
})

// Thẻ subagent: đọc lại thẻ từ tin bot đã lưu.
const cardOf = async (childId: string) => {
  const msgs = await db.transaction((tx) => listMessages(tx, master, { threadId: 'th1', limit: 200 }))
  for (const m of msgs) {
    const b = m.blocks.find((x) => x.type === 'card') as { card: Record<string, unknown> } | undefined
    if (b?.card?.childId === childId) return b.card
  }
  return undefined
}

test('subagent: start đăng thẻ running, end đổi thành done có tóm tắt; failed ghi rõ; end lạ bị bỏ qua', async () => {
  await p.handle({ type: 'subagent', botId: 'b1', runId: 'r1', childId: 'c1', phase: 'start', task: 'Đọc báo cáo' })
  expect(await cardOf('c1')).toMatchObject({ kind: 'subagent', task: 'Đọc báo cáo', state: 'running' })
  await p.handle({ type: 'subagent', botId: 'b1', runId: 'r1', childId: 'c1', phase: 'end', summary: 'Có 3 ý' })
  expect(await cardOf('c1')).toMatchObject({ state: 'done', summary: 'Có 3 ý', task: 'Đọc báo cáo' })
  await p.handle({ type: 'subagent', botId: 'b1', runId: 'r1', childId: 'c2', phase: 'start', task: 'x' })
  await p.handle({ type: 'subagent', botId: 'b1', runId: undefined, childId: 'c2', phase: 'end', failed: true })
  expect(await cardOf('c2')).toMatchObject({ state: 'failed' })
  await p.handle({ type: 'subagent', botId: 'b1', runId: 'r1', childId: 'khong-co', phase: 'end', summary: 'x' })
  expect(await cardOf('khong-co')).toBeUndefined()
})

test('subagent: runner chết (failRunningOfSpace) thì thẻ đang chạy thành lỗi', async () => {
  await p.handle({ type: 'subagent', botId: 'b1', runId: 'r1', childId: 'c3', phase: 'start', task: 'Việc dài' })
  await p.failRunningOfSpace('s1', 'runner đã dừng')
  expect(await cardOf('c3')).toMatchObject({ state: 'failed', task: 'Việc dài' })
})

test('subagent: tin không có childId dạng chuỗi bị bỏ qua', async () => {
  const before = await db.transaction((tx) => listMessages(tx, master, { threadId: 'th1', limit: 500 }))
  await p.handle({ type: 'subagent', botId: 'b1', runId: 'r1', phase: 'start', task: 'không id' })
  await p.handle({ type: 'subagent', botId: 'b1', runId: 'r1', childId: 5, phase: 'start', task: 'id số' })
  const after = await db.transaction((tx) => listMessages(tx, master, { threadId: 'th1', limit: 500 }))
  expect(after).toHaveLength(before.length)
})

// Thẻ mục tiêu: một thẻ cho mỗi goal, theo goalId; luôn kết thúc ở một trạng thái cuối.
const goalCardOf = async (goalId: string) => {
  const msgs = await db.transaction((tx) => listMessages(tx, master, { threadId: 'th1', limit: 500 }))
  return msgs.flatMap((m) => m.blocks.flatMap((x) => (x.type === 'card' && x.card.goalId === goalId ? [x.card] : [])))
}
const goalMsg = (goalId: string, extra: Record<string, unknown>) => ({ type: 'goal', botId: 'b1', runId: 'r1', goalId, objective: 'Rà hợp đồng', round: 0, maxRounds: 10, state: 'running', ...extra })

test('goal: start đăng một thẻ, update đổi tại chỗ theo goalId kể cả khi lượt đã đổi; start lặp không đăng thêm', async () => {
  await p.handle(goalMsg('g1', { phase: 'start' }))
  await p.handle(goalMsg('g1', { phase: 'start' }))
  await p.handle(goalMsg('g1', { phase: 'update', runId: 'r-khac', round: 3 }))
  expect(await goalCardOf('g1')).toEqual([{ kind: 'goal', goalId: 'g1', objective: 'Rà hợp đồng', round: 3, maxRounds: 10, state: 'running' }])
  await p.handle(goalMsg('g1', { phase: 'update', objective: undefined, round: 4, state: 'blocked', blockedReason: 'Cần OTP' }))
  expect(await goalCardOf('g1')).toEqual([expect.objectContaining({ round: 4, state: 'blocked', blockedReason: 'Cần OTP', objective: 'Rà hợp đồng' })])
  await p.handle(goalMsg('khong-co', { phase: 'update', round: 2 }))
  expect(await goalCardOf('khong-co')).toEqual([])
})

test('goal: xong thì thôi theo dõi, tin muộn không đổi thẻ', async () => {
  await p.handle(goalMsg('g2', { phase: 'start' }))
  await p.handle(goalMsg('g2', { phase: 'update', round: 0, state: 'done' }))
  await p.handle(goalMsg('g2', { phase: 'update', round: 5, state: 'running' }))
  expect(await goalCardOf('g2')).toEqual([expect.objectContaining({ round: 0, state: 'done' })])
})

test('goal: Dừng (stopGoals) đưa thẻ đang chạy của bot về stopped, giữ số vòng', async () => {
  await p.handle(goalMsg('g3', { phase: 'start', round: 5 }))
  await p.stopGoals(privateSession('b1'))
  expect(await goalCardOf('g3')).toEqual([expect.objectContaining({ round: 5, maxRounds: 10, state: 'stopped' })])
})

test('goal: lượt hỏng hoặc quá giờ (failRun) thì thẻ goal của lượt đó thành stopped; lượt khác không ảnh hưởng', async () => {
  await db.insert(schema.run).values({ id: 'r-g4', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', status: 'running' })
  await db.insert(schema.run).values({ id: 'r-g5', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', status: 'running' })
  await p.handle(goalMsg('g4', { phase: 'start', runId: 'r-g4', round: 2 }))
  await p.handle(goalMsg('g5', { phase: 'start', runId: 'r-g5' }))
  await p.failRun('r-g4', 'quá thời gian cho một lượt')
  expect(await goalCardOf('g4')).toEqual([expect.objectContaining({ round: 2, state: 'stopped' })])
  expect(await goalCardOf('g5')).toEqual([expect.objectContaining({ state: 'running' })])
  await p.stopGoals(privateSession('b1'))
})

test('goal: runner chết (failRunningOfSpace) thì thẻ đang chạy thành stopped', async () => {
  await p.handle(goalMsg('g6', { phase: 'start', round: 1 }))
  await p.failRunningOfSpace('s1', 'runner đã dừng')
  expect(await goalCardOf('g6')).toEqual([expect.objectContaining({ round: 1, state: 'stopped' })])
})

test('goal: runtime khởi động lại (bản đồ rỗng) thì thẻ running trong DB thành stopped, thẻ vừa đăng không bị đụng', async () => {
  await p.handle(goalMsg('g7', { phase: 'start', round: 4 }))
  const restarted = new Projector(db, master, { flushMs: 20 })
  await restarted.handle(goalMsg('g8', { phase: 'start' }))
  expect(await restarted.failStaleSubagents(privateSession('b1'))).toBeGreaterThanOrEqual(1)
  expect(await goalCardOf('g7')).toEqual([expect.objectContaining({ round: 4, state: 'stopped' })])
  expect(await goalCardOf('g8')).toEqual([expect.objectContaining({ state: 'running' })])
  await restarted.stopGoals(privateSession('b1'))
})

test('goal: hết giờ (timeout) là trạng thái cuối, tin muộn không đổi thẻ; trạng thái lạ không lọt vào thẻ', async () => {
  await p.handle(goalMsg('g-t', { phase: 'start' }))
  await p.handle(goalMsg('g-t', { phase: 'update', round: 5, state: 'timeout' }))
  await p.handle(goalMsg('g-t', { phase: 'update', round: 6, state: 'running' }))
  expect(await goalCardOf('g-t')).toEqual([expect.objectContaining({ round: 5, state: 'timeout' })])
  await p.handle(goalMsg('g-l', { phase: 'start', state: 'la-hoac' }))
  expect(await goalCardOf('g-l')).toEqual([expect.objectContaining({ state: 'running' })])
  await p.stopGoals(privateSession('b1'))
})

// Tin chuyển model của runner: ghi thành tin hệ thống trong thread, Task sau vẽ thẻ.
const modelCards = async (runId: string) => {
  const msgs = await db.transaction((tx) => listMessages(tx, master, { threadId: 'th1', limit: 500 }))
  return msgs.flatMap((m) => m.runId === runId ? m.blocks.flatMap((b) => (b.type === 'card' && ['model_switch', 'model_failed', 'model_return'].includes(String(b.card.kind)) ? [{ m, card: b.card }] : [])) : [])
}

test('model.return: ghi thẻ model_return là tin hệ thống, có giờ hết nghỉ ở lý do chuyển', async () => {
  await db.insert(schema.run).values({ id: 'r-mr', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  await p.handle({ type: 'model.return', botId: 'b1', runId: 'r-mr', to: 'ca/chat-a' })
  const got = await modelCards('r-mr')
  expect(got).toHaveLength(1)
  expect(got[0].m.role).toBe('system')
  expect(got[0].card).toEqual({ kind: 'model_return', to: 'ca/chat-a' })
  // Thẻ không đổi trạng thái lượt.
  expect((await run('r-mr')).status).toBe('queued')
  const causes = [{ kind: 'limit', name: 'chat-a', until: 1_800_000_000_000 }]
  await p.handle({ type: 'model.switch', botId: 'b1', runId: 'r-mr', to: 'cb/chat-b', causes, noImage: false })
  expect((await modelCards('r-mr')).at(-1)!.card).toEqual({ kind: 'model_switch', to: 'cb/chat-b', causes, noImage: false })
})

test('model.switch: ghi một tin hệ thống trong lượt, không đổi trạng thái lượt', async () => {
  await db.insert(schema.run).values({ id: 'r-ms', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  await p.handle({ type: 'event.durable', botId: 'b1', runId: 'r-ms', eventType: 'turn/start', data: { turn: 1 } })
  await p.handle({ type: 'stream.chunk', botId: 'b1', runId: 'r-ms', text: 'Đang viết dở' })
  const causes = [{ kind: 'limit', name: 'chat-a' }, { kind: 'off', name: 'Khoá riêng' }]
  await p.handle({ type: 'model.switch', botId: 'b1', runId: 'r-ms', to: 'ca/chat-b', causes, noImage: true })
  const got = await modelCards('r-ms')
  expect(got).toHaveLength(1)
  expect(got[0].m).toMatchObject({ role: 'system', runId: 'r-ms' })
  expect(got[0].card).toEqual({ kind: 'model_switch', to: 'ca/chat-b', causes, noImage: true })
  expect((await run('r-ms')).status).toBe('running')
  // Phần chữ đang chờ ra trước thẻ, nên thẻ nằm đúng chỗ trong dòng thời gian.
  const evs = await db.transaction((tx) => listEvents(tx, master, { threadId: 'th1', afterSeq: 0, limit: 1000 }))
  expect(evs.map((e) => e.event).filter((e) => (e.type === 'thread.message.created' ? e.message.runId : 'runId' in e ? e.runId : '') === 'r-ms').map((e) => e.type)).toEqual(['run.started', 'thread.progress', 'thread.message.created'])
  // noImage vắng thì là false.
  await p.handle({ type: 'model.switch', botId: 'b1', runId: 'r-ms', to: 'ca/chat-c', causes: [{ kind: 'error', name: 'chat-b' }] })
  expect((await modelCards('r-ms')).map((x) => x.card)).toEqual([expect.anything(), { kind: 'model_switch', to: 'ca/chat-c', causes: [{ kind: 'error', name: 'chat-b' }], noImage: false }])
})

test('model.switch: không làm sidebar coi là tin của bot', async () => {
  await db.insert(schema.run).values({ id: 'r-ms2', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  await p.handle({ type: 'model.switch', botId: 'b1', runId: 'r-ms2', to: 'ca/chat-b', causes: [{ kind: 'auth', name: 'chat-a' }], noImage: false })
  const [{ m }] = await modelCards('r-ms2')
  // Mọi truy vấn "tin của bot" (câu trả lời cuối, thẻ chờ) đọc role 'bot'; tin này là 'system' nên không lọt vào đó.
  expect(m.role).toBe('system')
  expect(await db.transaction((tx) => runBotText(tx, master, 'r-ms2'))).toBe('')
  expect(await db.transaction((tx) => waitingCardsOfRuns(tx, master, 's1', ['r-ms2']))).toEqual([])
})

test('model.failed: ghi thẻ model_failed, lượt vẫn báo lỗi như hiện nay', async () => {
  await db.insert(schema.run).values({ id: 'r-mf', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  const failures = [{ model: 'ca/chat-a', kind: 'limit', until: '2026-11-04T10:00:00.000Z' }, { model: 'cb/chat-b', kind: 'auth' }]
  await p.handle({ type: 'model.failed', botId: 'b1', runId: 'r-mf', failures })
  await p.handle({ type: 'error', botId: 'b1', runId: 'r-mf', message: 'Mọi model đều lỗi' })
  const got = await modelCards('r-mf')
  expect(got).toHaveLength(1)
  expect(got[0].m.role).toBe('system')
  expect(got[0].card).toEqual({ kind: 'model_failed', failures })
  expect(await run('r-mf')).toMatchObject({ status: 'failed', error: { message: 'Mọi model đều lỗi' } })
})

test('GĐ 6E1: khởi động lại → lượt người dùng đang xếp hàng mà không còn lời nhắn thành failed kèm run.failed; lượt waiting của routine không đụng', async () => {
  await db.insert(schema.run).values([
    { id: 'r-cho', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', status: 'waiting' },
    { id: 'r-routine', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', status: 'waiting', trigger: 'routine' },
  ])
  const bootAt = new Date(Date.now() + 1000)
  // Lượt tới sau mốc khởi động (đã vào hàng của tiến trình mới) không bị đánh lỗi.
  await db.insert(schema.run).values({ id: 'r-moi', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', status: 'waiting', createdAt: new Date(bootAt.getTime() + 1000) })
  expect(await p.takeUserRunsAfterRestart('runtime đã khởi động lại', bootAt)).toEqual([])
  expect(await run('r-moi')).toMatchObject({ status: 'waiting' })
  expect(await run('r-cho')).toMatchObject({ status: 'failed', error: { message: 'runtime đã khởi động lại' } })
  expect((await run('r-cho')).endedAt).toBeInstanceOf(Date)
  expect(await run('r-routine')).toMatchObject({ status: 'waiting' })
  const evs = await db.transaction((tx) => listEvents(tx, master, { threadId: 'th1', afterSeq: 0 }))
  expect(evs.filter((e) => e.event.type === 'run.failed' && e.event.runId === 'r-cho')).toHaveLength(1)
})

test('NC3 phần D: carryStart không cắt giữa khoá; chữ dài không có đầu khoá vẫn ra hết', () => {
  expect(carryStart('Dạ, chào chị')).toBe('Dạ, chào chị'.length)
  expect(carryStart(`mã là ghp_${'a'.repeat(20)}`)).toBe('mã là '.length)
  expect(carryStart(`mã là ghp_${'a'.repeat(36)} ạ.`)).toBe(`mã là ghp_${'a'.repeat(36)} ạ.`.length)
  expect(carryStart('mã là gh')).toBe('mã là '.length)
  expect(carryStart('số 12345')).toBe('số '.length)
  expect(carryStart('x'.repeat(400))).toBe(400)
  expect(carryStart(`https://x.vn/?t=ghp_${'a'.repeat(10)}`)).toBe('https://x.vn/?t='.length)
  const pem = 'khoá:\n-----BEGIN RSA PRIVATE KEY-----\nMIIE\nabc'
  expect(carryStart(pem)).toBe('khoá:\n'.length)
  expect(carryStart(`${pem}\n-----END RSA PRIV`)).toBe('khoá:\n'.length)
  expect(carryStart(`${pem}\n-----END RSA PRIVATE KEY----- xong`)).toBe(`${pem}\n-----END RSA PRIVATE KEY----- xong`.length)
})

// Khoá giả ghép lúc chạy.
const abc36 = 'abcdefghijklmnopqrstuvwxyz0123456789'
const ghKey = `ghp_${Array.from({ length: 36 }, (_, i) => abc36[(i * 7) % 36]).join('')}`
const pemKey = `-----BEGIN RSA PRIVATE KEY-----\n${'Q'.repeat(64)}\n${'Z'.repeat(64)}\n-----END RSA PRIVATE KEY-----`
/** Khối PEM trong chuỗi JSON (xuống dòng viết là `\n` hai ký tự). */
const pemJson = `-----BEGIN RSA PRIVATE KEY-----\\n${'Q'.repeat(64)}\\n-----END RSA PRIVATE KEY-----`
const jwtKey = `eyJ${'a'.repeat(3000)}.eyJ${'b'.repeat(2000)}.${'c'.repeat(40)}`
/** Stream từng chunk, mỗi chunk một nhịp ghi, rồi tin trả lời; trả bản nháp ghép từ mọi delta và chữ tin bot đã lưu. */
async function streamRun(id: string, chunks: string[]) {
  await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  await p.handle({ type: 'event.durable', botId: 'b1', runId: id, eventType: 'turn/start', data: { turn: 1 } })
  for (const part of chunks) {
    await p.handle({ type: 'stream.chunk', botId: 'b1', runId: id, text: part })
    await p.handle({ type: '__flush', botId: 'b1', runId: id })
  }
  await p.handle({ type: 'event.durable', botId: 'b1', runId: id, eventType: 'assistant/message', data: { turn: 1, step: 1, message: { content: [{ type: 'text', text: chunks.join('') }] } } })
  await p.flushAll()
  const evs = (await db.transaction((tx) => listEvents(tx, master, { threadId: 'th1', afterSeq: 0, limit: 1000 }))).map((e) => e.event)
  const draft = evs.flatMap((e) => (e.type === 'thread.progress' && e.runId === id ? [e.delta] : [])).join('')
  const msgs = await db.transaction((tx) => listMessages(tx, master, { threadId: 'th1' }))
  const saved = msgs.filter((m) => m.runId === id && m.role === 'bot').flatMap((m) => m.blocks.flatMap((b) => (b.type === 'text' ? [b.text] : []))).join('')
  return { draft, saved, raw: JSON.stringify(evs.filter((e) => 'runId' in e && e.runId === id)) }
}
const pieces = (k: string, ...cuts: number[]) => [0, ...cuts, k.length].slice(1).map((e, i, a) => k.slice(i ? a[i - 1] : 0, e))

test.each([
  ['A: khoá trọn một chunk rồi " ạ."', ['Mã là ', ghKey, ' ạ.'], ghKey, 'Mã là [khoá bị che · 40 ký tự] ạ.'],
  ['C: khoá cắt ba đoạn', ['Mã kho là ', ...pieces(ghKey, 10, 25), ' nhé ạ, chị lưu lại'], ghKey, 'Mã kho là [khoá bị che · 40 ký tự] nhé ạ, chị lưu lại'],
  ['G: mỗi lần 3 ký tự', ['Mã là ', ...ghKey.match(/.{1,3}/g)!, ' ạ'], ghKey, 'Mã là [khoá bị che · 40 ký tự] ạ'],
  ['E: PEM rồi xuống dòng', ['khoá:\n', pemKey.slice(0, 100), pemKey.slice(100), '\n'], pemKey, `khoá:\n[khoá bị che · ${pemKey.length} ký tự]\n`],
  ['F: PEM, chunk cuối là dòng END', ['khoá:\n', pemKey.slice(0, 160), pemKey.slice(160)], pemKey, `khoá:\n[khoá bị che · ${pemKey.length} ký tự]`],
  ['H: JWT 5k ký tự', ['tok ', ...jwtKey.match(/.{1,50}/g)!, ' ok'], jwtKey, `tok [khoá bị che · ${jwtKey.length} ký tự] ok`],
  // Vòng 2 (review I1a, I1b): ranh trái sau `\n` của JSON, PEM cắt giữa `-----BEGIN `, khoá dính chữ trước (không phải khoá).
  ['J1: JSON \\n rồi khoá, mỗi lần 3 ký tự', ['{"t":"dòng\\n', ...`${ghKey}"}`.match(/.{1,3}/g)!, ' ok'], ghKey, '{"t":"dòng\\n[khoá bị che · 40 ký tự]"} ok'],
  ['J3: JSON \\n rồi khoá, mỗi lần 8 ký tự', ['{"t":"dòng\\n', ...`${ghKey}"}`.match(/.{1,8}/g)!, ' ok'], ghKey, '{"t":"dòng\\n[khoá bị che · 40 ký tự]"} ok'],
  ['P1: JSON cert rồi khoá, cắt giữa BEGIN', ['{"k":"-----END CERTIFICATE-----\\n-----BEG', `${pemJson.slice(8)}"} ok`], pemJson, `{"k":"-----END CERTIFICATE-----\\n[khoá bị che · ${pemJson.length} ký tự]"} ok`],
  ['P1b: cắt sau dấu gạch', ['{"k":"x\\n-----', `${pemJson.slice(5)}"} ok`], pemJson, `{"k":"x\\n[khoá bị che · ${pemJson.length} ký tự]"} ok`],
  ['P2: ab-----BEG', [`ab${pemKey.slice(0, 8)}`, `${pemKey.slice(8)} ok`], pemKey, `ab[khoá bị che · ${pemKey.length} ký tự] ok`],
  ['W1: tokenghp_ không phải khoá', ['tokenghp_', ghKey.slice(4), ' ok'], '', `tokenghp_${ghKey.slice(4)} ok`],
] as Array<[string, string[], string, string]>)('NC3 phần D (review I1) %s: ghép mọi delta không có khoá rõ, bản nháp khớp tin cuối', async (name, chunks, key, want) => {
  const r = await streamRun(`r-k-${name.split(':')[0]}`, chunks)
  expect(r.draft).toBe(want)
  expect(r.saved).toBe(want)
  if (key) for (const frag of [key.slice(4, 16), key.slice(-12), 'Q'.repeat(16), 'Z'.repeat(16)].filter((f) => key.includes(f))) expect(r.raw).not.toContain(frag)
})

test('NC3 phần D (review I1, vòng 2): quét mọi điểm cắt hai và ba mảnh, token 1–8 ký tự — bản nháp ghép lại luôn khớp bản che cả tin', () => {
  // Mô phỏng đúng flush: giữ từ carryStart(chữ chờ, hai ký tự đã ghi), che phần ghi kèm ranh trái.
  const sim = (chunks: string[]) => {
    let pending = '', ctx = '', out = ''
    for (const c of chunks) {
      pending += c
      const at = carryStart(pending, ctx), e = pending.slice(0, at)
      pending = pending.slice(at)
      if (e) { out += redactKeys(e, ctx); ctx = (ctx + e).slice(-2) }
    }
    return out + (pending ? redactKeys(pending, ctx) : '')
  }
  const cases = [`mã ${ghKey} ạ`, `{"t":"dòng\\n${ghKey}"} ok`, `{"k":"-----END CERTIFICATE-----\\n${pemJson}"} ok`, `"x\\n${pemJson}"`, `x\n${pemKey} ok`, `ab${pemKey} ok`,
    `tok eyJ${'a'.repeat(20)}.eyJ${'b'.repeat(20)}.${'c'.repeat(20)} ok`, `bot 123456789:AA${'Z'.repeat(33)} ok`, `k=sk-ant-api03-${'Q'.repeat(40)};`, `"\\npm_${'a'.repeat(36)}"`,
    `tokenghp_${ghKey.slice(4)} ok`, `https://x.vn/?t=${ghKey}&b=1 ok`]
  for (const full of cases) {
    const want = redactKeys(full), bad: string[] = []
    for (let c = 1; c < full.length; c++) if (sim([full.slice(0, c), full.slice(c)]) !== want) bad.push(`cắt ${c}`)
    for (let n = 1; n <= 8; n++) if (sim(full.match(new RegExp(`[\\s\\S]{1,${n}}`, 'g'))!) !== want) bad.push(`token ${n}`)
    for (let c = 1; c < full.length - 1; c += 3) for (let d = c + 1; d < full.length; d += 5) if (sim([full.slice(0, c), full.slice(c, d), full.slice(d)]) !== want) bad.push(`cắt ${c},${d}`)
    expect(bad, full.slice(0, 30)).toEqual([])
  }
})

test('NC3 (review vòng 3): giá trị bí mật đã lưu (và dạng base64) bị cắt ở mọi chỗ, hai hay ba mảnh — bản nháp ghép lại bằng bản che cả tin, không có dạng rõ', () => {
  const V = 'LEAK-gia-tri-cua-kho-123', B64 = Buffer.from(V).toString('base64')
  const r = withKeys(buildRedactor([{ name: 'kho', value: V }]))
  const sim = (chunks: string[]) => {
    let pending = '', ctx = '', out = ''
    for (const c of chunks) {
      pending += c
      const at = streamCut(pending, ctx, r), e = pending.slice(0, at)
      pending = pending.slice(at)
      if (e) { out += r(e, ctx); ctx = (ctx + r.values!(e)).slice(-2) }
    }
    return out + (pending ? r(pending, ctx) : '')
  }
  // N2: khoá dính liền sau giá trị (`…${V}ghp_…`): bản cuối dò khoá trên chữ đã che giá trị nên đó là khoá.
  for (const full of [`mã kho ${V} nhé`, `${V}`, `b64=${B64};`, `hai lần ${V}${V} và ${ghKey} xong`, `"\\n${V}"`, `x ${V}${ghKey} ok`, `x ${V}${ghKey.slice(0, 2)}`, `${ghKey}${V} ok`]) {
    const want = r(full), bad: string[] = []
    expect(want).not.toContain(V)
    for (let c = 1; c < full.length; c++) if (sim([full.slice(0, c), full.slice(c)]) !== want) bad.push(`cắt ${c}`)
    for (let c = 1; c < full.length - 1; c += 2) for (let d = c + 1; d < full.length; d += 3) if (sim([full.slice(0, c), full.slice(c, d), full.slice(d)]) !== want) bad.push(`cắt ${c},${d}`)
    for (let n = 1; n <= 8; n++) if (sim(full.match(new RegExp(`[\\s\\S]{1,${n}}`, 'g'))!) !== want) bad.push(`token ${n}`)
    expect(bad, full).toEqual([])
  }
})

test('NC3 (review vòng 3): stream từng mảnh 2–3 ký tự có giá trị bí mật đã lưu và base64 của nó — bảng event không còn dạng rõ', async () => {
  const V = 'LEAK-gia-tri-cua-kho-123', B64 = Buffer.from(V).toString('base64')
  const q = new Projector(db, master, { flushMs: 20, botRedactor: async () => withKeys(buildRedactor([{ name: 'kho', value: V }])) })
  const full = `Mã kho là ${V}, mã hoá: ${B64}. Hết ạ.`
  await db.insert(schema.run).values({ id: 'r-val', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  await q.handle({ type: 'event.durable', botId: 'b1', runId: 'r-val', eventType: 'turn/start', data: { turn: 1 } })
  for (let i = 0, n = 2; i < full.length; i += n, n = n === 2 ? 3 : 2) {
    await q.handle({ type: 'stream.chunk', botId: 'b1', runId: 'r-val', text: full.slice(i, i + n) })
    await q.handle({ type: '__flush', botId: 'b1', runId: 'r-val' })
  }
  await q.handle({ type: 'event.durable', botId: 'b1', runId: 'r-val', eventType: 'assistant/message', data: { turn: 1, step: 1, message: { content: [{ type: 'text', text: full }] } } })
  await q.flushAll()
  const evs = (await db.transaction((tx) => listEvents(tx, master, { threadId: 'th1', afterSeq: 0, limit: 1000 }))).filter((e) => 'runId' in e.event && e.event.runId === 'r-val')
  const draft = evs.flatMap((e) => (e.event.type === 'thread.progress' ? [e.event.delta] : [])).join('')
  expect(evs.filter((e) => e.event.type === 'thread.progress').length).toBeGreaterThan(3)
  expect(draft).toBe('Mã kho là [bí mật: kho], mã hoá: [bí mật: kho]. Hết ạ.')
  const raw = JSON.stringify(evs)
  for (let k = 6; k <= V.length; k++) expect(raw).not.toContain(V.slice(V.length - k))
  expect(raw).not.toContain(V.slice(0, 6))
  expect(raw).not.toContain(B64.slice(0, 12))
})

test('NC3 phần D (review I1c): bí mật tạm thêm giữa lượt thì mọi delta ghi sau đó đã che giá trị đó', async () => {
  const X = 'TAM-gia-tri-giua-luot-123'
  let values: Array<{ name: string; value: string }> = [], version = 0
  const q = new Projector(db, master, { flushMs: 20, botRedactor: async () => withKeys(buildRedactor(values)), botRedactorVersion: () => String(version) })
  await db.insert(schema.run).values({ id: 'r-eph', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  await q.handle({ type: 'event.durable', botId: 'b1', runId: 'r-eph', eventType: 'turn/start', data: { turn: 1 } })
  const say = async (t: string) => { await q.handle({ type: 'stream.chunk', botId: 'b1', runId: 'r-eph', text: t }); await q.handle({ type: '__flush', botId: 'b1', runId: 'r-eph' }) }
  const deltas = async () => (await db.transaction((tx) => listEvents(tx, master, { threadId: 'th1', afterSeq: 0, limit: 1000 })))
    .flatMap((e) => (e.event.type === 'thread.progress' && e.event.runId === 'r-eph' ? [e.event.delta] : []))
  await say(`trước ${X} `)
  const before = (await deltas()).length
  // Như request_secret: bí mật tạm vào bộ nhớ, phiên bản bộ che đổi.
  values = [{ name: 'api/tam', value: X }]; version++
  await say(`sau ${X} `)
  await say(`lần nữa ${X} nhé `)
  const after = (await deltas()).slice(before)
  expect(after.length).toBeGreaterThan(0)
  for (const d of after) expect(d).not.toContain(X)
  expect(after.join('')).toContain('[bí mật: api/tam]')
  await q.handle({ type: 'event.durable', botId: 'b1', runId: 'r-eph', eventType: 'turn/end', data: { reason: { kind: 'completed' } } })
  await q.flushAll()
})

test('NC3 (review N1): giá trị tự chồng `0000` gặp dãy số 0 dài — một lần cắt dưới 50 ms, stream 40.000 số 0 mỗi nhịp 200 ký tự dưới 1 giây, bản nháp bằng bản che toàn văn', () => {
  const r = withKeys(buildRedactor([{ name: 'pin', value: '0000' }]))
  const one = `hash: ${'0'.repeat(40_000)}`
  streamCut(one, '', r)
  let t = performance.now()
  expect(streamCut(one, '', r)).toBe('hash: '.length)
  expect(performance.now() - t).toBeLessThan(50)
  let pending = '', ctx = '', out = ''
  t = performance.now()
  for (let k = 0; k < 200; k++) {
    pending += '0'.repeat(200)
    const at = streamCut(pending, ctx, r), e = pending.slice(0, at)
    pending = pending.slice(at)
    if (e) { out += r(e, ctx); ctx = (ctx + r.values!(e)).slice(-2) }
  }
  out += r(pending, ctx)
  expect(performance.now() - t).toBeLessThan(1000)
  expect(out).toBe(r('0'.repeat(40_000)))
  // Lặp `1234`: cũng tuyến tính.
  const r2 = withKeys(buildRedactor([{ name: 'pin', value: '1234' }]))
  const rep = `x ${'1234'.repeat(10_000)}12`
  t = performance.now()
  expect(streamCut(rep, '', r2)).toBe(rep.length - 2)
  expect(performance.now() - t).toBeLessThan(50)
})

test('NC5: tin tool.outcome của subagent (không lên chat) được RepeatGuard đếm, kể cả shell "exit 1" báo isError=false', async () => {
  const g = new RepeatGuard()
  const p2 = new Projector(db, master, { flushMs: 20 })
  p2.setRepeatGuard(g)
  await db.insert(schema.run).values({ id: 'r-sub', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  const args = { cmd: 'false' }
  for (let i = 0; i < 3; i++) {
    g.register('r-sub', `sub-1:c${i}`, 'shell', args)
    await p2.handle({ type: 'tool.outcome', botId: 'b1', runId: 'r-sub', toolCallId: `sub-1:c${i}`, isError: false, content: [{ type: 'text', text: 'exit 1\nlỗi' }] })
  }
  expect(g.blocked('r-sub', 'shell', args)).toBe(true)
  expect(g.blocked('r-sub', 'shell', { cmd: 'true' })).toBe(false)
})

async function groupRun(id: string, mayPass = true) {
  await db.insert(schema.thread).values({ id: 'th-g', orgId: 'o1', spaceId: 's1', kind: 'group' }).onConflictDoNothing()
  await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: 'th-g', botId: 'b1', status: 'running', mayPass })
  const botId = groupSession('b1', 'th-g')
  const durable = (eventType: string, data: Record<string, unknown>) => p.handle({ type: 'event.durable', botId, runId: id, eventType, data })
  const step = (content: unknown[], extra: Record<string, unknown> = {}) => durable('assistant/message', { message: { content, source: { model: 'm' } }, ...extra })
  const end = (kind: string) => durable('turn/end', { reason: { kind } })
  const chunk = (text: string) => p.handle({ type: 'stream.chunk', botId, runId: id, text })
  const steered = (partial: string) => p.handle({ type: 'steer.interrupted', botId, runId: id, partial })
  const events = async () => (await db.transaction((tx) => listEvents(tx, master, { threadId: 'th-g', afterSeq: 0, limit: 500 }))).map((e) => e.event).filter((e) => ('runId' in e && e.runId === id) || (e.type === 'thread.message.created' && e.message.runId === id))
  const drafts = async () => (await events()).filter((e) => e.type === 'thread.progress')
  const posts = async () => (await events()).filter((e) => e.type === 'thread.message.created')
  return { step, end, chunk, steered, events, drafts, posts }
}
const text = (t: string) => ({ type: 'text', text: t })
const calledDirectly = async (id: string) => { await db.update(schema.run).set({ mayPass: false }).where(eq(schema.run.id, id)); p.unskipRun(id) }

test('GĐ 2: lượt được pass không phát nháp; có chữ mà không pass thì đăng và hết quyền pass', async () => {
  const g = await groupRun('gp1')
  await g.chunk('Doanh thu là 5 triệu.'); await p.flushAll()
  expect(await g.drafts()).toEqual([])
  await g.step([text('Doanh thu là 5 triệu.')])
  expect(await g.posts()).toHaveLength(1)
  expect((await run('gp1')).mayPass).toBe(false)
  await g.chunk('Chi phí '); await p.flushAll()
  expect(await g.drafts()).toHaveLength(1)
})

test('GĐ 2: lượt đã pass mở lại thì không còn skipped; pass lại thì skipped', async () => {
  const g = await groupRun('gp-reopen')
  p.skipRun('gp-reopen'); await g.end('completed')
  expect((await run('gp-reopen')).skipped).toBe(true)
  await g.chunk('Có người hỏi thêm')
  expect(await run('gp-reopen')).toMatchObject({ status: 'running', skipped: false })
  p.skipRun('gp-reopen'); await g.end('completed')
  expect(await run('gp-reopen')).toMatchObject({ status: 'completed', skipped: true })
})

test('GĐ 2: chữ đi kèm lời gọi pass bị bỏ', async () => {
  const g = await groupRun('gp2')
  await g.step([text('Việc này không của tôi.'), { type: 'tool-call', name: 'pass' }])
  expect(await g.posts()).toEqual([])
  expect((await run('gp2')).mayPass).toBe(true)
})

test('GĐ 2: viết "[im lặng]" thay cho pass thì coi như pass', async () => {
  const g = await groupRun('gp3')
  await g.step([text('[im lặng]')])
  await g.end('completed')
  expect(await run('gp3')).toMatchObject({ status: 'completed', skipped: true, mayPass: true })
  expect(await g.posts()).toEqual([])
})

test('GĐ 2: lượt gọi đích danh vẫn phát nháp như cũ', async () => {
  const g = await groupRun('gp4', false)
  await g.chunk('Đang tính '); await p.flushAll()
  expect(await g.drafts()).toHaveLength(1)
})

test('GĐ 2: đã pass mà có người gọi đích danh lái vào thì câu trả lời vẫn đăng', async () => {
  const g = await groupRun('gp5')
  p.skipRun('gp5')
  await calledDirectly('gp5')
  await g.step([text('Dạ, em trả lời đây.')])
  expect(await g.posts()).toHaveLength(1)
})

test('GĐ 2: bước sau pass không lộ chữ và không tắt quyền pass', async () => {
  const g = await groupRun('gp6')
  p.skipRun('gp6')
  await g.chunk('Tôi đã im lặng.'); await p.flushAll()
  await g.step([text('Tôi đã im lặng.')])
  await g.end('completed')
  expect([...await g.drafts(), ...await g.posts()]).toEqual([])
  expect(await run('gp6')).toMatchObject({ skipped: true, mayPass: true })
})

test('GĐ 2: gọi đích danh cắt ngang bước đang viết sau pass: chữ dở của bước đó vẫn bị bỏ, câu trả lời thì đăng', async () => {
  const g = await groupRun('gp7')
  p.skipRun('gp7')
  await g.chunk('Tôi đã im ')
  await calledDirectly('gp7')
  await g.steered('Tôi đã im ')
  expect([...await g.drafts(), ...await g.posts()]).toEqual([])
  await g.step([text('Dạ, em trả lời đây.')])
  expect(await g.posts()).toHaveLength(1)
})

test('GĐ 2: lượt còn quyền pass bị lái, bị Dừng hay lỗi giữa chừng: chữ dở không ra nhóm, kết cục vẫn báo', async () => {
  const s = await groupRun('gp8')
  await s.chunk('Việc này '); await s.steered('Việc này ')
  expect([...await s.drafts(), ...await s.posts()]).toEqual([])

  const c = await groupRun('gp9')
  await c.chunk('Việc này ')
  await c.step([text('Việc này ')], { interrupted: true })
  await c.end('aborted')
  expect([...await c.drafts(), ...await c.posts()]).toEqual([])
  expect((await c.events()).at(-1)).toEqual({ type: 'run.cancelled', runId: 'gp9' })

  const f = await groupRun('gp10')
  await f.chunk('Việc này ')
  await p.failRun('gp10', 'mạng đứt')
  expect(await f.drafts()).toEqual([])
  expect((await f.events()).at(-1)).toEqual({ type: 'run.failed', runId: 'gp10', error: 'mạng đứt' })

  // Lượt gọi đích danh bị Dừng vẫn giữ phần đã viết như trước.
  const d = await groupRun('gp11', false)
  await d.step([text('Doanh thu ')], { interrupted: true })
  expect(await d.posts()).toHaveLength(1)
})

test('GĐ 2: "[im lặng]" đi cùng lời gọi tool khác: chỉ bỏ chữ, kết quả sau tool vẫn đăng', async () => {
  const g = await groupRun('gp12')
  await g.step([text('[im lặng]'), { type: 'tool-call', name: 'shell' }])
  expect(await g.posts()).toEqual([])
  expect((await run('gp12')).mayPass).toBe(true)
  await g.step([text('Doanh thu là 5 triệu.')])
  expect(await g.posts()).toHaveLength(1)
  await g.end('completed')
  expect(await run('gp12')).toMatchObject({ status: 'completed', skipped: false })
})

test('GĐ 2: tin gọi đích danh tới giữa lúc đọc cờ và skip vì "[im lặng]": câu trả lời vẫn đăng', async () => {
  const g = await groupRun('gp13')
  // Cờ đọc được là còn quyền, rồi tin đích danh tắt cờ và unskip trước khi projector kịp skip.
  const spy = vi.spyOn(p as unknown as { canStillPass(): Promise<boolean> }, 'canStillPass').mockImplementationOnce(async () => { await calledDirectly('gp13'); return true })
  try { await g.step([text('[im lặng]')]) } finally { spy.mockRestore() }
  expect(await g.posts()).toEqual([])
  await g.step([text('Dạ, em trả lời đây.')])
  expect(await g.posts()).toHaveLength(1)
})

test('GĐ 2: chính người hỏi nhắn thêm (cờ còn bật) lúc bot vừa viết "[im lặng]": câu trả lời vẫn đăng', async () => {
  const g = await groupRun('gp14')
  const spy = vi.spyOn(p as unknown as { canStillPass(): Promise<boolean> }, 'canStillPass').mockImplementationOnce(async () => { p.unskipRun('gp14'); return true })
  try { await g.step([text('[im lặng]')]) } finally { spy.mockRestore() }
  await g.step([text('Dạ, em trả lời đây.')])
  expect(await g.posts()).toHaveLength(1)
})

test('GĐ 2: đã đăng tin hay đã mở thẻ thì "[im lặng]" không ra nhóm nhưng lượt không tính là im lặng', async () => {
  const said = await groupRun('gp15')
  await p.postText(groupSession('b1', 'th-g'), 'gp15', 'Đang xem giúp anh.')
  await said.step([text('[im lặng]')]); await said.end('completed')
  expect(await said.posts()).toHaveLength(1)
  expect(await run('gp15')).toMatchObject({ status: 'completed', skipped: false })

  const card = await groupRun('gp16')
  await p.postCard(groupSession('b1', 'th-g'), 'gp16', { kind: 'tool-approval', id: 'x', state: 'waiting' })
  await card.step([text('[im lặng]')]); await card.end('completed')
  expect(await card.posts()).toHaveLength(1)
  expect(await run('gp16')).toMatchObject({ status: 'completed', skipped: false })
})

test('GĐ 2: lượt xong thì bộ đếm nói lại được dọn', async () => {
  const g = await groupRun('gp17')
  p.unskipRun('gp17')
  expect(p.unskipCount('gp17')).toBe(1)
  await g.end('completed')
  expect(p.unskipCount('gp17')).toBe(0)
})

test('GĐ 2: gọi đích danh, "[im lặng]" kèm lời gọi tool hay sau khi đã đăng tin: không báo "chưa có câu trả lời"', async () => {
  const g = await groupRun('gp18', false)
  await g.step([text('[im lặng]'), { type: 'tool-call', name: 'shell' }])
  expect(await g.posts()).toEqual([])
  await g.step([text('Doanh thu là 5 triệu.')])
  await g.step([text('[im lặng]')])
  expect(await g.posts()).toHaveLength(1)
})
