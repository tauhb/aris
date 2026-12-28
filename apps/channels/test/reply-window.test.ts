import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { schema, sealChannelCredential } from '@aris/db'
import type { ChannelAdapter, OutMessage, SendOpts, ThreadRef } from '../src/adapters/types.ts'
import { SendError } from '../src/adapters/types.ts'
import { ingest } from '../src/ingest.ts'
import { enqueue, insertMessage, loadChannel } from '../src/store.ts'
import { startHarness, type Harness } from './harness.ts'

let h: Harness
const sent: Array<{ kind: string; ref: ThreadRef; m: OutMessage; o?: SendOpts }> = []
let nextErr: SendError | null = null
beforeAll(async () => {
  h = await startHarness()
  const add = (id: string, kind: 'messenger' | 'zalo_oa', ref: string) => h.db.insert(schema.channel).values({ id, orgId: 'o1', spaceId: 's1', ownerId: 'lan', kind, name: id, defaultBotId: 'b1', autoReplyStrangers: true,
    credential: sealChannelCredential(h.master, id, kind === 'messenger' ? { kind, pageId: ref, pageToken: 'p' } : { kind, oaId: ref, accessToken: 'a', refreshToken: 'r', accessExpiresAt: '2030-01-01T00:00:00Z' }), externalRef: ref })
  await add('ms1', 'messenger', '1001'); await add('zo1', 'zalo_oa', '4300000001')
  const real = h.d.adapters.forChannel
  h.d.adapters = { ...h.d.adapters, forChannel: (ch) => {
    if (ch.kind !== 'messenger' && ch.kind !== 'zalo_oa') return real(ch)
    const a: ChannelAdapter = { kind: ch.kind, verify: async () => ({ externalRef: ch.externalRef!, name: ch.name }), start: async () => {}, stop: async () => {}, leave: async () => {},
      send: async (ref, m, o) => { if (nextErr) { const e = nextErr; nextErr = null; throw e } sent.push({ kind: ch.kind, ref, m, ...(o ? { o } : {}) }); return { externalId: `x-${sent.length}` } } }
    return a
  } }
})
afterAll(async () => { await h.close() })

const dm = (ch: string, psid: string, text: string, id: string, at = h.now()) =>
  ingest(h.d, ch, { type: 'message', message: { thread: { kind: 'direct', externalId: psid }, from: { externalId: psid, name: 'Khách Messenger', provisional: true }, externalId: id, text, mentionsBot: true, at } })
const contact = async (ch: string, ext: string) => (await h.db.select().from(schema.channelContact).where(and(eq(schema.channelContact.channelId, ch), eq(schema.channelContact.externalId, ext))))[0]!
const staffSend = async (chId: string, ext: string, text: string, paidOk = false) => {
  const ch = (await loadChannel(h.db, chId))!; const th = await h.thread(ext)
  await h.db.transaction(async (tx) => { const id = (await insertMessage(tx, h.master, { ch, threadId: th.id, direction: 'out', sender: 'staff', staffId: 'lan', text, at: h.now() }))!
    if (paidOk) await tx.update(schema.channelMessage).set({ paidOk: true }).where(eq(schema.channelMessage.id, id)); await enqueue(tx, ch, id, h.now()) })
}
const outboxState = async (ext: string) => (await h.db.select({ s: schema.channelOutbox.state, e: schema.channelOutbox.lastError }).from(schema.channelOutbox)
  .innerJoin(schema.channelMessage, eq(schema.channelMessage.id, schema.channelOutbox.messageId)).innerJoin(schema.channelThread, eq(schema.channelThread.id, schema.channelMessage.threadId))
  .where(eq(schema.channelThread.externalId, ext)).orderBy(schema.channelMessage.createdAt)).map((r) => [r.s, r.e])

