import { randomBytes } from 'node:crypto'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { appendMessage, createDb, createRoutine, newWrappedSpaceKey, runMigrations, schema, updateRoutine, withTenant, type Db } from '../src/index.ts'

let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
const master = randomBytes(32)
const as = (userId: string) => ({ userId, orgId: 'o1' })
const deny = (e: unknown) => String((e as { cause?: { message?: string } })?.cause?.message ?? e)
const DAY = 86_400_000

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl), a = createDb(t.appUrl); sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  const users = ['u1', 'u2', 'u3', 'u4']
  await sys.insert(schema.user).values(users.map((id) => ({ id, name: id, email: `${id}@x.vn` })))
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.member).values(users.map((userId) => ({ id: `m-${userId}`, organizationId: 'o1', userId, role: 'member' })))
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Nhóm', ownerId: 'u1' })
  await sys.insert(schema.spaceMember).values(users.map((userId) => ({ spaceId: 's1', userId, orgId: 'o1', role: userId === 'u1' ? 'admin' : 'member' })))
  await sys.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await sys.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Lan' })
  await sys.insert(schema.thread).values({ id: 'th-u2', orgId: 'o1', spaceId: 's1', kind: 'bot', botId: 'b1', userId: 'u2' })
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

let n = 0
/** Thẻ chờ ở chat riêng của u2 (assignee u2) kèm người nhận thêm u3; khoá thông báo `key`. */
async function card(key = `k${++n}`) {
  const id = (await appendMessage(sys as never, master, { threadId: 'th-u2', role: 'bot', blocks: [{ type: 'card', card: { kind: 'tool-approval', id: `c${++n}`, state: 'waiting' } }] })).id
  await sys.update(schema.waitingCard).set({ notificationKey: key }).where(eq(schema.waitingCard.messageId, id))
  await sys.insert(schema.waitingCardRecipient).values({ messageId: id, userId: 'u3', orgId: 'o1', spaceId: 's1', reason: 'delegate', forUserId: 'u2', notificationKey: key })
  for (const userId of ['u2', 'u3']) {
    await sys.insert(schema.notification).values({ orgId: 'o1', userId, type: 'approval.needed', severity: 'critical', title: 't', body: 'b', dedupeKey: key }).onConflictDoNothing()
  }
  return { id, key }
}
const open = async (userId: string, key: string) => (await sys.select().from(schema.notification).where(eq(schema.notification.userId, userId))).filter((x) => x.dedupeKey === key && !x.resolvedAt).length
const readAs = <T>(userId: string, f: (tx: Db) => Promise<T>) => withTenant(app, as(userId), (tx) => f(tx as never))

describe('người nhận thêm: RLS', () => {
  it('đọc được dòng thẻ, không đọc được tin và cuộc chat; người khác không đọc được gì', async () => {
    const { id } = await card()
    expect(await readAs('u3', async (tx) => (await tx.select().from(schema.waitingCard)).map((r) => r.messageId))).toContain(id)
    expect(await readAs('u3', (tx) => tx.select().from(schema.message))).toEqual([])
    expect(await readAs('u3', (tx) => tx.select().from(schema.thread))).toEqual([])
    expect(await readAs('u4', (tx) => tx.select().from(schema.waitingCard))).toEqual([])
    expect(await readAs('u4', (tx) => tx.select().from(schema.waitingCardRecipient))).toEqual([])
  })
  it('aris_app không ghi được ba bảng mới; người thứ ba không đọc được uỷ quyền', async () => {
    await sys.insert(schema.approvalDelegate).values({ id: 'dl1', orgId: 'o1', spaceId: 's1', fromUserId: 'u2', toUserId: 'u3' })
    for (const w of [
      () => readAs('u2', (tx) => tx.insert(schema.approvalDelegate).values({ orgId: 'o1', spaceId: 's1', fromUserId: 'u2', toUserId: 'u4' })),
      () => readAs('u3', (tx) => tx.delete(schema.waitingCardRecipient)),
      () => readAs('u2', (tx) => tx.delete(schema.routinePermit)),
    ]) expect(await w().then(() => 'ok', deny)).toMatch(/permission denied/)
    expect(await readAs('u4', (tx) => tx.select().from(schema.approvalDelegate))).toEqual([])
    expect(await readAs('u3', (tx) => tx.select().from(schema.approvalDelegate))).toHaveLength(1)
    await sys.delete(schema.approvalDelegate)
  })
})

