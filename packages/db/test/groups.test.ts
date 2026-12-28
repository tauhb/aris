import { randomBytes } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { advanceReadSeq, archiveGroup, createDb, createGroup, GroupError, groupMembers, groupReadSeq, markGroupRead, memberSegment, newWrappedSpaceKey, runMigrations, schema, setMemberSegment, spacePeopleCount, updateGroup, withTenant, type Db } from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const a = createDb(t.ownerUrl), b = createDb(t.appUrl)
  sys = a.db; app = b.db; ends.push(() => a.pool.end(), () => b.pool.end())
  for (const u of ['u1', 'u2', 'u3']) await sys.insert(schema.user).values({ id: u, name: u, email: `${u}@x.vn` })
  for (const o of ['o1', 'o2']) await sys.insert(schema.organization).values({ id: o, name: o, slug: o })
  await sys.insert(schema.space).values([{ id: 's1', orgId: 'o1', name: 'A', ownerId: 'u1' }, { id: 's2', orgId: 'o1', name: 'B', ownerId: 'u1' }, { id: 's3', orgId: 'o2', name: 'C', ownerId: 'u3' }])
  await sys.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }, { spaceId: 's3', userId: 'u3', orgId: 'o2', role: 'owner' }])
  await sys.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  for (const [id, space] of [['b1', 's1'], ['b2', 's1'], ['b3', 's2']] as const) await sys.insert(schema.bot).values({ id, orgId: 'o1', spaceId: space, ownerId: 'u1', name: id })
  // Space riêng cho ca giới hạn số bot: 11 bot thật, không đụng seed của các ca khác.
  await sys.insert(schema.space).values({ id: 's4', orgId: 'o1', name: 'D', ownerId: 'u1' })
  await sys.insert(schema.bot).values(Array.from({ length: 11 }, (_, i) => ({ id: `m${i}`, orgId: 'o1', spaceId: 's4', ownerId: 'u1', name: `m${i}` })))
})
afterAll(async () => { for (const e of ends) await e(); await t.drop() })

test('tạo nhóm: thread kind group không có bot_id, bot đầu là bot chính, thứ tự giữ nguyên', async () => {
  const g = await sys.transaction((tx) => createGroup(tx, { orgId: 'o1', spaceId: 's1', name: 'Nhóm', createdBy: 'u1', botIds: ['b2', 'b1'] }))
  const [th] = await sys.select().from(schema.thread).where(eq(schema.thread.id, g.threadId))
  expect(th).toMatchObject({ kind: 'group', botId: null })
  const [row] = await sys.select().from(schema.botGroup).where(eq(schema.botGroup.id, g.groupId))
  expect(row?.mainBotId).toBe('b2')
  const members = await sys.select().from(schema.groupMember).where(eq(schema.groupMember.groupId, g.groupId))
  expect(members.sort((a, b) => a.position - b.position).map((m) => m.botId)).toEqual(['b2', 'b1'])
})

test('thread riêng vẫn mặc định kind bot', async () => {
  const [th] = await sys.insert(schema.thread).values({ orgId: 'o1', spaceId: 's1', botId: 'b1' }).returning()
  expect(th?.kind).toBe('bot')
})

test.each([
  ['dưới 2 bot', ['b1']],
  ['bot trùng', ['b1', 'b1']],
  ['bot khác space', ['b1', 'b3']],
])('từ chối: %s', async (_n, botIds) => {
  await expect(sys.transaction((tx) => createGroup(tx, { orgId: 'o1', spaceId: 's1', name: 'X', createdBy: 'u1', botIds }))).rejects.toBeInstanceOf(GroupError)
})

// 11 bot đều có thật và cùng space: chỉ giới hạn số lượng mới chặn được, nên thông điệp phải là thông điệp giới hạn chứ không phải "bot phải cùng space".
test('từ chối quá 10 bot dù cả 11 bot đều hợp lệ', async () => {
  const botIds = Array.from({ length: 11 }, (_, i) => `m${i}`)
  const err = await sys.transaction((tx) => createGroup(tx, { orgId: 'o1', spaceId: 's4', name: 'X', createdBy: 'u1', botIds })).catch((e: unknown) => e)
  expect(err).toBeInstanceOf(GroupError)
  expect((err as GroupError).message).toMatch(/Nhóm cần 2–10 bot/)
})

