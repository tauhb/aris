import { randomBytes } from 'node:crypto'
import { and, eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, openJson, recordResult, asksOfRun, runMigrations, schema, seal, startIssueWork, createRows, createTable, getTable, upsertOpenWork, unwrapSpaceKey, type Db, type IssueTable } from '@aris/db'
import { BotMessages } from '../src/bots/messages.ts'
import { DoneGuard, claimsDone, unverifiedOf } from '../src/done-guard.ts'
import { Projector } from '../src/projector.ts'
import type { PromptInput } from '../src/supervisor.ts'

test('claimsDone nhận các cách nói xong thông dụng, bỏ qua câu phủ định và câu hỏi', () => {
  for (const t of ['Xong, báo cáo đã hoàn tất.', 'Đã làm xong rồi nhé', 'Hoàn thành!', 'Done.', 'Mình xong việc rồi']) expect(claimsDone(t)).toBe(true)
  for (const t of ['Chưa xong, còn chờ Binh.', 'Em đang làm, chưa hoàn tất', 'Bạn xong chưa?', 'Cảm ơn bạn', '']) expect(claimsDone(t)).toBe(false)
})

test.each([
  ['Xong phần 1, còn phần 2 mình làm tiếp', false],
  ['Đã xong bước đầu, bước tiếp theo là gửi Binh', false],
  ['Xong một nửa rồi', false],
  ['Task completed.', true],
  ['All done, report finished.', true],
  ['Xong rồi anh nhé.', true],
  ['Đã hoàn thành báo cáo.', true],
  ['Đã xong. Tiếp theo anh có thể xem file.', true],
  ['Cài xong một phần mềm mới.', true],
  ['Đã xong phần 10 trên 10.', true],
  ['Xong rồi.\nCòn lại anh quyết nhé.', true],
])('claimsDone(%s) = %s', (text, want) => expect(claimsDone(text)).toBe(want))

test('unverifiedOf: việc giao chưa về, hoặc lệnh cuối lỗi; ngược lại là null', () => {
  expect(unverifiedOf({ text: 'Xong rồi', pendingAsks: ['Binh'], lastToolError: false })).toEqual({ kind: 'asks', peers: ['Binh'] })
  expect(unverifiedOf({ text: 'Xong rồi', pendingAsks: [], lastToolError: true })).toEqual({ kind: 'error' })
  expect(unverifiedOf({ text: 'Xong rồi', pendingAsks: [], lastToolError: false })).toBeNull()
  expect(unverifiedOf({ text: 'Chưa xong', pendingAsks: ['Binh'], lastToolError: false })).toBeNull()
})

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>
let prompts: PromptInput[], projector: Projector, bm: BotMessages

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.member).values({ id: 'm-u1', organizationId: 'o1', userId: 'u1', role: 'member' })
  await db.insert(schema.modelCredential).values({ id: 'c', orgId: 'o1', ownerId: 'u1', label: 'Công ty', baseUrl: 'http://model.test/v1', apiKey: seal(master, 'k', 'model_credential:c'), models: ['m'] })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.bot).values([
    { id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris', modelProvider: 'c', modelId: 'm', approvalMode: 'never' },
    { id: 'b2', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Binh', modelProvider: 'c', modelId: 'm', approvalMode: 'never' },
  ])
  for (const b of ['b1', 'b2']) await db.insert(schema.thread).values({ id: `th-${b}`, orgId: 'o1', spaceId: 's1', botId: b })
})
afterAll(async () => { await end(); await t?.drop() })
beforeEach(async () => {
  await db.delete(schema.botMessage); await db.delete(schema.message); await db.delete(schema.run)
  prompts = []
  projector = new Projector(db, master, { flushMs: 10 })
  bm = new BotMessages({ db, master, projector, groups: { readInto: async () => '', cancelPendingRun: async () => true, gone: async () => null }, supervisor: { prompt: async (p) => { prompts.push(p); await p.onStart?.() } }, redact: async () => (x) => x })
  new DoneGuard({ db, master, projector, bots: bm }).watch()
})

