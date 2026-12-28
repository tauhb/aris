import { randomBytes } from 'node:crypto'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import {
  addChannelUsage, channelSpaceKey, channelUsageOf, createDb, dayStart, deleteGuestThreads, ensureGuestThread, localDay, newWrappedSpaceKey, openChannelCredential, openChannelText,
  runMigrations, schema, sealChannelCredential, sealChannelText, type Db,
} from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db
const ends: Array<() => Promise<void>> = []
beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); sys = s.db; ends.push(() => s.pool.end())
  await sys.insert(schema.user).values({ id: 'lan', name: 'Lan', email: 'lan@anphat.vn' })
  await sys.insert(schema.organization).values({ id: 'o1', name: 'An Phát', slug: 'an-phat' })
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Bán hàng', ownerId: 'lan' })
  await sys.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await sys.insert(schema.bot).values([{ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'lan', name: 'Tín' }, { id: 'b2', orgId: 'o1', spaceId: 's1', ownerId: 'lan', name: 'Hà' }])
  await sys.insert(schema.channel).values({ id: 'c1', orgId: 'o1', spaceId: 's1', ownerId: 'lan', kind: 'telegram', name: 'Shop', autoReplyStrangers: true, credential: sealChannelCredential(master, 'c1', { kind: 'telegram', token: 't', webhookSecret: 's' }) })
  await sys.insert(schema.channelContact).values({ id: 'k1', orgId: 'o1', channelId: 'c1', externalId: '1', displayName: 'Chị Hạnh' })
  await sys.insert(schema.channelThread).values([{ id: 't1', orgId: 'o1', channelId: 'c1', kind: 'direct', externalId: '1', contactId: 'k1' }, { id: 't2', orgId: 'o1', channelId: 'c1', kind: 'group', externalId: '-9' }])
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

test('credential mã hoá theo id kênh; id khác thì không mở được', () => {
  const s = sealChannelCredential(master, 'c1', { kind: 'telegram', token: '123:ABC', webhookSecret: 'w' })
  expect(s).not.toContain('123:ABC')
  expect(openChannelCredential(master, { id: 'c1', credential: s })).toEqual({ kind: 'telegram', token: '123:ABC', webhookSecret: 'w' })
  expect(() => openChannelCredential(master, { id: 'c2', credential: s })).toThrow()
})

test('chữ tin mã hoá bằng khoá space, AAD theo id tin', async () => {
  const key = await channelSpaceKey(sys, master, 's1')
  const s = sealChannelText(key, 'm1', 'cho chị hỏi giá')
  expect(openChannelText(key, 'm1', s)).toBe('cho chị hỏi giá')
  expect(() => openChannelText(key, 'm2', s)).toThrow()
})

test('usage cộng dồn theo giờ; riêng đếm theo khách, nhóm theo hội thoại', async () => {
  const at = new Date('2026-11-11T03:10:00Z')
  await addChannelUsage(sys, { orgId: 'o1', channelId: 'c1', threadId: 't1', contactId: 'k1', messages: 2, tokens: 900, at })
  await addChannelUsage(sys, { orgId: 'o1', channelId: 'c1', threadId: 't1', contactId: 'k1', messages: 1, tokens: 100, at })
  await addChannelUsage(sys, { orgId: 'o1', channelId: 'c1', threadId: 't2', contactId: null, messages: 4, tokens: 50, at })
  expect(await channelUsageOf(sys, { contactId: 'k1' }, new Date('2026-11-11T03:00:00Z'))).toEqual({ messages: 3, tokens: 1000 })
  expect(await channelUsageOf(sys, { threadId: 't2' }, new Date('2026-11-11T03:00:00Z'))).toEqual({ messages: 4, tokens: 50 })
  expect(await channelUsageOf(sys, { contactId: 'k1' }, new Date('2026-11-11T04:00:00Z'))).toEqual({ messages: 0, tokens: 0 })
})

