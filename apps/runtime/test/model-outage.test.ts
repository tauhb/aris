// Mọi model gián đoạn: lượt đỗ, thử lại theo lịch (giờ giả), Dừng, hết hạn, khởi động lại không mất và không chạy hai lần.
import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { appendMessage, createDb, listMessages, newWrappedSpaceKey, runMigrations, schema, seal, type Db } from '@aris/db'
import { Projector } from '../src/projector.ts'
import { BudgetParking, OUTAGE_WAKE_PER_SWEEP } from '../src/budget-parking.ts'
import { budgetRoutes } from '../src/budget-routes.ts'
import { privateSession } from '../src/session-key.ts'
import { OUTAGE_EXPIRED_NOTE, OUTAGE_RESUME_TEXT } from '../src/budget-parks.ts'
import type { PromptInput } from '../src/supervisor.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>, p: Projector
const MIN = 60_000
const later = (min: number) => new Date(Date.now() + min * MIN)
let sent: PromptInput[] = []
const parking = () => new BudgetParking({ db, master, projector: p, supervisor: () => ({ prompt: async (x: PromptInput) => { sent.push(x) } }) })
const run = async (id: string) => (await db.select().from(schema.run).where(eq(schema.run.id, id)))[0]!
const messages = async (runId: string) => (await db.transaction((tx) => listMessages(tx, master, { threadId: 'th1' }))).filter((m) => m.runId === runId)
const cards = async (runId: string) => (await messages(runId)).flatMap((m) => m.blocks.flatMap((b) => (b.type === 'card' ? [b.card as Record<string, unknown>] : [])))

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.member).values({ id: 'mb1', organizationId: 'o1', userId: 'u1', role: 'member' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.modelCredential).values({ id: 'c1', orgId: 'o1', ownerId: 'u1', label: 'M', baseUrl: 'http://x', apiKey: seal(master, 'k', 'model_credential:c1'), models: ['mock-a', 'mock-b'] })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris', modelProvider: 'c1', modelId: 'mock-a' })
  await db.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1' })
  p = new Projector(db, master, { flushMs: 20 })
})
afterAll(async () => { await end(); await t?.drop() })
beforeEach(async () => {
  sent = []
  await db.delete(schema.run)
  await db.update(schema.bot).set({ archivedAt: null, modelId: 'mock-a' })
})

/** Lượt đang chạy chết vì model, bridge kèm kết luận `outage`. */
async function die(id: string, o: { outage?: boolean; resume?: boolean; trigger?: string; tools?: number } = {}) {
  const [cur] = await db.select({ id: schema.run.id }).from(schema.run).where(eq(schema.run.id, id))
  if (!cur) await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', userId: 'u1', status: 'running', trigger: o.trigger ?? 'user', toolCount: o.tools ?? 0 })
  else await db.update(schema.run).set({ status: 'running' }).where(eq(schema.run.id, id))
  await p.handle({
    type: 'event.durable', botId: privateSession('b1'), runId: id, eventType: 'turn/end', data: { reason: { kind: 'error', failure: { message: '503 gián đoạn' } } },
    ...(o.outage === false ? {} : { outage: o.resume ? { resume: { segment: 1, seq: 3, hash: 'h' } } : {} }),
  })
}

test('người của lượt đã rời công ty: tới giờ thì huỷ, không gửi cho bot', async () => {
  await die('left')
  await db.delete(schema.member).where(eq(schema.member.id, 'mb1'))
  try {
    expect((await parking().sweep(later(3))).woken).toEqual([])
    expect(sent).toEqual([])
    expect((await run('left')).status).toBe('cancelled')
  } finally { await db.insert(schema.member).values({ id: 'mb1', organizationId: 'o1', userId: 'u1', role: 'member' }) }
})