test('khách nhắn: ghi last_inbound_at = giờ tin, free_sent về 0; tên tạm không ghi đè tên thật', async () => {
  await dm('ms1', 'psid-a', 'Shop ơi', 'mid-1')
  const k = await contact('ms1', 'psid-a')
  expect(k).toMatchObject({ displayName: 'Khách Messenger', lastInboundAt: h.now(), freeSent: 0 })
  await h.db.update(schema.channelContact).set({ displayName: 'Chị Hạnh', freeSent: 5 }).where(eq(schema.channelContact.id, k.id))
  await dm('ms1', 'psid-a', 'Còn hàng không?', 'mid-2')
  expect(await contact('ms1', 'psid-a')).toMatchObject({ displayName: 'Chị Hạnh', freeSent: 0 })
})

test('Messenger trong 24 giờ: bot trả lời, gửi RESPONSE (không gắn HUMAN_AGENT)', async () => {
  h.advance(5_001); await h.turnWorker.tick(); await h.outbox.tick()
  expect(sent.at(-1)).toMatchObject({ kind: 'messenger', ref: { externalId: 'psid-a' }, m: { text: 'Dạ, Tín chào chị.' } })
  expect(sent.at(-1)!.o?.humanAgent).toBe(false)
})

test('quá 24 giờ: bot không chạy lượt, hội thoại Cần người; người trực gửi được kèm HUMAN_AGENT', async () => {
  const turns = h.turns.length
  await dm('ms1', 'psid-b', 'Chị hỏi tiếp', 'mid-3', new Date(h.now().getTime() - 25 * 3_600_000))
  h.advance(5_001); await h.turnWorker.tick()
  expect(h.turns.length).toBe(turns)
  expect((await h.thread('psid-b')).state).toBe('needs_human')
  {
    const th = await h.thread('psid-b')
    const [row] = await h.db.select().from(schema.channelHandoff).where(eq(schema.channelHandoff.threadId, th.id))
    expect(row).toMatchObject({ reason: 'window', source: 'system' })
  }
  await staffSend('ms1', 'psid-b', 'Dạ em Lan đây'); await h.outbox.tick()
  expect(sent.at(-1)).toMatchObject({ m: { text: 'Dạ em Lan đây' }, o: { humanAgent: true } })
})

test('quá 7 ngày: tin người trực không gửi, failed "window"', async () => {
  await dm('ms1', 'psid-c', 'cũ', 'mid-4', new Date(h.now().getTime() - 8 * 86_400_000))
  const n = sent.length
  await staffSend('ms1', 'psid-c', 'muộn quá'); await h.outbox.tick()
  expect(sent.length).toBe(n)
  expect(await outboxState('psid-c')).toEqual([['failed', 'window']])
})

test('Zalo OA: mỗi tin OA gửi đếm free_sent; đủ 8 thì bot Cần người; người trực chỉ gửi khi paid_ok', async () => {
  await dm('zo1', 'zu-1', 'Shop ơi', 'z-1')
  await h.db.update(schema.channelContact).set({ freeSent: 7 }).where(eq(schema.channelContact.id, (await contact('zo1', 'zu-1')).id))
  h.advance(5_001); await h.turnWorker.tick(); await h.outbox.tick()
  expect((await contact('zo1', 'zu-1')).freeSent).toBe(8)
  await ingest(h.d, 'zo1', { type: 'own_message', thread: { kind: 'direct', externalId: 'zu-1' }, externalId: 'z-echo-1', text: 'gõ từ Zalo', at: h.now() })
  expect((await contact('zo1', 'zu-1')).freeSent).toBe(9)
  await h.db.update(schema.channelThread).set({ state: 'bot', humanUntil: null }).where(eq(schema.channelThread.id, (await h.thread('zu-1')).id))
  await h.db.update(schema.channelMessage).set({ seenByBot: false }).where(eq(schema.channelMessage.externalId, 'z-1'))
  await h.db.update(schema.channelThread).set({ turnDueAt: h.now() }).where(eq(schema.channelThread.id, (await h.thread('zu-1')).id))
  const turns = h.turns.length
  await h.turnWorker.tick()
  expect(h.turns.length).toBe(turns)
  expect((await h.thread('zu-1')).state).toBe('needs_human')
  const n = sent.length
  await staffSend('zo1', 'zu-1', 'chưa xác nhận'); await h.outbox.tick()
  expect(sent.length).toBe(n)
  await staffSend('zo1', 'zu-1', 'đã xác nhận', true); await h.outbox.tick()
  expect(sent.at(-1)).toMatchObject({ kind: 'zalo_oa', m: { text: 'đã xác nhận' } })
})

