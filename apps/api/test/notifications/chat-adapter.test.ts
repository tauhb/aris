// apps/api/test/notifications/chat-adapter.test.ts
import { randomBytes } from 'node:crypto'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { channelSpaceKey, createDb, newWrappedSpaceKey, openChannelText, runMigrations, sealChannelCredential, schema, type Db, type NotificationRow } from '@aris/db'
import { chatAdapter, type DeliveryItem } from '../../src/notifications/adapters.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db
const ends: Array<() => Promise<void>> = []
const now = new Date('2026-11-29T03:00:00Z')

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); sys = s.db; ends.push(() => s.pool.end())
  await sys.insert(schema.user).values(['u1', 'u2'].map((id) => ({ id, name: id, email: `${id}@x.vn`, emailVerified: true })))
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'S', ownerId: 'u1' })
  await sys.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await sys.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'admin' })
  const ch = (id: string, kind: 'telegram' | 'slack', status: string) => sys.insert(schema.channel).values({ id, orgId: 'o1', spaceId: 's1', ownerId: 'u1', kind, name: id, autoReplyStrangers: false, audience: 'member', status,
    credential: sealChannelCredential(master, id, kind === 'telegram' ? { kind: 'telegram', token: '1:T', webhookSecret: 'w' } : { kind: 'slack', botToken: 'xoxb-1-aaaaaaaaaaaa', appToken: 'xapp-1-bbbbbbbbbbbb' }), externalRef: id })
  await ch('tg', 'telegram', 'connected'); await ch('sl', 'slack', 'disconnected')
  // u1: Telegram (thread riêng externalId = id người dùng), Slack đã ngắt. u2: không nối gì.
  await sys.insert(schema.channelMemberLink).values([{ channelId: 'tg', externalUserId: '501', userId: 'u1', orgId: 'o1', email: '' }, { channelId: 'sl', externalUserId: 'U9', userId: 'u1', orgId: 'o1', email: '' }])
  await sys.insert(schema.channelContact).values([{ id: 'k1', orgId: 'o1', channelId: 'tg', externalId: '501', displayName: 'A' }, { id: 'k2', orgId: 'o1', channelId: 'sl', externalId: 'U9', displayName: 'A' }])
  await sys.insert(schema.channelThread).values([{ id: 't1', orgId: 'o1', channelId: 'tg', kind: 'direct', externalId: '501', contactId: 'k1' }, { id: 't2', orgId: 'o1', channelId: 'sl', kind: 'direct', externalId: 'D123', contactId: 'k2' }])
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })
beforeEach(async () => { await sys.delete(schema.channelMessage) })

const item = (userId: string, link: string | null = '/hom-nay'): DeliveryItem => ({
  deliveryId: 'd', email: null, emailVerified: false,
  notification: { id: 'n1', orgId: 'o1', userId, type: 'today.watch_urgent', severity: 'warning', title: 'Hợp đồng gấp', body: 'Hạn trong 3 giờ.', link, actions: [], data: {}, dedupeKey: 'k', createdAt: now, readAt: null, resolvedAt: null } as NotificationRow,
})

describe('chatAdapter', () => {
  const a = () => chatAdapter({ sys, master, baseUrl: 'https://aris.vn/', now: () => now })
  it('có link Telegram + thread riêng: ghi tin niêm phong và hàng đợi', async () => {
    expect(await a().deliver([item('u1')])).toEqual(['ok'])
    const [m] = await sys.select().from(schema.channelMessage)
    expect(m).toMatchObject({ channelId: 'tg', threadId: 't1', direction: 'out', sender: 'bot' })
    expect(m!.text).not.toContain('Hợp đồng')
    expect(openChannelText(await channelSpaceKey(sys, master, 's1'), m!.id, m!.text!)).toBe('Hợp đồng gấp\nHạn trong 3 giờ.\nhttps://aris.vn/hom-nay')
    const [o] = await sys.select().from(schema.channelOutbox).where(eq(schema.channelOutbox.messageId, m!.id))
    expect(o).toMatchObject({ state: 'queued', channelId: 'tg' })
  })
  it('không có link: drop; kênh ngắt bị bỏ', async () => {
    expect(await a().deliver([item('u2')])).toEqual(['drop'])
    expect(await sys.select().from(schema.channelMessage)).toHaveLength(0)
  })
  it('không link kèm khi thông báo không có link', async () => {
    await a().deliver([item('u1', null)])
    const [m] = await sys.select().from(schema.channelMessage)
    expect(openChannelText(await channelSpaceKey(sys, master, 's1'), m!.id, m!.text!)).toBe('Hợp đồng gấp\nHạn trong 3 giờ.')
  })
  it('kênh không có thread riêng thì bỏ kênh đó (drop nếu không còn kênh nào)', async () => {
    await sys.update(schema.channel).set({ status: 'connected' }).where(eq(schema.channel.id, 'sl'))
    await sys.delete(schema.channelThread).where(eq(schema.channelThread.id, 't2'))
    expect(await a().deliver([item('u1')])).toEqual(['ok'])
    expect((await sys.select().from(schema.channelMessage)).map((m) => m.channelId)).toEqual(['tg'])
  })
  it('M1: người đã rời space của kênh thì không nhận bản tin qua kênh đó (drop), dù link còn', async () => {
    await sys.delete(schema.spaceMember).where(eq(schema.spaceMember.userId, 'u1'))
    try {
      expect(await a().deliver([item('u1')])).toEqual(['drop'])
      expect(await sys.select().from(schema.channelMessage)).toHaveLength(0)
    } finally {
      await sys.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'admin' })
    }
  })
})
