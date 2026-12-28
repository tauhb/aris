import { randomBytes } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { appendMessage, createDb, decodeSearchCursor, listMessagesPage, newWrappedSpaceKey, runMigrations, schema, SEARCH_CONCURRENCY, SearchCursorError, searchMessages, withTenant, type Db } from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
const add = (threadId: string, text: string, role: 'user' | 'bot' = 'user') => sys.transaction((tx) => appendMessage(tx, master, { threadId, role, blocks: [{ type: 'text', text }] }))
const search = (userId: string, q: string, o: { groups?: boolean; limit?: number; spaceIds?: string[]; cursor?: string; batch?: number; budgetMs?: number; signal?: AbortSignal } = {}) =>
  searchMessages((fn) => withTenant(app, { userId, orgId: 'o1' }, fn), master, { userId, spaceIds: o.spaceIds ?? ['s1'], q, groups: o.groups ?? false, limit: o.limit ?? 50, cursor: o.cursor, batch: o.batch, budgetMs: o.budgetMs, signal: o.signal })
beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl), a = createDb(t.appUrl); sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values([{ id: 'u1', name: 'U1', email: 'u1@x.vn' }, { id: 'u2', name: 'U2', email: 'u2@x.vn' }])
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'S1', ownerId: 'u1' })
  await sys.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }, { spaceId: 's1', userId: 'u2', orgId: 'o1', role: 'member' }])
  await sys.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await sys.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Minh' })
  await sys.insert(schema.thread).values([
    { id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u1' },
    { id: 'th2', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u2' },
    { id: 'thg', orgId: 'o1', spaceId: 's1', kind: 'group' },
    { id: 'thx', orgId: 'o1', spaceId: 's1', kind: 'group' },
  ])
  await sys.insert(schema.botGroup).values([
    { id: 'g1', orgId: 'o1', spaceId: 's1', threadId: 'thg', name: 'Nhóm', createdBy: 'u1' },
    { id: 'gx', orgId: 'o1', spaceId: 's1', threadId: 'thx', name: 'Nhóm cũ', createdBy: 'u1', archivedAt: new Date() },
  ])
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

describe('searchMessages', () => {
  it('thấy thread bot của mình, không thấy của người khác; bỏ dấu', async () => {
    await add('th1', 'Báo giá cho công ty Minh Phát')
    await add('th2', 'Bí mật của Minh Phát')
    const r = await search('u1', 'minh phat')
    expect(r.results).toHaveLength(1)
    expect(r.results[0]).toMatchObject({ threadId: 'th1', snippet: 'Báo giá cho công ty Minh Phát' })
    expect(r.results[0]!.at).toBe(r.results[0]!.createdAt)
    expect(r.cursor).toBeNull()
  })
  it('đoạn trích cắt theo code point và có "…" ở mép bị cắt', async () => {
    await add('th1', `${'😀'.repeat(150)} ZQXHIT ${'y'.repeat(400)}`)
    const sn = (await search('u1', 'zqxhit')).results[0]!.snippet
    expect(sn).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/)
    expect(sn.startsWith('…') && sn.endsWith('…')).toBe(true); expect(sn).toContain('ZQXHIT')
  })
  it('nhóm trong space chỉ hiện khi groups:true', async () => {
    await add('thg', 'Họp nhóm về Minh Phát')
    expect((await search('u1', 'minh phat')).results.map((x) => x.threadId)).toEqual(['th1'])
    const g = await search('u1', 'minh phat', { groups: true })
    expect(g.results.map((x) => x.threadId).sort()).toEqual(['th1', 'thg'])
    expect((await search('u2', 'minh phat', { groups: true })).results.map((x) => x.threadId).sort()).toEqual(['th2', 'thg'])
    const hit = g.results.find((x) => x.threadId === 'thg')!
    expect(hit.kind).toBe('group'); expect(typeof hit.seq).toBe('number')
  })
  it('nhóm đã lưu trữ không xuất hiện', async () => {
    await add('thx', 'Nhóm cũ bàn Minh Phát')
    expect((await search('u1', 'minh phat', { groups: true })).results.map((x) => x.threadId)).not.toContain('thx')
  })
  it('space không nằm trong phạm vi thì không tìm', async () => {
    expect((await search('u1', 'minh phat', { spaceIds: ['s-khac'], groups: true })).results).toEqual([])
    expect((await search('u1', 'minh phat', { spaceIds: [], groups: true })).results).toEqual([])
  })
  it('thấy cả tin cũ hơn 90 ngày', async () => {
    const old = await add('th1', 'Chuyện xưa về hợp đồng')
    await sys.update(schema.message).set({ createdAt: new Date(Date.now() - 400 * 86_400_000) }).where(eq(schema.message.id, old.id))
    expect((await search('u1', 'chuyen xua')).results.map((x) => x.messageId)).toEqual([old.id])
  })
  it('giới hạn limit trả con trỏ và more', async () => {
    await add('th1', 'Minh Phát lần hai'); await add('th1', 'Minh Phát lần ba')
    const p1 = await search('u1', 'minh phat', { limit: 2 })
    expect(p1.results).toHaveLength(2)
    expect(p1.cursor).not.toBeNull()
    const p2 = await search('u1', 'minh phat', { limit: 2, cursor: p1.cursor! })
    expect(p2.results).toHaveLength(1)
    expect(p2.cursor).toBeNull()
    expect(new Set([...p1.results, ...p2.results].map((x) => x.messageId)).size).toBe(p1.results.length + p2.results.length)
  })
  it('con trỏ hỏng báo lỗi', async () => {
    await expect(search('u1', 'minh', { cursor: 'xxx' })).rejects.toThrow(/cursor/)
  })
})

describe('searchMessages quét theo đợt', () => {
  const ids: string[] = []
  beforeAll(async () => {
    await sys.insert(schema.thread).values({ id: 'thb', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u1', kind: 'api' })
    // 11 tin, từng nhóm cùng thời điểm tới từng micro giây; tin lẻ khớp "kim cuong", tin chẵn thì không.
    for (let i = 0; i < 11; i++) ids.push((await add('thb', `${i % 2 ? 'đá cuội' : 'kim cương'} số ${i}`)).id)
    await sys.execute(sql`update message set created_at = timestamptz '2025-01-01 00:00:00.123456+00' + (seq / 4) * interval '1 microsecond' where thread_id = 'thb'`)
  })
  const drain = async (o: { limit?: number; batch?: number; budgetMs?: number }) => {
    const got: string[] = []
    let cursor: string | undefined, calls = 0
    do {
      const r = await search('u1', 'kim cuong', { ...o, cursor })
      got.push(...r.results.map((x) => x.messageId)); cursor = r.cursor ?? undefined; calls++
    } while (cursor && calls < 30)
    return { got, calls }
  }
  const want = () => ids.filter((_, i) => i % 2 === 0).sort()

  it('nhiều đợt trong một lần gọi: đủ kết quả, hết thì cursor null', async () => {
    const r = await search('u1', 'kim cuong', { batch: 3 })
    expect(r.results.map((x) => x.messageId).sort()).toEqual(want())
    expect(r.cursor).toBeNull()
  })
  it('hết ngân sách thì dừng sau ít nhất một đợt; quét tiếp không sót, không trùng', async () => {
    const first = await search('u1', 'kim cuong', { batch: 3, budgetMs: 0 })
    expect(first.cursor).not.toBeNull()
    expect(first.results.length).toBeLessThan(6)
    const { got, calls } = await drain({ batch: 3, budgetMs: 0 })
    expect(got.toSorted()).toEqual(want())
    expect(calls).toBeGreaterThan(3)
  })
  it('dừng giữa đợt vì đủ limit: không sót, không trùng', async () => {
    for (const limit of [1, 2, 5]) {
      const { got } = await drain({ limit, batch: 4 })
      expect(got.toSorted()).toEqual(want())
    }
  })
  it('yêu cầu đã huỷ thì thôi quét', async () => {
    const r = await search('u1', 'kim cuong', { batch: 3, signal: AbortSignal.abort() })
    expect(r.results.length).toBeLessThan(6)
    expect(r.cursor).not.toBeNull()
  })
})

describe('searchMessages không giữ kết nối và có giới hạn đồng thời', () => {
  type Read = Parameters<typeof searchMessages>[0]
  const real = (userId: string): Read => (fn) => withTenant(app, { userId, orgId: 'o1' }, fn)
  const run = (read: Read, userId: string, o: { batch?: number; signal?: AbortSignal } = {}) =>
    searchMessages(read, master, { userId, spaceIds: ['s1'], q: 'kim cuong', groups: true, limit: 50, batch: o.batch ?? 2, signal: o.signal })

  it('mỗi đợt một giao dịch riêng', async () => {
    let reads = 0
    await run(async (fn) => { reads++; return real('u1')(fn) }, 'u1')
    expect(reads).toBeGreaterThanOrEqual(5)
  })
  it('quyền tính lại mỗi đợt', async () => {
    let reads = 0
    const r = await run(async (fn) => {
      const out = await real('u1')(fn)
      if (++reads === 1) await sys.update(schema.thread).set({ userId: 'u2' }).where(eq(schema.thread.id, 'thb'))
      return out
    }, 'u1')
    await sys.update(schema.thread).set({ userId: 'u1' }).where(eq(schema.thread.id, 'thb'))
    expect(r.results.length).toBeLessThanOrEqual(1)
  })
  it('cùng một người: mỗi lúc một lượt; lượt mới làm lượt cũ dừng sớm, còn con trỏ', async () => {
    let inside = 0, max = 0
    const read: Read = async (fn) => {
      max = Math.max(max, ++inside)
      try { return await real('u1')(fn) } finally { inside-- }
    }
    const [old, fresh] = await Promise.all([run(read, 'u1'), run(read, 'u1')])
    expect(max).toBe(1)
    expect(old.cursor).not.toBeNull()
    expect(fresh.cursor).toBeNull()
    expect(fresh.results).toHaveLength(6)
  })
  it('trần lượt chạy cùng lúc cho cả tiến trình', async () => {
    let inside = 0, max = 0
    await Promise.all(Array.from({ length: 8 }, (_, i) => run(async (fn) => {
      max = Math.max(max, ++inside)
      try { await new Promise((r) => setTimeout(r, 20)); return await real('u1')(fn) } finally { inside-- }
    }, `x${i}`)))
    expect(max).toBe(SEARCH_CONCURRENCY)
  })
  it('huỷ khi đang chờ lượt thì bỏ hàng, không quét', async () => {
    let open: () => void = () => {}
    const held = new Promise<void>((r) => { open = r })
    const busy = Array.from({ length: SEARCH_CONCURRENCY }, (_, i) => run(async (fn) => { await held; return real('u1')(fn) }, `b${i}`))
    const stop = new AbortController()
    let reads = 0
    const queued = run(async (fn) => { reads++; return real('u1')(fn) }, 'late', { signal: stop.signal })
    stop.abort()
    await expect(queued).rejects.toThrow()
    open(); await Promise.all(busy)
    expect(reads).toBe(0)
    // Chỗ chờ đã bỏ không giữ mất lượt.
    expect((await run(real('u1'), 'u1')).results).toHaveLength(6)
  })
  it('con trỏ sửa tay bị từ chối, không tới Postgres', () => {
    const raw = (s: string) => Buffer.from(s).toString('base64url')
    for (const bad of ['2025-13-01 00:00:00+00|a', '2025-02-30 00:00:00+00|a', '2025-01-01 24:00:00+00|a', '2025-01-01 00:61:00+00|a', '2025-01-01 00:00:00+99|a', '0000-01-01 00:00:00+00|a', '2025-01-01 00:00:00+00|a\0b'])
      expect(() => decodeSearchCursor(raw(bad)), bad).toThrow(SearchCursorError)
    expect(decodeSearchCursor(raw('2024-02-29 23:59:59.123456+07|a')).id).toBe('a')
    expect(decodeSearchCursor(raw('2025-01-01 00:00:00-03:30|a')).id).toBe('a')
  })
})

describe('listMessagesPage aroundSeq', () => {
  it('trả 40 tin trước (gồm mốc) và 20 tin sau, thứ tự tăng, hasMore cho phía trước', async () => {
    await sys.insert(schema.thread).values({ id: 'thw', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u1', kind: 'api' })
    for (let i = 1; i <= 100; i++) await add('thw', `tin ${i}`)
    const page = (o: { aroundSeq?: number; beforeSeq?: number; limit?: number }) => sys.transaction((tx) => listMessagesPage(tx, master, { threadId: 'thw', ...o }))
    const mid = await page({ aroundSeq: 50 })
    expect(mid.messages.map((m) => m.seq)).toEqual(Array.from({ length: 60 }, (_, i) => 11 + i))
    expect(mid.hasMore).toBe(true)
    const head = await page({ aroundSeq: 10 })
    expect(head.messages.map((m) => m.seq)).toEqual(Array.from({ length: 30 }, (_, i) => 1 + i))
    expect(head.hasMore).toBe(false)
    const tail = await page({ aroundSeq: 100 })
    expect(tail.messages.at(-1)!.seq).toBe(100)
    expect(tail.messages).toHaveLength(40)
    const before = await page({ beforeSeq: 30, limit: 10 })
    expect(before.messages.map((m) => m.seq)).toEqual(Array.from({ length: 10 }, (_, i) => 20 + i))
    expect(before.hasMore).toBe(true)
  })
})
