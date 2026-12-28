import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { openChannelCredential, schema } from '@aris/db'
import { parseZaloBotUpdate, ZaloBotAdapter } from '../src/adapters/zalo-bot.ts'
import { connectApp, reconnectApp } from '../src/internal.ts'
import { enqueue, loadChannel } from '../src/store.ts'
import type { Harness } from './harness.ts'
import { seedFile, startZaloBotHarness, type FakeZaloBot, type ZaloBotHarness } from './zalo-bot-harness.ts'

let z: ZaloBotHarness, h: Harness, zb: FakeZaloBot, zbChannel: string
beforeAll(async () => { z = await startZaloBotHarness(); h = z.h; zb = z.zb; zbChannel = z.zbChannel })
afterAll(async () => { await z.close() })

test('nối Zalo Bot: getMe → kênh zalo_bot, external_ref = id bot, setWebhook đúng URL và secret ngẫu nhiên; nối lần hai cùng bot → DUPLICATE', async () => {
  const ch = await loadChannel(h.db, zbChannel)
  expect(ch).toMatchObject({ kind: 'zalo_bot', externalRef: zb.id, name: 'Shop An Phát Bot', audience: 'guest', autoReplyStrangers: true, defaultBotId: 'b1', status: 'connected' })
  expect(ch!.credential).not.toContain(zb.token)
  const cred = openChannelCredential(h.master, ch!)
  expect(zb.webhook!.url).toBe(`${z.pub}/hook/zalo-bot/${zbChannel}`)
  expect(zb.webhook!.secret).toMatch(/^[A-Za-z0-9_-]{43}$/)
  expect(cred).toEqual({ kind: 'zalo_bot', token: zb.token, webhookSecret: zb.webhook!.secret })
  await expect(connectApp(h.d, { kind: 'zalo_bot', orgId: 'o1', spaceId: 's1', ownerId: 'lan', botId: 'b1', cred: { token: zb.token } })).rejects.toMatchObject({ code: 'DUPLICATE' })
  expect(await h.db.select().from(schema.channel).where(eq(schema.channel.kind, 'zalo_bot'))).toHaveLength(1)
})

test('token sai: APP_REJECTED "Token Zalo Bot không đúng…", không tạo kênh; token sai định dạng cũng vậy', async () => {
  const msg = 'Token Zalo Bot không đúng. Mở Zalo Bot Manager, chép lại token.'
  await expect(connectApp(h.d, { kind: 'zalo_bot', orgId: 'o1', spaceId: 's1', ownerId: 'lan', botId: 'b1', cred: { token: 'sai'.repeat(10) } }))
    .rejects.toMatchObject({ code: 'APP_REJECTED', message: msg })
  await expect(connectApp(h.d, { kind: 'zalo_bot', orgId: 'o1', spaceId: 's1', ownerId: 'lan', botId: 'b1', cred: {} })).rejects.toMatchObject({ code: 'APP_REJECTED', message: msg })
  expect(await h.db.select().from(schema.channel).where(eq(schema.channel.kind, 'zalo_bot'))).toHaveLength(1)
})

