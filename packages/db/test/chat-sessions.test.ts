import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { appendMessage, createDb, currentChatSession, latestChatSession, newWrappedSpaceKey, noteTurn, openChatSession, runMigrations, schema, messagesTextUpTo, sessionMessagesText, sessionOfMessage, withTenant, type Db } from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl), a = createDb(t.appUrl); sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values([{ id: 'u1', name: 'U1', email: 'u1@x.vn' }, { id: 'u2', name: 'U2', email: 'u2@x.vn' }])
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'S1', ownerId: 'u1' })
  await sys.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }, { spaceId: 's1', userId: 'u2', orgId: 'o1', role: 'member' }])
  await sys.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await sys.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Minh' })
  await sys.insert(schema.thread).values([{ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u1' }, { id: 'th2', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u2' }])
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

describe('chat_session', () => {
  it('tạo lười dòng first rồi giữ nguyên', async () => {
    const now = new Date('2026-11-27T01:00:00Z')
    const a = await sys.transaction((tx) => currentChatSession(tx, { threadId: 'th1', segment: 3, now }))
    expect(a).toMatchObject({ threadId: 'th1', segment: 3, reason: 'first', orgId: 'o1', spaceId: 's1' })
    const b = await sys.transaction((tx) => currentChatSession(tx, { threadId: 'th1', segment: 3, now: new Date() }))
    expect(b.id).toBe(a.id)
    expect(b.startedAt.toISOString()).toBe(now.toISOString())
  })
  it('mở phiên mới và ghi số đo', async () => {
    const now = new Date('2026-11-27T09:00:00Z')
    await sys.transaction((tx) => openChatSession(tx, { threadId: 'th1', segment: 4, reason: 'idle', handoffSource: 'helper', now }))
    await sys.transaction((tx) => noteTurn(tx, { threadId: 'th1', segment: 4, now, inputTokens: 83_900, contextWindow: 131_072 }))
    await sys.transaction((tx) => noteTurn(tx, { threadId: 'th1', segment: 4, now: new Date('2026-11-27T09:05:00Z') }))
    const l = await sys.transaction((tx) => latestChatSession(tx, 'th1'))
    expect(l).toMatchObject({ segment: 4, reason: 'idle', handoffSource: 'helper', lastInputTokens: 83_900, contextWindow: 131_072 })
    expect(l!.lastTurnAt!.toISOString()).toBe('2026-11-27T09:05:00.000Z')
  })
  it('mở lại một phiên đã có thì xoá số đo cũ', async () => {
    const now = new Date('2026-11-27T10:00:00Z')
    await sys.transaction((tx) => noteTurn(tx, { threadId: 'th1', segment: 4, now, inputTokens: 90_000, contextWindow: 131_072 }))
    const r = await sys.transaction((tx) => openChatSession(tx, { threadId: 'th1', segment: 4, reason: 'full', handoffSource: null, now }))
    expect(r).toMatchObject({ reason: 'full', lastInputTokens: null, contextWindow: null, lastTurnAt: null })
  })
  it('RLS: người khác không đọc được phiên thread riêng của người kia', async () => {
    await sys.transaction((tx) => currentChatSession(tx, { threadId: 'th2', segment: 1, now: new Date() }))
    const seen = await withTenant(app, { userId: 'u2', orgId: 'o1' }, (tx) => tx.select().from(schema.chatSession))
    expect(seen.map((r) => r.threadId)).toEqual(['th2'])
    const write = await withTenant(app, { userId: 'u2', orgId: 'o1' }, (tx) => tx.insert(schema.chatSession).values({ orgId: 'o1', spaceId: 's1', threadId: 'th2', segment: 9, reason: 'user' })).then(() => 'ok', (e) => String(e?.cause?.message ?? e))
    expect(write).toMatch(/permission denied/)
  })
  it('chữ của phiên: chỉ từ mốc, cắt giữ phần cuối', async () => {
    const since = new Date(Date.now() - 1000)
    await sys.transaction(async (tx) => {
      await appendMessage(tx, master, { threadId: 'th1', role: 'user', blocks: [{ type: 'text', text: 'Gửi báo giá cho anh Tùng' }] })
      await appendMessage(tx, master, { threadId: 'th1', role: 'bot', blocks: [{ type: 'text', text: 'Đã gửi lúc 17:40' }] })
      await appendMessage(tx, master, { threadId: 'th1', role: 'system', blocks: [{ type: 'card', card: { kind: 'model_switch' } }] })
    })
    const all = await sys.transaction((tx) => sessionMessagesText(tx, master, { threadId: 'th1', since, maxChars: 10_000 }))
    expect(all).toBe('Người dùng: Gửi báo giá cho anh Tùng\nBot: Đã gửi lúc 17:40')
    const tail = await sys.transaction((tx) => sessionMessagesText(tx, master, { threadId: 'th1', since, maxChars: 20 }))
    expect(tail).toBe('Bot: Đã gửi lúc 17:40'.slice(-20))
  })
  it('chữ của phiên với upToSeq bỏ tin sau mốc; messagesTextUpTo lấy limit tin cuối trước mốc', async () => {
    await sys.insert(schema.thread).values({ id: 'th4', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u1', kind: 'api' })
    const seqs: number[] = []
    await sys.transaction(async (tx) => {
      for (const [role, text] of [['user', 'một'], ['bot', 'hai'], ['user', 'ba'], ['bot', 'bốn']] as const) seqs.push((await appendMessage(tx, master, { threadId: 'th4', role, blocks: [{ type: 'text', text }] })).seq)
    })
    const since = new Date(Date.now() - 60_000)
    expect(await sys.transaction((tx) => sessionMessagesText(tx, master, { threadId: 'th4', since, maxChars: 1000, upToSeq: seqs[1] }))).toBe('Người dùng: một\nBot: hai')
    expect(await sys.transaction((tx) => messagesTextUpTo(tx, master, { threadId: 'th4', upToSeq: seqs[2]!, limit: 2, maxChars: 1000 }))).toBe('Bot: hai\nNgười dùng: ba')
    expect(await sys.transaction((tx) => messagesTextUpTo(tx, master, { threadId: 'th4', upToSeq: seqs[2]!, limit: 5, maxChars: 8 }))).toBe('ời dùng: ba'.slice(-8))
  })
  it('sessionOfMessage trả đúng segment khi có hai phiên', async () => {
    await sys.insert(schema.thread).values({ id: 'th5', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u1', kind: 'api' })
    const ids: string[] = []
    await sys.transaction(async (tx) => {
      for (const t of ['a', 'b', 'c']) ids.push((await appendMessage(tx, master, { threadId: 'th5', role: 'user', blocks: [{ type: 'text', text: t }] })).id)
    })
    const at = (iso: string) => new Date(iso)
    for (const [i, iso] of ['2026-11-01T01:00:00Z', '2026-11-02T01:00:00Z', '2026-11-03T01:00:00Z'].entries()) await sys.update(schema.message).set({ createdAt: at(iso) }).where(eq(schema.message.id, ids[i]!))
    await sys.transaction(async (tx) => {
      await openChatSession(tx, { threadId: 'th5', segment: 1, reason: 'first', handoffSource: null, now: at('2026-11-01T00:00:00Z') })
      await openChatSession(tx, { threadId: 'th5', segment: 2, reason: 'fork', handoffSource: 'fallback', now: at('2026-11-02T00:00:00Z'), forkMessageId: ids[0] })
    })
    const of = (i: number) => sys.transaction((tx) => sessionOfMessage(tx, { threadId: 'th5', messageId: ids[i]! }))
    expect(await of(0)).toMatchObject({ segment: 1, seq: 1 })
    expect(await of(1)).toMatchObject({ segment: 2, seq: 2 })
    expect((await of(2))!.segment).toBe(2)
    expect(await sys.transaction((tx) => sessionOfMessage(tx, { threadId: 'th5', messageId: 'khong-co' }))).toBeNull()
    const [fork] = await sys.select().from(schema.chatSession).where(eq(schema.chatSession.threadId, 'th5')).orderBy(schema.chatSession.segment).then((r) => r.slice(1))
    expect(fork).toMatchObject({ reason: 'fork', forkMessageId: ids[0] })
  })
  it('xoá thread thì xoá phiên', async () => {
    await sys.delete(schema.thread).where(eq(schema.thread.id, 'th2'))
    expect(await sys.select().from(schema.chatSession).where(eq(schema.chatSession.threadId, 'th2'))).toEqual([])
  })
})