test('đỗ kèm dòng trạng thái; chưa tới giờ thì nằm yên, tới giờ thì gửi đúng một lần; lần sau giãn ra và dùng lại dòng cũ', async () => {
  await die('a1')
  expect(await run('a1')).toMatchObject({ status: 'parked', parkReason: 'model_outage', outageAttempts: 1, error: null })
  const [card] = await cards('a1')
  expect(card).toMatchObject({ kind: 'model_outage', state: 'waiting', botId: 'b1', retryAt: (await run('a1')).outageRetryAt!.toISOString() })
  expect(await parking().sweep(new Date())).toEqual({ woken: [], expired: [] })
  const [x, y] = await Promise.all([parking().sweep(later(3)), parking().sweep(later(3))])
  expect([...x.woken, ...y.woken]).toEqual(['a1'])
  expect(sent).toEqual([expect.objectContaining({ botId: 'b1', runId: 'a1', mode: 'queue', text: OUTAGE_RESUME_TEXT })])
  await die('a1')
  expect(await run('a1')).toMatchObject({ status: 'parked', outageAttempts: 2 })
  expect((await run('a1')).outageRetryAt!.getTime() - Date.now()).toBeGreaterThan(14 * MIN)
  expect(await cards('a1')).toHaveLength(1)
  expect((await cards('a1'))[0]).toMatchObject({ state: 'waiting' })
})

test('đã chạy công cụ thì nối đúng phiên cũ; chưa chạy thì không ràng buộc phiên', async () => {
  await die('b1r', { resume: true, tools: 1 }); await die('b2r', { resume: true })
  await parking().sweep(later(3))
  expect(sent.find((x) => x.runId === 'b1r')!.resume).toEqual({ segment: 1, seq: 3, hash: 'h' })
  expect(sent.find((x) => x.runId === 'b2r')!.resume).toBeUndefined()
})

test('không có kết luận gián đoạn, hay lượt khách, thử, theo dõi, workflow thì lỗi như cũ', async () => {
  await die('n1', { outage: false })
  expect((await run('n1')).status).toBe('failed')
  for (const trigger of ['channel', 'test', 'workflow']) {
    await die(`n-${trigger}`, { trigger })
    expect((await run(`n-${trigger}`)).status).toBe('failed')
  }
})

test('đổi model trong lúc chờ thì thử ngay', async () => {
  await die('m1')
  expect((await parking().sweep(new Date())).woken).toEqual([])
  await db.update(schema.bot).set({ modelId: 'mock-b' })
  expect((await parking().sweep(new Date())).woken).toEqual(['m1'])
})

test('nhiều lượt cùng tới hạn: mỗi vòng chỉ đánh thức có giới hạn, lượt đỗ lâu hơn trước', async () => {
  for (let i = 0; i < OUTAGE_WAKE_PER_SWEEP + 2; i++) await die(`q${i}`)
  expect((await parking().sweep(later(3))).woken).toEqual(['q0', 'q1', 'q2'])
  expect((await parking().sweep(later(3))).woken).toEqual(['q3', 'q4'])
})

test('quá 24 giờ kể từ lần đỗ đầu: lượt lỗi với câu dễ hiểu, dòng trạng thái hết hạn', async () => {
  await die('e1')
  expect((await parking().sweep(later(24 * 60 + 1))).expired).toEqual(['e1'])
  expect(await run('e1')).toMatchObject({ status: 'failed', error: { message: OUTAGE_EXPIRED_NOTE } })
  expect((await cards('e1'))[0]).toMatchObject({ state: 'expired' })
  expect(sent).toEqual([])
  // Lần thử cuối chết sau hạn thì không đỗ lại.
  await die('e2')
  await db.update(schema.run).set({ outageSince: new Date(Date.now() - 25 * 60 * MIN) }).where(eq(schema.run.id, 'e2'))
  await die('e2')
  expect(await run('e2')).toMatchObject({ status: 'failed', error: { message: OUTAGE_EXPIRED_NOTE } })
})

test('Thử lại ngay và Dừng', async () => {
  await die('r1'); await die('r2')
  const app = budgetRoutes(parking())
  const post = (path: string, runId: string) => app.request(path, { method: 'POST', body: JSON.stringify({ runId, userId: 'u1' }) })
  expect((await post('/retry', 'r1')).status).toBe(200)
  expect(sent.map((x) => x.runId)).toEqual(['r1'])
  expect((await post('/retry', 'r1')).status).toBe(409)
  expect((await post('/cancel', 'r2')).status).toBe(200)
  expect(await run('r2')).toMatchObject({ status: 'cancelled', endReason: null })
  expect((await cards('r2'))[0]).toMatchObject({ state: 'cancelled', decidedBy: 'u1' })
  expect((await parking().sweep(later(60))).woken).toEqual([])
})

