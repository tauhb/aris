import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { schema } from '@aris/db'
import { ingest } from '../src/ingest.ts'
import type { InboundEvent } from '../src/adapters/types.ts'
import type { Harness } from './harness.ts'
import { startHarness } from './harness.ts'
import { seedRun, startMemberHarness } from './member-setup.ts'

type Reaction = Extract<InboundEvent, { type: 'reaction' }>
let h: Harness
beforeAll(async () => { h = await startHarness() })
afterAll(async () => { await h.close() })

const rating = (p: Partial<Omit<Reaction, 'type'>> & { externalMessageId: string; emoji: string; added: boolean }, chat = '700'): Reaction =>
  ({ type: 'reaction', platform: 'telegram', thread: { kind: 'direct', externalId: chat }, from: { externalId: chat, name: 'Khách' }, at: h.now(), ...p })
const rows = () => h.db.select().from(schema.botRating)

/** Tin bot đã gửi ra trong hội thoại `chat` (dựng thẳng: hội thoại và liên hệ có từ h.dm). */
async function botMsg(chat: string, externalId: string, o: { sender?: 'bot' | 'staff'; partsIds?: string } = {}) {
  await h.dm(chat, 'Khách', 'chào shop')
  const th = await h.thread(chat)
  await h.db.update(schema.channelThread).set({ botId: 'b1' }).where(eq(schema.channelThread.id, th.id))
  const id = crypto.randomUUID()
  await h.db.insert(schema.channelMessage).values({ id, orgId: 'o1', channelId: 'c1', threadId: th.id, direction: 'out', sender: o.sender ?? 'bot', externalId, createdAt: h.now() })
  if (o.partsIds) await h.db.insert(schema.channelOutbox).values({ messageId: id, orgId: 'o1', channelId: 'c1', state: 'queued', partsIds: o.partsIds, nextAt: h.now() } as never)
  return id
}

test('Telegram: khách thả 👍 lên tin bot → rating +1 surface telegram; gửi lại cùng sự kiện vẫn một dòng', async () => {
  const id = await botMsg('700', 'tg-1')
  const ev = rating({ externalMessageId: 'tg-1', emoji: '👍', added: true })
  expect(await ingest(h.d, 'c1', ev)).toBe('rated')
  expect(await ingest(h.d, 'c1', ev)).toBe('rated')
  const r = await rows()
  expect(r).toHaveLength(1)
  expect(r[0]).toMatchObject({ channelMessageId: id, value: 1, surface: 'telegram', botId: 'b1' })
  expect(r[0]!.rater).toMatch(/^contact:/)
})

test('thả 👎 sau 👍 rồi gỡ 👍 → còn -1; gỡ 👎 → hết; gỡ khi chưa có → không làm gì', async () => {
  const id = await botMsg('701', 'tg-2')
  const at = (emoji: string, added: boolean) => ingest(h.d, 'c1', rating({ externalMessageId: 'tg-2', emoji, added }, '701'))
  const mine = async () => (await rows()).filter((x) => x.channelMessageId === id)
  await at('👍', true); await at('👎', true)
  expect(await mine()).toMatchObject([{ value: -1 }])
  await at('👍', false)
  expect(await mine()).toMatchObject([{ value: -1 }])
  await at('👎', false)
  expect(await mine()).toHaveLength(0)
  await at('👎', false)
  expect(await mine()).toHaveLength(0)
})

test('mã tin chỉ khớp nguyên mã hoặc một phần theo dấu cách: "12" không khớp "123"; cùng mã ở kênh khác không khớp', async () => {
  const id = await botMsg('705', '123')
  const n = (await rows()).length
  expect(await ingest(h.d, 'c1', rating({ externalMessageId: '12', emoji: '👍', added: true }, '705'))).toBe('ignored')
  expect(await rows()).toHaveLength(n)
  // Kênh c2 có hội thoại và liên hệ cùng mã nhưng không có tin bot nào mang mã '123': thả ở c2 không chạm tin của c1.
  await h.db.insert(schema.channel).values({ id: 'c2', orgId: 'o1', spaceId: 's1', ownerId: 'lan', kind: 'telegram', name: 'Kênh hai', defaultBotId: 'b1', autoReplyStrangers: true, credential: 'x', externalRef: '@k2_bot' })
  await h.db.insert(schema.channelThread).values({ orgId: 'o1', channelId: 'c2', kind: 'direct', externalId: '705', state: 'bot', botId: 'b1', lastMessageAt: h.now() })
  await h.db.insert(schema.channelContact).values({ orgId: 'o1', channelId: 'c2', externalId: '705', displayName: 'Khách' })
  expect(await ingest(h.d, 'c2', rating({ externalMessageId: '123', emoji: '👍', added: true }, '705'))).toBe('ignored')
  expect((await rows()).filter((x) => x.channelMessageId === id)).toHaveLength(0)
})

