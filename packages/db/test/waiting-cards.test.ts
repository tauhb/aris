import { randomBytes } from 'node:crypto'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { appendMessage, claimReminders, CARD_REMIND_MS, CARD_TTL_MS, createDb, expiredCards, newWrappedSpaceKey, openCardsOf, reassignLeavers, runMigrations, schema, trackWaitingCard, updateMessageBlocks, type Db } from '../src/index.ts'

let t: TestDatabase, sys: Db
const ends: Array<() => Promise<void>> = []
const master = randomBytes(32)
const tx = () => sys as never
const rows = (messageId: string) => sys.select().from(schema.waitingCard).where(eq(schema.waitingCard.messageId, messageId))
const card = (over: Record<string, unknown> = {}) => ({ kind: 'tool-approval', id: crypto.randomUUID(), state: 'waiting', ...over })
const post = async (threadId: string, c: Record<string, unknown>, runId?: string) =>
  (await appendMessage(tx(), master, { threadId, role: 'bot', runId, blocks: [{ type: 'card', card: c }] })).id

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); sys = s.db; ends.push(() => s.pool.end())
  await sys.insert(schema.user).values(['u1', 'u2', 'u3', 'u4', 'u5'].map((id) => ({ id, name: id, email: `${id}@x.vn` })))
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Nhóm', ownerId: 'u1' })
  await sys.insert(schema.spaceMember).values(['u1', 'u2', 'u3', 'u5'].map((userId) => ({ spaceId: 's1', userId, orgId: 'o1', role: userId === 'u3' ? 'admin' : 'member' })))
  await sys.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await sys.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Lan' })
  await sys.insert(schema.thread).values([
    { id: 'th-u2', orgId: 'o1', spaceId: 's1', kind: 'bot', botId: 'b1', userId: 'u2' },
    { id: 'th-u4', orgId: 'o1', spaceId: 's1', kind: 'bot', botId: 'b1', userId: 'u4' },
    { id: 'th-grp', orgId: 'o1', spaceId: 's1', kind: 'group' },
    { id: 'th-room', orgId: 'o1', spaceId: 's1', kind: 'room', botId: 'b1', userId: 'u5' },
    { id: 'th-work', orgId: 'o1', spaceId: 's1', kind: 'work', botId: 'b1', userId: 'u5' },
    { id: 'th-hidden', orgId: 'o1', spaceId: 's1', kind: 'bot', botId: 'b1', userId: 'u5', ownerHidden: true },
  ])
  await sys.insert(schema.computer).values(['u1', 'u2'].map((u) => ({ id: `pc-${u}`, orgId: 'o1', spaceId: 's1', target: 'device' })))
  await sys.insert(schema.computerDevice).values(['u1', 'u2'].map((u) => ({ computerId: `pc-${u}`, orgId: 'o1', spaceId: 's1', ownerUserId: u, name: u, os: 'mac', arch: 'arm64', hostname: u })))
  await sys.insert(schema.run).values([
    { id: 'r-u3', orgId: 'o1', spaceId: 's1', threadId: 'th-grp', botId: 'b1', startedBy: 'u3' },
    { id: 'r-u4', orgId: 'o1', spaceId: 's1', threadId: 'th-grp', botId: 'b1', startedBy: 'u4' },
    { id: 'r-u5', orgId: 'o1', spaceId: 's1', threadId: 'th-grp', botId: 'b1', startedBy: 'u5' },
    { id: 'r-none', orgId: 'o1', spaceId: 's1', threadId: 'th-grp', botId: 'b1' },
  ])
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