test('bot đã lưu trữ thì huỷ, không đánh thức', async () => {
  await die('z1')
  await db.update(schema.bot).set({ archivedAt: new Date() })
  expect((await parking().sweep(later(3))).woken).toEqual([])
  expect((await run('z1')).status).toBe('cancelled')
  expect(sent).toEqual([])
})

test('khởi động lại: lượt còn đỗ giữ hạn thử; lượt đã đánh thức mà chưa chạy được gửi lại', async () => {
  await die('k1'); await die('k2')
  await db.update(schema.run).set({ status: 'waiting', parkedSince: null }).where(eq(schema.run.id, 'k1'))
  await parking().resendAfterRestart()
  expect(sent.map((x) => x.runId)).toEqual(['k1'])
  expect((await run('k2')).status).toBe('parked')
  expect((await parking().sweep(later(3))).woken).toEqual(['k2'])
})

test('đang tạm dừng việc tự động thì không thử lại, kể cả bấm tay', async () => {
  await die('au')
  process.env.ARIS_AUTOMATION_PAUSED = '1'
  try {
    expect(await parking().sweep(later(25 * 60))).toEqual({ woken: [], expired: [] })
    expect(await parking().retry('au')).toBe(false)
  } finally { delete process.env.ARIS_AUTOMATION_PAUSED }
})