test('emoji khác, tin của người trực, người chưa từng nhắn, tin không có: bỏ qua', async () => {
  const n = (await rows()).length
  await botMsg('702', 'tg-3')
  await botMsg('703', 'tg-4', { sender: 'staff' })
  expect(await ingest(h.d, 'c1', rating({ externalMessageId: 'tg-3', emoji: '🤔', added: true }, '702'))).toBe('ignored')
  expect(await ingest(h.d, 'c1', rating({ externalMessageId: 'tg-4', emoji: '👍', added: true }, '703'))).toBe('ignored')
  expect(await ingest(h.d, 'c1', rating({ externalMessageId: 'tg-3', emoji: '👍', added: true, from: { externalId: '999', name: 'Lạ' } }, '702'))).toBe('ignored')
  expect(await ingest(h.d, 'c1', rating({ externalMessageId: 'khong-co', emoji: '👍', added: true }, '702'))).toBe('ignored')
  expect(await h.db.select().from(schema.channelContact).where(eq(schema.channelContact.externalId, '999'))).toHaveLength(0)
  expect(await rows()).toHaveLength(n)
})

test('liên hệ đã bị chặn: cảm xúc bị bỏ qua, không ghi đánh giá', async () => {
  const n = (await rows()).length
  await botMsg('799', 'tg-5')
  await h.db.update(schema.channelContact).set({ state: 'blocked' }).where(eq(schema.channelContact.externalId, '799'))
  expect(await ingest(h.d, 'c1', rating({ externalMessageId: 'tg-5', emoji: '👍', added: true }, '799'))).toBe('ignored')
  expect(await rows()).toHaveLength(n)
})

test('tin nhiều phần: thả lên phần giữa (mã trong parts_ids) vẫn khớp; Lark không có thread tra theo mã tin', async () => {
  const id = await botMsg('704', 'p3', { partsIds: 'p1 p2 p3' })
  expect(await ingest(h.d, 'c1', rating({ externalMessageId: 'p2', emoji: '❤️', added: true }, '704'))).toBe('rated')
  expect((await rows()).find((x) => x.channelMessageId === id)).toMatchObject({ value: 1 })
  const { thread: _t, ...noThread } = rating({ externalMessageId: 'p3', emoji: 'ThumbsDown', added: true, platform: 'lark' }, '704')
  expect(await ingest(h.d, 'c1', noThread as Reaction)).toBe('rated')
  expect((await rows()).find((x) => x.channelMessageId === id)).toMatchObject({ value: -1, surface: 'lark' })
})

test('Thành viên Slack: người đã liên kết → rating user:<id> trên tin Aris cuối của run; gỡ theo quy tắc emoji sau cùng', async () => {
  const { h: mh, sl } = await startMemberHarness()
  try {
    await mh.db.insert(schema.channelMemberLink).values({ channelId: 'slm', externalUserId: 'U-minh', userId: 'minh', orgId: 'o1', email: 'minh@anphat.vn' })
    const arisThread = await seedRun(mh, { runId: 'r1', userId: 'minh', botId: 'b1' })
    await mh.db.insert(schema.message).values([
      { id: 'am-1', orgId: 'o1', spaceId: 's1', threadId: arisThread, seq: 1, role: 'bot', blocks: '[]', runId: 'r1' },
      { id: 'am-2', orgId: 'o1', spaceId: 's1', threadId: arisThread, seq: 2, role: 'bot', blocks: '[]', runId: 'r1' },
    ])
    const [dm] = await mh.db.insert(schema.channelThread).values({ orgId: 'o1', channelId: 'slm', kind: 'direct', externalId: 'D-minh', state: 'bot', lastMessageAt: mh.now() }).returning()
    await mh.db.insert(schema.channelMemberRun).values({ runId: 'r1', orgId: 'o1', channelId: 'slm', channelThreadId: dm!.id, userId: 'minh', externalUserId: 'U-minh', arisThreadId: arisThread, botId: 'b1', afterSeq: 0, createdAt: mh.now() })
    await mh.db.insert(schema.channelMessage).values({ id: 'cm-1', orgId: 'o1', channelId: 'slm', threadId: dm!.id, direction: 'out', sender: 'bot', externalId: '1700.01', runId: 'r1', createdAt: mh.now() })
    const ev = (emoji: string, added: boolean, from = 'U-minh'): Reaction => ({ type: 'reaction', platform: 'slack', thread: { kind: 'direct', externalId: 'D-minh' }, externalMessageId: '1700.01', emoji, added, from: { externalId: from, name: 'x' }, at: mh.now() })
    const all = () => mh.db.select().from(schema.botRating)
    expect(await ingest(mh.d, 'slm', ev('+1', true))).toBe('rated')
    expect(await ingest(mh.d, 'slm', ev('+1', true))).toBe('rated')
    expect(await all()).toHaveLength(1)
    expect((await all())[0]).toMatchObject({ messageId: 'am-2', channelMessageId: null, rater: 'user:minh', userId: 'minh', value: 1, surface: 'slack', runId: 'r1' })
    await ingest(mh.d, 'slm', ev('-1', false))
    expect(await all()).toHaveLength(1)
    await ingest(mh.d, 'slm', ev('+1', false))
    expect(await all()).toHaveLength(0)
    // Người chưa liên kết và chưa từng nhắn: bỏ.
    expect(await ingest(mh.d, 'slm', ev('+1', true, 'U-la'))).toBe('ignored')
    expect(await all()).toHaveLength(0)
  } finally { await mh.close(); await sl.close() }
})
