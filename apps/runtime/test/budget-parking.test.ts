// GĐ 3 đợt 3: lượt đỗ vì tiền tự chạy lại khi có ngân sách, hết hạn sau 7 ngày, khởi động lại không mất và không chạy hai lần.
import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, DEFAULT_TIMEZONE, listMessages, monthOf, newWrappedSpaceKey, parkRunForBudget, runMigrations, schema, seal, setBudget, type Db } from '@aris/db'
import { Projector } from '../src/projector.ts'
import { BudgetParking } from '../src/budget-parking.ts'
import { budgetRoutes } from '../src/budget-routes.ts'
import { privateSession } from '../src/session-key.ts'
import { BUDGET_RESUME_TEXT } from '../src/budget-parks.ts'
import type { PromptInput } from '../src/supervisor.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>, p: Projector
const month = () => monthOf(new Date(), DEFAULT_TIMEZONE)
const DAY = 24 * 60 * 60_000
let sent: PromptInput[] = []
const parking = () => new BudgetParking({ db, master, projector: p, supervisor: () => ({ prompt: async (x: PromptInput) => { sent.push(x) } }) })
const run = async (id: string) => (await db.select().from(schema.run).where(eq(schema.run.id, id)))[0]!
const cards = async (runId: string) => (await db.transaction((tx) => listMessages(tx, master, { threadId: 'th1' })))
  .filter((m) => m.runId === runId).flatMap((m) => m.blocks.flatMap((b) => (b.type === 'card' ? [b.card] : [])))

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.member).values({ id: 'mb1', organizationId: 'o1', userId: 'u1', role: 'member' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.modelCredential).values({ id: 'c1', orgId: 'o1', ownerId: 'u1', label: 'M', baseUrl: 'http://x', apiKey: seal(master, 'k', 'model_credential:c1'), models: ['mock-a'] })
  await db.insert(schema.modelPrice).values({ orgId: 'o1', model: 'mock-a', input: '1', output: '1' })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris', modelProvider: 'c1', modelId: 'mock-a' })
  await db.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1' })
  p = new Projector(db, master, { flushMs: 20 })
})
afterAll(async () => { await end(); await t?.drop() })
beforeEach(async () => {
  sent = []
  await db.delete(schema.budget); await db.delete(schema.spendMonth); await db.delete(schema.budgetHold)
  await db.delete(schema.run)
  await db.update(schema.bot).set({ archivedAt: null })
})

const spent = (usd: number) => db.insert(schema.spendMonth).values({ orgId: 'o1', month: month(), scope: 'org', scopeId: 'o1', usd: String(usd) })
const cap = (usd: number | null) => setBudget(db, { orgId: 'o1', scope: 'org', monthlyUsd: usd, by: 'u1' })
/** Lượt đã đỗ vì tiền kèm thẻ chờ, như projector để lại. */
async function parked(id: string, o: { need?: number; at?: Date; text?: string } = {}) {
  await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', userId: 'u1', status: 'running', ...(o.need ? { budgetNeedUsd: String(o.need) } : {}) })
  await db.transaction((tx) => parkRunForBudget(tx, master, { runId: id, prompt: { text: o.text ?? BUDGET_RESUME_TEXT }, now: o.at }))
  const r = await run(id)
  await p.postSystem('b1', id, [{ type: 'card', card: { kind: 'budget_stop', id: `c-${id}`, state: 'waiting', botId: 'b1', expiresAt: r.parkExpiresAt!.toISOString() } }])
}

test('còn hết tiền thì nằm yên; nâng trần thì vòng kế tiếp gửi đúng lời đã lưu, một lần', async () => {
  await cap(1); await spent(2)
  await parked('w1', { need: 0.5 })
  expect(await parking().sweep(new Date())).toEqual({ woken: [], expired: [] })
  await cap(10)
  const [a, b] = await Promise.all([parking().sweep(new Date()), parking().sweep(new Date())])
  expect([...a.woken, ...b.woken]).toEqual(['w1'])
  expect(sent).toEqual([expect.objectContaining({ botId: 'b1', runId: 'w1', mode: 'queue', text: BUDGET_RESUME_TEXT })])
  expect(await run('w1')).toMatchObject({ status: 'waiting', parkReason: 'budget', parkedSince: null })
})

