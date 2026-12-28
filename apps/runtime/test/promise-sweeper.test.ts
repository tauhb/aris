// GĐ 4 đợt 3, tiêu chí 10: lời hứa tới hạn đánh thức bot một lần rồi báo người. Đồng hồ giả, supervisor giả, Postgres thật.
import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, runMigrations, schema, setOpenWorkState, upsertOpenWork, type Db } from '@aris/db'
import { Fleet } from '../src/bots/fleet.ts'
import { Gate } from '../src/approvals/gate.ts'
import { IssueTools } from '../src/issue-tools.ts'
import { isOwnerTurn } from '../src/skill-save.ts'
import { MAX_SELF_WAKES } from '../src/bots/wake-limit.ts'
import { Projector } from '../src/projector.ts'
import { PromiseSweeper } from '../src/promises/sweeper.ts'
import type { PromptInput } from '../src/supervisor.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>, p: Projector, sweeper: PromiseSweeper, seq = 0
let sent: PromptInput[] = [], live = new Set<string>()

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values([{ id: 'u1', name: 'Chủ', email: 'u1@x.vn' }, { id: 'u2', name: 'Lan', email: 'u2@x.vn' }, { id: 'u3', name: 'Đã rời', email: 'u3@x.vn' }])
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.member).values(['u1', 'u2'].map((u) => ({ id: `m-${u}`, organizationId: 'o1', userId: u, role: 'member' })))
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 's1', ownerId: 'u1' })
  await db.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }, { spaceId: 's1', userId: 'u2', orgId: 'o1', role: 'member' }])
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
})
afterAll(async () => { await end(); await t?.drop() })

