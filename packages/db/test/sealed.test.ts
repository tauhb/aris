// GĐ 3 đợt 4: xoá hẳn một cuộc mật và chọn cuộc quá hạn 60 ngày.
import { randomBytes } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { appendMessage, createDb, deleteSealedThread, gapBatch, logKbSearch, newWrappedSpaceKey, notifyCard, runMigrations, saveRunPrompt, schema, staleSealedThreads, withTenant, type Db, type WaitingCardRow } from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
const blocks = (text: string) => [{ type: 'text' as const, text }]
const DAY = 86_400_000
const base = { orgId: 'o1', spaceId: 's1' }

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const a = createDb(t.ownerUrl), b = createDb(t.appUrl)
  sys = a.db; app = b.db; ends.push(() => a.pool.end(), () => b.pool.end())
  await sys.insert(schema.user).values(['binh', 'x', 'y'].map((id) => ({ id, name: id, email: `${id}@x.vn` })))
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Kho', ownerId: 'binh' })
  await sys.insert(schema.spaceMember).values(['binh', 'x', 'y'].map((userId) => ({ ...base, userId, role: userId === 'binh' ? 'owner' as const : 'member' as const })))
  await sys.insert(schema.spaceKey).values({ ...base, wrappedKey: newWrappedSpaceKey(master, 's1') })
  await sys.insert(schema.bot).values([{ id: 'kho', ...base, ownerId: 'binh', name: 'Kho nhập' }, { id: 'ha', ...base, ownerId: 'binh', name: 'Hà' }])
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

/** Một cuộc mật đủ mọi thứ bám theo: tin, sự kiện, lượt, thẻ chờ kèm thông báo, lời nhắn chờ, quyết định duyệt, phiên chat, câu tìm Kho. */
async function seed(id: string, userId: string, botId: string) {
  const run = `r-${id}`
  await sys.insert(schema.thread).values({ id, ...base, botId, userId, kind: 'sealed' })
  await sys.insert(schema.run).values({ id: run, ...base, threadId: id, botId, userId })
  await withTenant(app, { userId, orgId: 'o1' }, (tx) => saveRunPrompt(tx, master, { runId: run, spaceId: 's1', prompt: { text: 'mật' } }))
  const m = await sys.transaction((tx) => appendMessage(tx, master, { id: `m-${id}`, threadId: id, role: 'bot', runId: run, blocks: blocks('chuyện mật') }))
  await sys.insert(schema.event).values({ ...base, threadId: id, runId: run, seq: 1, type: 'run.started', payload: 'x' })
  await sys.insert(schema.approvalDecision).values({ ...base, botId, runId: run, toolCallId: `c-${id}`, tool: 'ask_user', summary: 'mật', verdict: 'ask', source: 'mode' })
  await sys.insert(schema.chatSession).values({ ...base, threadId: id, segment: 1, reason: 'first' })
  await sys.insert(schema.waitingCard).values({ messageId: m.id, ...base, threadId: id, botId, runId: run, kind: 'ask', notificationKey: `card:${run}:ask`, assigneeUserId: userId, expiresAt: new Date(Date.now() + 3_600_000) })
  const [card] = await sys.select().from(schema.waitingCard).where(eq(schema.waitingCard.messageId, m.id))
  await sys.transaction((tx) => notifyCard(tx, card! as WaitingCardRow))
  await sys.transaction((tx) => notifyCard(tx, card! as WaitingCardRow, true))
  await logKbSearch(sys, master, { ...base, botId, runId: run, query: 'câu tìm mật', collectionIds: ['k1'], hits: 0, topSimilarity: null, guest: false } as never)
  await sys.execute(sql`update kb_search_log set answer_cited = false where run_id = ${run}`)
  return run
}

