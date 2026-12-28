// GĐ 4 đợt 2, tiêu chí 6: lượt việc nền dùng dữ liệu và kết nối của người giao nhưng không mang quyền của người đang có mặt (spec §4.2).
import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, createRows, createTable, getTable, type IssueTable, newWrappedSpaceKey, peopleBehindRun, personOfTurn, runMigrations, schema, startIssueWork, usagePerson, type Db, type Mode } from '@aris/db'
import { Gate } from '../src/approvals/gate.ts'
import { WORK_DENIED, WORK_DENIED_TOOLS } from '../src/approvals/work-policy.ts'
import type { ConnectorOp } from '../src/approvals/classify.ts'
import { personSession } from '../src/session-key.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>, tableId = '', titleColumn = ''
const posted: Array<Record<string, any>> = []
const projector = { postCard: async (_b: string, _r: string | undefined, c: Record<string, unknown>) => { posted.push(c); return `m${posted.length}` }, updateCard: async () => {} }
let seq = 0
let op: ConnectorOp | null = null
let shared: Gate
const gate = () => shared ??= new Gate({ db, master, projector, timeoutMs: 5_000, connectorOp: async () => op, fleet: { authorize: async () => null, preview: async () => 'fleet', edit: async () => 'fleet' } as never })
const check = (runId: string, tool: string, args: unknown = {}) => gate().check({ botId: 'b1', runId, toolCallId: `c${++seq}`, tool, args })
const setMode = (mode: Mode) => db.update(schema.bot).set({ approvalMode: mode }).where(eq(schema.bot.id, 'b1'))
const runRow = async (id: string) => (await db.select().from(schema.run).where(eq(schema.run.id, id)))[0]!

async function userRun() {
  const id = `u${++seq}`
  await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', userId: 'u2', startedBy: 'u2' })
  return id
}
async function workRun(o: { tainted?: boolean } = {}) {
  const [rowId] = await db.transaction((tx) => createRows(tx, { tableId, actor: 'user:u1', rows: [{ [titleColumn]: 'Việc' }] }))
  const w = await db.transaction((tx) => startIssueWork(tx, master, { issueId: rowId!, botId: 'b1', userId: 'u2', title: 'Việc', ...o }))
  await db.update(schema.run).set({ status: 'running' }).where(eq(schema.run.id, w.runId))
  return { ...w, rowId: rowId! }
}
/** Chờ thẻ mới rồi từ chối, trả thẻ. */
async function carded(p: Promise<unknown>, from: number) {
  const g = gate()
  await vi.waitFor(() => expect(posted.length).toBeGreaterThan(from))
  const card = posted[from]!
  await g.answer({ cardId: String(card.id), userId: 'u2', decision: 'deny' }).catch(() => g.answer({ cardId: String(card.id), userId: 'u1', decision: 'deny' }))
  await p
  return card
}

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values([{ id: 'u1', name: 'Chủ', email: 'u1@x.vn' }, { id: 'u2', name: 'Người giao', email: 'u2@x.vn' }])
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.member).values(['u1', 'u2'].map((u) => ({ id: `m-${u}`, organizationId: 'o1', userId: u, role: 'member' })))
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Nhóm', ownerId: 'u1' })
  await db.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }, { spaceId: 's1', userId: 'u2', orgId: 'o1', role: 'member' }])
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Tín', approvalMode: 'never' })
  await db.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u2' })
  tableId = (await db.transaction((tx) => createTable(tx, { orgId: 'o1', spaceId: 's1', name: 'Issues', template: 'issues', actor: 'user:u1' }))).id
  titleColumn = ((await getTable(db, tableId)) as IssueTable).templateMap.columns.title
})
afterAll(async () => { await end?.(); await t?.drop() })
beforeEach(async () => { op = null; await setMode('never'); await db.delete(schema.approvalRule) })

test('người đứng sau lượt, người trả tiền và chỗ nhận thẻ đều là người giao', async () => {
  const w = await workRun()
  expect(await personOfTurn(db, { session: personSession('b1', w.threadId), runId: w.runId })).toBe('u2')
  expect([...await db.transaction((tx) => peopleBehindRun(tx, w.runId))]).toEqual(['u2'])
  expect(await usagePerson(db, { botId: 'b1', runId: w.runId })).toBe('u2')
  expect((await db.select().from(schema.thread).where(eq(schema.thread.id, w.threadId)))[0]).toMatchObject({ kind: 'work', userId: 'u2' })
})

test('đọc bằng kết nối riêng: cả hai loại lượt đều được', async () => {
  op = { key: 'c:doc', kind: 'read', label: 'Gmail', account: 'a@x.vn', title: 'đọc thư', owner: 'u2', ownerName: 'Người giao' }
  for (const id of [await userRun(), (await workRun()).runId]) expect(await check(id, 'use_tool', { name: 'x' })).toEqual({ verdict: 'allow' })
})