describe('trackWaitingCard', () => {
  it('thẻ chờ tạo đúng một dòng, hạn 24 giờ, nhắc ở 4 giờ', async () => {
    const id = await post('th-u2', card())
    const [r] = await rows(id)
    expect(r).toMatchObject({ kind: 'tool-approval', assigneeUserId: 'u2', threadId: 'th-u2', spaceId: 's1', botId: 'b1', closedAt: null, remindedAt: null })
    expect(r!.expiresAt.getTime() - r!.createdAt.getTime()).toBeGreaterThan(CARD_TTL_MS - 5_000)
    expect(r!.expiresAt.getTime() - r!.createdAt.getTime()).toBeLessThanOrEqual(CARD_TTL_MS + 5_000)
    expect(r!.remindAt!.getTime() - r!.createdAt.getTime()).toBeLessThanOrEqual(CARD_REMIND_MS + 5_000)
  })
  it('ghi lại cùng thẻ (parked: true) không đổi hạn và vẫn mở', async () => {
    const c = card()
    const id = await post('th-u2', c)
    const [before] = await rows(id)
    await updateMessageBlocks(tx(), master, { messageId: id, blocks: [{ type: 'card', card: { ...c, parked: true } }] })
    const after = await rows(id)
    expect(after).toHaveLength(1)
    expect(after[0]!.expiresAt).toEqual(before!.expiresAt)
    expect(after[0]!.closedAt).toBeNull()
  })
  it('updateMessageBlocks sang trạng thái có kết quả thì đóng thẻ', async () => {
    const c = card({ kind: 'ask' })
    const id = await post('th-u2', c)
    await updateMessageBlocks(tx(), master, { messageId: id, blocks: [{ type: 'card', card: { ...c, state: 'answered' } }] })
    expect((await rows(id))[0]!.closedAt).toBeInstanceOf(Date)
  })
  it('tin chữ và thẻ không thuộc loại chờ không sinh dòng', async () => {
    const a = (await appendMessage(tx(), master, { threadId: 'th-u2', role: 'bot', blocks: [{ type: 'text', text: 'xin chào' }] })).id
    const b = await post('th-u2', { kind: 'choice', id: 'x', state: 'waiting' })
    const c = (await appendMessage(tx(), master, { threadId: 'th-u2', role: 'user', blocks: [{ type: 'card', card: card() }] })).id
    for (const id of [a, b, c]) expect(await rows(id)).toHaveLength(0)
  })
  it('thẻ need hết hạn sau 30 phút và không nhắc', async () => {
    const [r] = await rows(await post('th-u2', card({ kind: 'need' })))
    expect(r!.expiresAt.getTime() - r!.createdAt.getTime()).toBeLessThanOrEqual(30 * 60_000 + 5_000)
    expect(r!.remindAt).toBeNull()
  })
  it('thẻ connect cũng sống 24 giờ (D9)', async () => {
    const [r] = await rows(await post('th-u2', card({ kind: 'connect' })))
    expect(r!.expiresAt.getTime() - r!.createdAt.getTime()).toBeGreaterThan(CARD_TTL_MS - 5_000)
  })

  describe('người nhận', () => {
    const who = async (threadId: string, c: Record<string, unknown>, runId?: string) => (await rows(await post(threadId, c, runId)))[0]!.assigneeUserId
    it('onlyUserId đứng đầu', async () => { expect(await who('th-u2', card({ onlyUserId: 'u3' }))).toBe('u3') })
    it('thread riêng: người của thread', async () => { expect(await who('th-u2', card())).toBe('u2') })
    it('nhóm: người khởi động lượt nếu bấm được thẻ (quản trị space)', async () => { expect(await who('th-grp', card(), 'r-u3')).toBe('u3') })
    it('nhóm: người khởi động đã rời space thì chủ bot', async () => { expect(await who('th-grp', card(), 'r-u4')).toBe('u1') })
    // Runtime (canDecide) chỉ nhận chủ bot hay quản trị space ở thread nhóm: báo cho thành viên thường thì họ bấm bị từ chối, còn người bấm được không hay biết.
    it('nhóm: người khởi động là thành viên thường thì chủ bot', async () => {
      for (const kind of ['tool-approval', 'ask', 'secret-request']) expect(await who('th-grp', card({ kind }), 'r-u5')).toBe('u1')
    })
    it.each([['secret-request', {}], ['need', {}], ['app-public', {}], ['tool-approval', { tool: 'update_bot_settings' }]])('thread riêng, thẻ %s cần quyền điều khiển bot: chủ bot', async (kind, over) => {
      expect(await who('th-u2', card({ kind, ...over }))).toBe('u1')
    })
    it('lệnh trên máy cá nhân: chủ máy', async () => {
      expect(await who('th-u2', card({ kind: 'approval', computerId: 'pc-u2' }))).toBe('u2')
      expect(await who('th-u2', card({ kind: 'approval', computerId: 'pc-u1' }))).toBe('u1')
      expect(await who('th-grp', card({ kind: 'approval', computerId: 'pc-u2' }), 'r-u3')).toBe('u2')
    })
    it('phòng và thread chủ bot không đọc được: giữ người của thread', async () => {
      expect(await who('th-room', card({ kind: 'secret-request' }))).toBe('u5')
      expect(await who('th-hidden', card({ kind: 'secret-request' }))).toBe('u5')
      // Thread việc nền: chỉ người của thread đọc được, giao cho chủ bot thì không ai mở được thẻ.
      expect(await who('th-work', card({ kind: 'secret-request' }))).toBe('u5')
    })
    it('nhóm không có người khởi động: chủ bot', async () => { expect(await who('th-grp', card(), 'r-none')).toBe('u1') })
    it('người của thread riêng không còn trong space: chủ bot', async () => { expect(await who('th-u4', card())).toBe('u1') })
    it('onlyUserId không còn trong space thì xét tiếp theo thứ tự', async () => {
      expect(await who('th-u2', card({ onlyUserId: 'u4' }))).toBe('u2')
      expect(await who('th-grp', card({ onlyUserId: 'u4' }), 'r-none')).toBe('u1')
    })
  })
})