/** Số dòng còn lại theo từng bảng của một cuộc. */
async function left(id: string) {
  const run = `r-${id}`
  const n = async (q: ReturnType<typeof sql>) => Number(((await sys.execute(q)) as unknown as { rows: Array<{ n: string }> }).rows[0]!.n)
  return {
    thread: await n(sql`select count(*) n from thread where id = ${id}`),
    message: await n(sql`select count(*) n from message where thread_id = ${id}`),
    event: await n(sql`select count(*) n from event where thread_id = ${id}`),
    run: await n(sql`select count(*) n from run where thread_id = ${id}`),
    card: await n(sql`select count(*) n from waiting_card where thread_id = ${id}`),
    prompt: await n(sql`select count(*) n from run_prompt where run_id = ${run}`),
    decision: await n(sql`select count(*) n from approval_decision where run_id = ${run}`),
    session: await n(sql`select count(*) n from chat_session where thread_id = ${id}`),
    search: await n(sql`select count(*) n from kb_search_log where run_id = ${run}`),
    notification: await n(sql`select count(*) n from notification where dedupe_key like ${`%${run}%`} or link like ${`%m-${id}%`}`),
  }
}
const ZERO = { thread: 0, message: 0, event: 0, run: 0, card: 0, prompt: 0, decision: 0, session: 0, search: 0, notification: 0 }
const del = (id: string, o?: { staleBefore?: Date }) => sys.transaction((tx) => deleteSealedThread(tx, id, o))

test('còn lượt waiting, queued, running thì busy, không xoá gì; xong thì xoá sạch mọi bảng, kể cả câu tìm Kho và thông báo', async () => {
  const run = await seed('mat', 'x', 'kho')
  await seed('khac', 'y', 'kho')
  const before = await left('mat')
  expect(Object.entries(before).filter(([, n]) => !n)).toEqual([])
  for (const status of ['waiting', 'queued', 'running'] as const) {
    await sys.update(schema.run).set({ status }).where(eq(schema.run.id, run))
    expect(await del('mat')).toBe('busy')
  }
  expect((await left('mat')).message).toBe(1)
  await sys.update(schema.run).set({ status: 'completed' }).where(eq(schema.run.id, run))
  expect(await del('mat')).toBe('deleted')
  expect(await left('mat')).toEqual(ZERO)
  expect((await left('khac')).search).toBe(1)
  const gap = await gapBatch(sys, master, { orgId: 'o1', limit: 100 })
  // Câu tìm của cuộc đã xoá không còn; của cuộc khác vẫn ở lại và không thành lỗ hổng.
  expect(gap.gaps).toEqual([])
  expect(gap.skip).toHaveLength(1)
  expect(await del('mat')).toBe('not_found')
})

test('không xoá thread loại khác dù đúng id', async () => {
  for (const kind of ['bot', 'test', 'api', 'work', 'room'] as const) {
    await sys.insert(schema.thread).values({ id: `th-${kind}`, ...base, botId: 'ha', userId: 'x', kind })
    expect(await del(`th-${kind}`)).toBe('not_found')
    expect((await sys.select().from(schema.thread).where(eq(schema.thread.id, `th-${kind}`)))).toHaveLength(1)
  }
})

test('quá 60 ngày tính từ tin cuối (chưa có tin thì từ lúc tạo); đúng 60 ngày chưa xoá; có tin mới thì tính lại', async () => {
  const now = new Date()
  const ago = (ms: number) => new Date(now.getTime() - ms)
  await sys.delete(schema.thread).where(eq(schema.thread.kind, 'sealed'))
  const mk = async (id: string, userId: string, botId: string, createdMs: number, msgMs?: number) => {
    await sys.insert(schema.thread).values({ id, ...base, botId, userId, kind: 'sealed', createdAt: ago(createdMs) })
    if (msgMs === undefined) return
    await sys.transaction((tx) => appendMessage(tx, master, { id: `m-${id}`, threadId: id, role: 'user', blocks: blocks('a') }))
    await sys.update(schema.message).set({ createdAt: ago(msgMs) }).where(eq(schema.message.id, `m-${id}`))
  }
  await mk('dung60', 'x', 'kho', 60 * DAY)
  await mk('qua', 'y', 'kho', 60 * DAY + 1000)
  await mk('moi', 'x', 'ha', 200 * DAY, DAY)
  await mk('cu', 'y', 'ha', 200 * DAY, 61 * DAY)
  expect((await sys.transaction((tx) => staleSealedThreads(tx, now))).map((x) => x.threadId).sort()).toEqual(['cu', 'qua'])
  // Vòng quét đưa mốc hạn vào lúc xoá: vừa có tin mới thì thôi.
  await sys.transaction((tx) => appendMessage(tx, master, { threadId: 'cu', role: 'user', blocks: blocks('mới') }))
  const staleBefore = ago(60 * DAY)
  expect(await del('cu', { staleBefore })).toBe('fresh')
  expect(await del('qua', { staleBefore })).toBe('deleted')
})

