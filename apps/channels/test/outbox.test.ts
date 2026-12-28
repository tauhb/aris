import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { schema } from '@aris/db'
import { type Harness, startHarness } from './harness.ts'
import { RETRY_MS, ZALO_QUEUE_MAX_MS } from '../src/outbox.ts'

let h: Harness
beforeAll(async () => { h = await startHarness() })
afterAll(async () => { await h.close() })
const job = async (threadExt: string) => {
  const th = await h.thread(threadExt)
  const [r] = await h.db.select().from(schema.channelOutbox).innerJoin(schema.channelMessage, eq(schema.channelMessage.id, schema.channelOutbox.messageId)).where(eq(schema.channelMessage.threadId, th.id))
  return r!.channel_outbox
}
const reply = async (ext: string) => { await h.dm(ext, 'Khách', 'hi'); h.advance(5000); await h.turnWorker.tick() }

test('gửi được: sent, ghi mã tin Telegram', async () => {
  await reply('800')
  expect(await h.outbox.tick()).toBe(true)
  expect((await job('800')).state).toBe('sent')
  expect(h.tg.sent.at(-1)).toMatchObject({ method: 'sendMessage', chatId: '800', text: 'Dạ, Tín chào chị.' })
})

test('lỗi tạm thời: thử lại theo lịch 5s, 30s…; 429 theo retry_after; hết lượt thì failed', async () => {
  await reply('801')
  h.tg.failNext({ status: 502, times: 6 })
  await h.outbox.tick()
  let j = await job('801')
  expect([j.state, j.attempts, j.nextAt.getTime() - h.now().getTime()]).toEqual(['queued', 1, RETRY_MS[0]])
  for (const ms of RETRY_MS) { h.advance(ms); await h.outbox.tick() }
  j = await job('801')
  expect([j.state, j.attempts]).toEqual(['failed', 6])
  await reply('802')
  h.tg.failNext({ status: 429, retryAfter: 42 })
  await h.outbox.tick()
  const j2 = await job('802')
  // 429 không tính một lượt thử.
  expect([j2.nextAt.getTime() - h.now().getTime(), j2.attempts, j2.state]).toEqual([42_000, 0, 'queued'])
})

test('lỗi vĩnh viễn: failed ngay; token hỏng thì kênh mất kết nối và báo người nối', async () => {
  await reply('803')
  h.tg.failNext({ status: 403, description: 'Forbidden: bot was blocked by the user' })
  h.advance(60_000); while (await h.outbox.tick()) { /* gửi hết */ }
  expect((await job('803')).state).toBe('failed')
  await reply('804')
  h.tg.failNext({ status: 401 })
  const mails = h.mailer.outbox.length
  h.advance(60_000); while (await h.outbox.tick()) { /* gửi hết */ }
  const [ch] = await h.db.select().from(schema.channel).where(eq(schema.channel.id, 'c1'))
  expect(ch!.status).toBe('disconnected')
  expect(h.mailer.outbox.slice(mails).some((m) => m.subject === '[aris] Shop An Phát: Kênh mất kết nối' && m.to === 'lan@anphat.vn')).toBe(true)
  await h.db.update(schema.channel).set({ status: 'connected' }).where(eq(schema.channel.id, 'c1'))
})

test('hai worker cùng lúc không gửi trùng', async () => {
  for (const ext of ['805', '806', '807']) await reply(ext)
  const before = h.tg.sent.length
  const { OutboxWorker } = await import('../src/outbox.ts')
  const w2 = new OutboxWorker(h.d)
  h.advance(60_000)
  await Promise.all([(async () => { while (await h.outbox.tick()) { /* */ } })(), (async () => { while (await w2.tick()) { /* */ } })()])
  const ids = h.tg.sent.slice(before).map((s) => s.chatId)
  expect(ids.sort()).toEqual(['805', '806', '807'])
})

test('lỗi khi chuẩn bị (giải mã hỏng): dòng dời lịch theo thử lại, không kẹt đầu hàng chặn tin khác', async () => {
  await reply('810'); await reply('811')
  const bad = await job('810')
  await h.db.update(schema.channelMessage).set({ text: 'hong' }).where(eq(schema.channelMessage.id, bad.messageId))
  await h.db.update(schema.channelOutbox).set({ nextAt: new Date(h.now().getTime() - 1000) }).where(eq(schema.channelOutbox.id, bad.id))
  const before = h.tg.sent.length
  h.advance(1000)
  while (await h.outbox.tick()) { /* gửi hết */ }
  const j = await job('810')
  expect([j.state, j.attempts, j.lastError]).toEqual(['queued', 1, 'prepare'])
  expect(h.tg.sent.slice(before).map((x) => x.chatId)).toEqual(['811'])
  for (const ms of RETRY_MS) { h.advance(ms); while (await h.outbox.tick()) { /* */ } }
  expect((await job('810')).state).toBe('failed')
})