test('bỏ trần, xoá giá thì đánh thức; quá hạn thì không', async () => {
  await cap(1); await spent(2); await parked('w2', { need: 0.5 })
  await cap(null)
  expect((await parking().sweep(new Date())).woken).toEqual(['w2'])
  await cap(1); await parked('w3', { need: 0.5 })
  expect((await parking().sweep(new Date(Date.now() + 40 * DAY))).expired).toEqual(['w3'])
  await parked('w4', { need: 0.5 }); await db.delete(schema.spendMonth); await spent(0.8)
  expect((await parking().sweep(new Date())).woken).toEqual([])
  await db.delete(schema.modelPrice)
  expect((await parking().sweep(new Date())).woken).toEqual(['w4'])
  await db.insert(schema.modelPrice).values({ orgId: 'o1', model: 'mock-a', input: '1', output: '1' })
})

test('tiền đủ hai lượt thì đúng hai lượt đỗ lâu nhất chạy; lượt cần ít hơn vẫn được xét', async () => {
  await cap(10); await spent(10)
  for (let i = 0; i < 5; i++) await parked(`q${i}`, { need: 0.4, at: new Date(Date.now() - (10 - i) * 60_000) })
  await db.update(schema.spendMonth).set({ usd: '9' })
  expect((await parking().sweep(new Date())).woken).toEqual(['q0', 'q1'])
  await parked('big', { need: 5, at: new Date(Date.now() - 3_600_000) })
  await parked('small', { need: 0.1 })
  // 'big' đỗ lâu nhất mà không vừa: bỏ qua, các lượt nhỏ hơn phía sau vẫn chạy.
  expect((await parking().sweep(new Date())).woken).toEqual(['q2', 'q3', 'small'])
})

test('quá 7 ngày: cancelled, budget_exceeded, thẻ expired, tin hệ thống và thông báo cho người gọi', async () => {
  await cap(1); await spent(2)
  await parked('x1', { at: new Date(Date.now() - 8 * DAY) })
  expect(await parking().sweep(new Date())).toEqual({ woken: [], expired: ['x1'] })
  expect(await run('x1')).toMatchObject({ status: 'cancelled', endReason: 'budget_exceeded', parkedSince: null })
  expect((await cards('x1'))[0]).toMatchObject({ state: 'expired' })
  const msgs = await db.transaction((tx) => listMessages(tx, master, { threadId: 'th1' }))
  expect(msgs.filter((m) => m.runId === 'x1').flatMap((m) => m.blocks)).toContainEqual({ type: 'text', text: 'Đã huỷ vì chờ ngân sách quá 7 ngày.' })
  expect((await db.select().from(schema.notification).where(eq(schema.notification.userId, 'u1'))).map((n) => n.title)).toContain('Aris: đã huỷ việc vì chờ ngân sách quá 7 ngày')
})

test('bot đã lưu trữ thì huỷ, không đánh thức', async () => {
  await cap(10); await parked('a1')
  await db.update(schema.bot).set({ archivedAt: new Date() })
  expect((await parking().sweep(new Date())).woken).toEqual([])
  expect((await run('a1')).status).toBe('cancelled')
  expect(sent).toEqual([])
})

test('huỷ tay đua với đánh thức: chỉ một kết quả, không lời nào gửi cho lượt đã huỷ', async () => {
  await cap(10); await parked('z1')
  const [ok, s] = await Promise.all([parking().cancel('z1', { userId: 'u1' }), parking().sweep(new Date())])
  const r = await run('z1')
  if (ok && !s.woken.length) expect(sent).toEqual([])
  expect(['cancelled', 'waiting']).toContain(r.status)
  if (!ok) expect(s.woken).toEqual(['z1'])
  // Lượt đã chạy lại hay đã huỷ thì huỷ lần nữa là không.
  await parking().cancel('z1', { userId: 'u1' })
  expect(await parking().cancel('z1', { userId: 'u1' })).toBe(false)
})

