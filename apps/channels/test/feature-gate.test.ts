import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { FEATURE_KEYS } from '@aris/contracts/channels'
import { schema, setFeature } from '@aris/db'
import { BriefWorker } from '../src/brief.ts'
import { publicApp } from '../src/server.ts'
import { VoiceWorker } from '../src/voice/worker.ts'
import { enrichInbound } from '../src/guest-media.ts'
import { ingest } from '../src/ingest.ts'
import type { InboundEvent } from '../src/adapters/types.ts'
import { type Harness, startHarness } from './harness.ts'

let h: Harness
beforeAll(async () => { h = await startHarness() })
afterAll(async () => { await h.close() })

const setOff = async (off: boolean) => {
  await h.db.transaction((tx) => setFeature(tx, { orgId: 'o1', key: 'customer_care', enabled: !off, userId: 'lan' }))
  h.d.features.invalidate('o1')
}
beforeEach(async () => { await setOff(false) })

test('không có dòng thì bật; tắt rồi bật lại; bộ nhớ đệm hết hạn sau vài giây', async () => {
  expect(await h.d.features.on('o1', 'customer_care')).toBe(true)
  await h.db.transaction((tx) => setFeature(tx, { orgId: 'o1', key: 'customer_care', enabled: false, userId: 'lan' }))
  expect(await h.d.features.on('o1', 'customer_care')).toBe(true) // còn trong đệm
  h.advance(6_000)
  expect(await h.d.features.on('o1', 'customer_care')).toBe(false)
  await h.db.transaction((tx) => setFeature(tx, { orgId: 'o1', key: 'customer_care', enabled: true, userId: 'lan' }))
  h.d.features.invalidate('o1')
  expect(await h.d.features.on('o1', 'customer_care')).toBe(true)
})

const tgBody = (chat: number, text = 'hello') => JSON.stringify({ update_id: chat, message: { message_id: chat, chat: { id: chat, type: 'private' }, from: { id: chat, first_name: 'Khách' }, text, date: 1 } })
const tgHook = (chat: number, secret = 'sec-1') => publicApp(h.d).request('/hook/telegram/c1', { method: 'POST', headers: { 'x-telegram-bot-api-secret-token': secret, 'content-type': 'application/json' }, body: tgBody(chat) })
const threadsOf = (ext: string) => h.db.select().from(schema.channelThread).where(eq(schema.channelThread.externalId, ext))

test.each(FEATURE_KEYS)('tắt %s: webhook 503 + Retry-After, tin không được ghi; sai chữ ký vẫn 401; bật lại ghi bình thường', async () => {
  await setOff(true)
  const r = await tgHook(900)
  expect(r.status).toBe(503)
  expect(r.headers.get('retry-after')).toBe('300')
  expect(await threadsOf('900')).toHaveLength(0)
  expect((await tgHook(900, 'sai')).status).toBe(401)
  await setOff(false)
  expect((await tgHook(900)).status).toBe(200)
  expect(await threadsOf('900')).toHaveLength(1)
})

test('tắt: lượt khách không chạy, tin queued không gửi; bật lại thì chạy tiếp, không mất gì', async () => {
  await h.dm('901', 'Chị Hạnh', 'hello')
  await setOff(true)
  h.advance(6000)
  const turnsBefore = h.turns.length
  // claim được nhưng runTurn bỏ qua: không gọi runtime, tin vẫn chưa đọc.
  expect(await h.turnWorker.tick()).toBe(true)
  expect(h.turns.length).toBe(turnsBefore)
  const th = await h.thread('901')
  const seen = async () => (await h.db.select({ s: schema.channelMessage.seenByBot }).from(schema.channelMessage).where(eq(schema.channelMessage.threadId, th.id))).map((r) => r.s)
  expect(await seen()).toEqual([false])
  expect(await h.turnWorker.tick()).toBe(false)
  await setOff(false)
  await h.db.update(schema.channelThread).set({ turnDueAt: h.now() }).where(eq(schema.channelThread.externalId, '901'))
  expect(await h.turnWorker.tick()).toBe(true)
  expect(h.turns.length).toBe(turnsBefore + 1)
  expect((await seen()).slice(0, 1)).toEqual([true])
})

test('outbox: dòng queued của công ty tắt được bỏ qua và giữ nguyên trạng thái; bật lại thì gửi', async () => {
  await h.dm('902', 'Chị Lan', 'hi'); h.advance(5000); await h.turnWorker.tick()
  const th = await h.thread('902')
  const job = async () => (await h.db.select().from(schema.channelOutbox).innerJoin(schema.channelMessage, eq(schema.channelMessage.id, schema.channelOutbox.messageId)).where(eq(schema.channelMessage.threadId, th.id)))[0]!.channel_outbox
  await setOff(true)
  const sentBefore = h.tg.sent.length
  expect(await h.outbox.tick()).toBe(false)
  expect(h.tg.sent.length).toBe(sentBefore)
  expect(await job()).toMatchObject({ state: 'queued', attempts: 0 })
  await setOff(false)
  while (await h.outbox.tick()) { /* gửi hết, kể cả tin của các test trước */ }
  expect((await job()).state).toBe('sent')
})

test('BriefWorker: tắt thì không gọi runtime, dòng vẫn pending; bật lại thì tóm tắt', async () => {
  await h.dm('903', 'Chị Hạnh', 'Cho chị gặp nhân viên')
  const th = await h.thread('903')
  let calls = 0
  h.setBrief(async () => { calls++; return { summary: 'Chị Hạnh cần người.', suggestedReply: 'Dạ em chào chị.' } })
  const state = async () => (await h.db.select().from(schema.channelHandoff).where(eq(schema.channelHandoff.threadId, th.id)))[0]!.briefState
  await setOff(true)
  const w = new BriefWorker(h.d)
  await w.tick()
  expect(calls).toBe(0)
  expect(await state()).toBe('pending')
  await setOff(false)
  await w.tick()
  expect(calls).toBe(1)
  expect(await state()).toBe('ready')
})

test('VoiceWorker: tắt thì không phiên âm, tin vẫn pending; bật lại thì phiên âm', async () => {
  h.tg.serveFile('/voice/g1.ogg', Buffer.from('OggS-giả'), 'audio/ogg')
  const ev: InboundEvent = { type: 'message', message: { thread: { kind: 'direct', externalId: '904' }, from: { externalId: '904', name: 'Chị Hạnh' }, externalId: 'g1', text: '[Tin nhắn thoại]', mentionsBot: true, at: h.now(),
    attachments: [{ url: `${h.tg.url}/voice/g1.ogg`, kind: 'audio' }] } }
  await ingest(h.d, 'c1', ev)
  await enrichInbound(h.d, 'c1', ev)
  let calls = 0
  h.setTranscriber(async () => { calls++; return { text: 'Chị muốn đổi áo', seconds: 5 } })
  const th = await h.thread('904')
  const m = async () => (await h.db.select().from(schema.channelMessage).where(eq(schema.channelMessage.threadId, th.id)))[0]!
  await setOff(true)
  const w = new VoiceWorker(h.d, h.transcriber)
  await w.tick()
  expect(calls).toBe(0)
  expect((await m()).voiceState).toBe('pending')
  await setOff(false)
  await w.tick()
  expect(calls).toBe(1)
  expect((await m()).voiceState).toBe('done')
})