describe('openCardsOf, nhắc, hết hạn', () => {
  it('openCardsOf chỉ trả thẻ mở của người đó, hạn gần trước', async () => {
    const c = card({ kind: 'ask' })
    const id = await post('th-u2', c)
    await updateMessageBlocks(tx(), master, { messageId: id, blocks: [{ type: 'card', card: { ...c, state: 'timeout' } }] })
    const mine = await openCardsOf(tx(), 'u2')
    expect(mine.length).toBeGreaterThan(0)
    expect(mine.every((r) => r.assigneeUserId === 'u2' && r.messageId !== id)).toBe(true)
    expect(mine.map((r) => r.expiresAt.getTime())).toEqual([...mine.map((r) => r.expiresAt.getTime())].sort((a, b) => a - b))
  })
  it('hai claimReminders song song: chỉ một lời nhận được dòng, lần sau không còn', async () => {
    const mid = await post('th-grp', card(), 'r-u3')
    const [r] = await rows(mid)
    const later = new Date(r!.remindAt!.getTime() + 60_000)
    const got = await Promise.all([sys.transaction((x) => claimReminders(x, later)), sys.transaction((x) => claimReminders(x, later))])
    const hits = got.flat().filter((c) => c.messageId === mid)
    expect(hits).toHaveLength(1)
    expect((await sys.transaction((x) => claimReminders(x, later))).filter((c) => c.messageId === mid)).toHaveLength(0)
  })
  it('chưa tới 4 giờ thì chưa nhắc; thẻ đã đóng không nhắc', async () => {
    const c = card()
    const id = await post('th-grp', c, 'r-u3')
    const [r] = await rows(id)
    expect((await sys.transaction((x) => claimReminders(x, new Date(r!.remindAt!.getTime() - 60_000)))).some((x) => x.messageId === id)).toBe(false)
    await updateMessageBlocks(tx(), master, { messageId: id, blocks: [{ type: 'card', card: { ...c, state: 'allowed' } }] })
    expect((await sys.transaction((x) => claimReminders(x, new Date(r!.remindAt!.getTime() + 60_000)))).some((x) => x.messageId === id)).toBe(false)
  })
  it('expiredCards trả thẻ mở quá hạn, không trả thẻ chưa hạn hay đã đóng', async () => {
    const id = await post('th-grp', card(), 'r-u3')
    const [r] = await rows(id)
    expect((await sys.transaction((x) => expiredCards(x, new Date(r!.expiresAt.getTime() - 1)))).some((x) => x.messageId === id)).toBe(false)
    expect((await sys.transaction((x) => expiredCards(x, new Date(r!.expiresAt.getTime() + 1)))).some((x) => x.messageId === id)).toBe(true)
    await sys.update(schema.waitingCard).set({ closedAt: new Date() }).where(eq(schema.waitingCard.messageId, id))
    expect((await sys.transaction((x) => expiredCards(x, new Date(r!.expiresAt.getTime() + 1)))).some((x) => x.messageId === id)).toBe(false)
  })
  it('người rời space thì reassignLeavers chuyển thẻ mở sang chủ bot', async () => {
    const id = await post('th-u2', card())
    expect((await rows(id))[0]!.assigneeUserId).toBe('u2')
    await sys.delete(schema.spaceMember).where(and(eq(schema.spaceMember.spaceId, 's1'), eq(schema.spaceMember.userId, 'u2')))
    expect(await sys.transaction((x) => reassignLeavers(x))).toBeGreaterThan(0)
    expect((await rows(id))[0]!.assigneeUserId).toBe('u1')
    expect(await sys.transaction((x) => reassignLeavers(x))).toBe(0)
  })
  it('thread việc nền: người của thread rời space thì thẻ (cũ và mới) không sang chủ bot, vì chủ bot không đọc được', async () => {
    const old = await post('th-work', card())
    await sys.delete(schema.spaceMember).where(and(eq(schema.spaceMember.spaceId, 's1'), eq(schema.spaceMember.userId, 'u5')))
    await sys.transaction((x) => reassignLeavers(x))
    const fresh = await post('th-work', card())
    for (const id of [old, fresh]) expect((await rows(id))[0]!.assigneeUserId).toBe('u5')
  })
})

