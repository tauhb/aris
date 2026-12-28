import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import pg from 'pg'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import {
  appendMessage, countUnread, createDb, decodeMessageRows, groupLines, lastMessages, listMessages, listMessagesById, messagesTextUpTo, newWrappedSpaceKey, readMessage,
  runBotOutput, runBotText, runLastBotText, runMigrations, runningGoalCards, runningSubagentCards, runSystemCards, runUserTexts, schema, sessionMessagesText, todayCards,
  updateMessageBlocks, waitingCardsOfEndedRuns, waitingCardsOfRuns, waitingCardsOfThread, wakeTextOfRun, withTenant, type Db,
} from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
const T = { userId: 'u1', orgId: 'o1' }

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); const a = createDb(t.appUrl)
  sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' })
  await sys.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' })
  await sys.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await sys.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris' })
  await sys.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1' })
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

test('seq tăng liên tục, nội dung được mã hoá trong DB', async () => {
  const a = await withTenant(app, T, (tx) => appendMessage(tx, master, { threadId: 'th1', role: 'user', blocks: [{ type: 'text', text: 'Đơn DH-20931' }], authorId: 'u1' }))
  const b = await withTenant(app, T, (tx) => appendMessage(tx, master, { threadId: 'th1', role: 'bot', blocks: [{ type: 'text', text: 'Dạ' }] }))
  expect([a.seq, b.seq]).toEqual([1, 2])
  const raw = new pg.Client({ connectionString: t.ownerUrl }); await raw.connect()
  const { rows } = await raw.query(`select blocks from message where id = $1`, [a.id]); await raw.end()
  expect(rows[0].blocks.startsWith('v1.')).toBe(true)
  expect(rows[0].blocks).not.toContain('DH-20931')
})

test('cùng clientNonce thì không tạo tin trùng', async () => {
  const one = await withTenant(app, T, (tx) => appendMessage(tx, master, { threadId: 'th1', role: 'user', blocks: [{ type: 'text', text: 'x' }], clientNonce: 'n-1' }))
  const two = await withTenant(app, T, (tx) => appendMessage(tx, master, { threadId: 'th1', role: 'user', blocks: [{ type: 'text', text: 'x' }], clientNonce: 'n-1' }))
  expect(two.id).toBe(one.id)
})

test('listMessages phân trang theo seq và giải mã', async () => {
  const all = await withTenant(app, T, (tx) => listMessages(tx, master, { threadId: 'th1' }))
  expect(all.map((m) => m.seq)).toEqual([1, 2, 3])
  expect(all[0].blocks).toEqual([{ type: 'text', text: 'Đơn DH-20931' }])
  const older = await withTenant(app, T, (tx) => listMessages(tx, master, { threadId: 'th1', beforeSeq: 3, limit: 1 }))
  expect(older.map((m) => m.seq)).toEqual([2])
})

test('runSystemCards: chỉ thẻ trong tin hệ thống của đúng lượt, cũ trước, đã giải mã', async () => {
  await sys.insert(schema.run).values([{ id: 'rc1', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' }, { id: 'rc2', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' }])
  const add = (runId: string, role: 'system' | 'bot', blocks: never) => withTenant(app, T, (tx) => appendMessage(tx, master, { threadId: 'th1', role, runId, blocks }))
  const card = (n: number) => ({ type: 'card', card: { kind: 'bot-message', n } })
  await add('rc1', 'system', [card(1), { type: 'text', text: 'không phải thẻ' }] as never)
  await add('rc1', 'bot', [card(2)] as never)
  await add('rc2', 'system', [card(3)] as never)
  await add('rc1', 'system', [card(4)] as never)
  expect(await withTenant(app, T, (tx) => runSystemCards(tx, master, 'rc1'))).toEqual([{ kind: 'bot-message', n: 1 }, { kind: 'bot-message', n: 4 }])
  expect(await withTenant(app, T, (tx) => runSystemCards(tx, master, 'khong-co'))).toEqual([])
})

test('countUnread: mặc định không đếm tin người; có readerId thì đếm tin của người khác, không đếm tin của chính người đọc', async () => {
  await sys.insert(schema.user).values({ id: 'u2', name: 'U2', email: 'u2@x.vn' }).onConflictDoNothing()
  await sys.insert(schema.thread).values({ id: 'th-dem', orgId: 'o1', spaceId: 's1', kind: 'group' })
  await sys.transaction(async (tx) => {
    await appendMessage(tx, master, { threadId: 'th-dem', role: 'user', blocks: [{ type: 'text', text: 'của u1' }], authorId: 'u1' })
    await appendMessage(tx, master, { threadId: 'th-dem', role: 'user', blocks: [{ type: 'text', text: 'của u2' }], authorId: 'u2' })
    await appendMessage(tx, master, { threadId: 'th-dem', role: 'bot', blocks: [{ type: 'text', text: 'bot' }] })
  })
  const n = (o?: { readerId: string }) => sys.transaction((tx) => countUnread(tx, master, 's1', 'th-dem', 0, o))
  expect(await n()).toBe(1)
  expect(await n({ readerId: 'u1' })).toBe(2)
  expect(await n({ readerId: 'u2' })).toBe(2)
})