describe('đóng thông báo theo thẻ', () => {
  it('đóng thẻ: thông báo của assignee và người nhận thêm cùng đóng', async () => {
    const { id, key } = await card()
    await sys.update(schema.waitingCard).set({ closedAt: new Date() }).where(eq(schema.waitingCard.messageId, id))
    expect([await open('u2', key), await open('u3', key)]).toEqual([0, 0])
  })
  it('hai thẻ chung khoá: đóng một thì thông báo còn; đóng nốt thì hết', async () => {
    const a = await card(); const b = await card(a.key)
    await sys.update(schema.waitingCard).set({ closedAt: new Date() }).where(eq(schema.waitingCard.messageId, a.id))
    expect([await open('u2', a.key), await open('u3', a.key)]).toEqual([1, 1])
    await sys.update(schema.waitingCard).set({ closedAt: new Date() }).where(eq(schema.waitingCard.messageId, b.id))
    expect([await open('u2', a.key), await open('u3', a.key)]).toEqual([0, 0])
  })
  it('xoá tin: không sót thông báo mở', async () => {
    const { id, key } = await card()
    await sys.delete(schema.message).where(eq(schema.message.id, id))
    expect([await open('u2', key), await open('u3', key)]).toEqual([0, 0])
  })
  it('bỏ một người nhận thêm: chỉ thông báo của họ đóng', async () => {
    const { key } = await card()
    await sys.delete(schema.waitingCardRecipient).where(eq(schema.waitingCardRecipient.notificationKey, key))
    expect([await open('u2', key), await open('u3', key)]).toEqual([1, 0])
  })
})

describe('quyền routine: trigger', () => {
  async function routine() {
    const r = await sys.transaction((tx) => createRoutine(tx as never, master, { spaceId: 's1', botId: 'b1', name: `r${++n}`, instruction: 'Gửi báo cáo', trigger: { kind: 'schedule', every: 'day', at: '08:00' }, createdBy: 'user:u1' }))
    await sys.insert(schema.routinePermit).values({ orgId: 'o1', spaceId: 's1', routineId: r.id, tool: 'web_search', permitKey: 'k', label: 'x', createdBy: 'u4' })
    return r.id
  }
  const epoch = async (id: string) => (await sys.select().from(schema.routine).where(eq(schema.routine.id, id)))[0]!.permitEpoch
  const permits = (id: string) => sys.select().from(schema.routinePermit).where(eq(schema.routinePermit.routineId, id))
  const patch = (id: string, p: Record<string, unknown>) => sys.transaction((tx) => updateRoutine(tx as never, master, id, p))

  it('đổi tên hay lưu lại đúng chỉ dẫn cũ: quyền giữ nguyên; đổi chỉ dẫn hay lịch: ngưng và tăng epoch', async () => {
    const id = await routine()
    await patch(id, { name: 'tên khác', instruction: 'Gửi báo cáo' })
    expect([await epoch(id), (await permits(id))[0]!.suspendedAt]).toEqual([0, null])
    await patch(id, { instruction: 'Gửi báo cáo cho người khác' })
    expect(await epoch(id)).toBe(1)
    expect((await permits(id))[0]!.suspendedAt).toBeInstanceOf(Date)
    await patch(id, { trigger: { kind: 'schedule', every: 'day', at: '09:00' }, now: new Date(Date.now() + DAY) })
    expect(await epoch(id)).toBe(2)
  })
  it('lưu trữ routine hay đổi chủ bot: xoá quyền', async () => {
    const a = await routine(); const b = await routine()
    await sys.update(schema.routine).set({ archivedAt: new Date() }).where(eq(schema.routine.id, a))
    expect(await permits(a)).toEqual([])
    await sys.update(schema.bot).set({ ownerId: 'u2' }).where(eq(schema.bot.id, 'b1'))
    expect(await permits(b)).toEqual([])
    await sys.update(schema.bot).set({ ownerId: 'u1' }).where(eq(schema.bot.id, 'b1'))
  })
  it('người rời space: mất quyền đã đặt, uỷ quyền và chỗ nhận thẻ', async () => {
    const id = await routine()
    const c = await card()
    await sys.insert(schema.approvalDelegate).values({ id: 'dl2', orgId: 'o1', spaceId: 's1', fromUserId: 'u4', toUserId: 'u3' })
    await sys.delete(schema.spaceMember).where(eq(schema.spaceMember.userId, 'u4'))
    expect(await permits(id)).toEqual([])
    expect((await sys.select().from(schema.approvalDelegate).where(eq(schema.approvalDelegate.id, 'dl2')))[0]!.revokedAt).toBeInstanceOf(Date)
    await sys.delete(schema.spaceMember).where(eq(schema.spaceMember.userId, 'u2'))
    expect(await sys.select().from(schema.waitingCardRecipient).where(eq(schema.waitingCardRecipient.messageId, c.id))).toEqual([])
  })
})
