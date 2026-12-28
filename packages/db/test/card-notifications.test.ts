import { randomBytes } from 'node:crypto'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { and, asc, eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { appendMessage, createDb, newWrappedSpaceKey, notifyCard, openCardsOf, reassignLeavers, runMigrations, schema, updateMessageBlocks, withTenant, type Db } from '../src/index.ts'

let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
const master = randomBytes(32)
const tx = () => sys as never

const card = (over: Record<string, unknown> = {}) => ({ kind: 'tool-approval', id: crypto.randomUUID(), state: 'waiting', ...over })
const post = async (threadId: string, c: Record<string, unknown>, runId?: string) =>
  (await appendMessage(tx(), master, { threadId, role: 'bot', runId, blocks: [{ type: 'card', card: c }] })).id
const set = (messageId: string, c: Record<string, unknown>) => updateMessageBlocks(tx(), master, { messageId, blocks: [{ type: 'card', card: c }] })
const notes = () => sys.select().from(schema.notification).orderBy(asc(schema.notification.createdAt), asc(schema.notification.dedupeKey))
const open = async () => (await notes()).filter((n) => !n.resolvedAt)
const deliveries = () => sys.select().from(schema.notificationDelivery)
const run = async (id: string, threadId = 'th-grp') => {
  await sys.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId, botId: 'b1', startedBy: 'u3' }).onConflictDoNothing()
  return id
}

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); const a = createDb(t.appUrl)
  sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values(['u1', 'u2', 'u3'].map((id) => ({ id, name: id, email: `${id}@x.vn` })))
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Phòng Kế toán', ownerId: 'u1' })
  await sys.insert(schema.spaceMember).values(['u1', 'u2', 'u3'].map((userId) => ({ spaceId: 's1', userId, orgId: 'o1', role: userId === 'u3' ? 'admin' : 'member' })))
  await sys.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await sys.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Lan' })
  await sys.insert(schema.thread).values([
    { id: 'th-u2', orgId: 'o1', spaceId: 's1', kind: 'bot', botId: 'b1', userId: 'u2' },
    { id: 'th-grp', orgId: 'o1', spaceId: 's1', kind: 'group' },
    { id: 'th-work', orgId: 'o1', spaceId: 's1', kind: 'work', botId: 'b1', userId: 'u2' },
    { id: 'th-test', orgId: 'o1', spaceId: 's1', kind: 'test', botId: 'b1', userId: 'u2' },
  ])
  await sys.insert(schema.botGroup).values({ orgId: 'o1', spaceId: 's1', threadId: 'th-grp', name: 'Đội bán hàng', createdBy: 'u1' })
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })
beforeEach(async () => {
  await sys.delete(schema.message)
  await sys.delete(schema.notification)
  await sys.delete(schema.notificationPref)
  await sys.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u3', orgId: 'o1', role: 'admin' }).onConflictDoNothing()
})