test('lần thử lại vẫn gián đoạn thì không đăng thêm thẻ "mọi model đều lỗi"', async () => {
  await db.insert(schema.run).values({ id: 'mf', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', userId: 'u1', status: 'running' })
  const failed = () => p.handle({ type: 'model.failed', botId: privateSession('b1'), runId: 'mf', failures: [], transient: true })
  await failed(); await die('mf'); await failed(); await die('mf')
  expect((await cards('mf')).map((c) => c.kind)).toEqual(['model_outage'])
})

test('không đỗ được thì thẻ "mọi model đều lỗi" vẫn được đăng', async () => {
  await db.insert(schema.run).values({ id: 'mf2', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', userId: 'u1', status: 'running', trigger: 'channel' })
  await p.handle({ type: 'model.failed', botId: privateSession('b1'), runId: 'mf2', failures: [], transient: true })
  expect(await cards('mf2')).toEqual([])
  await die('mf2', { trigger: 'channel' })
  expect((await cards('mf2')).map((c) => c.kind)).toEqual(['model_failed'])
})

const NONE = { outageSince: null, outageRetryAt: null, outageAttempts: 0, outageChain: null, outageCardId: null }
const answer = (runId: string, text = 'xong') => p.handle({ type: 'event.durable', botId: privateSession('b1'), runId, eventType: 'assistant/message', data: { message: { content: [{ type: 'text', text }] } } })
const complete = (runId: string) => p.handle({ type: 'event.durable', botId: privateSession('b1'), runId, eventType: 'turn/end', data: { reason: { kind: 'completed' } } })
const outageCards = async (id: string) => (await cards(id)).filter((c) => c.kind === 'model_outage')
/** Đỗ, đánh thức, bridge nhận lời: lượt đang thử lại. */
async function retrying(id: string) {
  await die(id)
  await parking().sweep(later(3))
  await db.update(schema.run).set({ status: 'queued' }).where(eq(schema.run.id, id))
  await p.handle({ type: 'event.durable', botId: privateSession('b1'), runId: id, eventType: 'turn/start', data: {} })
}

test('đang thử lại thì dòng trạng thái nói đang thử; chỉ có trả lời mới ghi thành công và xoá hạn 24 giờ', async () => {
  await retrying('s1r')
  expect((await outageCards('s1r'))[0]).toMatchObject({ state: 'retrying' })
  await answer('s1r')
  expect((await outageCards('s1r'))[0]).toMatchObject({ state: 'resumed' })
  expect(await run('s1r')).toMatchObject({ status: 'running', ...NONE })
  // Đợt gián đoạn mới: dòng mới, đếm lại từ đầu.
  await die('s1r')
  expect(await run('s1r')).toMatchObject({ outageAttempts: 1 })
  expect((await outageCards('s1r')).map((c) => c.state)).toEqual(['resumed', 'waiting'])
})

test('thử lại mà hỏng hẳn, chuyển sang chờ ngân sách, hay xong: không ghi thành công khi chưa có trả lời, cột outage_* xoá sạch', async () => {
  await retrying('s2r')
  await die('s2r', { outage: false })
  expect((await outageCards('s2r'))[0]).toMatchObject({ state: 'failed' })
  expect(await run('s2r')).toMatchObject({ status: 'failed', ...NONE })
  await retrying('s3r')
  await p.parkForBudget(privateSession('b1'), 's3r', { text: 'tiếp' })
  expect((await outageCards('s3r'))[0]).toMatchObject({ state: 'moved' })
  expect(await run('s3r')).toMatchObject({ status: 'parked', parkReason: 'budget', ...NONE })
})

test('gửi lại hỏng thì dòng trạng thái quay về chờ', async () => {
  await die('s4r')
  const bad = new BudgetParking({ db, master, projector: p, supervisor: () => ({ prompt: async () => { throw new Error('mất kết nối') } }) })
  await bad.sweep(later(3))
  expect((await outageCards('s4r'))[0]).toMatchObject({ state: 'waiting', retryAt: (await run('s4r')).outageRetryAt!.toISOString() })
})

test('lượt đã chạy công cụ thì dòng trạng thái báo trước chuyện đổi model', async () => {
  await die('t1r', { tools: 1 }); await die('t2r')
  expect((await outageCards('t1r'))[0]).toMatchObject({ toolsRan: true })
  expect((await outageCards('t2r'))[0]).not.toHaveProperty('toolsRan')
})

test('giờ reset do nhà cung cấp báo: không thử sớm hơn; vượt hạn 24 giờ thì đỗ theo nấc thường', async () => {
  const dieAt = async (id: string, notBefore: number) => {
    await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', userId: 'u1', status: 'running' })
    await p.handle({ type: 'event.durable', botId: privateSession('b1'), runId: id, eventType: 'turn/end', data: { reason: { kind: 'error' } }, outage: { notBefore } })
    return (await run(id)).outageRetryAt!.getTime()
  }
  const soon = Date.now() + 40 * MIN
  expect(await dieAt('h1r', soon)).toBe(soon)
  expect(await dieAt('h2r', Date.now() + 30 * 60 * MIN)).toBeLessThan(Date.now() + 3 * MIN)
})

test('chưa chạy công cụ thì lời gửi lại giữ tệp đính kèm', async () => {
  await db.insert(schema.run).values({ id: 'f1r', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', userId: 'u1', status: 'running' })
  await db.transaction((tx) => appendMessage(tx, master, { threadId: 'th1', role: 'user', runId: 'f1r', blocks: [{ type: 'text', text: 'đọc tệp' }, { type: 'file', fileId: 'file1', name: 'a.txt', mime: 'text/plain', size: 1 }] }))
  await die('f1r')
  await parking().sweep(later(3))
  expect(sent[0]).toMatchObject({ files: [{ id: 'file1', name: 'a.txt' }] })
})

test('một lượt của bot vừa trả lời được: lượt đang chờ thử lại ngay ở vòng quét tới', async () => {
  await die('v1r')
  await db.insert(schema.run).values({ id: 'v2r', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', userId: 'u1', status: 'running', trigger: 'routine' })
  await answer('v2r'); await complete('v2r')
  expect((await parking().sweep(new Date(Date.now() + 1))).woken).toEqual(['v1r'])
})

test('còn tin mới hơn đang chạy trong cuộc chat thì chưa thử lại lượt cũ', async () => {
  await die('w1r')
  await db.insert(schema.run).values({ id: 'w2r', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', userId: 'u1', status: 'running' })
  expect((await parking().sweep(later(3))).woken).toEqual([])
  expect(await parking().retry('w1r')).toBe(false)
  await db.update(schema.run).set({ status: 'failed' }).where(eq(schema.run.id, 'w2r'))
  expect(await parking().retry('w1r')).toBe(true)
})
