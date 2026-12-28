// NC19 Task 14: queueChannelText ghi tin ra y như insertMessage + enqueue của apps/channels.
import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { channelSpaceKey, createDb, insertChannelMessage, newWrappedSpaceKey, openChannelText, queueChannelText, runMigrations, schema, sealChannelCredential, type Db } from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, end: () => Promise<void>
const at = new Date('2026-12-01T09:00:00Z')

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); sys = s.db; end = () => s.pool.end()
  await sys.insert(schema.user).values({ id: 'lan', name: 'Lan', email: 'lan@anphat.vn' })
  await sys.insert(schema.organization).values({ id: 'o1', name: 'An Phát', slug: 'an-phat' })
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Bán hàng', ownerId: 'lan' })
  await sys.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await sys.insert(schema.channel).values([
    { id: 'c1', orgId: 'o1', spaceId: 's1', ownerId: 'lan', kind: 'telegram', name: 'Shop', autoReplyStrangers: true, credential: sealChannelCredential(master, 'c1', { kind: 'telegram', token: 't', webhookSecret: 's' }) },
    { id: 'c2', orgId: 'o1', spaceId: 's1', ownerId: 'lan', kind: 'telegram', name: 'Khác', autoReplyStrangers: true, credential: sealChannelCredential(master, 'c2', { kind: 'telegram', token: 't2', webhookSecret: 's2' }) },
  ])
  await sys.insert(schema.channelRoom).values({ id: 'r1', orgId: 'o1', spaceId: 's1', platform: 'telegram', externalId: '-100', audience: 'guest', title: 'Nhóm' })
  await sys.insert(schema.channelThread).values([{ id: 'tr', orgId: 'o1', channelId: 'c1', kind: 'group', externalId: '-100', roomId: 'r1' }, { id: 't1', orgId: 'o1', channelId: 'c1', kind: 'direct', externalId: '1' }, { id: 't2', orgId: 'o1', channelId: 'c2', kind: 'direct', externalId: '2' }])
})
afterAll(async () => { await end?.(); await t?.drop() })

test('queueChannelText ghi tin out/bot mã hoá theo khoá space và một dòng outbox', async () => {
  const id = await sys.transaction((tx) => queueChannelText(tx, master, { channelId: 'c1', threadId: 't1', text: 'Chào chị Hạnh', at }))
  const [m] = await sys.select().from(schema.channelMessage).where(eq(schema.channelMessage.id, id))
  expect(m).toMatchObject({ orgId: 'o1', channelId: 'c1', threadId: 't1', direction: 'out', sender: 'bot', seenByBot: true, draft: false, contactId: null, runId: null })
  expect(m!.createdAt).toEqual(at)
  expect(m!.text).not.toContain('Chào')
  expect(openChannelText(await channelSpaceKey(sys, master, 's1'), id, m!.text!)).toBe('Chào chị Hạnh')
  const ob = await sys.select().from(schema.channelOutbox).where(eq(schema.channelOutbox.messageId, id))
  expect(ob).toHaveLength(1)
  expect(ob[0]).toMatchObject({ orgId: 'o1', channelId: 'c1', nextAt: at })
})

test('khớp với insertChannelMessage cũ: cùng các cột (trừ mã và chữ mã hoá)', async () => {
  const ch = { id: 'c1', orgId: 'o1', spaceId: 's1' }
  const viaOld = (await sys.transaction((tx) => insertChannelMessage(tx, master, { ch, threadId: 't1', direction: 'out', sender: 'bot', text: 'x', seenByBot: true, at })))!
  const viaNew = await sys.transaction((tx) => queueChannelText(tx, master, { channelId: 'c1', threadId: 't1', text: 'x', at }))
  const strip = (r: Record<string, unknown>) => { const { id: _i, text: _t, ...rest } = r; return rest }
  const [a] = await sys.select().from(schema.channelMessage).where(eq(schema.channelMessage.id, viaOld))
  const [b] = await sys.select().from(schema.channelMessage).where(eq(schema.channelMessage.id, viaNew))
  expect(strip(b!)).toEqual(strip(a!))
})

test('cuộc trò chuyện không thuộc kênh hoặc kênh không có → ném lỗi, không ghi gì', async () => {
  await expect(sys.transaction((tx) => queueChannelText(tx, master, { channelId: 'c1', threadId: 't2', text: 'x', at }))).rejects.toThrow()
  await expect(sys.transaction((tx) => queueChannelText(tx, master, { channelId: 'zzz', threadId: 't1', text: 'x', at }))).rejects.toThrow()
  expect(await sys.select().from(schema.channelMessage).where(eq(schema.channelMessage.threadId, 't2'))).toHaveLength(0)
})

test('hội thoại nhóm thuộc phòng: tin mang room_id như tin bot trong turns.ts', async () => {
  const id = await sys.transaction((tx) => queueChannelText(tx, master, { channelId: 'c1', threadId: 'tr', text: 'Chào cả nhóm', at }))
  const [m] = await sys.select().from(schema.channelMessage).where(eq(schema.channelMessage.id, id))
  expect(m!.roomId).toBe('r1')
  const [d] = await sys.select().from(schema.channelMessage).where(eq(schema.channelMessage.id, await sys.transaction((tx) => queueChannelText(tx, master, { channelId: 'c1', threadId: 't1', text: 'riêng', at }))))
  expect(d!.roomId).toBeNull()
})

test('draft: ghi tin draft, không vào outbox', async () => {
  const id = await sys.transaction((tx) => queueChannelText(tx, master, { channelId: 'c1', threadId: 't1', text: 'Chờ duyệt', at, draft: true }))
  const [m] = await sys.select().from(schema.channelMessage).where(eq(schema.channelMessage.id, id))
  expect(m).toMatchObject({ draft: true, direction: 'out', sender: 'bot' })
  expect(await sys.select().from(schema.channelOutbox).where(eq(schema.channelOutbox.messageId, id))).toHaveLength(0)
})

test('đọc lại room_id sau khi khoá phòng: thread rời phòng trong lúc chờ khoá thì tin không mang phòng cũ', async () => {
  await sys.insert(schema.channelThread).values({ id: 'tr2', orgId: 'o1', channelId: 'c1', kind: 'group', externalId: '-101', roomId: 'r1' })
  let release!: () => void
  const held = new Promise<void>((r) => { release = r })
  let locked!: () => void
  const gotLock = new Promise<void>((r) => { locked = r })
  const holder = sys.transaction(async (tx) => {
    await tx.select({ id: schema.channelRoom.id }).from(schema.channelRoom).where(eq(schema.channelRoom.id, 'r1')).for('update')
    locked(); await held
    await tx.update(schema.channelThread).set({ roomId: null }).where(eq(schema.channelThread.id, 'tr2'))
  })
  await gotLock
  const q = sys.transaction((tx) => queueChannelText(tx, master, { channelId: 'c1', threadId: 'tr2', text: 'rời phòng', at }))
  await new Promise((r) => setTimeout(r, 300))
  release(); await holder
  const [m] = await sys.select().from(schema.channelMessage).where(eq(schema.channelMessage.id, await q))
  expect(m!.roomId).toBeNull()
})