describe('thẻ mới', () => {
  it('chỉ báo người nhận: trong app ngay, push và chat sau 45 giây, email sau 10 phút và không gộp bản tin', async () => {
    const before = Date.now()
    const id = await post('th-u2', card())
    const [n, ...rest] = await notes()
    expect(rest).toEqual([])
    expect(n).toMatchObject({ userId: 'u2', type: 'card.approval', severity: 'warning', title: 'Lan đang chờ bạn duyệt', body: 'Chat riêng', link: `/app/waiting?card=${id}`, resolvedAt: null })
    const d = await deliveries()
    const wait = (channel: string) => Math.round((d.find((x) => x.channel === channel)!.nextAt.getTime() - n!.createdAt.getTime()) / 1000)
    expect([wait('in_app'), wait('push'), wait('chat'), wait('email')]).toEqual([0, 45, 45, 600])
    expect(d.every((x) => !x.digest)).toBe(true)
    expect(n!.createdAt.getTime()).toBeGreaterThanOrEqual(before - 1000)
  })
  it('nhóm: nội dung là tên nhóm', async () => {
    await post('th-grp', card(), await run('r1'))
    expect(await notes()).toMatchObject([{ userId: 'u3', body: 'Đội bán hàng' }])
  })
  it('thread việc nền: nội dung là "Việc nền", báo người của thread', async () => {
    await post('th-work', card())
    expect(await notes()).toMatchObject([{ userId: 'u2', body: 'Việc nền' }])
  })
  it.each([
    ['approval', 'card.approval'], ['app-public', 'card.approval'], ['ask', 'card.question'],
    ['secret-request', 'card.secret'], ['connect', 'card.connection'], ['need', 'card.takeover'],
  ])('thẻ %s sinh loại %s ở cả 4 kênh', async (kind, type) => {
    await post('th-u2', card({ kind }))
    expect(await notes()).toMatchObject([{ type }])
    expect((await deliveries()).map((d) => d.channel).sort()).toEqual(['chat', 'email', 'in_app', 'push'])
  })
  it('không có tham số tool, câu hỏi hay tên bí mật trong tiêu đề, nội dung, payload', async () => {
    const secret = { summary: 'rm -rf /du-lieu', question: 'Lương của Hoa là bao nhiêu?', name: 'STRIPE_KEY', args: { to: 'ceo@x.vn' }, tool: 'gui_thu_mat' }
    for (const kind of ['tool-approval', 'ask', 'secret-request', 'connect', 'need']) await post('th-u2', card({ kind, ...secret }))
    const dump = JSON.stringify((await notes()).map((n) => [n.title, n.body, n.data, n.actions, n.link, n.dedupeKey]))
    for (const bad of ['rm -rf', 'Lương', 'STRIPE', 'ceo@', 'gui_thu_mat']) expect(dump).not.toContain(bad)
  })
  it('thread thử của bot không báo', async () => {
    await post('th-test', card())
    expect(await notes()).toEqual([])
  })
  it('tắt kênh trong cài đặt thì không có dòng gửi', async () => {
    await sys.insert(schema.notificationPref).values([
      { orgId: 'o1', userId: 'u2', type: 'card.approval', channel: 'email', enabled: false },
      { orgId: 'o1', userId: 'u2', type: 'card.approval', channel: 'in_app', enabled: false },
    ])
    await post('th-u2', card())
    expect((await deliveries()).map((d) => d.channel).sort()).toEqual(['chat', 'in_app', 'push'])
  })
})

describe('gộp và đóng', () => {
  it('năm thẻ cùng lượt: một thông báo, chỉ resolve khi thẻ cuối đóng', async () => {
    const r = await run('r5')
    const cards = Array.from({ length: 5 }, () => card())
    const ids: string[] = []
    for (const c of cards) ids.push(await post('th-grp', c, r))
    expect(await notes()).toHaveLength(1)
    for (let i = 0; i < 4; i++) await set(ids[i]!, { ...cards[i]!, state: 'allowed' })
    expect(await open()).toHaveLength(1)
    await set(ids[4]!, { ...cards[4]!, state: 'denied' })
    expect(await open()).toHaveLength(0)
  })
  it('đóng nhiều thẻ cùng lúc vẫn resolve', async () => {
    const r = await run('rp')
    const a = card(), b = card()
    const x = await post('th-grp', a, r), y = await post('th-grp', b, r)
    await Promise.all([[x, a], [y, b]].map(([id, c]) => sys.transaction((q) => updateMessageBlocks(q, master, { messageId: id as string, blocks: [{ type: 'card', card: { ...(c as object), state: 'allowed' } }] }))))
    expect(await open()).toHaveLength(0)
  })
  it.each(['allowed', 'denied', 'timeout', 'cancelled'])('thẻ %s thì resolve', async (state) => {
    const c = card()
    const id = await post('th-u2', c)
    await set(id, { ...c, state })
    expect(await open()).toHaveLength(0)
  })
  it('API (aris_app) đóng thẻ app-public cũng resolve', async () => {
    const c = card({ kind: 'app-public' })
    const id = await post('th-u2', c)
    await withTenant(app, { userId: 'u2', orgId: 'o1' }, (x) => updateMessageBlocks(x, master, { messageId: id, blocks: [{ type: 'card', card: { ...c, state: 'allowed' } }] }))
    expect(await open()).toHaveLength(0)
  })
  it('xoá tin (thẻ mất theo) cũng resolve', async () => {
    const id = await post('th-u2', card())
    await sys.delete(schema.message).where(eq(schema.message.id, id))
    expect(await open()).toHaveLength(0)
  })
  it('đỗ thẻ (ghi lại thẻ còn chờ) không sinh thông báo mới hay đặt lại dòng gửi', async () => {
    const c = card()
    const id = await post('th-u2', c)
    await sys.update(schema.notificationDelivery).set({ state: 'sent' })
    await set(id, { ...c, parked: true })
    expect(await notes()).toHaveLength(1)
    expect((await deliveries()).every((d) => d.state === 'sent')).toBe(true)
  })
  it('thẻ mới sau khi lượt đã hết thẻ mở thì mở lại thông báo', async () => {
    const r = await run('rr')
    const c = card()
    await set(await post('th-grp', c, r), { ...c, state: 'allowed' })
    await post('th-grp', card(), r)
    expect(await open()).toHaveLength(1)
    expect(await notes()).toHaveLength(1)
  })
})