async function userRun(id: string, botId = 'b1') {
  await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: `th-${botId}`, botId, status: 'running' })
}
async function finish(botId: string, runId: string, text: string) {
  await projector.handle({ type: 'event.durable', botId, runId, eventType: 'assistant/message', data: { message: { content: [{ type: 'text', text }] } } })
  await projector.handle({ type: 'event.durable', botId, runId, eventType: 'turn/end', data: { reason: { kind: 'completed' } } })
}
async function cards(threadId: string) {
  const key = unwrapSpaceKey(master, (await db.select().from(schema.spaceKey).where(eq(schema.spaceKey.spaceId, 's1')))[0]!.wrappedKey, 's1')
  const rows = await db.select().from(schema.message).where(eq(schema.message.threadId, threadId)).orderBy(schema.message.seq)
  return rows.flatMap((m) => openJson<any[]>(key, m.blocks, `message:${m.id}:${m.spaceId}`)).filter((b) => b.type === 'card').map((b) => b.card)
}
const nudges = () => prompts.filter((p) => p.botId === 'th-b1' || p.text.includes('Bạn vừa báo xong'))
async function giao() {
  await userRun('r1')
  await bm.send('b1', 'r1', { to: 'Binh', text: 'Làm báo cáo' })
  prompts = []
}
async function nudgeRun() {
  const p = await vi.waitFor(() => { const x = nudges(); expect(x).toHaveLength(1); return x[0]! })
  await db.update(schema.run).set({ status: 'running' }).where(and(eq(schema.run.id, p.runId), inArray(schema.run.status, ['waiting', 'queued'])))
  return p
}

test('báo xong khi việc giao chưa về: nhãn mở, một lời nhắc, lượt nhắc vẫn báo xong thì leo thang', async () => {
  await giao()
  await finish('b1', 'r1', 'Xong, báo cáo đã hoàn tất.')
  await vi.waitFor(async () => expect((await cards('th-b1')).filter((c) => c.kind === 'unverified-note')).toMatchObject([{ state: 'open', text: 'Chưa có kết quả từ Binh', runId: 'r1' }]))
  const p = await nudgeRun()
  expect(p.text).toContain('Bạn vừa báo xong')
  expect(await db.select().from(schema.run).where(eq(schema.run.id, p.runId))).toMatchObject([{ trigger: 'done_check' }])
  await finish('b1', p.runId, 'Xong rồi.')
  await vi.waitFor(async () => expect((await cards('th-b1')).filter((c) => c.kind === 'unverified')).toHaveLength(1))
  expect(nudges()).toHaveLength(1)
})

test('NC5: runtime khởi động lại (DoneGuard mới, không trạng thái): lượt done_check có nudgeOf vẫn báo xong thì leo thang', async () => {
  await giao()
  await finish('b1', 'r1', 'Xong, báo cáo đã hoàn tất.')
  const p = await nudgeRun()
  expect(await db.select().from(schema.run).where(eq(schema.run.id, p.runId))).toMatchObject([{ trigger: 'done_check', nudgeOf: 'r1' }])
  // Instance mới trên cùng DB: Map trong bộ nhớ của instance cũ không còn ý nghĩa.
  projector = new Projector(db, master, { flushMs: 10 })
  bm = new BotMessages({ db, master, projector, groups: { readInto: async () => '', cancelPendingRun: async () => true, gone: async () => null }, supervisor: { prompt: async (x) => { prompts.push(x); await x.onStart?.() } }, redact: async () => (x) => x })
  new DoneGuard({ db, master, projector, bots: bm }).watch()
  await finish('b1', p.runId, 'Xong rồi.')
  await vi.waitFor(async () => expect((await cards('th-b1')).filter((c) => c.kind === 'unverified')).toHaveLength(1))
})

test('lượt nhắc sửa lại là chưa xong: không thẻ unverified, không nhắc lần hai', async () => {
  await giao()
  await finish('b1', 'r1', 'Xong, báo cáo đã hoàn tất.')
  const p = await nudgeRun()
  await finish('b1', p.runId, 'Mình chưa xong: còn chờ Binh.')
  await new Promise((r) => setTimeout(r, 200))
  expect((await cards('th-b1')).filter((c) => c.kind === 'unverified')).toEqual([])
  expect(nudges()).toHaveLength(1)
})

