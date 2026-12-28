import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import {
  bookTimezone, checkExp, createDb, isExpired, localDay, matchesForgotten, MemoryError, newWrappedSpaceKey, parseItems, parseMemory,
  readMemory, renderItems, renderMemory, runMigrations, schema, withTenant, writeMemory, type Db,
} from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
const u1 = { userId: 'u1', orgId: 'o1' }

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); const a = createDb(t.appUrl)
  sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values([{ id: 'u1', name: 'U1', email: 'u1@x.vn' }, { id: 'u2', name: 'U2', email: 'u2@x.vn' }])
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values([{ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' }, { id: 's2', orgId: 'o1', name: 'Mỹ', ownerId: 'u2' }])
  await sys.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }, { spaceId: 's2', userId: 'u2', orgId: 'o1', role: 'owner' }])
  await sys.insert(schema.spaceKey).values([{ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') }, { spaceId: 's2', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's2') }])
  await sys.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris' })
  await sys.insert(schema.userProfile).values({ userId: 'u2', orgId: 'o1', timezone: 'America/New_York' })
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

test('exp: đọc ghi trong comment cuối dòng; dòng cũ không có exp vẫn hợp lệ; meta:false bỏ cả exp', () => {
  const md = '- [a1b2] Khuyến mãi 11/11 giảm 20% <!-- by=bot:x at=2026-11-05T01:00:00.000Z exp=2026-11-12 -->\n- [c3d4] Gửi trước 8h <!-- by=user:u1 at=2026-11-01T00:00:00.000Z -->\n'
  const items = parseItems(md)
  expect(items).toEqual([
    { id: 'a1b2', text: 'Khuyến mãi 11/11 giảm 20%', by: 'bot:x', at: '2026-11-05T01:00:00.000Z', exp: '2026-11-12' },
    { id: 'c3d4', text: 'Gửi trước 8h', by: 'user:u1', at: '2026-11-01T00:00:00.000Z' },
  ])
  expect(renderItems(items)).toBe(md)
  expect(renderItems(items, { meta: false })).toBe('- [a1b2] Khuyến mãi 11/11 giảm 20%\n- [c3d4] Gửi trước 8h\n')
  expect(isExpired(items[0]!, '2026-11-12')).toBe(false)
  expect(isExpired(items[0]!, '2026-11-13')).toBe(true)
  expect(isExpired(items[1]!, '2099-01-01')).toBe(false)
})

test('khối "Đã quên": tách khỏi mục kiến thức, ghi lại đúng thứ tự; không có dòng nào thì không có tiêu đề', () => {
  const md = '- [a1b2] Gửi trước 8h <!-- by=user:u1 at=2026-11-01T00:00:00.000Z -->\n\n## Đã quên\n- [q7k2] cà phê sữa đá <!-- by=user:u1 at=2026-11-21T02:00:00.000Z -->\n'
  const m = parseMemory(md)
  expect(m.items.map((i) => i.id)).toEqual(['a1b2'])
  expect(m.forgotten).toEqual([{ id: 'q7k2', topic: 'cà phê sữa đá', by: 'user:u1', at: '2026-11-21T02:00:00.000Z' }])
  expect(renderMemory(m.items, m.forgotten)).toBe(md)
  expect(renderMemory(m.items, [])).toBe(renderItems(m.items))
  expect(parseItems(md).map((i) => i.id)).toEqual(['a1b2'])
})

test('checkExp: đúng dạng, không trước hôm nay, không quá 3 năm; localDay theo múi giờ', () => {
  expect(checkExp('2026-11-24', '2026-11-24')).toBeNull()
  expect(checkExp('2026-11-23', '2026-11-24')).toBe('hạn dùng đã qua')
  expect(checkExp('2029-11-24', '2026-11-24')).toBeNull()
  expect(checkExp('2029-11-25', '2026-11-24')).toBe('hạn dùng tối đa 3 năm')
  expect(checkExp('2026-02-30', '2026-01-01')).toBe('hạn dùng phải là ngày dạng YYYY-MM-DD')
  expect(checkExp('24/11/2026', '2026-01-01')).toBe('hạn dùng phải là ngày dạng YYYY-MM-DD')
  expect(localDay(new Date('2026-11-24T18:30:00Z'), 'Asia/Ho_Chi_Minh')).toBe('2026-11-25')
  expect(localDay(new Date('2026-11-24T18:30:00Z'), 'America/New_York')).toBe('2026-11-24')
})

test('matchesForgotten: bỏ dấu, bỏ dấu câu, bỏ từ dừng; đủ mọi từ có nghĩa mới khớp', () => {
  expect(matchesForgotten('Chủ shop hay uống Cà Phê Sữa Đá buổi sáng', ['cà phê sữa đá'])).toBe('cà phê sữa đá')
  expect(matchesForgotten('Anh thích cà-phê, sữa đá!', ['chuyện cà phê sữa đá'])).toBe('chuyện cà phê sữa đá')
  expect(matchesForgotten('Anh thích cà phê đen', ['cà phê sữa đá'])).toBeNull()
  expect(matchesForgotten('Anh thích trà đá', ['cà phê sữa đá', 'trà đá'])).toBe('trà đá')
  expect(matchesForgotten('Anh thích trà đá', [])).toBeNull()
})

test('writeMemory giữ exp và "Đã quên"; change trả mảng thì giữ nguyên "Đã quên"; quá 50 dòng bỏ dòng cũ nhất; exp sai dạng bị từ chối', async () => {
  const p = { spaceId: 's1', scope: 'bot' as const, botId: 'b1', userId: 'u1' }
  expect(await withTenant(app, u1, (tx) => readMemory(tx, master, p))).toEqual({ revision: 0, items: [], forgotten: [] })
  await withTenant(app, u1, (tx) => writeMemory(tx, master, { ...p, by: 'user:u1', change: (items, forgotten) => ({
    items: [...items, { id: 'km11', text: 'Khuyến mãi 11/11', exp: '2026-12-01' }], forgotten: [...forgotten, { id: 'q1', topic: 'cà phê sữa đá' }],
  }) }))
  const r = await withTenant(app, u1, (tx) => writeMemory(tx, master, { ...p, by: 'bot:b1', change: (items) => [...items, { id: 'zalo', text: 'Báo cáo qua Zalo' }] }))
  expect(r.items.find((i) => i.id === 'km11')).toMatchObject({ exp: '2026-12-01', by: 'user:u1' })
  expect(r.forgotten).toEqual([expect.objectContaining({ id: 'q1', topic: 'cà phê sữa đá', by: 'user:u1' })])
  expect((await withTenant(app, u1, (tx) => readMemory(tx, master, p))).forgotten.map((f) => f.topic)).toEqual(['cà phê sữa đá'])
  // Chỉ đổi hạn: giữ người ghi nội dung.
  const r1 = await withTenant(app, u1, (tx) => writeMemory(tx, master, { ...p, by: 'user:u9', change: (items) => items.map((i) => (i.id === 'km11' ? { ...i, exp: '2026-12-05' } : i)) }))
  expect(r1.items.find((i) => i.id === 'km11')).toMatchObject({ exp: '2026-12-05', by: 'user:u1' })
  const many = Array.from({ length: 51 }, (_, i) => ({ id: `t${i}`, topic: `chủ đề ${i}` }))
  const r2 = await withTenant(app, u1, (tx) => writeMemory(tx, master, { ...p, by: 'user:u1', change: (items) => ({ items, forgotten: many }) }))
  expect(r2.forgotten).toHaveLength(50)
  expect(r2.forgotten[0]!.id).toBe('t1')
  const bad = await withTenant(app, u1, (tx) => writeMemory(tx, master, { ...p, by: 'user:u1', change: (items) => [...items, { id: 'xx', text: 'x', exp: '2026-13-01' }] })).catch((e) => e)
  expect(bad).toBeInstanceOf(MemoryError)
  expect(bad.code).toBe('INVALID')
  const longTopic = await withTenant(app, u1, (tx) => writeMemory(tx, master, { ...p, by: 'user:u1', change: (items) => ({ items, forgotten: [{ id: 'qq', topic: 'x'.repeat(101) }] }) })).catch((e) => e)
  expect(longTopic.code).toBe('INVALID')
})

test('bookTimezone: sổ riêng theo người của sổ, sổ chung theo chủ space, mặc định Asia/Ho_Chi_Minh', async () => {
  expect(await bookTimezone(sys, { spaceId: 's1', scope: 'bot', userId: 'u1' })).toBe('Asia/Ho_Chi_Minh')
  expect(await bookTimezone(sys, { spaceId: 's1', scope: 'bot', userId: 'u2' })).toBe('America/New_York')
  expect(await bookTimezone(sys, { spaceId: 's2', scope: 'shared' })).toBe('America/New_York')
  expect(await bookTimezone(sys, { spaceId: 's1', scope: 'shared' })).toBe('Asia/Ho_Chi_Minh')
})