test('khởi động lại: gửi lại lượt đã đánh thức mà chưa chạy; lượt còn đỗ để vòng quét lo', async () => {
  await cap(10)
  await parked('s1r'); await parked('s2r'); await parked('s3r', { text: 'lời gốc' })
  await db.update(schema.run).set({ status: 'waiting', parkedSince: null }).where(eq(schema.run.id, 's1r'))
  await db.update(schema.run).set({ status: 'queued', parkedSince: null }).where(eq(schema.run.id, 's3r'))
  await parking().resendAfterRestart()
  expect(sent.map((x) => [x.runId, x.text]).sort()).toEqual([['s1r', BUDGET_RESUME_TEXT], ['s3r', 'lời gốc']])
  expect((await run('s2r')).status).toBe('parked')
})

test('route huỷ: chỉ lượt còn đỗ; thẻ ghi người huỷ; lượt đã chạy lại thì 409; thẻ mồ côi được đóng', async () => {
  await cap(1); await spent(2); await parked('h1')
  const app = budgetRoutes(parking())
  const cancel = (runId: string) => app.request('/cancel', { method: 'POST', body: JSON.stringify({ runId, userId: 'u1' }) })
  expect((await cancel('h1')).status).toBe(200)
  expect(await run('h1')).toMatchObject({ status: 'cancelled', endReason: 'budget_exceeded' })
  expect((await cards('h1'))[0]).toMatchObject({ state: 'cancelled', decidedBy: 'u1' })
  expect((await cancel('h1')).status).toBe(409)
  await parked('h2'); await db.update(schema.run).set({ status: 'waiting' }).where(eq(schema.run.id, 'h2'))
  expect((await cancel('h2')).status).toBe(409)
  await db.update(schema.run).set({ status: 'cancelled' }).where(eq(schema.run.id, 'h2'))
  await parking().sweep(new Date())
  expect((await cards('h2'))[0]).toMatchObject({ state: 'cancelled' })
})

test('lời gọi bị từ chối là model trả theo lượt thì kiểm trần, dù đầu chuỗi là gói hay chưa có giá', async () => {
  await db.insert(schema.modelCredential).values({ id: 'p1', orgId: 'o1', ownerId: 'u1', label: 'Gói', baseUrl: 'http://x', apiKey: seal(master, 'k', 'model_credential:p1'), models: ['gpt'], authKind: 'chatgpt' }).onConflictDoNothing()
  await db.update(schema.bot).set({ modelProvider: 'p1', modelId: 'gpt' })
  await db.insert(schema.botModel).values({ botId: 'b1', orgId: 'o1', position: 1, credentialId: 'c1', modelId: 'mock-a' })
  await cap(1); await spent(2); await parked('f1', { need: 0.5 })
  expect((await parking().sweep(new Date())).woken).toEqual([])
  await db.update(schema.bot).set({ modelProvider: 'c1', modelId: 'no-price' })
  expect((await parking().sweep(new Date())).woken).toEqual([])
  await cap(10)
  expect((await parking().sweep(new Date())).woken).toEqual(['f1'])
  expect((await run('f1')).budgetNeedUsd).toBeNull()
  await db.update(schema.bot).set({ modelProvider: 'c1', modelId: 'mock-a' })
  await db.delete(schema.botModel)
})

