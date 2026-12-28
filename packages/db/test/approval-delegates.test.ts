import { randomBytes } from 'node:crypto'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { and, eq, isNull } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { appendMessage, claimReminders, createDb, forwardCard, isAway, newWrappedSpaceKey, recipientsOf, reassignLeavers, revokeDelegate, runMigrations, schema, setDelegate, type ApprovalDelegate, type Db } from '../src/index.ts'

let t: TestDatabase, sys: Db, end: () => Promise<void>
const master = randomBytes(32)
let n = 0
const HOUR = 3_600_000

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); sys = s.db; end = () => s.pool.end()
  const users = ['a', 'b', 'c', 'own']
  await sys.insert(schema.user).values(users.map((id) => ({ id, name: id, email: `${id}@x.vn` })))
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Nhóm', ownerId: 'own' })
  await sys.insert(schema.spaceMember).values(users.map((userId) => ({ spaceId: 's1', userId, orgId: 'o1', role: userId === 'own' ? 'admin' : 'member' })))
  await sys.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await sys.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'own', name: 'Lan' })
  for (const kind of ['bot', 'work'] as const) await sys.insert(schema.thread).values({ id: `th-${kind}`, orgId: 'o1', spaceId: 's1', kind, botId: 'b1', userId: 'a' })
})
afterAll(async () => { await end(); await t?.drop() })
beforeEach(async () => { await sys.delete(schema.approvalDelegate); await sys.update(schema.waitingCard).set({ closedAt: new Date() }).where(isNull(schema.waitingCard.closedAt)) })

const delegate = (over: Partial<Omit<ApprovalDelegate, 'id'>> = {}) => sys.transaction((tx) => setDelegate(tx as never, {
  orgId: 'o1', spaceId: 's1', fromUserId: 'a', toUserId: 'b', awayFrom: null, awayUntil: null, onReminder: true, includeCritical: false, ...over,
}))
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
const away = { awayFrom: today, awayUntil: today }

/** Thẻ duyệt ở chat của `a`, kèm dòng quyết định có mức chuyển `delegation`. */
async function card(delegation: 'never' | 'critical' | 'normal' = 'normal', threadId = 'th-bot') {
  const id = `d${++n}`
  await sys.insert(schema.run).values({ id: `r${n}`, orgId: 'o1', spaceId: 's1', threadId, botId: 'b1' })
  await sys.insert(schema.approvalDecision).values({ id, orgId: 'o1', spaceId: 's1', botId: 'b1', runId: `r${n}`, toolCallId: id, tool: 'write_file', summary: 'x', verdict: 'ask', source: 'mode', delegation })
  const m = await appendMessage(sys as never, master, { threadId, role: 'bot', runId: `r${n}`, blocks: [{ type: 'card', card: { kind: 'tool-approval', id, state: 'waiting' } }] })
  await sys.update(schema.approvalDecision).set({ cardMessageId: m.id }).where(eq(schema.approvalDecision.id, id))
  return m.id
}
const added = async (messageId: string) => (await sys.transaction((tx) => recipientsOf(tx as never, messageId))).map((r) => r.userId)
const later = () => sys.transaction((tx) => claimReminders(tx as never, new Date(Date.now() + 5 * HOUR)))

describe('người duyệt thay', () => {
  it('đang vắng: thẻ mới tới cả người thay; không vắng: tới mốc nhắc', async () => {
    await delegate(away)
    expect(await added(await card())).toEqual(['b'])
    await delegate()
    const m = await card()
    expect(await added(m)).toEqual([])
    await later()
    expect(await added(m)).toEqual(['b'])
    // Vòng quét sau không thêm lần nữa.
    await later()
    expect(await added(m)).toEqual(['b'])
  })
  it('tắt "quá 4 giờ": không chuyển; việc quan trọng chỉ chuyển khi đã tích; việc không chuyển được thì không bao giờ', async () => {
    await delegate({ onReminder: false })
    const m = await card(); await later()
    expect(await added(m)).toEqual([])
    await delegate(away)
    expect(await added(await card('critical'))).toEqual([])
    expect(await added(await card('never'))).toEqual([])
    await delegate({ ...away, includeCritical: true })
    expect(await added(await card('critical'))).toEqual(['b'])
    expect(await added(await card('never'))).toEqual([])
  })
  it('thread việc nền không chuyển; gỡ uỷ quyền thì chỗ nhận mất; chuỗi A→B→C không tới C', async () => {
    await delegate(away)
    expect(await added(await card('normal', 'th-work'))).toEqual([])
    await delegate({ ...away, fromUserId: 'b', toUserId: 'c' })
    const m = await card()
    expect(await added(m)).toEqual(['b'])
    await sys.transaction((tx) => revokeDelegate(tx as never, { spaceId: 's1', fromUserId: 'a' }))
    expect(await added(m)).toEqual([])
  })
  it('ngày vắng tính theo múi giờ người giao, cả hai đầu', () => {
    const d = { awayFrom: '2026-12-25', awayUntil: '2026-12-26' } as ApprovalDelegate
    const at = (iso: string) => isAway(d, new Date(iso), 'Asia/Ho_Chi_Minh')
    expect([at('2026-12-24T16:59:00Z'), at('2026-12-24T17:00:00Z'), at('2026-12-26T16:59:00Z'), at('2026-12-26T17:00:00Z')]).toEqual([false, true, true, false])
  })
})

describe('thẻ có nêu người khi người nhận rời space', () => {
  it('chuyển sang người được nêu còn lại, không sang chủ bot; không còn ai thì hết hạn ngay', async () => {
    const m = await card('never')
    await sys.update(schema.approvalDecision).set({ approverIds: ['c', 'b'], forwardedAt: new Date() }).where(eq(schema.approvalDecision.cardMessageId, m))
    await sys.update(schema.waitingCard).set({ assigneeUserId: 'c' }).where(eq(schema.waitingCard.messageId, m))
    await sys.delete(schema.spaceMember).where(and(eq(schema.spaceMember.spaceId, 's1'), eq(schema.spaceMember.userId, 'c')))
    await sys.transaction((tx) => reassignLeavers(tx as never))
    const row = async () => (await sys.select().from(schema.waitingCard).where(eq(schema.waitingCard.messageId, m)))[0]!
    expect((await row()).assigneeUserId).toBe('b')
    await sys.delete(schema.spaceMember).where(eq(schema.spaceMember.userId, 'b'))
    await sys.transaction((tx) => reassignLeavers(tx as never))
    expect((await row()).assigneeUserId).toBe('b')
    expect((await row()).expiresAt.getTime()).toBeLessThanOrEqual(Date.now())
  })
})

describe('trò chuyện mật (GĐ 3 đợt 4)', () => {
  beforeAll(async () => { await sys.insert(schema.thread).values({ id: 'tm', orgId: 'o1', spaceId: 's1', kind: 'sealed', botId: 'b1', userId: 'a' }) })
  it('người đó đang vắng: không thêm người duyệt thay lúc tạo, lúc nhắc, hay khi gửi cho người được nêu', async () => {
    await delegate({ ...away, includeCritical: true })
    const m = await card('normal', 'tm')
    expect(await added(m)).toEqual([])
    await later()
    expect(await added(m)).toEqual([])
    await sys.transaction((tx) => forwardCard(tx as never, { messageId: m, userIds: ['c', 'b'] }))
    expect(await added(m)).toEqual([])
    expect((await sys.select().from(schema.waitingCard).where(eq(schema.waitingCard.messageId, m)))[0]!.assigneeUserId).toBe('a')
  })
})