describe('trackWaitingCard gọi trực tiếp', () => {
  it('nhận now để tính hạn', async () => {
    const m = await appendMessage(tx(), master, { threadId: 'th-grp', role: 'bot', runId: 'r-u3', blocks: [{ type: 'text', text: 'x' }] })
    const now = new Date('2026-12-22T00:00:00Z')
    await trackWaitingCard(tx(), { message: { id: m.id, orgId: 'o1', spaceId: 's1', threadId: 'th-grp', runId: 'r-u3' }, blocks: [{ type: 'card', card: card() }], now })
    const [r] = await rows(m.id)
    expect(r!.expiresAt).toEqual(new Date(now.getTime() + CARD_TTL_MS))
    expect(r!.remindAt).toEqual(new Date(now.getTime() + CARD_REMIND_MS))
  })
})

describe('trò chuyện mật (GĐ 3 đợt 4)', () => {
  beforeAll(async () => {
    await sys.insert(schema.thread).values({ id: 'tm-u2', orgId: 'o1', spaceId: 's1', kind: 'sealed', botId: 'b1', userId: 'u2' })
    await sys.insert(schema.run).values({ id: 'r-mat', orgId: 'o1', spaceId: 's1', threadId: 'tm-u2', botId: 'b1', startedBy: 'u3' })
  })
  it('mọi loại thẻ giao cho đúng người của cuộc mật, kể cả thẻ cần quyền điều khiển, máy cá nhân, ngân sách', async () => {
    for (const over of [
      { kind: 'ask' }, { kind: 'secret-request' }, { kind: 'connect' }, { kind: 'need' }, { kind: 'app-public' },
      { kind: 'tool-approval', tool: 'update_bot_settings' }, { kind: 'approval', computerId: 'pc-u1' },
      { kind: 'budget_stop' }, { kind: 'ask', onlyUserId: 'u1' },
    ]) {
      const id = await post('tm-u2', card(over), over.kind === 'budget_stop' ? 'r-mat' : undefined)
      expect((await rows(id))[0]?.assigneeUserId, JSON.stringify(over)).toBe('u2')
    }
  })
  it('người đó rời space: thẻ không chuyển sang chủ bot', async () => {
    const id = await post('tm-u2', card({ kind: 'ask' }))
    await sys.delete(schema.spaceMember).where(and(eq(schema.spaceMember.spaceId, 's1'), eq(schema.spaceMember.userId, 'u2')))
    try {
      await reassignLeavers(tx())
      expect((await rows(id))[0]!.assigneeUserId).toBe('u2')
      const later = await post('tm-u2', card({ kind: 'ask' }))
      expect((await rows(later))[0]!.assigneeUserId).toBe('u2')
    } finally { await sys.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u2', orgId: 'o1', role: 'member' }) }
  })
})
