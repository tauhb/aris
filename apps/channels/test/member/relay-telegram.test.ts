import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { appendEvent, schema, type ProductEvent } from '@aris/db'
import { MemberRelay } from '../../src/member/relay.ts'
import type { Harness } from '../harness.ts'
import { seedRun, startMemberHarness } from '../member-setup.ts'

let h: Harness, relay: MemberRelay, dmId: string
let seq = 1
const bot = (blocks: Array<Record<string, unknown>>) => ({ id: `am-${seq++}`, seq, role: 'bot' as const, blocks: blocks as never, runId: 'r1', createdAt: h.now(), replyToId: null, reactions: [], authorId: null, via: null })
const ev = (message: unknown) => h.db.transaction((tx) => appendEvent(tx, h.master, { threadId: 'th-minh', event: { type: 'thread.message.created', message } as ProductEvent }))
const texts = () => h.tg.sent.filter((s) => s.method === 'sendMessage').map((s) => s.text)
const drain = async () => { while (await h.outbox.tick()) { /* gửi hết */ } }

beforeAll(async () => {
  ({ h } = await startMemberHarness())
  await h.db.update(schema.channel).set({ audience: 'member' }).where(eq(schema.channel.id, 'c1'))
  await h.db.insert(schema.channelMemberLink).values({ channelId: 'c1', externalUserId: '555', userId: 'minh', orgId: 'o1', email: '' })
  const [dm] = await h.db.insert(schema.channelThread).values({ orgId: 'o1', channelId: 'c1', kind: 'direct', externalId: '555', state: 'bot', lastMessageAt: h.now() }).returning()
  dmId = dm!.id
  await seedRun(h, { runId: 'r1', userId: 'minh', botId: 'b1' })
  await h.db.insert(schema.channelMemberRun).values({ runId: 'r1', orgId: 'o1', channelId: 'c1', channelThreadId: dmId, userId: 'minh', externalUserId: '555', arisThreadId: 'th-minh', botId: 'b1', afterSeq: 0, createdAt: h.now() })
  relay = new MemberRelay(h.d)
})
afterAll(async () => { await relay.stop(); await h.close() })

test('Telegram Thành viên: trả lời của bot vào hàng đợi của hội thoại riêng rồi tới chat', async () => {
  await ev(bot([{ type: 'text', text: 'Doanh số tuần này 120 triệu.' }]))
  expect(await relay.tick('th-minh')).toBe(1)
  const q = await h.db.select().from(schema.channelOutbox)
  expect(q).toHaveLength(1)
  await drain()
  expect(texts()).toEqual(['Doanh số tuần này 120 triệu.'])
  expect(h.tg.sent.at(-1)).toMatchObject({ chatId: '555' })
})

test('Telegram Thành viên: thẻ duyệt chưa xử lý ra chữ kèm "Mở Aris để trả lời:"', async () => {
  await ev(bot([{ type: 'card', card: { kind: 'tool-approval', id: 'k1', botId: 'b1', tool: 'gmail_send', summary: 'Gửi báo giá', state: 'waiting' } }]))
  expect(await relay.tick('th-minh')).toBe(1)
  await drain()
  expect(texts().at(-1)).toContain('Mở Aris để trả lời: http://localhost:5190/app/b1')
})