test('việc giao đã có kết quả trước khi lượt kết thúc: không nhãn, không nhắc', async () => {
  await giao()
  const [ask] = await db.transaction((tx) => asksOfRun(tx, master, 'r1'))
  await db.transaction((tx) => recordResult(tx, master, { id: ask!.id, spaceId: 's1', status: 'completed', result: 'doanh thu tăng 5%', at: new Date() }))
  await finish('b1', 'r1', 'Xong, báo cáo đã hoàn tất.')
  await new Promise((r) => setTimeout(r, 200))
  expect((await cards('th-b1')).filter((c) => c.kind === 'unverified-note' || c.kind === 'unverified')).toEqual([])
  expect(nudges()).toEqual([])
})

test('lượt của khách (thread kênh): không thẻ, không nhắc, nudge trả null', async () => {
  await db.insert(schema.thread).values({ id: 'th-guest', orgId: 'o1', spaceId: 's1', botId: 'b1', kind: 'channel' })
  await db.insert(schema.run).values({ id: 'rg', orgId: 'o1', spaceId: 's1', threadId: 'th-guest', botId: 'b1', status: 'running', hadToolError: true })
  await finish('b1', 'rg', 'Xong rồi.')
  await new Promise((r) => setTimeout(r, 200))
  expect((await cards('th-guest')).filter((c) => c.kind === 'unverified-note' || c.kind === 'unverified')).toEqual([])
  expect(prompts).toEqual([])
  expect(await bm.nudge('rg', 'x')).toBeNull()
  expect(prompts).toEqual([])
})

test('NC5 I1: lượt phòng (trigger room) và phiên phòng của người khác chủ bot: không thẻ, không nhắc, nudge trả null', async () => {
  await db.insert(schema.user).values({ id: 'u2', name: 'U2', email: 'u2@x.vn' })
  await db.insert(schema.thread).values({ id: 'th-room', orgId: 'o1', spaceId: 's1', botId: 'b1', kind: 'room', userId: 'u2' })
  await db.insert(schema.run).values([
    { id: 'rr1', orgId: 'o1', spaceId: 's1', threadId: 'th-room', botId: 'b1', userId: 'u2', trigger: 'room', status: 'running', hadToolError: true },
    { id: 'rr2', orgId: 'o1', spaceId: 's1', threadId: 'th-room', botId: 'b1', userId: 'u2', status: 'running', hadToolError: true },
  ])
  await finish('b1', 'rr1', 'Xong rồi.')
  await finish('b1', 'rr2', 'Xong rồi.')
  await new Promise((r) => setTimeout(r, 200))
  expect((await cards('th-room')).filter((c) => c.kind === 'unverified-note' || c.kind === 'unverified')).toEqual([])
  expect(prompts).toEqual([])
  expect(await bm.nudge('rr2', 'x')).toBeNull()
  expect(prompts).toEqual([])
})