test('mốc ngày theo múi giờ Việt Nam', () => {
  const now = new Date('2026-11-11T20:00:00Z') // 03:00 ngày 12/11 giờ Việt Nam
  expect(dayStart(now, 'Asia/Ho_Chi_Minh').toISOString()).toBe('2026-11-11T17:00:00.000Z')
  expect(localDay(now, 'Asia/Ho_Chi_Minh')).toBe('2026-11-12')
})

test('thread khách: cùng bot dùng lại, đổi bot thì thread mới và thread cũ bị xoá (run theo)', async () => {
  const a = await sys.transaction((tx) => ensureGuestThread(tx, { botId: 'b1', channelThreadId: 't1' }))
  const b = await sys.transaction((tx) => ensureGuestThread(tx, { botId: 'b1', channelThreadId: 't1' }))
  await sys.insert(schema.run).values({ id: 'r-old', orgId: 'o1', spaceId: 's1', threadId: a.thread.id, botId: 'b1', userId: null, trigger: 'channel', status: 'completed' })
  const c = await sys.transaction((tx) => ensureGuestThread(tx, { botId: 'b2', channelThreadId: 't1' }))
  expect(a.thread.kind).toBe('channel'); expect(b.thread.id).toBe(a.thread.id); expect(b.replaced).toBeNull(); expect(c.thread.id).not.toBe(a.thread.id)
  expect(c.replaced).toEqual({ botId: 'b1', threadId: a.thread.id })
  expect(await sys.select().from(schema.thread).where(eq(schema.thread.id, a.thread.id))).toHaveLength(0)
  expect(await sys.select().from(schema.run).where(eq(schema.run.id, 'r-old'))).toHaveLength(0)
})

test('xoá thread hệ thống của hội thoại kênh trước khi xoá hội thoại hay kênh: run theo, trả cặp (bot, thread)', async () => {
  await sys.insert(schema.channelThread).values({ id: 't3', orgId: 'o1', channelId: 'c1', kind: 'direct', externalId: '3' })
  const g = await sys.transaction((tx) => ensureGuestThread(tx, { botId: 'b1', channelThreadId: 't3' }))
  await sys.insert(schema.run).values({ id: 'r-3', orgId: 'o1', spaceId: 's1', threadId: g.thread.id, botId: 'b1', userId: null, trigger: 'channel', status: 'completed' })
  expect(await deleteGuestThreads(sys, { channelThreadId: 't3' })).toEqual([{ botId: 'b1', threadId: g.thread.id }])
  expect(await sys.select().from(schema.run).where(eq(schema.run.id, 'r-3'))).toHaveLength(0)
  // Cả kênh: mọi thread hệ thống của các hội thoại trong kênh.
  const t1 = (await sys.select().from(schema.channelThread).where(eq(schema.channelThread.id, 't1')))[0]!.arisThreadId!
  const refs = await deleteGuestThreads(sys, { channelId: 'c1' })
  expect(refs).toEqual([{ botId: 'b2', threadId: t1 }])
  expect(await sys.select().from(schema.thread).where(inArray(schema.thread.id, [t1, g.thread.id]))).toHaveLength(0)
})

test('mốc ngày đúng ngày đổi giờ (New York, 1/11/2026 lùi giờ)', () => {
  const now = new Date('2026-11-01T18:00:00Z') // 13:00 EST; 0 giờ là 04:00Z (EDT)
  expect(dayStart(now, 'America/New_York').toISOString()).toBe('2026-11-01T04:00:00.000Z')
  expect(dayStart(new Date('2026-11-02T10:00:00Z'), 'America/New_York').toISOString()).toBe('2026-11-02T05:00:00.000Z')
})

test('thread khách: bot khác space của kênh bị từ chối', async () => {
  await sys.insert(schema.space).values({ id: 's9', orgId: 'o1', name: 'Khác', ownerId: 'lan' })
  await sys.insert(schema.bot).values({ id: 'b9', orgId: 'o1', spaceId: 's9', ownerId: 'lan', name: 'Lạ' })
  await expect(sys.transaction((tx) => ensureGuestThread(tx, { botId: 'b9', channelThreadId: 't2' }))).rejects.toThrow(/space/)
})
