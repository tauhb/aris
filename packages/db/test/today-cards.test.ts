import { randomBytes } from 'node:crypto'
import pg from 'pg'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { eq, like } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { appendMessage, countTodayCards, decodeMessageRows, createDb, markLateAnswered, unmarkLateAnswered, updateMessageBlocks, newWrappedSpaceKey, runMigrations, schema, todayCards, withTenant, type Db } from '../src/index.ts'

let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
const master = randomBytes(32)
const as = (userId: string, orgId = 'o1') => ({ userId, orgId })
const NOW = new Date('2026-11-27T01:00:00Z')
let msgB = '', msgD = '', msgF = ''

/** Như runtime: thẻ luôn đăng ở trạng thái chờ rồi mới có kết quả. */
const put = async (threadId: string, card: Record<string, unknown>, createdAt?: Date) => {
  const m = await appendMessage(sys as never, master, { threadId, role: 'bot', blocks: [{ type: 'card', card: { ...card, state: 'waiting' } }] })
  if (card.state !== 'waiting') await updateMessageBlocks(sys as never, master, { messageId: m.id, blocks: [{ type: 'card', card }] })
  if (createdAt) await sys.update(schema.message).set({ createdAt }).where(eq(schema.message.id, m.id))
  return m.id
}

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); const a = createDb(t.appUrl)
  sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values([{ id: 'u1', name: 'U1', email: 'u1@x.vn' }, { id: 'u2', name: 'U2', email: 'u2@x.vn' }])
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.member).values([
    { id: 'm1', organizationId: 'o1', userId: 'u1', role: 'member' }, { id: 'm2', organizationId: 'o1', userId: 'u2', role: 'member' },
  ])
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Nhóm', ownerId: 'u1' })
  await sys.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'u1', orgId: 'o1' }, { spaceId: 's1', userId: 'u2', orgId: 'o1' }])
  await sys.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await sys.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Lan' })
  await sys.insert(schema.thread).values([
    { id: 'th1', orgId: 'o1', spaceId: 's1', kind: 'bot', botId: 'b1', userId: 'u1' },
    { id: 'th2', orgId: 'o1', spaceId: 's1', kind: 'bot', botId: 'b1', userId: 'u2' },
    { id: 'th-work', orgId: 'o1', spaceId: 's1', kind: 'work', botId: 'b1', userId: 'u2' },
  ])
  const recent = new Date('2026-11-26T00:00:00Z')
  await put('th1', { kind: 'tool-approval', id: 'c1', state: 'waiting', since: '2026-11-26T08:00:00Z' }, recent)
  msgB = await put('th1', { kind: 'ask', id: 'c2', question: 'Lịch trực Tết chia theo tuần hay theo ngày?', state: 'timeout', since: '2026-11-24T02:05:00Z' }, recent)
  await put('th1', { kind: 'ask', id: 'c3', state: 'answered' }, recent)
  msgD = await put('th2', { kind: 'ask', id: 'c4', state: 'waiting' }, recent)
  msgF = await put('th2', { kind: 'ask', id: 'c6', question: 'Của u2?', state: 'timeout' }, recent)
  // Thẻ chờ sống 24 giờ: thẻ cũ này đã quá hạn (mà bộ quét chưa đóng) nên không hiện.
  const old = await put('th1', { kind: 'connect', id: 'c5', state: 'waiting' }, new Date('2026-11-10T00:00:00Z'))
  await sys.update(schema.waitingCard).set({ expiresAt: new Date('2026-11-11T00:00:00Z') }).where(eq(schema.waitingCard.messageId, old))
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

const cards = (userId = 'u1') => withTenant(app, as(userId), (tx) => todayCards(tx, master, { userId, now: NOW }))

describe('todayCards', () => {
  it('thẻ chờ và câu hỏi đã thôi chờ của chính người đó trong 7 ngày', async () => {
    const rows = await cards()
    expect(rows.map((r) => [r.card.id, r.late])).toEqual([['c1', false], ['c2', true]])
    expect(rows[1]).toMatchObject({ botId: 'b1', threadId: 'th1', spaceId: 's1', kind: 'ask', messageId: msgB })
  })
  it('không thấy thẻ của người khác', async () => {
    expect((await cards('u2')).map((r) => r.card.id).sort()).toEqual(['c4', 'c6'])
  })
})