test('NC5 I2: bot chạy bằng CLI (engine agent): không thẻ, không nhắc', async () => {
  await db.insert(schema.bot).values({ id: 'b-cli', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Codex', modelProvider: 'c', modelId: 'm', approvalMode: 'never', engine: 'agent' })
  await db.insert(schema.thread).values({ id: 'th-b-cli', orgId: 'o1', spaceId: 's1', botId: 'b-cli' })
  await db.insert(schema.run).values({ id: 'rc1', orgId: 'o1', spaceId: 's1', threadId: 'th-b-cli', botId: 'b-cli', status: 'running', hadToolError: true })
  await finish('b-cli', 'rc1', 'Đã sửa xong.')
  await new Promise((r) => setTimeout(r, 200))
  expect((await cards('th-b-cli')).filter((c) => c.kind === 'unverified-note' || c.kind === 'unverified')).toEqual([])
  expect(prompts).toEqual([])
})

test('chat mật (GĐ 3 đợt 4): không nhãn, không nhắc, không thẻ', async () => {
  await db.insert(schema.thread).values({ id: 'tm', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u1', kind: 'sealed' })
  await db.insert(schema.run).values({ id: 'r-mat', orgId: 'o1', spaceId: 's1', threadId: 'tm', botId: 'b1', userId: 'u1', status: 'running', hadToolError: true })
  await finish('b1+tm', 'r-mat', 'Xong rồi.')
  await new Promise((r) => setTimeout(r, 300))
  expect((await cards('tm')).filter((c) => String(c.kind).startsWith('unverified'))).toEqual([])
  expect(prompts).toEqual([])
})

test('GĐ 4: lượt việc nền hứa suông không sinh done_check, không thẻ', async () => {
  await userRun('rw')
  await db.update(schema.run).set({ trigger: 'work', hadToolError: true }).where(eq(schema.run.id, 'rw'))
  await finish('b1', 'rw', 'Đã làm xong việc rồi.')
  await new Promise((r) => setTimeout(r, 300))
  expect(nudges()).toEqual([])
  expect(await db.select().from(schema.run).where(eq(schema.run.trigger, 'done_check'))).toEqual([])
})

// ---- GĐ 4 đợt 3: lời hứa suông (tiêu chí 9) ----

const PROMISE = 'Em sẽ gửi bảng giá cho anh.'
let asked: string[] = [], answer: () => Promise<string>, guard: DoneGuard

async function promiseGuard(o: { helper?: string | null } = {}) {
  asked = []
  answer = async () => JSON.stringify({ promise: true, task: 'gửi bảng giá', due: null })
  await db.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }).onConflictDoNothing()
  const helperModel = o.helper === undefined ? 'c/m' : o.helper
  await db.insert(schema.orgPolicy).values({ orgId: 'o1', helperModel }).onConflictDoUpdate({ target: schema.orgPolicy.orgId, set: { helperModel } })
  await db.delete(schema.routine); await db.delete(schema.openWork); await db.delete(schema.issueWork)
  projector = new Projector(db, master, { flushMs: 10 })
  bm = new BotMessages({ db, master, projector, groups: { readInto: async () => '', cancelPendingRun: async () => true, gone: async () => null }, supervisor: { prompt: async (p) => { prompts.push(p); await p.onStart?.() } }, redact: async () => (x) => x })
  const fetch = (async (_u: string, init: RequestInit) => {
    asked.push(String(init.body))
    return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: await answer() } }], usage: { prompt_tokens: 10, completion_tokens: 5 } }), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as unknown as typeof globalThis.fetch
  guard = new DoneGuard({ db, master, projector, bots: bm, fetch, redact: async () => (x) => x.replaceAll('bí-mật', '[che]') })
  guard.watch()
}
const settle = async () => { await new Promise((r) => setTimeout(r, 100)); await guard.idle() }
const checks = () => db.select().from(schema.run).where(eq(schema.run.trigger, 'done_check'))

test('hứa suông: đúng một done_check; lượt nhắc lại hứa suông thì không nhắc nữa', async () => {
  await promiseGuard()
  await userRun('p1')
  await finish('b1', 'p1', `${PROMISE} Mã bí-mật.`)
  await settle()
  expect(asked).toHaveLength(1)
  expect(asked[0]).toContain('[che]')
  expect(asked[0]).not.toContain('bí-mật')
  const [c] = await checks()
  expect(c).toMatchObject({ nudgeOf: 'p1', threadId: 'th-b1' })
  expect(prompts).toHaveLength(1)
  expect(prompts[0]!.text).toContain('gửi bảng giá')
  expect(prompts[0]!.text).toContain('open_work_update')
  expect(prompts[0]!.text).not.toContain('việc nền')
  await db.update(schema.run).set({ status: 'running' }).where(eq(schema.run.id, c!.id))
  await finish('b1', c!.id, PROMISE)
  await settle()
  expect(asked).toHaveLength(1)
  expect(await checks()).toHaveLength(1)
  // Projector báo hết lượt lần nữa (lượt mở lại rồi xong): không nhắc lần hai.
  await (guard as unknown as { after(id: string): Promise<void> }).after('p1')
  await settle()
  expect(await checks()).toHaveLength(1)
})