// Lưới giữ: thêm cột trỏ tới lượt, thread hay tin mà không tự xoá theo thì phải quyết cho trò chuyện mật (xoá tay trong deleteSealedThread, hay ghi lý do để yên).
test('mọi cột run_id/thread_id/message_id không xoá dây chuyền đều đã được xét', async () => {
  const rows = ((await sys.execute(sql`
    select c.table_name || '.' || c.column_name as col from information_schema.columns c
    where c.table_schema = 'public' and c.column_name ~ '(^|_)(run|thread|message)(_ids?)$'
      and not exists (select 1 from information_schema.key_column_usage k
        join information_schema.referential_constraints r on r.constraint_name = k.constraint_name
        where k.table_name = c.table_name and k.column_name = c.column_name and r.delete_rule = 'CASCADE')
    order by 1`)) as unknown as { rows: Array<{ col: string }> }).rows.map((r) => r.col)
  expect(rows).toEqual(Object.keys(REVIEWED).sort())
})

/** Cột → lý do (xoá tay, hay vì sao để yên). */
const REVIEWED: Record<string, string> = {
  'app_version.run_id': 'để yên: tool tạo App đóng trong chat mật',
  'approval_decision.card_message_id': 'dòng xoá theo lượt',
  'bot_agent_session.thread_id': 'xoá tay (bot CLI không mở được chat mật)',
  'bot_draft.test_thread_id': 'chỉ thread thử',
  'bot_improvement.test_run_id': 'chỉ lượt của bộ câu thử',
  'bot_message.delivered_run_id': 'xoá tay',
  'bot_message.from_run_id': 'xoá tay',
  'bot_message.to_run_id': 'xoá tay',
  'bot_rating.run_id': 'xoá tay',
  'bot_revision.run_id': 'để yên: là thay đổi của bot, chat mật không đổi được bot',
  'bot_test_thread.test_run_id': 'chỉ thread thử',
  'budget_hold.run_id': 'để yên: chỉ giữ tiền tạm, không có nội dung, tự hết hạn',
  'channel_message.run_id': 'để yên: hộp kênh ngoài, chat mật không đi qua kênh',
  'channel_room.aris_thread_id': 'chỉ thread phòng',
  'channel_thread.aris_thread_id': 'chỉ thread kênh',
  'chat_session.fork_message_id': 'dòng xoá theo thread',
  'computer_event.run_id': 'xoá tay, kèm ảnh khung hình',
  'event.run_id': 'xoá theo thread, và xoá tay theo lượt',
  'group_route.run_ids': 'chỉ nhóm',
  'kb_search_log.run_id': 'xoá tay: khoảng trống Kho coi dòng mất thread là được đọc',
  'message.run_id': 'xoá theo thread, và xoá tay theo lượt',
  'open_work.check_run_id': 'để yên: chat mật không ghi được việc hay lời hứa',
  'open_work.run_id': 'để yên: chat mật không ghi được việc hay lời hứa',
  'routine_run.run_id': 'chỉ lượt routine, chat mật không đặt được lịch',
  'teach_session.trial_run_id': 'chỉ là id lượt',
  'usage_record.run_id': 'để yên: sổ dùng, không có nội dung, trần ngân sách cần',
  'watch_item.run_id': 'xoá tay',
  'workflow_mail_seen.message_id': 'id thư của hộp thư ngoài',
  'workflow_mail_sent.message_id': 'id thư của hộp thư ngoài',
  'workflow_mail_sent.step_run_id': 'workflow, không phải chat',
  'workflow_mail_sent.thread_id': 'id thư của hộp thư ngoài',
  'workflow_run.root_run_id': 'workflow, không phải chat',
  'workflow_step_run.bot_run_id': 'workflow tự đặt null khi xoá lượt',
}
