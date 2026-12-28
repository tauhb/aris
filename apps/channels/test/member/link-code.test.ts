import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { LINK_HOWTO, LINK_OK } from '@aris/contracts/channels'
import { issueLinkCode, schema } from '@aris/db'
import { ingest } from '../../src/ingest.ts'
import { cardOut } from '../../src/member/cards.ts'
import type { MemberSendP } from '../../src/member/api.ts'
import type { Harness } from '../harness.ts'
import { seedRun, startMemberHarness } from '../member-setup.ts'

let h: Harness
const sent: MemberSendP[] = []
let n = 1
const flush = async () => { while (await h.outbox.tick()) { /* gửi hết */ } }
const texts = () => h.tg.sent.filter((s) => s.method === 'sendMessage').map((s) => s.text)
const say = (text: string, o: { group?: boolean; from?: string; catchUp?: boolean } = {}) => ingest(h.d, 'c1', { type: 'message', message: {
  thread: { kind: o.group ? 'group' : 'direct', externalId: o.group ? '-100' : (o.from ?? '555') }, from: { externalId: o.from ?? '555', name: 'Minh' }, externalId: `m${n++}`, text, mentionsBot: true, at: h.now(), ...(o.catchUp ? { catchUp: true } : {}) } })
const code = async () => (await issueLinkCode(h.db, { orgId: 'o1', channelId: 'c1', userId: 'minh', now: h.now() })).code

beforeAll(async () => {
  ({ h } = await startMemberHarness())
  await h.db.update(schema.user).set({ name: 'Minh Trần' }).where(eq(schema.user.id, 'minh'))
  await h.db.update(schema.channel).set({ audience: 'member' }).where(eq(schema.channel.id, 'c1'))
  h.d.member = { send: async (p) => { sent.push(p); await seedRun(h, { runId: 'r1', userId: p.userId, botId: 'b1' }); return { threadId: 'th-minh', runId: 'r1', messageId: 'x', eventSeq: 1, botId: 'b1', duplicate: false } }, async answer() {}, async session() { return { text: '' } } }
})
afterAll(async () => { await h.close() })

test('người lạ nhắn "xin chào": bot gửi LINK_HOWTO (một lần mỗi giờ), không gọi API thành viên', async () => {
  expect(await say('xin chào')).toBe('stranger'); await flush()
  expect(texts()).toEqual([LINK_HOWTO])
  await say('alo'); await flush()
  expect(texts()).toEqual([LINK_HOWTO])
  expect(sent).toEqual([])
})

test('tin nhóm Telegram Thành viên: bỏ im lặng', async () => {
  expect(await say('xin chào cả nhà', { group: true })).toBe('ignored'); await flush()
  expect(texts()).toEqual([LINK_HOWTO])
  expect(await h.db.select().from(schema.channelThread).where(eq(schema.channelThread.externalId, '-100'))).toEqual([])
})

test('nhắn đúng mã: nối, báo LINK_OK(tên), không chạy lượt; tin kế gọi API đúng userId', async () => {
  const c = await code()
  expect(await say(c)).toBe('stranger'); await flush()
  expect(texts().at(-1)).toBe(LINK_OK('Minh Trần'))
  expect(await h.db.select().from(schema.channelMemberLink)).toEqual([expect.objectContaining({ channelId: 'c1', externalUserId: '555', userId: 'minh', email: '' })])
  expect(sent).toEqual([])
  expect(await say('tóm tắt giúp tôi')).toBe('scheduled')
  expect(sent).toEqual([expect.objectContaining({ channelId: 'c1', externalUserId: '555', userId: 'minh', text: 'tóm tắt giúp tôi', via: 'telegram' })])
})

test('5 mã sai rồi mã đúng: không nối, tin thứ 6 không có trả lời', async () => {
  h.advance(7_200_000)
  for (let i = 0; i < 5; i++) { await say('00000' + i, { from: '777' }); await flush() }
  const before = texts().length
  const c = await code()
  expect(await say(c, { from: '777' })).toBe('stranger'); await flush()
  expect(texts().length).toBe(before)
  expect(await h.db.select().from(schema.channelMemberLink).where(eq(schema.channelMemberLink.externalUserId, '777'))).toEqual([])
})

test('relay thẻ trên Telegram: chữ thẻ kèm link mở Aris', async () => {
  const out = cardOut({ botId: 'b1', cardId: 'k', cardKind: 'approval', title: 'Tín muốn chạy x', body: 'chi tiết', state: 'waiting' }, 'm1', 'http://localhost:5190')
  const { TelegramAdapter } = await import('../../src/adapters/telegram.ts')
  const ad = new TelegramAdapter({ token: h.tg.token, apiUrl: h.tg.url, webhookUrl: 'http://127.0.0.1:1/hook/telegram/c1', webhookSecret: 's' })
  await ad.send({ kind: 'direct', externalId: '555' }, { card: out })
  expect(texts().at(-1)).toBe('Tín muốn chạy x\nchi tiết\nMở Aris để trả lời: http://localhost:5190/app/b1')
})

test('M6: tin 6 số phát lại khi lấy bù (catchUp) không đổi mã, không tính lần dò, không hướng dẫn; tin mới sau đó vẫn nối được', async () => {
  const c = await code()
  const before = texts().length
  expect(await say(c, { from: '888', catchUp: true })).toBe('stranger'); await flush()
  expect(texts().length).toBe(before)
  expect(await h.db.select().from(schema.channelMemberLink).where(eq(schema.channelMemberLink.externalUserId, '888'))).toEqual([])
  expect(await h.db.select().from(schema.channelLinkFail).where(eq(schema.channelLinkFail.externalUserId, '888'))).toEqual([])
  expect(await say(c, { from: '888' })).toBe('stranger'); await flush()
  expect(texts().at(-1)).toBe(LINK_OK('Minh Trần'))
})

test('M1: người đã rời space của kênh thì liên kết bị xoá và tin của họ bị coi như người lạ', async () => {
  const [ch] = await h.db.select().from(schema.channel).where(eq(schema.channel.id, 'c1'))
  const [mem] = await h.db.select().from(schema.spaceMember).where(eq(schema.spaceMember.userId, 'minh'))
  expect(mem?.spaceId).toBe(ch!.spaceId)
  await h.db.delete(schema.spaceMember).where(eq(schema.spaceMember.userId, 'minh'))
  const sentBefore = sent.length
  expect(await say('tin sau khi rời', { from: '888' })).toBe('stranger'); await flush()
  expect(sent.length).toBe(sentBefore)
  expect(await h.db.select().from(schema.channelMemberLink).where(eq(schema.channelMemberLink.userId, 'minh'))).toEqual([])
  await h.db.insert(schema.spaceMember).values(mem!)
})