test('Model phụ bảo không phải lời hứa, trả rác, hoặc không có Model phụ: không nhắc', async () => {
  for (const [id, set] of [['n1', async () => '{"promise":false,"task":""}'], ['n2', async () => 'rác']] as const) {
    await promiseGuard(); answer = set
    await userRun(id); await finish('b1', id, PROMISE); await settle()
    expect(await checks()).toEqual([])
  }
  await promiseGuard({ helper: null })
  await userRun('n3'); await finish('b1', 'n3', PROMISE); await settle()
  expect(asked).toEqual([])
  expect(await checks()).toEqual([])
})

test.each(['đặt lịch', 'giao bot', 'việc nền', 'ghi lời hứa', 'duyệt schedule_update'])('đã có cơ chế (%s): không gọi Model phụ', async (kind) => {
  await promiseGuard()
  await userRun('f1')
  await db.update(schema.run).set({ startedAt: new Date(Date.now() - 1000) }).where(eq(schema.run.id, 'f1'))
  if (kind === 'đặt lịch') await db.insert(schema.routine).values({ orgId: 'o1', spaceId: 's1', botId: 'b1', name: 'Nhắc', instruction: 'x', trigger: { kind: 'once' }, timezone: 'Asia/Ho_Chi_Minh', createdBy: 'bot:b1', userId: 'u1' })
  if (kind === 'giao bot') await bm.send('b1', 'f1', { to: 'Binh', text: 'Làm báo cáo' })
  if (kind === 'việc nền') {
    const table = await db.transaction((tx) => createTable(tx, { orgId: 'o1', spaceId: 's1', name: `I${Date.now()}`, template: 'issues', actor: 'user:u1' }))
    const map = ((await getTable(db, table.id)) as IssueTable).templateMap
    const [rowId] = await db.transaction((tx) => createRows(tx, { tableId: table.id, actor: 'user:u1', rows: [{ [map.columns.title]: 'việc' }] }))
    await db.transaction((tx) => startIssueWork(tx, master, { issueId: rowId!, botId: 'b1', userId: 'u1', title: 'việc' }))
  }
  if (kind === 'ghi lời hứa') await db.transaction((tx) => upsertOpenWork(tx, master, { spaceId: 's1', botId: 'b1', userId: 'u1', title: 'x', due: new Date(Date.now() + 3600_000), runId: 'f1' }))
  if (kind === 'duyệt schedule_update') await db.insert(schema.approvalDecision).values({ orgId: 'o1', spaceId: 's1', botId: 'b1', runId: 'f1', toolCallId: 't1', tool: 'schedule_update', summary: 'x', verdict: 'allow', source: 'mode' })
  prompts = []
  await finish('b1', 'f1', PROMISE)
  await settle()
  expect(asked).toEqual([])
  expect(await checks()).toEqual([])
})

test('remind_me lỗi không để lại gì: vẫn nhắc', async () => {
  await promiseGuard()
  await userRun('e1')
  await db.update(schema.run).set({ hadToolError: true }).where(eq(schema.run.id, 'e1'))
  await finish('b1', 'e1', PROMISE)
  await settle()
  expect(await checks()).toHaveLength(1)
})

test.each(['routine', 'bot_message', 'work', 'room', 'promise_check'])('lượt %s: không gọi Model phụ', async (trigger) => {
  await promiseGuard()
  await userRun('q1')
  await db.update(schema.run).set({ trigger: trigger as never }).where(eq(schema.run.id, 'q1'))
  await finish('b1', 'q1', PROMISE)
  await settle()
  expect(asked).toEqual([])
  expect(await checks()).toEqual([])
})

test.each(['group', 'room', 'channel', 'api'])('thread %s: không gọi Model phụ', async (kind) => {
  await promiseGuard()
  const id = `k-${kind}`
  await db.insert(schema.thread).values({ id, orgId: 'o1', spaceId: 's1', botId: kind === 'group' ? null : 'b1', userId: kind === 'group' ? null : 'u1', kind } as never).onConflictDoNothing()
  await db.insert(schema.run).values({ id: `r-${kind}`, orgId: 'o1', spaceId: 's1', threadId: id, botId: 'b1', status: 'running' })
  await finish(kind === 'group' ? `b1+${id}` : 'b1', `r-${kind}`, PROMISE)
  await settle()
  expect(asked).toEqual([])
})