test('webhook: secret đúng → tin riêng vào ingest; secret sai, thiếu, kênh khác loại, kênh không có → 401 và không ghi', async () => {
  expect(await zb.dm({ chatId: 'u1', name: 'Chị Hạnh', text: 'Shop ơi' })).toBe(200)
  expect(await h.thread('u1')).toMatchObject({ kind: 'direct', channelId: zbChannel })
  const upd = { ok: true, result: { event_name: 'message.text.received', message: { message_id: 'x', chat: { id: 'u2', chat_type: 'PRIVATE' }, from: { id: 'u2', display_name: 'A' }, text: 'a' } } }
  expect(await zb.push(upd, { secret: 'sai' })).toBe(401)
  const post = (path: string, headers: Record<string, string> = {}) => fetch(`${z.pub}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(upd) }).then((r) => r.status)
  expect(await post(`/hook/zalo-bot/${zbChannel}`)).toBe(401)
  expect(await post('/hook/zalo-bot/c1', { 'x-bot-api-secret-token': 'sec-1' })).toBe(401)
  expect(await post('/hook/zalo-bot/khong-co', { 'x-bot-api-secret-token': zb.webhook!.secret })).toBe(401)
  expect(await h.db.select().from(schema.channelThread).where(eq(schema.channelThread.externalId, 'u2'))).toEqual([])
})

test('nhóm: chỉ tin có "@<tên bot>" là nhắc bot; chữ gửi cho bot bỏ phần nhắc tên; tin của bot bị bỏ', () => {
  const bot = { id: zb.id, name: 'Shop An Phát Bot' }
  const ev = parseZaloBotUpdate({ result: { message: { message_id: '1', chat: { id: 'g1', chat_type: 'GROUP' }, from: { id: 'u1', display_name: 'A' }, text: '@Shop An Phát Bot giá áo?' } } }, bot)
  expect(ev).toMatchObject({ type: 'message', message: { thread: { kind: 'group', externalId: 'g1' }, mentionsBot: true, text: 'giá áo?' } })
  expect(parseZaloBotUpdate({ result: { message: { message_id: '2', chat: { id: 'g1', chat_type: 'GROUP' }, from: { id: 'u1', display_name: 'A' }, text: 'hello' } } }, bot)).toMatchObject({ message: { mentionsBot: false } })
  expect(parseZaloBotUpdate({ result: { message: { message_id: '3', chat: { id: 'g1' }, from: { id: zb.id, is_bot: true }, text: 'x' } } }, bot)).toBeNull()
  expect(parseZaloBotUpdate({ message: { message_id: '4', chat: { id: 'u9', chat_type: 'PRIVATE' }, from: { id: 'u9' }, photo_url: 'https://x/y.jpg' } }, bot))
    .toMatchObject({ message: { thread: { kind: 'direct' }, mentionsBot: true, text: '[Ảnh]', from: { name: 'Khách Zalo' } } })
  expect(parseZaloBotUpdate(null, bot)).toBeNull()
})

test('gửi: chữ dài cắt 2000; ảnh → sendPhoto bằng link tạm (tải được qua route công khai); âm thanh → sendVoice; tệp khác → chữ kèm link; 401 → SendError auth', async () => {
  const a = h.d.adapters.forChannel((await loadChannel(h.db, zbChannel))!)
  expect(a).toBeInstanceOf(ZaloBotAdapter)
  await a.send({ kind: 'direct', externalId: 'u1' }, { text: 'a'.repeat(4500) })
  expect(zb.sent.filter((s) => s.method === 'sendMessage').map((s) => s.text!.length)).toEqual([2000, 2000, 500])
  const fileId = await seedFile(h, zbChannel, { name: 'ao.png', mime: 'image/png', folder: 'guest-docs', data: Buffer.from('PNG') })
  await a.send({ kind: 'direct', externalId: 'u1' }, { file: { id: fileId, name: 'ao.png', mime: 'image/png', data: Buffer.from('PNG') }, caption: 'Mẫu áo' })
  const photo = zb.sent.at(-1)!
  expect(photo).toMatchObject({ method: 'sendPhoto', chatId: 'u1', caption: 'Mẫu áo' })
  expect(photo.photo).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/f\/[A-Za-z0-9_-]{43}$/)
  expect(await zb.fetchLink(photo.photo!)).toMatchObject({ status: 200, type: 'image/png', body: Buffer.from('PNG') })
  const voiceId = await seedFile(h, zbChannel, { name: 'loi-chao.m4a', mime: 'audio/mp4', folder: 'guest-docs' })
  await a.send({ kind: 'direct', externalId: 'u1' }, { file: { id: voiceId, name: 'loi-chao.m4a', mime: 'audio/mp4', data: Buffer.from('x') } })
  expect(zb.sent.at(-1)).toMatchObject({ method: 'sendVoice', chatId: 'u1', voice: expect.stringMatching(/\/f\/[A-Za-z0-9_-]{43}$/) })
  const pdfId = await seedFile(h, zbChannel, { name: 'bang-gia.pdf', mime: 'application/pdf', folder: 'guest-docs' })
  await a.send({ kind: 'direct', externalId: 'u1' }, { file: { id: pdfId, name: 'bang-gia.pdf', mime: 'application/pdf', data: Buffer.from('x') } })
  expect(zb.sent.at(-1)).toMatchObject({ method: 'sendMessage', text: expect.stringMatching(/^bang-gia\.pdf: http:\/\/127\.0\.0\.1:\d+\/f\/[A-Za-z0-9_-]{43}$/) })
  zb.failNext({ status: 401 })
  await expect(a.send({ kind: 'direct', externalId: 'u1' }, { text: 'x' })).rejects.toMatchObject({ kind: 'permanent', code: 'auth' })
  zb.failNext({ status: 429 })
  await expect(a.send({ kind: 'direct', externalId: 'u1' }, { text: 'x' })).rejects.toMatchObject({ kind: 'temporary', code: 'rate' })
  zb.failNext({ status: 502 })
  await expect(a.send({ kind: 'direct', externalId: 'u1' }, { text: 'x' })).rejects.toMatchObject({ kind: 'temporary', code: 'upstream' })
})

test('sửa review Task 3: chat_type, message_id, date, nhắc tên trọn từ (NFC)', () => {
  const bot = { id: zb.id, name: 'Shop An Phát Bot' }
  const msg = (m: Record<string, unknown>) => parseZaloBotUpdate({ message: { message_id: '1', chat: { id: 'x1', chat_type: 'PRIVATE' }, from: { id: 'u1', display_name: 'A' }, text: 'hi', ...m } }, bot)
  // Chỉ PRIVATE là riêng; thiếu/khác → nhóm.
  expect(msg({ chat: { id: 'x1' } })).toMatchObject({ message: { thread: { kind: 'group' }, mentionsBot: false } })
  expect(msg({ chat: { id: 'x1', chat_type: 'OA' } })).toMatchObject({ message: { thread: { kind: 'group' } } })
  // Thiếu message_id → null (không phải chuỗi rỗng).
  expect((msg({ message_id: undefined }) as { message: { externalId: unknown } }).message.externalId).toBeNull()
  // date giây → mili giây; lệch xa → giờ hiện tại.
  const sec = Math.floor(Date.now() / 1000) - 60
  expect((msg({ date: sec }) as { message: { at: Date } }).message.at.getTime()).toBe(sec * 1000)
  const far = (msg({ date: 1000 }) as { message: { at: Date } }).message.at.getTime()
  expect(Math.abs(far - Date.now())).toBeLessThan(5000)
  // Nhắc tên trọn từ; tên viết dạng NFD vẫn khớp.
  const g = (text: string) => msg({ chat: { id: 'g1', chat_type: 'GROUP' }, text }) as { message: { mentionsBot: boolean; text: string } }
  expect(g('@Shop An Phát Botx ơi').message.mentionsBot).toBe(false)
  expect(g('@Shop An Phát Bot, giá?').message).toMatchObject({ mentionsBot: true, text: ', giá?' })
  expect(g('@Shop An Phát Bot'.normalize('NFD') + ' giá?').message).toMatchObject({ mentionsBot: true, text: 'giá?' })
  expect(parseZaloBotUpdate({ message: { message_id: '2', chat: { id: 'g1', chat_type: 'GROUP' }, from: { id: 'u1' }, text: '@Shop An Phát Bot hi' } }, { id: zb.id, name: 'Shop An Phát Bot'.normalize('NFD') }))
    .toMatchObject({ message: { mentionsBot: true } })
})

test('sửa review Task 3: HTTP 200 kèm error_code ≥ 500 → upstream; getMe bad_request → APP_REJECTED; chỉ jpeg/png/gif/webp đi sendPhoto; caption cắt 2000', async () => {
  const res = (body: unknown) => async () => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
  await expect(new ZaloBotAdapter({ token: zb.token, apiUrl: zb.url, fetch: res({ ok: false, error_code: 500 }) as typeof fetch }).send({ kind: 'direct', externalId: 'u1' }, { text: 'x' }))
    .rejects.toMatchObject({ kind: 'temporary', code: 'upstream' })
  const orig = h.d.adapters.zaloBot
  h.d.adapters.zaloBot = (p) => new ZaloBotAdapter({ ...p, apiUrl: zb.url, fetch: res({ ok: false, error_code: 400, description: 'Bad Request' }) as typeof fetch })
  await expect(connectApp(h.d, { kind: 'zalo_bot', orgId: 'o1', spaceId: 's1', ownerId: 'lan', botId: 'b1', cred: { token: zb.token } })).rejects.toMatchObject({ code: 'APP_REJECTED' })
  h.d.adapters.zaloBot = orig
  const a = h.d.adapters.forChannel((await loadChannel(h.db, zbChannel))!)
  const bmp = await seedFile(h, zbChannel, { name: 'anh.bmp', mime: 'image/bmp', folder: 'guest-docs' })
  await a.send({ kind: 'direct', externalId: 'u1' }, { file: { id: bmp, name: 'anh.bmp', mime: 'image/bmp', data: Buffer.alloc(0) } })
  expect(zb.sent.at(-1)).toMatchObject({ method: 'sendMessage', text: expect.stringMatching(/^anh\.bmp: /) })
  const webp = await seedFile(h, zbChannel, { name: 'anh.webp', mime: 'image/webp', folder: 'guest-docs' })
  await a.send({ kind: 'direct', externalId: 'u1' }, { file: { id: webp, name: 'anh.webp', mime: 'image/webp', data: Buffer.alloc(0) }, caption: 'c'.repeat(2500) })
  expect(zb.sent.at(-1)).toMatchObject({ method: 'sendPhoto' })
  expect(zb.sent.at(-1)!.caption!.length).toBe(2000)
})

test('sửa review Task 3: hàng đợi gửi tệp Zalo Bot không giải mã nội dung tệp (dữ liệu hỏng vẫn gửi được link)', async () => {
  const fileId = await seedFile(h, zbChannel, { name: 'hong.png', mime: 'image/png', folder: 'guest-docs' })
  await h.db.update(schema.file).set({ data: 'khong-giai-ma-duoc' }).where(eq(schema.file.id, fileId))
  const [msg] = await h.db.select().from(schema.channelMessage).where(eq(schema.channelMessage.fileId, fileId))
  const ch = (await loadChannel(h.db, zbChannel))!
  await h.db.transaction((tx) => enqueue(tx, ch, msg!.id, h.now()))
  expect(await h.outbox.tick()).toBe(true)
  expect(zb.sent.at(-1)).toMatchObject({ method: 'sendPhoto', chatId: 'u-file' })
})

test('lỗi gửi không chứa token', async () => {
  const a = new ZaloBotAdapter({ token: zb.token, apiUrl: 'http://127.0.0.1:1' })
  const e = await a.send({ kind: 'direct', externalId: 'u1' }, { text: 'x' }).catch((x: Error) => x)
  expect(e).toMatchObject({ kind: 'temporary', code: 'network' })
  expect(String((e as Error).message) + String((e as Error).stack)).not.toContain(zb.token)
})

test('nối lại: secret mới, webhook theo secret mới; để trống token dùng token đã lưu; token bot khác → OTHER_BOT', async () => {
  const old = zb.webhook!.secret
  await reconnectApp(h.d, { channelId: zbChannel, cred: {} })
  expect(zb.webhook!.secret).not.toBe(old)
  // Tên bot cập nhật theo getMe khi nối lại.
  await h.db.update(schema.channel).set({ name: 'tên cũ' }).where(eq(schema.channel.id, zbChannel))
  await reconnectApp(h.d, { channelId: zbChannel, cred: {} })
  expect((await loadChannel(h.db, zbChannel))!.name).toBe(zb.name)
  const cred = openChannelCredential(h.master, (await loadChannel(h.db, zbChannel))!)
  expect(cred).toEqual({ kind: 'zalo_bot', token: zb.token, webhookSecret: zb.webhook!.secret })
  await expect(reconnectApp(h.d, { channelId: 'khong-co', cred: {} })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(reconnectApp(h.d, { channelId: 'c1', cred: {} })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await h.db.update(schema.channel).set({ externalRef: '999' }).where(eq(schema.channel.id, zbChannel))
  await expect(reconnectApp(h.d, { channelId: zbChannel, cred: { token: zb.token } })).rejects.toMatchObject({ code: 'OTHER_BOT' })
  await h.db.update(schema.channel).set({ externalRef: zb.id }).where(eq(schema.channel.id, zbChannel))
})

test('hàng đợi gửi truyền id tệp: tin gửi ra có ảnh → sendPhoto bằng link tạm; tin đánh sent', async () => {
  const fileId = await seedFile(h, zbChannel, { name: 'mau.jpg', mime: 'image/jpeg', folder: 'guest-docs', data: Buffer.from('JPG') })
  const [msg] = await h.db.select().from(schema.channelMessage).where(eq(schema.channelMessage.fileId, fileId))
  const ch = (await loadChannel(h.db, zbChannel))!
  await h.db.transaction((tx) => enqueue(tx, ch, msg!.id, h.now()))
  expect(await h.outbox.tick()).toBe(true)
  expect(zb.sent.at(-1)).toMatchObject({ method: 'sendPhoto', chatId: 'u-file' })
  expect(await zb.fetchLink(zb.sent.at(-1)!.photo!)).toMatchObject({ status: 200, type: 'image/jpeg' })
  const [o] = await h.db.select().from(schema.channelOutbox).where(eq(schema.channelOutbox.messageId, msg!.id))
  expect(o!.state).toBe('sent')
})