test('giữ thứ tự đoạn: đoạn đầu đang chờ thử lại thì đoạn sau không được gửi trước', async () => {
  h.setReply(() => ({ status: 'ok', text: `${'a '.repeat(2500)}\n${'b '.repeat(10)}`, files: [], handoff: null, tokens: 5 }))
  await reply('812')
  h.setReply(() => ({ status: 'ok', text: 'Dạ, Tín chào chị.', files: [], handoff: null, tokens: 1200 }))
  const before = h.tg.sent.length
  h.tg.failNext({ status: 502 })
  while (await h.outbox.tick()) { /* */ }
  expect(h.tg.sent.length).toBe(before)
  h.advance(RETRY_MS[0]!)
  while (await h.outbox.tick()) { /* */ }
  const texts = h.tg.sent.slice(before).map((x) => x.text ?? '')
  expect(texts).toHaveLength(2)
  expect([texts[0]!.includes('b'), texts[1]!.trim().endsWith('b')]).toEqual([false, true])
})

test('tin của kênh Zalo đang kết nối nhưng không giữ ở tiến trình này: worker bỏ qua, không đánh failed', async () => {
  const { enqueue, insertMessage, loadChannel, upsertThread } = await import('../src/store.ts')
  const z = (await loadChannel(h.db, 'z1'))!
  const id = await h.db.transaction(async (tx) => {
    const th = await upsertThread(tx, z, { kind: 'direct', externalId: 'zk1' }, null, h.now())
    const mid = (await insertMessage(tx, h.master, { ch: z, threadId: th.id, direction: 'out', sender: 'bot', text: 'Dạ', at: h.now() }))!
    await enqueue(tx, z, mid, h.now()); return mid
  })
  h.d.heldZalo = () => []
  while (await h.outbox.tick()) { /* gửi hết tin Telegram tới hạn */ }
  const [row] = await h.db.select().from(schema.channelOutbox).where(eq(schema.channelOutbox.messageId, id))
  expect(row).toMatchObject({ state: 'queued', attempts: 0 })
  await h.db.delete(schema.channelOutbox).where(eq(schema.channelOutbox.messageId, id))
})

test('review T3/T4: tin Zalo kẹt queued quá 90 phút (không tiến trình nào giữ kênh): failed disconnected và báo; tin mới hơn vẫn chờ', async () => {
  const { enqueue, insertMessage, loadChannel, upsertThread } = await import('../src/store.ts')
  const z = (await loadChannel(h.db, 'z1'))!
  const mk = (ext: string) => h.db.transaction(async (tx) => {
    const th = await upsertThread(tx, z, { kind: 'direct', externalId: ext }, null, h.now())
    const mid = (await insertMessage(tx, h.master, { ch: z, threadId: th.id, direction: 'out', sender: 'bot', text: 'Dạ', at: h.now() }))!
    await enqueue(tx, z, mid, h.now()); return mid
  })
  expect(ZALO_QUEUE_MAX_MS).toBe(90 * 60_000)
  const old = await mk('zk-cu'), fresh = await mk('zk-moi'), retried = await mk('zk-thu-lai')
  await h.db.update(schema.channelOutbox).set({ createdAt: new Date(h.now().getTime() - ZALO_QUEUE_MAX_MS - 1000) }).where(inArray(schema.channelOutbox.messageId, [old, retried]))
  await h.db.update(schema.channelOutbox).set({ lastError: 'network' }).where(eq(schema.channelOutbox.messageId, retried))
  h.d.heldZalo = () => []
  const before = h.mailer.outbox.length
  h.advance(120_000)
  while (await h.outbox.tick()) { /* hết tin tới hạn */ }
  const rows = await h.db.select().from(schema.channelOutbox).where(inArray(schema.channelOutbox.messageId, [old, fresh, retried]))
  expect(rows.find((r) => r.messageId === old)).toMatchObject({ state: 'failed', lastError: 'disconnected' })
  expect(rows.find((r) => r.messageId === retried)).toMatchObject({ state: 'failed', lastError: 'network' })
  expect(rows.find((r) => r.messageId === fresh)).toMatchObject({ state: 'queued' })
  expect(h.mailer.outbox.slice(before).some((x) => x.subject.startsWith('[aris] An Phát Shop:'))).toBe(true)
  await h.db.delete(schema.channelOutbox).where(inArray(schema.channelOutbox.messageId, [old, fresh, retried]))
})

test('NC3 phần D: tin bot gửi khách có khoá lạ thì khoá bị che theo tiền tố trước khi ra kênh', async () => {
  // Khoá giả ghép lúc chạy.
  const key = `ghp_${Array.from({ length: 36 }, (_, i) => 'abcdefghijklmnopqrstuvwxyz0123456789'[(i * 7) % 36]).join('')}`
  h.setReply(() => ({ status: 'ok', text: `Dạ mã của chị: ${key} ạ.`, files: [], handoff: null, tokens: 1 }))
  try {
    await reply('8d1')
    expect(await h.outbox.tick()).toBe(true)
  } finally { h.setReply(() => ({ status: 'ok', text: 'Dạ, Tín chào chị.', files: [], handoff: null, tokens: 1200 })) }
  const sent = h.tg.sent.at(-1) as { text?: string }
  expect(sent.text).toBe('Dạ mã của chị: [khoá bị che · 40 ký tự] ạ.')
  expect(JSON.stringify(h.tg.sent)).not.toContain(key)
})