test('ghi bằng kết nối riêng: cả hai loại lượt đều hỏi đúng chủ kết nối; thẻ của việc nền đỗ được', async () => {
  op = { key: 'c:gui', kind: 'write', label: 'Gmail', account: 'a@x.vn', title: 'gửi thư', owner: 'u2', ownerName: 'Người giao' }
  for (const id of [await userRun(), (await workRun()).runId]) {
    const from = posted.length
    const card = await carded(check(id, 'use_tool', { name: 'x' }), from)
    expect(card).toMatchObject({ onlyUserId: 'u2' })
    expect((await db.select().from(schema.approvalDecision).where(eq(schema.approvalDecision.runId, id)))[0]).toMatchObject({ resumable: true })
  }
})

test('mức duyệt: việc nền chặt nhất giữa mức của bot và "Chỉ việc rủi ro"', async () => {
  expect(await check(await userRun(), 'schedule_create', {})).toEqual({ verdict: 'allow' })
  const w = await workRun(), from = posted.length
  await carded(check(w.runId, 'schedule_create', {}), from)
})

test('đặt mục tiêu, đội bot, sửa bot, lưu skill, dựng quy trình, ghi trí nhớ: việc nền bị từ chối, luật Cho phép không mở được', async () => {
  for (const tool of ['create_goal', 'update_goal', 'spawn_bot', 'update_group', 'list_fleet', 'update_bot_settings', 'propose_bot_restore', 'save_skill', 'save_workflow_draft', 'start_issue_work', 'remember', 'forget_memory', 'forget_topic', 'save_shared_memory', 'open_work_update']) {
    expect(WORK_DENIED_TOOLS.has(tool), tool).toBe(true)
  }
  for (const tool of WORK_DENIED_TOOLS) await db.insert(schema.approvalRule).values({ orgId: 'o1', spaceId: 's1', botId: 'b1', effect: 'allow', tool, createdBy: 'u1' })
  const w = await workRun(), from = posted.length
  for (const tool of WORK_DENIED_TOOLS) {
    const r = await check(w.runId, tool, { action: 'edit' })
    expect(r.verdict, tool).toBe('deny')
    if (tool !== 'create_goal' && tool !== 'update_goal') expect(r, tool).toEqual({ verdict: 'deny', reason: WORK_DENIED })
  }
  expect(posted.length).toBe(from)
  // Lượt người nhắn trực tiếp không bị lớp này chặn.
  expect(await check(await userRun(), 'remember', { text: 'a' })).toEqual({ verdict: 'allow' })
  // Đọc trí nhớ và goal thì vẫn được.
  for (const tool of ['recall_memory', 'get_goal']) expect(await check(w.runId, tool)).toEqual({ verdict: 'allow' })
})

test('lời gọi mang theo lượt việc nền cũng bị chặn', async () => {
  const w = await workRun(), u = await userRun()
  const r = await gate().check({ botId: 'b1', runId: u, relatedRunIds: [w.runId], toolCallId: `c${++seq}`, tool: 'remember', args: {} })
  expect(r).toEqual({ verdict: 'deny', reason: WORK_DENIED })
})

test('update_issue: việc nền đang nhiễm đổi trạng thái issue của chính nó không có thẻ; issue khác, thêm chữ, Done hay chế độ Hỏi thì có', async () => {
  const mine = await workRun({ tainted: true }), other = await workRun()
  expect(await check(mine.runId, 'update_issue', { issue_id: mine.rowId, status: 'in_review' })).toEqual({ verdict: 'allow' })
  for (const args of [{ issue_id: other.rowId, status: 'in_review' }, { issue_id: mine.rowId, status: 'done' }, { issue_id: mine.rowId, status: 'in_review', title: 'x' }]) {
    const from = posted.length
    await carded(check(mine.runId, 'update_issue', args), from)
  }
  await setMode('ask')
  const from = posted.length
  await carded(check(mine.runId, 'update_issue', { issue_id: mine.rowId, status: 'in_review' }), from)
})

test('read_private: kết nối riêng, trí nhớ, lịch sử, câu trả lời của bot khác thì bật; kết nối dùng chung và Kho thì không', async () => {
  const flag = async (tool: string, args: unknown = {}) => { const id = await userRun(); await check(id, tool, args); return (await runRow(id)).readPrivate }
  for (const tool of ['recall_memory', 'search_history', 'read_history', 'message_bot', 'read_bot_message']) expect(await flag(tool), tool).toBe(true)
  expect(await flag('kb_search')).toBe(false)
  op = { key: 'c:doc', kind: 'read', label: 'Drive', account: 'a', title: 'đọc' }
  expect(await flag('use_tool', { name: 'x' })).toBe(false)
  op = { ...op, owner: 'u2', ownerName: 'Người giao' }
  expect(await flag('use_tool', { name: 'x' })).toBe(true)
})