test('model dự phòng chưa có giá bị chặn ở trần đầy (cần 0 đồng) thì nằm yên, không thức rồi đỗ lại mãi', async () => {
  await db.update(schema.bot).set({ modelProvider: 'p1', modelId: 'gpt' })
  await db.insert(schema.botModel).values({ botId: 'b1', orgId: 'o1', position: 1, credentialId: 'c1', modelId: 'no-price' })
  await cap(1); await spent(2)
  await db.insert(schema.run).values({ id: 'z1', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', userId: 'u1', status: 'running', budgetNeedUsd: '0' })
  await db.transaction((tx) => parkRunForBudget(tx, master, { runId: 'z1', prompt: { text: BUDGET_RESUME_TEXT } }))
  expect((await parking().sweep(new Date())).woken).toEqual([])
  await cap(10)
  expect((await parking().sweep(new Date())).woken).toEqual(['z1'])
  await db.update(schema.bot).set({ modelProvider: 'c1', modelId: 'mock-a' })
  await db.delete(schema.botModel)
})

test('gửi lại hỏng thì lượt về parked, vòng sau thử lại', async () => {
  await cap(10); await parked('r1')
  let fail = true
  const flaky = new BudgetParking({ db, master, projector: p, supervisor: () => ({ prompt: async (x: PromptInput) => { if (fail) throw new Error('mất DB'); sent.push(x) } }) })
  expect((await flaky.sweep(new Date())).woken).toEqual([])
  expect(await run('r1')).toMatchObject({ status: 'parked', parkReason: 'budget' })
  fail = false
  expect((await flaky.sweep(new Date())).woken).toEqual(['r1'])
})

test('Dừng lọt vào lúc đang đỗ thì lượt bị huỷ, không chạy lại', async () => {
  await cap(1); await spent(2)
  await db.insert(schema.run).values({ id: 'st1', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', userId: 'u1', status: 'running' })
  p.markCancelRequested('st1')
  expect(await p.parkForBudget(privateSession('b1'), 'st1', { text: 'x' })).toBe(true)
  expect(await run('st1')).toMatchObject({ status: 'cancelled' })
  expect(p.isCancelRequested('st1')).toBe(false)
  expect((await cards('st1'))[0]).toMatchObject({ state: 'cancelled' })
})

test('đỗ lượt thì báo quản trị, mỗi trần một lần mỗi tháng', async () => {
  await db.delete(schema.notification)
  await db.update(schema.member).set({ role: 'owner' }).where(eq(schema.member.userId, 'u1'))
  await cap(1); await spent(0.9)
  for (const id of ['n1', 'n2']) {
    await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', userId: 'u1', status: 'running', budgetNeedUsd: '0.5' })
    expect(await p.parkForBudget(privateSession('b1'), id, { text: 'x' })).toBe(true)
    await db.update(schema.notification).set({ resolvedAt: new Date() })
  }
  const got = (await db.select().from(schema.notification)).filter((n) => n.type === 'budget.exceeded')
  expect(got.map((n) => [n.userId, n.title])).toEqual([['u1', expect.stringMatching(/^Công ty: có việc đang chờ ngân sách tháng \d+$/)]])
})

test('đang tạm dừng việc tự động (vừa khôi phục) thì không tự đánh thức hay gửi lại', async () => {
  await cap(10); await parked('au1'); await parked('au2')
  await db.update(schema.run).set({ status: 'waiting', parkedSince: null }).where(eq(schema.run.id, 'au2'))
  process.env.ARIS_AUTOMATION_PAUSED = '1'
  try {
    expect(await parking().sweep(new Date())).toEqual({ woken: [], expired: [] })
    await parking().resendAfterRestart()
    expect(sent).toEqual([])
  } finally { delete process.env.ARIS_AUTOMATION_PAUSED }
  expect((await parking().sweep(new Date())).woken).toEqual(['au1'])
})

test('chat mật quá 7 ngày (GĐ 3 đợt 4): chỉ báo người của cuộc, câu cố định, không tên bot', async () => {
  await db.insert(schema.user).values({ id: 'u2', name: 'U2', email: 'u2@x.vn' })
  await db.insert(schema.member).values({ id: 'mb2', organizationId: 'o1', userId: 'u2', role: 'member' })
  await db.insert(schema.thread).values({ id: 'tm', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u2', kind: 'sealed' })
  await db.delete(schema.notification)
  await cap(1); await spent(2)
  await db.insert(schema.run).values({ id: 'xm', orgId: 'o1', spaceId: 's1', threadId: 'tm', botId: 'b1', status: 'running' })
  await db.transaction((tx) => parkRunForBudget(tx, master, { runId: 'xm', prompt: { text: BUDGET_RESUME_TEXT }, now: new Date(Date.now() - 8 * DAY) }))
  expect((await parking().sweep(new Date())).expired).toEqual(['xm'])
  const notes = await db.select().from(schema.notification)
  expect(notes.map((n) => [n.userId, n.title, n.body])).toEqual([['u2', 'Bạn có tin mới trong cuộc trò chuyện mật', '']])
})
