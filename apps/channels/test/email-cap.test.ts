import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { schema, sealChannelCredential } from '@aris/db'
import { mailCapReached } from '../src/adapters/email.ts'
import { type Harness, startHarness } from './harness.ts'

let h: Harness
beforeAll(async () => {
  h = await startHarness()
  await h.db.insert(schema.channel).values({ id: 'em1', orgId: 'o1', spaceId: 's1', ownerId: 'lan', kind: 'email', name: 'Hỗ trợ', defaultBotId: 'b1', autoReplyStrangers: true, batchSec: 0,
    credential: sealChannelCredential(h.master, 'em1', { kind: 'email', address: 'hotro@anphat.vn', username: 'hotro@anphat.vn', password: 'x', provider: 'other', imap: { host: 'x', port: 993, secure: 'tls' }, smtp: { host: 'x', port: 465, secure: 'tls' }, sentFolder: null }), externalRef: 'hotro@anphat.vn' })
})
afterAll(async () => { await h.close() })

/** Thả một thư khách vào kênh `ch`, rồi n tin bot đã gửi cách giờ hiện tại `ago` phút. */
async function seed(ch: string, addr: string, bots: number, agoMin: number) {
  await h.db.insert(schema.channelContact).values({ id: `k-${addr}`, orgId: 'o1', channelId: ch, externalId: addr, displayName: addr, state: 'allowed' }).onConflictDoNothing()
  const [k] = await h.db.select().from(schema.channelContact).where(eq(schema.channelContact.id, `k-${addr}`))
  await h.db.insert(schema.channelThread).values({ id: `t-${addr}`, orgId: 'o1', channelId: ch, kind: 'direct', externalId: addr, contactId: k!.id, botId: 'b1', state: 'bot', turnDueAt: h.now() })
  for (let i = 0; i < bots; i++) await h.db.insert(schema.channelMessage).values({ id: `m-${addr}-${i}`, orgId: 'o1', channelId: ch, threadId: `t-${addr}`, direction: 'out', sender: 'bot', seenByBot: true, createdAt: new Date(h.now().getTime() - agoMin * 60_000 + i) })
  await h.db.insert(schema.channelMessage).values({ id: `in-${addr}`, orgId: 'o1', channelId: ch, threadId: `t-${addr}`, direction: 'in', sender: 'contact', contactId: k!.id, mentionsBot: true, seenByBot: false, createdAt: new Date(h.now().getTime() - 1000) })
}

test('5 tin bot trong 60 phút: lượt thứ sáu không chạy, needs_human/mail_cap', async () => {
  await seed('em1', 'a@x.vn', 5, 30)
  const before = h.turns.length
  await h.turnWorker.tick()
  expect(h.turns.length).toBe(before)
  const [t] = await h.db.select().from(schema.channelThread).where(eq(schema.channelThread.id, 't-a@x.vn'))
  expect(t).toMatchObject({ state: 'needs_human' })
  const [ho] = await h.db.select().from(schema.channelHandoff).where(eq(schema.channelHandoff.threadId, 't-a@x.vn'))
  expect(ho).toMatchObject({ reason: 'mail_cap' })
})

test('tin thứ 5 cách 61 phút: chạy bình thường', async () => {
  await seed('em1', 'b@x.vn', 5, 61)
  const before = h.turns.length
  await h.turnWorker.tick()
  expect(h.turns.length).toBe(before + 1)
  expect(await mailCapReached(h.db, 't-b@x.vn', h.now())).toBe(false)
})

test('kênh không phải email không bị áp', async () => {
  await h.db.insert(schema.channelContact).values({ id: 'k-tg', orgId: 'o1', channelId: 'c1', externalId: '777', displayName: 'Khách', state: 'allowed' })
  await h.db.insert(schema.channelThread).values({ id: 't-tg', orgId: 'o1', channelId: 'c1', kind: 'direct', externalId: '777', contactId: 'k-tg', botId: 'b1', state: 'bot', turnDueAt: h.now() })
  for (let i = 0; i < 6; i++) await h.db.insert(schema.channelMessage).values({ id: `m-tg-${i}`, orgId: 'o1', channelId: 'c1', threadId: 't-tg', direction: 'out', sender: 'bot', seenByBot: true, createdAt: new Date(h.now().getTime() - 60_000 + i) })
  await h.db.insert(schema.channelMessage).values({ id: 'in-tg', orgId: 'o1', channelId: 'c1', threadId: 't-tg', direction: 'in', sender: 'contact', contactId: 'k-tg', mentionsBot: true, seenByBot: false, createdAt: new Date(h.now().getTime() - 1000) })
  const before = h.turns.length
  await h.turnWorker.tick()
  expect(h.turns.length).toBe(before + 1)
})