test('trò chuyện mật: không gọi Model phụ', async () => {
  await promiseGuard()
  await db.insert(schema.thread).values({ id: 'tm2', orgId: 'o1', spaceId: 's1', botId: 'b2', userId: 'u1', kind: 'sealed' })
  await db.insert(schema.run).values({ id: 'r-mat2', orgId: 'o1', spaceId: 's1', threadId: 'tm2', botId: 'b2', userId: 'u1', status: 'running' })
  await finish('b2+tm2', 'r-mat2', PROMISE)
  await settle()
  expect(asked).toEqual([])
})

test('bot CLI: không gọi Model phụ', async () => {
  await promiseGuard()
  await db.update(schema.bot).set({ engine: 'agent' }).where(eq(schema.bot.id, 'b1'))
  await userRun('c1'); await finish('b1', 'c1', PROMISE); await settle()
  await db.update(schema.bot).set({ engine: 'aris' as never }).where(eq(schema.bot.id, 'b1'))
  expect(asked).toEqual([])
})

test('báo xong sai kèm lời hứa: chỉ một lời nhắc kiểu cũ', async () => {
  await promiseGuard()
  await userRun('d1')
  await db.update(schema.run).set({ hadToolError: true }).where(eq(schema.run.id, 'd1'))
  await finish('b1', 'd1', 'Đã làm xong. Em sẽ gửi bản đẹp sau.')
  await vi.waitFor(async () => expect(await checks()).toHaveLength(1))
  await settle()
  expect(asked).toEqual([])
  expect(await checks()).toHaveLength(1)
})

test('Model phụ chậm: hết lượt trả về ngay; người nhắn tiếp trong lúc chờ thì không nhắc', async () => {
  await promiseGuard()
  let release!: () => void
  const gate = new Promise<void>((r) => { release = r })
  answer = async () => { await gate; return '{"promise":true,"task":"x"}' }
  await userRun('s1r')
  await finish('b1', 's1r', PROMISE)
  await vi.waitFor(() => expect(asked).toHaveLength(1))
  expect(await checks()).toEqual([])
  await userRun('s2r')
  release()
  await settle()
  expect(await checks()).toEqual([])
})

test('GĐ 4: việc ghi trong lượt mà không có hạn hay đã đóng thì chưa phải cơ chế: vẫn nhắc', async () => {
  for (const [id, o] of [['h1', {}], ['h2', { due: new Date(Date.now() + 3600_000), state: 'done' as const }]] as const) {
    await promiseGuard()
    await userRun(id)
    await db.transaction((tx) => upsertOpenWork(tx, master, { spaceId: 's1', botId: 'b1', userId: 'u1', title: 'x', runId: id, ...o }))
    await finish('b1', id, PROMISE); await settle()
    expect((await checks()).map((r) => r.nudgeOf), id).toContain(id)
  }
})

test('GĐ 4: lịch bot đặt từ lúc lượt được tạo (còn chờ chạy) cũng tính là cơ chế', async () => {
  await promiseGuard()
  await userRun('q1')
  await db.update(schema.run).set({ createdAt: new Date(Date.now() - 600_000), startedAt: new Date() }).where(eq(schema.run.id, 'q1'))
  await db.insert(schema.routine).values({ orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u1', name: 'n', instruction: 'x', trigger: { kind: 'once', at: '2027-01-01T00:00:00Z' }, createdBy: 'bot:b1', createdAt: new Date(Date.now() - 300_000), timezone: 'Asia/Ho_Chi_Minh' } as never)
  await finish('b1', 'q1', PROMISE); await settle()
  expect(asked).toEqual([])
})

test('GĐ 4: lượt nhắc mang theo dấu đã đọc dữ liệu riêng và xuất phát từ việc nền', async () => {
  await promiseGuard()
  await userRun('k1')
  await db.update(schema.run).set({ readPrivate: true, fromWork: true }).where(eq(schema.run.id, 'k1'))
  const nudged = await bm.nudge('k1', 'nhắc')
  expect((await db.select().from(schema.run).where(eq(schema.run.id, nudged!)))[0]).toMatchObject({ readPrivate: true, fromWork: true })
})