test('đã đọc dữ liệu riêng rồi ghi chữ ra bảng thì hỏi, luật Cho phép không bỏ qua được; chỉ đổi trạng thái thì không', async () => {
  const w = await workRun()
  for (const tool of ['update_issue', 'update_row']) await db.insert(schema.approvalRule).values({ orgId: 'o1', spaceId: 's1', botId: 'b1', effect: 'allow', tool, createdBy: 'u1' })
  expect(await check(w.runId, 'update_issue', { issue_id: w.rowId, description: 'x' })).toEqual({ verdict: 'allow' })
  await check(w.runId, 'recall_memory')
  for (const [tool, args] of [['update_issue', { issue_id: w.rowId, description: 'x' }], ['update_row', { table: 'Issues', row_id: w.rowId, values: { 'Tiêu đề': 'x' } }]] as const) {
    const from = posted.length
    expect(await carded(check(w.runId, tool, args), from)).toMatchObject({ noAlways: true })
  }
  expect(await check(w.runId, 'update_issue', { issue_id: w.rowId, status: 'in_review' })).toEqual({ verdict: 'allow' })
})

const allowAll = async (tools: string[]) => { for (const tool of tools) await db.insert(schema.approvalRule).values({ orgId: 'o1', spaceId: 's1', botId: 'b1', effect: 'allow', tool, createdBy: 'u1' }) }
const SPACE_WRITES: Array<[string, unknown]> = [
  ['create_issue', { title: 'x', description: 'y' }],
  ['add_rows', { table: 'Issues', rows: [{ values: { 'Tiêu đề': 'x' } }] }],
  ['publish_app', { path: 'trang.html', title: 'Trang' }],
  ['remind_me', { text: 'x', at: '2030-01-01T00:00:00Z' }],
  ['schedule_create', { name: 'x', prompt: 'y', cron: '0 8 * * *' }],
]

test('việc nền đã đọc dữ liệu riêng: mọi tool ghi chữ ra chỗ người khác đọc đều hỏi, luật Cho phép không bỏ qua được', async () => {
  const w = await workRun()
  await allowAll(SPACE_WRITES.map(([t]) => t))
  await check(w.runId, 'recall_memory')
  for (const [tool, args] of SPACE_WRITES) {
    const from = posted.length
    expect(await carded(check(w.runId, tool, args), from), tool).toMatchObject({ noAlways: true })
  }
})

test('lượt người nhắn đã đọc dữ liệu riêng: ghi bảng và trang giữ hành vi cũ', async () => {
  const id = await userRun()
  await allowAll([...SPACE_WRITES.map(([t]) => t), 'update_issue', 'update_row'])
  await check(id, 'recall_memory')
  for (const [tool, args] of [...SPACE_WRITES, ['update_row', { table: 'Issues', row_id: 'r', values: { 'Tiêu đề': 'x' } }] as [string, unknown]]) {
    expect(await check(id, tool, args), tool).toEqual({ verdict: 'allow' })
  }
})

test('việc nền đã đọc dữ liệu riêng mà xin duyệt: người giao đồng ý gửi trước, không gửi thẳng người duyệt', async () => {
  const forwarded = async (private_: boolean) => {
    const w = await workRun(), from = posted.length
    if (private_) await check(w.runId, 'recall_memory')
    const card = await carded(check(w.runId, 'request_approval', { title: 'Mua mực', detail: 'x', approvers: ['Chủ'] }), from)
    return card.request.forwarded as boolean
  }
  expect(await forwarded(false)).toBe(true)
  expect(await forwarded(true)).toBe(false)
})

test('việc nền đã đọc dữ liệu riêng: nhắn bot khác và đính kèm tệp đều hỏi; lần đọc đầu tiên thì chưa', async () => {
  const w = await workRun()
  await allowAll(['message_bot', 'handoff_to_bot', 'attach_file'])
  expect(await check(w.runId, 'message_bot', { to: 'x', text: 'y' })).toEqual({ verdict: 'allow' })
  for (const [tool, args] of [['message_bot', { to: 'x', text: 'y' }], ['handoff_to_bot', { to: 'x', text: 'y' }], ['attach_file', { path: 'a.txt' }]] as const) {
    const from = posted.length
    expect(await carded(check(w.runId, tool, args), from), tool).toMatchObject({ noAlways: true })
  }
})

test('lượt bot nhận việc gốc từ việc nền mang dấu đã đọc dữ liệu riêng thì cũng hỏi; lượt nhận từ người nhắn thì không', async () => {
  await allowAll(['create_issue'])
  const received = async (fromWork: boolean) => {
    const id = await userRun()
    await db.update(schema.run).set({ trigger: 'bot_message', readPrivate: true, fromWork }).where(eq(schema.run.id, id))
    return id
  }
  expect(await check(await received(false), 'create_issue', { title: 'x' })).toEqual({ verdict: 'allow' })
  const id = await received(true), from = posted.length
  expect(await carded(check(id, 'create_issue', { title: 'x' }), from)).toMatchObject({ noAlways: true })
})