describe('nhắc và đổi người', () => {
  const rowOf = async (userId: string) => (await openCardsOf(tx(), userId))[0]!
  it('nhắc là thông báo thứ hai; đóng thẻ resolve cả hai', async () => {
    const c = card()
    const id = await post('th-u2', c)
    const row = await rowOf('u2')
    await sys.transaction((x) => notifyCard(x, row, true))
    const all = await notes()
    expect(all).toHaveLength(2)
    expect(all.map((n) => n.title).sort()).toEqual(['Lan đang chờ bạn duyệt', 'Nhắc lại: Lan đang chờ bạn duyệt'])
    await set(id, { ...c, state: 'allowed' })
    expect(await open()).toHaveLength(0)
  })
  it('thẻ đã đóng thì không nhắc', async () => {
    const c = card()
    const id = await post('th-u2', c)
    const row = await rowOf('u2')
    await set(id, { ...c, state: 'allowed' })
    await sys.transaction((x) => notifyCard(x, row, true))
    expect(await notes()).toHaveLength(1)
  })
  it('bot đã lưu trữ: hộp Chờ bạn không hiện thẻ nên không báo, không nhắc', async () => {
    await post('th-u2', card())
    const row = await rowOf('u2')
    await sys.update(schema.bot).set({ archivedAt: new Date() }).where(eq(schema.bot.id, 'b1'))
    try {
      await sys.transaction((x) => notifyCard(x, row, true))
      expect(await notes()).toHaveLength(1)
    } finally { await sys.update(schema.bot).set({ archivedAt: null }).where(eq(schema.bot.id, 'b1')) }
  })
  it('xoá tài khoản người nhận khi thẻ còn mở không vướng trigger', async () => {
    await sys.insert(schema.user).values({ id: 'u9', name: 'u9', email: 'u9@x.vn' })
    await sys.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u9', orgId: 'o1' })
    await sys.insert(schema.thread).values({ id: 'th-u9', orgId: 'o1', spaceId: 's1', kind: 'bot', botId: 'b1', userId: 'u9' })
    await post('th-u9', card())
    await sys.delete(schema.user).where(eq(schema.user.id, 'u9'))
    expect((await notes()).filter((n) => n.userId === 'u9')).toEqual([])
  })
  it('người nhận rời space: tắt thông báo của họ, báo chủ bot', async () => {
    await post('th-grp', card(), await run('rl'))
    await sys.delete(schema.spaceMember).where(and(eq(schema.spaceMember.spaceId, 's1'), eq(schema.spaceMember.userId, 'u3')))
    expect(await sys.transaction((x) => reassignLeavers(x))).toBe(1)
    expect((await open()).map((n) => n.userId)).toEqual(['u1'])
  })
})

describe('trò chuyện mật (GĐ 3 đợt 4)', () => {
  const TITLE = 'Bạn có tin mới trong cuộc trò chuyện mật'
  beforeAll(async () => {
    await sys.insert(schema.thread).values({ id: 'tm-u2', orgId: 'o1', spaceId: 's1', kind: 'sealed', botId: 'b1', userId: 'u2' })
  })
  it.each(['ask', 'tool-approval', 'secret-request', 'connect', 'need', 'budget_stop'])('thẻ %s: lần báo đầu và lần nhắc chỉ có một câu cố định, không tên bot, không nội dung', async (kind) => {
    const id = await post('tm-u2', card({ kind }))
    const [r] = await sys.select().from(schema.waitingCard).where(eq(schema.waitingCard.messageId, id))
    await notifyCard(tx(), r! as never, true)
    const all = await notes()
    expect(all.map((n) => [n.userId, n.title, n.body])).toEqual([['u2', TITLE, ''], ['u2', TITLE, '']])
    expect(JSON.stringify(all)).not.toContain('Lan')
  })
})