let botId = ''
beforeEach(async () => {
  await db.delete(schema.notification); await db.delete(schema.openWork); await db.delete(schema.run)
  botId = `b${++seq}`
  await db.insert(schema.bot).values({ id: botId, orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Tín' })
  sent = []; live = new Set()
  p = new Projector(db, master)
  sweeper = make()
})
const make = () => new PromiseSweeper({
  db, master, projector: { hasLiveSubagents: (id) => live.has(id), hasRunningGoal: () => false, failRun: (id, n) => p.failRun(id, n) },
  supervisor: () => ({ prompt: async (x) => { sent.push(x) } }),
})

const DUE = new Date('2026-12-02T02:00:00Z')
const at = (ms: number) => new Date(DUE.getTime() + ms)
const promise = async (title = 'Gửi BANG-GIA-MAT', userId = 'u2', o: { runId?: string } = {}) =>
  (await db.transaction((tx) => upsertOpenWork(tx, master, { spaceId: 's1', botId, userId, title, due: DUE, ...o }))).id
const rows = () => db.select().from(schema.openWork)
const runs = () => db.select().from(schema.run).where(eq(schema.run.trigger, 'promise_check'))
const notes = () => db.select().from(schema.notification)
const setRun = (id: string, set: Partial<typeof schema.run.$inferInsert>) => db.update(schema.run).set(set).where(eq(schema.run.id, id))

test('trước hạn một phút không gì; tới hạn một lượt sàn risky trong chat riêng của người đó; quét thêm vẫn một', async () => {
  const id = await promise()
  await sweeper.sweep(at(-60_000))
  expect(await runs()).toEqual([])
  await sweeper.sweep(at(0))
  for (let i = 0; i < 10; i++) await sweeper.sweep(at(i * 60_000))
  const [r] = await runs()
  expect(await runs()).toHaveLength(1)
  expect(r).toMatchObject({ trigger: 'promise_check', status: 'waiting', userId: 'u2', approvalFloor: 'risky', tainted: false })
  const [th] = await db.select().from(schema.thread).where(eq(schema.thread.id, r!.threadId))
  expect(th).toMatchObject({ kind: 'bot', botId, userId: 'u2' })
  expect((await rows())[0]).toMatchObject({ id, checkRunId: r!.id, notifiedAt: null })
  expect(sent).toHaveLength(1)
  expect(sent[0]).toMatchObject({ runId: r!.id, mode: 'queue', botId: `${botId}+${th!.id}` })
  for (const part of [id, 'BANG-GIA-MAT', '09:00 02/12', 'open_work_update']) expect(sent[0]!.text).toContain(part)
  expect(await notes()).toEqual([])
})

test('lượt ghi lời hứa bị nhiễm thì lượt đánh thức cũng nhiễm', async () => {
  const [th] = await db.insert(schema.thread).values({ orgId: 'o1', spaceId: 's1', botId, userId: 'u2' }).returning()
  await db.insert(schema.run).values({ id: 'goc', orgId: 'o1', spaceId: 's1', threadId: th!.id, botId, status: 'completed', tainted: true, taintSource: 'web' })
  await promise('x', 'u2', { runId: 'goc' })
  await sweeper.sweep(at(0))
  expect((await runs())[0]).toMatchObject({ tainted: true, taintSource: 'web', threadId: th!.id })
})

test('bot đóng việc trong lượt đó thì không báo', async () => {
  const id = await promise()
  await sweeper.sweep(at(0))
  await db.transaction((tx) => setOpenWorkState(tx, { spaceId: 's1', botId, userId: 'u2', id, state: 'done' }))
  await setRun((await runs())[0]!.id, { status: 'completed' })
  await sweeper.sweep(at(60_000))
  expect(await notes()).toEqual([])
})

test.each(['completed', 'failed', 'cancelled', 'deleted'])('việc vẫn mở, lượt %s: đúng một thông báo cho đúng người, không có tên việc', async (end) => {
  const id = await promise()
  await sweeper.sweep(at(0))
  const [r] = await runs()
  if (end === 'deleted') await db.delete(schema.run).where(eq(schema.run.id, r!.id))
  else await setRun(r!.id, { status: end as never })
  await sweeper.sweep(at(60_000)); await sweeper.sweep(at(120_000))
  const n = await notes()
  expect(n).toHaveLength(1)
  expect(n[0]).toMatchObject({ userId: 'u2', type: 'promise.overdue', link: '/app/today', dedupeKey: `promise:${id}` })
  expect(`${n[0]!.title} ${n[0]!.body}`).toContain('Tín')
  expect(`${n[0]!.title} ${n[0]!.body}`).not.toContain('BANG-GIA')
  expect((await rows())[0]!.notifiedAt).not.toBeNull()
  expect(await runs()).toHaveLength(end === 'deleted' ? 0 : 1)
})

test('lượt đang đỗ hay còn agent con thì chưa báo', async () => {
  await promise()
  await sweeper.sweep(at(0))
  const [r] = await runs()
  await setRun(r!.id, { status: 'parked' })
  await sweeper.sweep(at(3 * 3600_000))
  await setRun(r!.id, { status: 'completed' })
  live.add(r!.id)
  await sweeper.sweep(at(3 * 3600_000))
  expect(await notes()).toEqual([])
  live.clear()
  await sweeper.sweep(at(3 * 3600_000))
  expect(await notes()).toHaveLength(1)
})

test('hai vòng quét song song: một lượt; ba lời hứa cùng hạn của một cặp: một lượt; của hai người: hai lượt, không lẫn việc', async () => {
  await promise('viec-A1'); await promise('viec-A2'); await promise('viec-A3'); await promise('viec-B', 'u1')
  await Promise.all([sweeper.sweep(at(0)), make().sweep(at(0))])
  expect(await runs()).toHaveLength(2)
  expect(sent).toHaveLength(2)
  const a = sent.find((x) => x.text.includes('viec-A1'))!, b = sent.find((x) => x.text.includes('viec-B'))!
  for (const s of ['viec-A1', 'viec-A2', 'viec-A3']) { expect(a.text).toContain(s); expect(b.text).not.toContain(s) }
  expect(a.text).not.toContain('viec-B')
})

test('khởi động lại giữa lúc waiting: lượt được gửi lại đúng một lần', async () => {
  await promise()
  await sweeper.sweep(at(0))
  const [r] = await runs()
  const again = await p.takeUserRunsAfterRestart('lỗi', new Date(Date.now() + 1000))
  expect(again.map((x) => x.runId)).toEqual([r!.id])
  expect(again[0]!.text).toBe(sent[0]!.text)
  await make().sweep(at(60_000))
  expect(await runs()).toHaveLength(1)
  expect(await notes()).toEqual([])
})

test('chạm trần tự thức: chờ; quá hạn 2 giờ thì báo người, không đánh thức', async () => {
  const [th] = await db.insert(schema.thread).values({ orgId: 'o1', spaceId: 's1', botId, userId: 'u2' }).returning()
  await promise()
  const wakes = (when: Date) => db.insert(schema.run).values(Array.from({ length: MAX_SELF_WAKES }, () => ({ orgId: 'o1', spaceId: 's1', threadId: th!.id, botId, trigger: 'bot_message', status: 'completed', createdAt: when })))
  await wakes(at(0))
  await sweeper.sweep(at(60_000))
  expect(await runs()).toEqual([])
  expect(await notes()).toEqual([])
  await db.delete(schema.run)
  await wakes(at(2 * 3600_000))
  await sweeper.sweep(at(2 * 3600_000 + 60_000))
  expect(await runs()).toEqual([])
  expect(await notes()).toHaveLength(1)
})

test('bot chạy CLI: báo người luôn', async () => {
  await db.update(schema.bot).set({ engine: 'agent' }).where(eq(schema.bot.id, botId))
  await promise()
  await sweeper.sweep(at(0)); await sweeper.sweep(at(60_000))
  expect(await runs()).toEqual([])
  expect(await notes()).toHaveLength(1)
})

test('bot lưu trữ hoặc người đã rời space: đánh dấu đã xét, không báo, không đánh thức', async () => {
  await promise('x', 'u3')
  await sweeper.sweep(at(0))
  expect((await rows())[0]!.notifiedAt).not.toBeNull()
  await db.delete(schema.openWork)
  await promise()
  await db.update(schema.bot).set({ archivedAt: new Date() }).where(eq(schema.bot.id, botId))
  await sweeper.sweep(at(0))
  expect((await rows())[0]!.notifiedAt).not.toBeNull()
  expect(await runs()).toEqual([])
  expect(await notes()).toEqual([])
})

test('tạm dừng việc tự động: không gì', async () => {
  await promise()
  process.env.ARIS_AUTOMATION_PAUSED = '1'
  try { await sweeper.sweep(at(0)) } finally { delete process.env.ARIS_AUTOMATION_PAUSED }
  expect(await runs()).toEqual([])
  expect((await rows())[0]!.checkRunId).toBeNull()
})

test('lượt promise_check không có quyền của người đang có mặt', async () => {
  await db.update(schema.bot).set({ fleetEnabled: true, approvalMode: 'never' }).where(eq(schema.bot.id, botId))
  await promise()
  await sweeper.sweep(at(0))
  const [r] = await runs()
  const gate = new Gate({ db, master, projector: { postCard: async () => 'm', updateCard: async () => {} } })
  expect(await gate.check({ botId, runId: r!.id, toolCallId: 'c1', tool: 'create_goal', args: {} })).toMatchObject({ verdict: 'deny' })
  expect(await Fleet.prototype.authorize.call({ bot: async () => ({ fleetEnabled: true }) }, botId, [r!])).toContain('lượt người dùng')
  expect(isOwnerTurn([r!], 'u2')).toBe(false)
  const issue = await new IssueTools({ db, master }).handleCall('space:s1', { type: 'computer.call', callId: 'c2', botId, runId: r!.id, tool: 'issue.start_work', args: { issue_id: 'x' } })
  expect(issue).toMatchObject({ ok: false })
  expect(issue.text).toContain('[DENIED]')
})

test('lượt gốc đã đọc dữ liệu riêng hay từ việc nền thì lượt đánh thức mang theo', async () => {
  const [th] = await db.insert(schema.thread).values({ orgId: 'o1', spaceId: 's1', botId, userId: 'u2' }).returning()
  await db.insert(schema.run).values({ id: 'goc-rieng', orgId: 'o1', spaceId: 's1', threadId: th!.id, botId, status: 'completed', readPrivate: true, trigger: 'work' })
  await promise('x', 'u2', { runId: 'goc-rieng' })
  await sweeper.sweep(at(0))
  expect((await runs())[0]).toMatchObject({ readPrivate: true, fromWork: true, tainted: false })
})

test('bot CLI mà người đã rời space: không báo', async () => {
  await db.update(schema.bot).set({ engine: 'agent' }).where(eq(schema.bot.id, botId))
  await promise('x', 'u3')
  await sweeper.sweep(at(0))
  expect((await rows())[0]!.notifiedAt).not.toBeNull()
  await db.delete(schema.openWork)
  await db.update(schema.bot).set({ engine: 'aris' as never }).where(eq(schema.bot.id, botId))
  await promise('y')
  await sweeper.sweep(at(0))
  await setRun((await runs())[0]!.id, { status: 'completed' })
  await db.update(schema.bot).set({ engine: 'agent' }).where(eq(schema.bot.id, botId))
  await db.delete(schema.spaceMember).where(eq(schema.spaceMember.userId, 'u2'))
  try {
    await sweeper.sweep(at(60_000))
    expect(await notes()).toEqual([])
  } finally { await db.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u2', orgId: 'o1', role: 'member' }) }
})

test('trước khi gửi đọc lại việc: đóng bớt thì dựng lại lời nhắn, lượt nối lại giữ lời nối, hết việc hay người đã rời thì huỷ', async () => {
  const a = await promise('viec-GIU'), b = await promise('viec-DONG')
  await sweeper.sweep(at(0))
  const [r] = await runs()
  const first = sent[0]!.text
  expect(await sweeper.beforeSend(r!.id, first)).toBe(first)
  await db.transaction((tx) => setOpenWorkState(tx, { spaceId: 's1', botId, userId: 'u2', id: b, state: 'done' }))
  const rebuilt = await sweeper.beforeSend(r!.id, first)
  expect(rebuilt).toContain(a)
  expect(rebuilt).not.toContain('viec-DONG')
  const resumed = await sweeper.beforeSend(r!.id, 'Đã duyệt: chạy lệnh.')
  expect(resumed).toContain('Đã duyệt: chạy lệnh.')
  expect(resumed).toContain(a)
  await db.delete(schema.spaceMember).where(eq(schema.spaceMember.userId, 'u2'))
  try { expect(await sweeper.beforeSend(r!.id, first)).toBeNull() } finally { await db.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u2', orgId: 'o1', role: 'member' }) }
  await db.transaction((tx) => setOpenWorkState(tx, { spaceId: 's1', botId, userId: 'u2', id: a, state: 'done' }))
  expect(await sweeper.beforeSend(r!.id, first)).toBeNull()
  // Lượt thường không đụng tới.
  await db.insert(schema.run).values({ id: 'thuong', orgId: 'o1', spaceId: 's1', threadId: r!.threadId, botId, trigger: 'user' })
  expect(await sweeper.beforeSend('thuong', 'chào')).toBe('chào')
})

test('người đã rời công ty mà còn dòng space (space Cá nhân giữ cả chủ lẫn thành viên): không đánh thức', async () => {
  await db.delete(schema.member).where(eq(schema.member.userId, 'u2'))
  try {
    await promise()
    await sweeper.sweep(at(1000))
    expect(sent).toEqual([])
    expect(await runs()).toEqual([])
  } finally { await db.insert(schema.member).values({ id: 'm-u2', organizationId: 'o1', userId: 'u2', role: 'member' }) }
})