test('đúng 10 bot hợp lệ thì tạo được, đủ 10 thành viên theo thứ tự', async () => {
  const botIds = Array.from({ length: 10 }, (_, i) => `m${i}`)
  const g = await sys.transaction((tx) => createGroup(tx, { orgId: 'o1', spaceId: 's4', name: 'Mười', createdBy: 'u1', botIds }))
  const members = await sys.select().from(schema.groupMember).where(eq(schema.groupMember.groupId, g.groupId))
  expect(members.sort((a, b) => a.position - b.position).map((m) => m.botId)).toEqual(botIds)
})

test('segment theo từng cặp bot và nhóm, không đụng bot.segment', async () => {
  const g = await sys.transaction((tx) => createGroup(tx, { orgId: 'o1', spaceId: 's1', name: 'Y', createdBy: 'u1', botIds: ['b1', 'b2'] }))
  expect(await sys.transaction((tx) => memberSegment(tx, g.threadId, 'b1'))).toBe(1)
  await sys.transaction((tx) => setMemberSegment(tx, g.threadId, 'b1', 3))
  expect(await sys.transaction((tx) => memberSegment(tx, g.threadId, 'b1'))).toBe(3)
  expect(await sys.transaction((tx) => memberSegment(tx, g.threadId, 'b2'))).toBe(1)
  const [b] = await sys.select().from(schema.bot).where(eq(schema.bot.id, 'b1'))
  expect(b?.segment).toBe(1)
})

test('đếm người: chủ và thành viên, chủ không có dòng member vẫn tính', async () => {
  expect(await sys.transaction((tx) => spacePeopleCount(tx, 's1'))).toBe(1)
  expect(await sys.transaction((tx) => spacePeopleCount(tx, 's2'))).toBe(1)
  await sys.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u2', orgId: 'o1', role: 'member' })
  expect(await sys.transaction((tx) => spacePeopleCount(tx, 's1'))).toBe(2)
})

test('RLS: tổ chức khác không thấy nhóm', async () => {
  const seen = await withTenant(app, { userId: 'u3', orgId: 'o2' }, (tx) => tx.select().from(schema.botGroup))
  expect(seen).toEqual([])
})

test('memberSegment bỏ qua thành viên đã rời, setMemberSegment ném lỗi', async () => {
  const g = await sys.transaction((tx) => createGroup(tx, { orgId: 'o1', spaceId: 's1', name: 'Rời', createdBy: 'u1', botIds: ['b1', 'b2'] }))
  await sys.update(schema.groupMember).set({ removedAt: new Date() }).where(and(eq(schema.groupMember.groupId, g.groupId), eq(schema.groupMember.botId, 'b2')))
  await expect(sys.transaction((tx) => memberSegment(tx, g.threadId, 'b2'))).rejects.toBeInstanceOf(GroupError)
  await expect(sys.transaction((tx) => setMemberSegment(tx, g.threadId, 'b2', 3))).rejects.toBeInstanceOf(GroupError)
  await expect(sys.transaction((tx) => setMemberSegment(tx, g.threadId, 'không-có', 3))).rejects.toBeInstanceOf(GroupError)
})

test('đổi segment đưa read_seq về 0 để lần đọc sau là lần đầu', async () => {
  const g = await sys.transaction((tx) => createGroup(tx, { orgId: 'o1', spaceId: 's1', name: 'Xoay', createdBy: 'u1', botIds: ['b1', 'b2'] }))
  await sys.transaction((tx) => advanceReadSeq(tx, g.threadId, 'b1', 9))
  await sys.transaction((tx) => advanceReadSeq(tx, g.threadId, 'b1', 4))
  const before = await sys.transaction((tx) => groupMembers(tx, g.groupId))
  expect(before.find((m) => m.botId === 'b1')?.readSeq).toBe(9)
  await sys.transaction((tx) => setMemberSegment(tx, g.threadId, 'b1', 2))
  const after = await sys.transaction((tx) => groupMembers(tx, g.groupId))
  expect(after.find((m) => m.botId === 'b1')).toMatchObject({ readSeq: 0, segment: 2 })
})

