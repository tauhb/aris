// GĐ 6E3: lượt phòng Thành viên (run.trigger = 'room') — cửa duyệt chỉ cho danh sách trắng, cả khi lời gọi chỉ mang theo lượt phòng.
import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, runMigrations, schema, type Db } from '@aris/db'
import { Gate } from '../src/approvals/gate.ts'
import { REPEAT_DENIED, RepeatGuard } from '../src/approvals/repeat-guard.ts'
import { ROOM_TOOL_DENIED, ROOM_TOOL_NAMES } from '../src/approvals/room.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>, gate: Gate

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values([{ id: 'u1', name: 'Minh', email: 'u1@x.vn' }])
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'S', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  // Bot ở "Không hỏi": lượt người dùng chạy mọi tool không hỏi, để thấy rõ chặn là do lượt phòng.
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris', approvalMode: 'never' })
  await db.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u1' })
  await db.insert(schema.run).values([
    { id: 'r-user', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', userId: 'u1' },
    { id: 'r-room', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', userId: 'u1', trigger: 'room' },
  ])
  gate = new Gate({ db, master, projector: { postCard: async () => 'm', updateCard: async () => {} } as never })
})
afterAll(async () => { await end(); await t?.drop() })

const FORBIDDEN = ['read_history', 'search_history', 'read_bot_message', 'recall_memory', 'remember', 'forget_memory', 'save_shared_memory', 'read_file', 'list_files', 'search_files',
  'write_file', 'attach_file', 'use_tool', 'find_tool', 'shell', 'browser_snapshot', 'browser_navigate', 'computer_observe', 'web_search', 'web_fetch', 'save_skill', 'create_goal',
  'subagent', 'message_bot', 'open_work_update', 'schedule_create', 'remind_me', 'todo_write', 'ask_user']

test('lượt phòng: tool ngoài danh sách trắng bị từ chối, không thẻ, dù bot ở "Không hỏi"', async () => {
  let i = 0
  for (const tool of FORBIDDEN) {
    expect(await gate.check({ botId: 'b1', runId: 'r-room', toolCallId: `c${i++}`, tool, args: { query: 'x', path: '/x', name: 'gmail.list_messages', command: 'ls', url: 'https://x.vn' } }), tool)
      .toEqual({ verdict: 'deny', reason: tool === 'create_goal' ? expect.stringContaining('Goal chỉ tạo') : ROOM_TOOL_DENIED })
  }
  // Lượt người dùng cùng thread: không bị danh sách trắng chặn.
  expect(await gate.check({ botId: 'b1', runId: 'r-user', toolCallId: 'u1', tool: 'read_history', args: {} })).toEqual({ verdict: 'allow' })
})

test('lời gọi mang theo lượt phòng (relatedRunIds) cũng chỉ danh sách trắng', async () => {
  expect(await gate.check({ botId: 'b1', runId: 'r-user', relatedRunIds: ['r-room'], toolCallId: 'rel1', tool: 'recall_memory', args: {} })).toEqual({ verdict: 'deny', reason: ROOM_TOOL_DENIED })
})

test('danh sách trắng: chỉ trả lời và chuyển lượt; tool trong danh sách đi tiếp qua cửa như thường', async () => {
  expect([...ROOM_TOOL_NAMES]).toEqual(['message_user', 'create_speech', 'pass_to_bot'])
  expect(await gate.check({ botId: 'b1', runId: 'r-room', toolCallId: 'ok1', tool: 'message_user', args: { text: 'Dạ' } })).toEqual({ verdict: 'allow' })
  // 6B: pass_to_bot của lượt phòng (nhiễm, sàn Hỏi) đi qua không thẻ — chỉ ghi ghi chú để aris tạo lượt phòng (cũng bị hạn chế) cho bot kia.
  await db.update(schema.run).set({ tainted: true, taintSource: 'nhóm Slack/Lark', approvalFloor: 'ask' }).where(eq(schema.run.id, 'r-room'))
  expect(await gate.check({ botId: 'b1', runId: 'r-room', toolCallId: 'ok2', tool: 'pass_to_bot', args: { bot: 'Mai', note: 'doanh số' } })).toEqual({ verdict: 'allow' })
})

test('NC5 lời gọi đã lỗi 3 lần liên tiếp bị từ chối, có dòng nhật ký nguồn rule; lời gọi khác vẫn qua', async () => {
  const repeat = new RepeatGuard()
  const g = new Gate({ db, master, projector: { postCard: async () => 'm', updateCard: async () => {} } as never, repeat })
  const base = { botId: 'b1', runId: 'r-user', tool: 'read_history', args: { path: '/x' } }
  for (let i = 0; i < 3; i++) {
    expect(await g.check({ ...base, toolCallId: `t${i}` })).toEqual({ verdict: 'allow' })
    repeat.result('r-user', `t${i}`, 'error')
  }
  expect(await g.check({ ...base, toolCallId: 't9' })).toEqual({ verdict: 'deny', reason: REPEAT_DENIED })
  const [row] = await db.select({ verdict: schema.approvalDecision.verdict, source: schema.approvalDecision.source }).from(schema.approvalDecision).where(eq(schema.approvalDecision.toolCallId, 't9'))
  expect(row).toEqual({ verdict: 'deny', source: 'rule' })
  expect(await g.check({ ...base, args: { path: '/y' }, toolCallId: 't10' })).toEqual({ verdict: 'allow' })
})

test('NC5 M5: từ chối của lượt phòng và goal ngoài lượt người đều ghi dòng nhật ký nguồn rule (để DoneGuard không đếm là lỗi tool)', async () => {
  expect(await gate.check({ botId: 'b1', runId: 'r-room', toolCallId: 'm5-room', tool: 'read_history', args: {} })).toEqual({ verdict: 'deny', reason: ROOM_TOOL_DENIED })
  expect(await gate.check({ botId: 'b1', runId: 'r-room', toolCallId: 'm5-goal', tool: 'create_goal', args: { text: 'x' } })).toMatchObject({ verdict: 'deny', reason: expect.stringContaining('Goal chỉ tạo') })
  for (const id of ['m5-room', 'm5-goal']) {
    const [row] = await db.select({ verdict: schema.approvalDecision.verdict, source: schema.approvalDecision.source }).from(schema.approvalDecision).where(eq(schema.approvalDecision.toolCallId, id))
    expect(row, id).toEqual({ verdict: 'deny', source: 'rule' })
  }
})
