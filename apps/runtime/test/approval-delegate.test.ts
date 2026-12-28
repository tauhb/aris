import { randomBytes } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { appendMessage, createDb, newWrappedSpaceKey, runMigrations, schema, setDelegate, type Db } from '@aris/db'
import { Gate } from '../src/approvals/gate.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>
const posted: Array<Record<string, any>> = []
const projector = {
  // Ghi tin thật để có dòng thẻ chờ và người nhận thêm.
  postCard: async (_b: string, runId: string | undefined, c: Record<string, unknown>) => { posted.push(c); return (await appendMessage(db as never, master, { threadId: 'th1', role: 'bot', runId, blocks: [{ type: 'card', card: c }] })).id },
  updateCard: async () => {}, updateCardIf: async () => true,
}
let gate: Gate, seq = 0
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  const users = ['own', 'ann', 'bao', 'cuc']
  await db.insert(schema.user).values(users.map((id) => ({ id, name: id, email: `${id}@x.vn` })))
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'S', ownerId: 'own' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'own', name: 'Aris' })
  await db.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'ann' })
  gate = new Gate({ db, master, projector })
})
afterAll(async () => { await end(); await t?.drop() })
beforeEach(async () => {
  await db.delete(schema.spaceMember)
  await db.insert(schema.spaceMember).values(['own', 'ann', 'bao', 'cuc'].map((userId) => ({ spaceId: 's1', userId, orgId: 'o1', role: userId === 'own' ? 'admin' : 'member' })))
  await delegate()
})
const delegate = (over: Record<string, unknown> = {}) => db.transaction((tx) => setDelegate(tx as never, {
  orgId: 'o1', spaceId: 's1', fromUserId: 'ann', toUserId: 'bao', awayFrom: today, awayUntil: today, onReminder: true, includeCritical: false, ...over,
}))

/** Thẻ ghi tệp ở chat riêng của `ann` (assignee ann, người duyệt thay bao). */
async function open(startedBy?: string) {
  const runId = `r${++seq}`
  await db.insert(schema.run).values({ id: runId, orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', userId: 'ann', ...(startedBy ? { startedBy } : {}) })
  const before = posted.length
  const done = gate.check({ botId: 'b1', session: 'b1+th1' as never, runId, toolCallId: `tc${seq}`, tool: 'write_file', args: { path: `${seq}.txt`, content: 'x' } })
  await vi.waitFor(async () => expect((await row())?.cardMessageId).toBeTruthy())
  async function row() { return (await db.select().from(schema.approvalDecision).where(eq(schema.approvalDecision.runId, runId)))[0] }
  return { id: posted[before]!.id as string, done, row }
}
const answer = (cardId: string, userId: string, decision: 'once' | 'always' | 'deny' = 'once', over: Record<string, unknown> = {}) => gate.answer({ cardId, userId, decision, ...over })
const refuses = (p: Promise<unknown>) => expect(p).rejects.toMatchObject({ code: 'FORBIDDEN' })

describe('người duyệt thay bấm thẻ', () => {
  test('cho phép một lần thay được, ghi rõ thay ai', async () => {
    const c = await open()
    await answer(c.id, 'bao')
    expect((await c.done).verdict).toBe('allow')
    expect(await c.row()).toMatchObject({ verdict: 'allow', decidedBy: 'bao', decidedFor: 'ann' })
  })
  test('người vốn có quyền bấm thì không tính là thay', async () => {
    const c = await open()
    await answer(c.id, 'ann', 'deny')
    expect(await c.row()).toMatchObject({ decidedBy: 'ann', decidedFor: null })
  })
  test('không đặt được "Luôn cho phép": không tạo luật, thẻ vẫn chờ', async () => {
    const c = await open()
    await refuses(answer(c.id, 'bao', 'always'))
    expect((await db.select().from(schema.approvalRule))).toEqual([])
    expect((await c.row())!.verdict).toBe('ask')
    await answer(c.id, 'bao', 'deny')
  })
  test('qua kênh chat (personOnly) không có đường người thay', async () => {
    const c = await open()
    await refuses(answer(c.id, 'bao', 'once', { personOnly: true }))
    await answer(c.id, 'ann', 'deny')
  })
  test('người không được giao, uỷ quyền đã gỡ, người thay hay người gốc rời space: từ chối', async () => {
    const c = await open()
    await refuses(answer(c.id, 'cuc'))
    await delegate({ toUserId: 'cuc' })
    await refuses(answer(c.id, 'bao'))
    const d = await open()
    await db.delete(schema.spaceMember).where(and(eq(schema.spaceMember.userId, 'ann'), eq(schema.spaceMember.spaceId, 's1')))
    await refuses(answer(d.id, 'cuc'))
    expect((await d.row())!.verdict).toBe('ask')
    await answer(c.id, 'own', 'deny'); await answer(d.id, 'own', 'deny')
  })
  test('người đứng sau lượt không tự duyệt được qua đường người thay', async () => {
    const c = await open('bao')
    await refuses(answer(c.id, 'bao'))
    await answer(c.id, 'own', 'deny')
  })
  test('lượt có người khác chen vào: không biết hết ai đứng sau, không có đường người thay', async () => {
    const c = await open()
    await db.update(schema.run).set({ othersJoined: true }).where(eq(schema.run.id, (await c.row())!.runId))
    await refuses(answer(c.id, 'bao'))
    await answer(c.id, 'ann', 'deny')
    await c.done
  })

  test('đổi cài đặt bot: người gốc không còn điều khiển bot thì người thay cũng không bấm được', async () => {
    await delegate({ includeCritical: true })
    const c = await open()
    await db.update(schema.approvalDecision).set({ tool: 'update_bot_settings', delegation: 'critical' }).where(eq(schema.approvalDecision.id, c.id))
    await refuses(answer(c.id, 'bao'))
    await answer(c.id, 'ann', 'deny')
    await c.done
  })

  test('người gốc và người thay bấm cùng lúc: một người thắng', async () => {
    const c = await open()
    const out = await Promise.allSettled([answer(c.id, 'ann', 'deny'), answer(c.id, 'bao', 'once')])
    expect(out.filter((o) => o.status === 'fulfilled')).toHaveLength(1)
    expect((await c.done).verdict).toBe(out[0]!.status === 'fulfilled' ? 'deny' : 'allow')
  })
})