test('countUnread: vạch chia phiên và thẻ chuyển model không tính chưa đọc', async () => {
  await sys.insert(schema.thread).values({ id: 'th-vach', orgId: 'o1', spaceId: 's1', kind: 'group' })
  await sys.transaction(async (tx) => {
    await appendMessage(tx, master, { threadId: 'th-vach', role: 'system', blocks: [{ type: 'card', card: { kind: 'session_divider', reason: 'user', segment: 2, startedAt: '2026-11-27T00:00:00.000Z' } }] })
    await appendMessage(tx, master, { threadId: 'th-vach', role: 'system', blocks: [{ type: 'card', card: { kind: 'model_switch' } }] })
    await appendMessage(tx, master, { threadId: 'th-vach', role: 'system', blocks: [{ type: 'card', card: { kind: 'khac' } }] })
  })
  expect(await sys.transaction((tx) => countUnread(tx, master, 's1', 'th-vach', 0))).toBe(1)
})

test('cửa giải mã: thread mật không đưa chữ cho hàm lấy chữ; màn hình và thẻ vẫn đọc được', async () => {
  await sys.insert(schema.thread).values({ id: 'th-mat', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u1', kind: 'sealed' })
  await sys.insert(schema.run).values({ id: 'r-mat', orgId: 'o1', spaceId: 's1', threadId: 'th-mat', botId: 'b1', userId: 'u1' })
  // Ghi bằng kết nối hệ thống như runtime: chỉ đường đó tạo dòng thẻ chờ.
  const add = (role: 'user' | 'bot' | 'system', blocks: unknown[]) => sys.transaction((tx) => appendMessage(tx, master, { threadId: 'th-mat', role, runId: 'r-mat', blocks: blocks as never }))
  const card = (kind: string, state: string) => ({ type: 'card', card: { kind, state, id: kind } })
  const u = await add('user', [{ type: 'text', text: 'chuyện mật' }])
  const b = await add('bot', [{ type: 'text', text: 'đáp mật' }, { type: 'file', fileId: 'f1', name: 'mat.txt', mime: 'text/plain', size: 1 }, card('ask', 'waiting'), card('subagent', 'running'), card('goal', 'running')])
  await add('system', [card('bot-message', 'sent')])

  const rows = await sys.select().from(schema.message).where(eq(schema.message.threadId, 'th-mat'))
  await sys.transaction(async (tx) => {
    expect(await runUserTexts(tx, master, 'r-mat')).toEqual([])
    expect(await wakeTextOfRun(tx, master, 'r-mat')).toBeNull()
    expect(await runBotText(tx, master, 'r-mat')).toBe('')
    expect(await runLastBotText(tx, master, 'r-mat')).toBe('')
    expect(await runBotOutput(tx, master, 'r-mat')).toEqual({ text: '', files: [] })
    expect(await runSystemCards(tx, master, 'r-mat')).toEqual([])
    expect(await groupLines(tx, master, { threadId: 'th-mat', afterSeq: 0, limit: 10 })).toEqual({ lines: [], total: 0 })
    expect(await lastMessages(tx, master, ['th-mat'])).toEqual(new Map())
    expect(await messagesTextUpTo(tx, master, { threadId: 'th-mat', upToSeq: 100, limit: 10, maxChars: 1000 })).toBe('')
    expect(await sessionMessagesText(tx, master, { threadId: 'th-mat', since: new Date(0), maxChars: 1000 })).toBe('')
    expect(await decodeMessageRows(tx, master, 's1', rows)).toEqual([])
    expect((await decodeMessageRows(tx, master, 's1', rows, { sealed: true })).length).toBe(3)
  })

  await withTenant(app, T, async (tx) => {
    expect((await listMessages(tx, master, { threadId: 'th-mat' })).length).toBe(3)
    expect((await listMessagesById(tx, master, 'th-mat', u.id))[0]!.blocks).toEqual([{ type: 'text', text: 'chuyện mật' }])
    expect((await readMessage(tx, master, u.id))!.blocks).toEqual([{ type: 'text', text: 'chuyện mật' }])
    expect((await waitingCardsOfRuns(tx, master, 's1', ['r-mat'])).map((c) => c.kind)).toEqual(['ask'])
    expect((await waitingCardsOfThread(tx, master, 's1', 'th-mat')).map((c) => c.kind)).toEqual(['ask'])
    expect((await runningSubagentCards(tx, master, 's1', 'th-mat')).length).toBe(1)
    expect((await runningGoalCards(tx, master, 's1', 'th-mat')).length).toBe(1)
    expect((await todayCards(tx, master, { userId: 'u1', now: new Date() })).map((c) => c.messageId)).toContain(b.id)
    expect((await updateMessageBlocks(tx, master, { messageId: b.id, blocks: b.blocks })).blocks).toEqual(b.blocks)
    await tx.update(schema.run).set({ status: 'completed' }).where(eq(schema.run.id, 'r-mat'))
    expect((await waitingCardsOfEndedRuns(tx, master, 's1', 'th-mat')).length).toBe(1)
  })
})