describe('thread việc nền', () => {
  it('thẻ chờ hiện ở hộp của đúng người, ghi "work" và link mở cuộc chat việc nền', async () => {
    const id = await put('th-work', { kind: 'tool-approval', id: 'cw', state: 'waiting' })
    try {
      expect((await cards('u2')).find((r) => r.messageId === id)?.place).toEqual({ kind: 'work', name: '', link: '/app/b1?work=th-work' })
      expect((await cards('u1')).some((r) => r.messageId === id)).toBe(false)
    } finally { await sys.delete(schema.message).where(eq(schema.message.id, id)) }
  })
})

describe('countTodayCards', () => {
  const count = (userId = 'u1') => withTenant(app, as(userId), (tx) => countTodayCards(tx, master, { userId, now: NOW }))
  it('khớp số dòng của danh sách, cho từng người', async () => {
    for (const u of ['u1', 'u2']) expect(await count(u)).toBe((await cards(u)).length)
  })
  it('số truy vấn không tăng theo số bot và số thẻ', async () => {
    const measure = async (run: () => Promise<unknown>) => {
      const spy = vi.spyOn(pg.Client.prototype, 'query')
      try { await run(); return spy.mock.calls.length } finally { spy.mockRestore() }
    }
    const before = [await measure(count), await measure(cards)]
    for (let i = 0; i < 4; i++) {
      await sys.insert(schema.bot).values({ id: `n${i}`, orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: `N${i}` })
      await sys.insert(schema.thread).values({ id: `nt${i}`, orgId: 'o1', spaceId: 's1', kind: 'bot', botId: `n${i}`, userId: 'u1' })
      await put(`nt${i}`, { kind: 'ask', id: `nw${i}`, state: 'waiting' })
      await put(`nt${i}`, { kind: 'ask', id: `nl${i}`, state: 'timeout' })
    }
    try {
      expect((await cards()).length).toBe(await count())
      expect([await measure(count), await measure(cards)]).toEqual(before)
    } finally { await sys.delete(schema.bot).where(like(schema.bot.id, 'n%')) }
  })
})

describe('markLateAnswered', () => {
  it('trả null với thẻ còn sống, thẻ của người khác, thẻ không có', async () => {
    const c1 = (await cards()).find((r) => r.card.id === 'c1')!
    const run = (messageId: string, cardId: string) => withTenant(app, as('u1'), (tx) => markLateAnswered(tx, master, { userId: 'u1', messageId, cardId, at: new Date() }))
    expect(await run(c1.messageId, 'c1')).toBeNull()
    expect(await run(msgD, 'c4')).toBeNull()
    expect(await run(msgB, 'khong-co')).toBeNull()
  })
  it('chủ bot không đánh dấu được thẻ muộn trong thread riêng của người khác', async () => {
    expect(await withTenant(app, as('u1'), (tx) => markLateAnswered(tx, master, { userId: 'u1', messageId: msgF, cardId: 'c6', at: new Date() }))).toBeNull()
    const [row] = await sys.select().from(schema.message).where(eq(schema.message.id, msgF))
    const [m] = await withTenant(sys, as('u2'), (tx) => decodeMessageRows(tx, master, 's1', [row]))
    expect(JSON.stringify(m.blocks)).not.toContain('lateAnsweredAt')
  })
  it('ghi lateAnsweredAt, phát sự kiện, lần sau không còn trong todayCards', async () => {
    const at = new Date('2026-11-27T00:30:00Z')
    const r = await withTenant(app, as('u1'), (tx) => markLateAnswered(tx, master, { userId: 'u1', messageId: msgB, cardId: 'c2', at }))
    expect(r).toMatchObject({ botId: 'b1', threadId: 'th1', since: '2026-11-24T02:05:00Z' })
    expect(r?.question).toContain('Lịch trực Tết')
    expect((await cards()).map((x) => x.card.id)).toEqual(['c1'])
    const ev = await sys.select().from(schema.event).where(eq(schema.event.threadId, 'th1'))
    expect(ev.map((e) => e.type)).toEqual(['thread.message.updated'])
    expect(await withTenant(app, as('u1'), (tx) => markLateAnswered(tx, master, { userId: 'u1', messageId: msgB, cardId: 'c2', at }))).toBeNull()
  })
})

