import { afterAll, beforeAll, expect, test } from 'vitest'
import { eq } from 'drizzle-orm'
import { schema, sealChannelCredential } from '@aris/db'
import { setupChannels } from './channels-setup.ts'

let s: Awaited<ReturnType<typeof setupChannels>>
beforeAll(async () => {
  s = await setupChannels()
  await s.api.deps.systemDb.insert(schema.channel).values({ id: 'cw', orgId: s.orgId, spaceId: s.spaceId, ownerId: s.lanId, kind: 'web_widget', autoReplyStrangers: true, name: 'Website an-phat.vn', defaultBotId: s.botId, publicKey: 'pk-test-1', externalRef: 'pk-test-1',
    credential: sealChannelCredential(s.api.deps.env.masterKey, 'cw', { kind: 'web_widget', signSecret: 'x' }), allowedOrigins: ['https://an-phat.vn'] })
  await s.api.deps.systemDb.insert(schema.channelMember).values({ channelId: 'cw', userId: s.minhId, orgId: s.orgId, addedBy: s.lanId })
})
afterAll(async () => { await s?.api.close() })

test('hội thoại widget trả contactInfo và lastPage; kênh khác trả null; chi tiết kênh có channelsPublicUrl', async () => {
  const sys = s.api.deps.systemDb
  await sys.insert(schema.channelContact).values({ id: 'kw', orgId: s.orgId, channelId: 'cw', externalId: 'v1', displayName: 'Nguyễn Thu', state: 'allowed', contactInfo: { name: 'Nguyễn Thu', phone: '0903 123 456' }, lastPage: 'https://an-phat.vn/may-loc/ap-900' })
  await sys.insert(schema.channelThread).values({ id: 'tw', orgId: s.orgId, channelId: 'cw', kind: 'direct', externalId: 'v1', contactId: 'kw', botId: s.botId, state: 'bot', lastMessageAt: new Date() })
  const d = await s.minh.channels.thread({ threadId: 'tw' })
  expect(d.channelKind).toBe('web_widget')
  expect(d.contactInfo).toEqual({ name: 'Nguyễn Thu', phone: '0903 123 456' })
  expect(d.lastPage).toBe('https://an-phat.vn/may-loc/ap-900')
  const det = await s.lan.channels.get({ channelId: 'cw' })
  expect(det.publicKey).toBe('pk-test-1')
  expect(det.channelsPublicUrl).toBe(s.api.deps.env.channelsPublicUrl ?? null)
  s.api.deps.env.channelsPublicUrl = 'https://kenh.example.vn'
  expect((await s.lan.channels.get({ channelId: 'cw' })).channelsPublicUrl).toBe('https://kenh.example.vn')
  // Kênh không phải widget: không lộ contactInfo/lastPage.
  await s.seedChannel('ct')
  await sys.insert(schema.channelContact).values({ id: 'kt', orgId: s.orgId, channelId: 'ct', externalId: 'x1', displayName: 'Khách Tele', state: 'allowed', contactInfo: { name: 'Lộ' }, lastPage: 'https://x.vn/' })
  await sys.insert(schema.channelThread).values({ id: 'tt', orgId: s.orgId, channelId: 'ct', kind: 'direct', externalId: 'x1', contactId: 'kt', botId: s.botId, state: 'bot', lastMessageAt: new Date() })
  await sys.insert(schema.channelMember).values({ channelId: 'ct', userId: s.minhId, orgId: s.orgId, addedBy: s.lanId })
  const t = await s.minh.channels.thread({ threadId: 'tt' })
  expect(t.contactInfo).toBeNull(); expect(t.lastPage).toBeNull()
})

test('hội thoại widget chưa có tin (mở phiên rồi chưa gõ): không hiện ở hộp thư, không tính chưa đọc; có tin thì hiện', async () => {
  const sys = s.api.deps.systemDb
  await sys.insert(schema.channelContact).values({ id: 'kw-empty', orgId: s.orgId, channelId: 'cw', externalId: 'v-empty', displayName: 'Khách web #e0e0', state: 'new' })
  await sys.insert(schema.channelThread).values({ id: 'tw-empty', orgId: s.orgId, channelId: 'cw', kind: 'direct', externalId: 'v-empty', contactId: 'kw-empty', botId: s.botId, state: 'bot', lastMessageAt: null })
  const before = await s.minh.channels.inbox({ filter: 'all' })
  expect(before.items.map((t) => t.id)).not.toContain('tw-empty')
  expect((await s.minh.channels.inbox({ filter: 'strangers' })).items.map((t) => t.id)).not.toContain('tw-empty')
  expect((await s.minh.channels.inbox({ filter: 'all', channelId: 'cw' })).items.map((t) => t.id)).not.toContain('tw-empty')
  const sum = await s.minh.channels.summary()
  // Mở thẳng theo id vẫn được.
  expect((await s.minh.channels.thread({ threadId: 'tw-empty' })).id).toBe('tw-empty')
  // Tin đầu tiên (ingest đặt last_message_at): hiện, chưa đọc.
  await sys.update(schema.channelThread).set({ lastMessageAt: new Date() }).where(eq(schema.channelThread.id, 'tw-empty'))
  const after = await s.minh.channels.inbox({ filter: 'all' })
  const row = after.items.find((t) => t.id === 'tw-empty')
  expect(row?.unread).toBe(true)
  expect(after.counts.all).toBe(before.counts.all + 1)
  expect((await s.minh.channels.summary()).unread).toBe(sum.unread + 1)
})