test('nền tảng báo quá thời hạn (SendError window): failed "window", hội thoại Cần người; lỗi có detail thì ghi detail', async () => {
  await dm('ms1', 'psid-d', 'hi', 'mid-5')
  nextErr = new SendError('permanent', 'window', 'Quá thời hạn')
  await staffSend('ms1', 'psid-d', 'x'); await h.outbox.tick()
  expect(await outboxState('psid-d')).toEqual([['failed', 'window']])
  expect((await h.thread('psid-d')).state).toBe('needs_human')
  nextErr = new SendError('permanent', 'bad_request', 'Zalo từ chối', undefined, 'zalo:-201')
  await dm('zo1', 'zu-2', 'hi', 'z-2'); await staffSend('zo1', 'zu-2', 'y'); await h.outbox.tick()
  expect((await outboxState('zu-2')).at(-1)).toEqual(['failed', 'zalo:-201'])
})

test('review cuối I1: tin người trực Zalo OA vượt 8 tin (đang free) mà chưa xác nhận: failed "paid", hội thoại giữ nguyên, không email', async () => {
  await dm('zo1', 'zu-ov', 'Shop ơi', 'z-ov')
  await h.db.update(schema.channelContact).set({ freeSent: 7 }).where(eq(schema.channelContact.id, (await contact('zo1', 'zu-ov')).id))
  await h.db.update(schema.channelThread).set({ state: 'human', turnDueAt: null }).where(eq(schema.channelThread.id, (await h.thread('zu-ov')).id))
  const n = sent.length, mails = h.mailer.outbox.length
  await staffSend('zo1', 'zu-ov', 'Báo giá '.repeat(300).trim()); await h.outbox.tick()
  expect(sent.length).toBe(n)
  expect(await outboxState('zu-ov')).toEqual([['failed', 'paid']])
  expect((await h.thread('zu-ov')).state).toBe('human')
  expect(h.mailer.outbox.length).toBe(mails)
  // Đã xác nhận: đi, đếm free_sent theo số phần.
  await staffSend('zo1', 'zu-ov', 'Báo giá '.repeat(300).trim(), true); await h.outbox.tick()
  expect(sent.length).toBe(n + 1)
})

test('review cuối M5: echo Zalo OA khi một tin aris đang chờ thử lại (next_at ở tương lai): vẫn nhận là tin người trực gõ từ Zalo', async () => {
  await dm('zo1', 'zu-echo', 'Shop ơi', 'z-e1')
  nextErr = new SendError('temporary', 'network', 'Lỗi mạng')
  await staffSend('zo1', 'zu-echo', 'tin aris'); await h.outbox.tick()
  expect(await outboxState('zu-echo')).toEqual([['queued', 'network']])
  const r = await ingest(h.d, 'zo1', { type: 'own_message', thread: { kind: 'direct', externalId: 'zu-echo' }, externalId: 'z-echo-x', text: 'gõ từ Zalo', at: h.now() })
  expect(r).toBe('own')
  // Tin aris tới hạn gửi (next_at <= bây giờ, đang gửi thật): echo trong 30 giây coi là của aris.
  await h.db.update(schema.channelOutbox).set({ nextAt: h.now() }).where(eq(schema.channelOutbox.state, 'queued'))
  expect(await ingest(h.d, 'zo1', { type: 'own_message', thread: { kind: 'direct', externalId: 'zu-echo' }, externalId: 'z-echo-y', text: 'tin aris', at: h.now() })).toBe('duplicate')
})