test('createGroup và updateGroup từ chối bot chạy bằng CLI', async () => {
  await sys.insert(schema.bot).values({ id: 'cli', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'cli', engine: 'agent' })
  await expect(sys.transaction((tx) => createGroup(tx, { orgId: 'o1', spaceId: 's1', name: 'x', createdBy: 'u1', botIds: ['b1', 'cli'] }))).rejects.toThrow('CLI')
  const g = await sys.transaction((tx) => createGroup(tx, { orgId: 'o1', spaceId: 's1', name: 'y', createdBy: 'u1', botIds: ['b1', 'b2'] }))
  await expect(sys.transaction((tx) => updateGroup(tx, { groupId: g.groupId, addBotIds: ['cli'] }))).rejects.toThrow('CLI')
})

test('updateGroup: giữ 2 đến 10 bot, thêm lại bot đã rời, rời bot chính thì bot kế tiếp lên thay', async () => {
  await sys.insert(schema.bot).values({ id: 'b4', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'b4' })
  const g = await sys.transaction((tx) => createGroup(tx, { orgId: 'o1', spaceId: 's1', name: 'z', createdBy: 'u1', botIds: ['b1', 'b2', 'b4'] }))
  await expect(sys.transaction((tx) => updateGroup(tx, { groupId: g.groupId, removeBotIds: ['b1', 'b2'] }))).rejects.toThrow('2–10')
  expect(await sys.transaction((tx) => updateGroup(tx, { groupId: g.groupId, removeBotIds: ['b1'] }))).toEqual({ added: [], removed: ['b1'] })
  const [row] = await sys.select().from(schema.botGroup).where(eq(schema.botGroup.id, g.groupId))
  expect(row?.mainBotId).toBe('b2')
  expect(await sys.transaction((tx) => updateGroup(tx, { groupId: g.groupId, addBotIds: ['b1'] }))).toEqual({ added: ['b1'], removed: [] })
  expect((await sys.transaction((tx) => groupMembers(tx, g.groupId))).map((m) => m.botId)).toEqual(['b2', 'b4', 'b1'])
})

test('markGroupRead chỉ tiến, không lùi khi gọi với seq nhỏ hơn', async () => {
  const g = await sys.transaction((tx) => createGroup(tx, { orgId: 'o1', spaceId: 's1', name: 'Đọc', createdBy: 'u1', botIds: ['b1', 'b2'] }))
  expect(await sys.transaction((tx) => groupReadSeq(tx, 'u1', g.groupId))).toBe(0)
  await sys.transaction((tx) => markGroupRead(tx, { userId: 'u1', groupId: g.groupId, orgId: 'o1', spaceId: 's1', seq: 7 }))
  await sys.transaction((tx) => markGroupRead(tx, { userId: 'u1', groupId: g.groupId, orgId: 'o1', spaceId: 's1', seq: 3 }))
  expect(await sys.transaction((tx) => groupReadSeq(tx, 'u1', g.groupId))).toBe(7)
  expect(await sys.transaction((tx) => groupReadSeq(tx, 'u2', g.groupId))).toBe(0)
})

