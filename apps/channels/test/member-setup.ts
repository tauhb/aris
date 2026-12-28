import { schema, sealChannelCredential, sealChannelText, channelSpaceKey } from '@aris/db'
import { startFakeSlack, type FakeSlack } from '@aris/testkit'
import { makeAdapters } from '../src/adapters/index.ts'
import type { StoredCard } from '../src/member/cards.ts'
import { startHarness, type Harness } from './harness.ts'

/** Harness + Slack giả + kênh Slack `slm` ở chế độ Thành viên (bot b1). Thảo ở space s2 (không ở s1). Lan, Minh ở s1. */
export async function startMemberHarness(): Promise<{ h: Harness; sl: FakeSlack }> {
  const h = await startHarness()
  const sl = await startFakeSlack()
  h.d.adapters = makeAdapters({ master: h.master, telegramApiUrl: h.tg.url, publicUrl: 'http://127.0.0.1:1', slackApiUrl: sl.url, zalo: () => null })
  await h.db.insert(schema.user).values({ id: 'thao', name: 'Thảo', email: 'thao@anphat.vn' })
  await h.db.insert(schema.space).values({ id: 's2', orgId: 'o1', name: 'Kế toán', ownerId: 'thao' })
  await h.db.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'lan', orgId: 'o1', role: 'owner' }, { spaceId: 's1', userId: 'minh', orgId: 'o1' }, { spaceId: 's2', userId: 'thao', orgId: 'o1', role: 'owner' }])
  await h.db.insert(schema.channel).values({ id: 'slm', orgId: 'o1', spaceId: 's1', ownerId: 'lan', kind: 'slack', name: 'An Phát Team', defaultBotId: 'b1', autoReplyStrangers: false, audience: 'member',
    credential: sealChannelCredential(h.master, 'slm', { kind: 'slack', botToken: sl.botToken, appToken: sl.appToken }), externalRef: `${sl.teamId}:${sl.botUserId}` })
  sl.users.set('U-lan', { name: 'Lan', email: 'lan@anphat.vn' })
  sl.users.set('U-minh', { name: 'Minh', email: 'MINH@anphat.vn' })
  sl.users.set('U-thao', { name: 'Thảo', email: 'thao@anphat.vn' })
  sl.users.set('U-la', { name: 'Người lạ', email: 'la@ngoai.vn' })
  return { h, sl }
}

/** Thread riêng aris `th-<user>` (bot b1) + run, đủ cho FK channel_member_run. */
export async function seedRun(h: Harness, p: { runId: string; userId: string; botId: string }) {
  await h.db.insert(schema.thread).values({ id: `th-${p.userId}`, orgId: 'o1', spaceId: 's1', botId: p.botId, userId: p.userId, kind: 'bot' }).onConflictDoNothing()
  await h.db.insert(schema.run).values({ id: p.runId, orgId: 'o1', spaceId: 's1', threadId: `th-${p.userId}`, botId: p.botId, userId: p.userId, status: 'running' }).onConflictDoNothing()
  return `th-${p.userId}`
}

/** Tin thẻ đã gửi ra (tin ra, bot, có mã tin trên Slack) trong hội thoại `threadId` của kênh. */
export async function seedCardMessage(h: Harness, p: { channelId: string; threadId: string; runId: string; externalId: string; card: Omit<StoredCard, 'runId'> }) {
  const id = crypto.randomUUID()
  const key = await channelSpaceKey(h.db, h.master, 's1')
  await h.db.insert(schema.channelMessage).values({ id, orgId: 'o1', channelId: p.channelId, threadId: p.threadId, direction: 'out', sender: 'bot',
    text: sealChannelText(key, id, p.card.title), card: sealChannelText(key, id, JSON.stringify({ ...p.card, runId: p.runId })), externalId: p.externalId, createdAt: h.now() })
  return id
}