describe('unmarkLateAnswered', () => {
  it('gỡ dấu thì thẻ hiện lại; người khác hay thẻ chưa đánh dấu thì false', async () => {
    const un = (userId: string, messageId: string, cardId: string) => withTenant(app, as(userId), (tx) => unmarkLateAnswered(tx, master, { userId, messageId, cardId }))
    // c2 đã được đánh dấu ở ca trước.
    expect((await cards()).map((x) => x.card.id)).toEqual(['c1'])
    expect(await un('u2', msgB, 'c2')).toBe(false)
    expect(await un('u1', msgB, 'khong-co')).toBe(false)
    expect(await un('u1', msgB, 'c2')).toBe(true)
    const back = (await cards()).find((x) => x.card.id === 'c2')
    expect(back).toMatchObject({ late: true })
    expect(back!.card).not.toHaveProperty('lateAnsweredAt')
    expect(await un('u1', msgB, 'c2')).toBe(false)
    const ev = await sys.select().from(schema.event).where(eq(schema.event.threadId, 'th1'))
    expect(ev.filter((e) => e.type === 'thread.message.updated')).toHaveLength(2)
  })
})

describe('trò chuyện mật (GĐ 3 đợt 4)', () => {
  let open = '', late = ''
  beforeAll(async () => {
    await sys.insert(schema.thread).values({ id: 'tm', orgId: 'o1', spaceId: 's1', kind: 'sealed', botId: 'b1', userId: 'u2' })
    open = await put('tm', { kind: 'ask', id: 'm1', question: 'Câu mật đang chờ', state: 'waiting' })
    late = await put('tm', { kind: 'ask', id: 'm2', question: 'Câu mật đã thôi chờ', state: 'timeout' }, new Date('2026-11-26T00:00:00Z'))
  })
  const mine = async (userId: string) => (await cards(userId)).filter((r) => r.threadId === 'tm')
  const mark = (userId: string, o: { sealed?: boolean } = {}) => withTenant(app, as(userId), (tx) => markLateAnswered(tx, master, { userId, messageId: late, cardId: 'm2', at: NOW, ...o }))

  it('người của cuộc mật thấy thẻ đang chờ và câu đã thôi chờ, link vào đúng cuộc mật', async () => {
    const rows = await mine('u2')
    expect(rows.map((r) => [r.messageId, r.late])).toEqual([[open, false], [late, true]])
    for (const r of rows) expect(r.place).toEqual({ kind: 'sealed', name: '', link: '/app/b1?sealed=tm' })
  })
  it('chủ bot không thấy, không đếm, không đánh dấu được; thẻ lỡ giao cho chủ bot cũng không hiện', async () => {
    expect(await mine('u1')).toEqual([])
    expect(await mark('u1', { sealed: true })).toBeNull()
    await sys.update(schema.waitingCard).set({ assigneeUserId: 'u1' }).where(eq(schema.waitingCard.threadId, 'tm'))
    try {
      const rows = await withTenant(sys, as('u1'), (tx) => todayCards(tx, master, { userId: 'u1', now: NOW }))
      expect(rows.filter((r) => r.threadId === 'tm')).toEqual([])
    } finally { await sys.update(schema.waitingCard).set({ assigneeUserId: 'u2' }).where(eq(schema.waitingCard.threadId, 'tm')) }
  })
  it('trả lời muộn chỉ khi nơi gọi khai gửi được vào cuộc mật: không khai thì không đánh dấu, tránh câu hỏi rơi sang chat thường', async () => {
    expect(await mark('u2')).toBeNull()
    expect(await mark('u2', { sealed: true })).toMatchObject({ botId: 'b1', threadId: 'tm', question: 'Câu mật đã thôi chờ' })
    const un = (o: { sealed?: boolean }) => withTenant(app, as('u2'), (tx) => unmarkLateAnswered(tx, master, { userId: 'u2', messageId: late, cardId: 'm2', ...o }))
    expect(await un({})).toBe(false)
    expect(await un({ sealed: true })).toBe(true)
  })
})