test('RLS: người khác không thấy mốc đã đọc của mình', async () => {
  const g = await sys.transaction((tx) => createGroup(tx, { orgId: 'o1', spaceId: 's1', name: 'Riêng', createdBy: 'u1', botIds: ['b1', 'b2'] }))
  await sys.transaction((tx) => markGroupRead(tx, { userId: 'u1', groupId: g.groupId, orgId: 'o1', spaceId: 's1', seq: 5 }))
  const other = await withTenant(app, { orgId: 'o2', userId: 'u3' }, (tx) => tx.select().from(schema.groupUserState))
  expect(other).toEqual([])
  const mine = await withTenant(app, { orgId: 'o1', userId: 'u1' }, (tx) => groupReadSeq(tx, 'u1', g.groupId))
  expect(mine).toBe(5)
  // Cùng tổ chức, cùng space nhưng người khác: chỉ thấy hàng của chính mình (vế user_id của policy).
  await sys.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u2', orgId: 'o1', role: 'member' }).onConflictDoNothing()
  const peer = await withTenant(app, { orgId: 'o1', userId: 'u2' }, (tx) => tx.select().from(schema.groupUserState).where(eq(schema.groupUserState.groupId, g.groupId)))
  expect(peer).toEqual([])
  expect(await withTenant(app, { orgId: 'o1', userId: 'u2' }, (tx) => groupReadSeq(tx, 'u1', g.groupId))).toBe(0)
  await withTenant(app, { orgId: 'o1', userId: 'u2' }, (tx) => markGroupRead(tx, { userId: 'u2', groupId: g.groupId, orgId: 'o1', spaceId: 's1', seq: 2 }))
  const seenByU2 = await withTenant(app, { orgId: 'o1', userId: 'u2' }, (tx) => tx.select().from(schema.groupUserState).where(eq(schema.groupUserState.groupId, g.groupId)))
  expect(seenByU2.map((r) => [r.userId, r.lastReadSeq])).toEqual([['u2', 2]])
  // Ghi hộ người khác bị chặn bởi WITH CHECK.
  await expect(withTenant(app, { orgId: 'o1', userId: 'u2' }, (tx) => markGroupRead(tx, { userId: 'u1', groupId: g.groupId, orgId: 'o1', spaceId: 's1', seq: 9 }))).rejects.toThrow()
  expect(await sys.transaction((tx) => groupReadSeq(tx, 'u1', g.groupId))).toBe(5)
})

test('archiveGroup đặt archivedAt và trả đủ thành viên chưa rời', async () => {
  await sys.insert(schema.bot).values({ id: 'b5', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'b5' })
  const g = await sys.transaction((tx) => createGroup(tx, { orgId: 'o1', spaceId: 's1', name: 'Lưu', createdBy: 'u1', botIds: ['b1', 'b2', 'b5'] }))
  await sys.transaction((tx) => updateGroup(tx, { groupId: g.groupId, removeBotIds: ['b2'] }))
  expect((await sys.transaction((tx) => archiveGroup(tx, g.groupId))).sort()).toEqual(['b1', 'b5'])
  const [row] = await sys.select().from(schema.botGroup).where(eq(schema.botGroup.id, g.groupId))
  expect(row?.archivedAt).toBeInstanceOf(Date)
})

test('đổi tự trả lời của một thành viên', async () => {
  const g = await sys.transaction((tx) => createGroup(tx, { orgId: 'o1', spaceId: 's1', name: 'Cờ', createdBy: 'u1', botIds: ['b1', 'b2'] }))
  await sys.transaction((tx) => updateGroup(tx, { groupId: g.groupId, autoReply: { botId: 'b2', on: false } }))
  expect((await sys.transaction((tx) => groupMembers(tx, g.groupId))).map((m) => m.autoReply)).toEqual([true, false])
  await expect(sys.transaction((tx) => updateGroup(tx, { groupId: g.groupId, autoReply: { botId: 'b3', on: false } }))).rejects.toThrow('không ở trong nhóm')
})

test('bot tắt tự trả lời rời nhóm rồi vào lại thì bật lại', async () => {
  const g = await sys.transaction((tx) => createGroup(tx, { orgId: 'o1', spaceId: 's1', name: 'Vào lại', createdBy: 'u1', botIds: ['b1', 'b2', 'b4'] }))
  await sys.transaction((tx) => updateGroup(tx, { groupId: g.groupId, autoReply: { botId: 'b2', on: false } }))
  await sys.transaction((tx) => updateGroup(tx, { groupId: g.groupId, removeBotIds: ['b2'] }))
  await sys.transaction((tx) => updateGroup(tx, { groupId: g.groupId, addBotIds: ['b2'] }))
  expect((await sys.transaction((tx) => groupMembers(tx, g.groupId))).map((m) => [m.botId, m.autoReply])).toEqual([['b1', true], ['b4', true], ['b2', true]])
})
