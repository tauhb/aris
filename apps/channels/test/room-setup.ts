import { joinRoom, schema, sealChannelCredential } from '@aris/db'
import type { Harness } from './harness.ts'

export const G = '-100777'
/** Phòng "Khách sỉ An Phát": Mai (c2, @mai_anphat_bot) duyệt trước → bot chính; Tín (c1, @shop_anphat_bot của harness) vào sau. Trả id phòng. */
export async function seedRoom(h: Harness): Promise<string> {
  await h.db.insert(schema.bot).values({ id: 'b2', orgId: 'o1', spaceId: 's1', ownerId: 'lan', name: 'Mai' })
  await h.db.insert(schema.channel).values({ id: 'c2', orgId: 'o1', spaceId: 's1', ownerId: 'lan', kind: 'telegram', name: 'Mai An Phát', defaultBotId: 'b2', autoReplyStrangers: true,
    credential: sealChannelCredential(h.master, 'c2', { kind: 'telegram', token: '7000000002:AAE-gia-test-token-khong-dung-that-0002', webhookSecret: 's2' }), externalRef: '@mai_anphat_bot' })
  await h.db.insert(schema.channelThread).values([
    { id: 'gm', orgId: 'o1', channelId: 'c2', kind: 'group', externalId: G, title: 'Khách sỉ An Phát', botId: 'b2', state: 'bot', createdAt: new Date('2026-11-01T00:00:00Z') },
    { id: 'gt', orgId: 'o1', channelId: 'c1', kind: 'group', externalId: G, title: 'Khách sỉ An Phát', botId: 'b1', state: 'bot', createdAt: new Date('2026-11-02T00:00:00Z') },
  ])
  const r = await h.db.transaction((tx) => joinRoom(tx, { threadId: 'gm', audience: 'guest' }))
  await h.db.transaction((tx) => joinRoom(tx, { threadId: 'gt', audience: 'guest' }))
  return r!.roomId
}
