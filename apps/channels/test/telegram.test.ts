import { afterAll, beforeAll, expect, test } from 'vitest'
import { startFakeTelegram, type FakeTelegram } from '@aris/testkit'
import { SendError, type Inbound } from '../src/adapters/types.ts'
import { cutText, parseTelegramReactions, parseTelegramUpdate, TelegramAdapter } from '../src/adapters/telegram.ts'

let tg: FakeTelegram
beforeAll(async () => { tg = await startFakeTelegram() })
afterAll(async () => { await tg.close() })
const ad = (token = tg.token) => new TelegramAdapter({ token, apiUrl: tg.url, webhookUrl: 'http://127.0.0.1:1/hook/telegram/c1', webhookSecret: 'bi-mat-webhook' })

test('verify trả tên và @username; token sai là lỗi auth, thông điệp không chứa token', async () => {
  expect(await ad().verify()).toEqual({ externalRef: '@shop_anphat_bot', name: 'Shop An Phát' })
  const e = await ad('123456:SAI-TOKEN-XYZ-khong-dung-that-00').verify().then(() => { throw new Error('phải lỗi') }, (x: SendError) => x)
  expect(e).toBeInstanceOf(SendError)
  expect(e.code).toBe('auth'); expect(e.kind).toBe('permanent')
  expect(String(e.message) + String(e.stack)).not.toContain('SAI-TOKEN')
  expect(JSON.stringify(e)).not.toContain('SAI-TOKEN')
})

test('start đặt webhook kèm secret; stop gỡ webhook', async () => {
  await ad().start()
  expect(tg.webhook).toEqual({ url: 'http://127.0.0.1:1/hook/telegram/c1', secret: 'bi-mat-webhook' })
  expect(tg.allowedUpdates).toEqual(['message', 'my_chat_member', 'message_reaction'])
  await ad().stop()
  expect(tg.webhook).toBeNull()
})

test('gửi chữ và tệp', async () => {
  expect((await ad().send({ kind: 'direct', externalId: '501' }, { text: 'Dạ chào chị' })).externalId).toMatch(/^\d+$/)
  await ad().send({ kind: 'direct', externalId: '501' }, { file: { name: 'bang-gia.pdf', mime: 'application/pdf', data: Buffer.from('%PDF') } })
  await ad().send({ kind: 'direct', externalId: '501' }, { file: { name: 'loi-chao.mp3', mime: 'audio/mpeg', data: Buffer.from('ID3') } })
  expect(tg.sent.slice(-3).map((s) => [s.method, s.chatId, s.text ?? s.fileName])).toEqual([
    ['sendMessage', '501', 'Dạ chào chị'], ['sendDocument', '501', 'bang-gia.pdf'], ['sendAudio', '501', 'loi-chao.mp3'],
  ])
})

test('429 là lỗi tạm thời theo retry_after; 403 vĩnh viễn; 5xx tạm thời; chữ quá dài bị từ chối', async () => {
  tg.failNext({ status: 429, description: 'Too Many Requests', retryAfter: 7 })
  const a = await ad().send({ kind: 'direct', externalId: '501' }, { text: 'x' }).then(() => { throw new Error('phải lỗi') }, (x: SendError) => x)
  expect([a.kind, a.code, a.retryAfterMs]).toEqual(['temporary', 'rate', 7000])
  tg.failNext({ status: 403, description: 'Forbidden: bot was blocked by the user' })
  const b = await ad().send({ kind: 'direct', externalId: '501' }, { text: 'x' }).then(() => { throw new Error('phải lỗi') }, (x: SendError) => x)
  expect([b.kind, b.code]).toEqual(['permanent', 'blocked'])
  tg.failNext({ status: 502 })
  expect((await ad().send({ kind: 'direct', externalId: '501' }, { text: 'x' }).then(() => { throw new Error('phải lỗi') }, (x: SendError) => x)).kind).toBe('temporary')
  const c = await ad().send({ kind: 'direct', externalId: '501' }, { text: 'x'.repeat(4097) }).then(() => { throw new Error('phải lỗi') }, (x: SendError) => x)
  expect([c.kind, c.code]).toEqual(['permanent', 'bad_request'])
})

test('đọc update: riêng, nhóm có nhắc, nhóm trả lời bot, nhóm không nhắc, bot được thêm vào nhóm, tin của bot bị bỏ', () => {
  const dm = parseTelegramUpdate({ update_id: 1, message: { message_id: 5, date: 1_800_000_000, chat: { id: 501, type: 'private' }, from: { id: 501, is_bot: false, first_name: 'Hạnh', last_name: 'Nguyễn' }, text: 'Cho chị hỏi giá' } }, '@shop_anphat_bot')
  expect(dm).toEqual({ type: 'message', message: { thread: { kind: 'direct', externalId: '501' }, from: { externalId: '501', name: 'Hạnh Nguyễn' }, externalId: '5', text: 'Cho chị hỏi giá', mentionsBot: true, at: new Date(1_800_000_000_000) } })
  const g = (extra: Record<string, unknown>, text: string) => parseTelegramUpdate({ update_id: 2, message: { message_id: 6, date: 1, chat: { id: -9, type: 'supergroup', title: 'Đại lý miền Nam' }, from: { id: 7, is_bot: false, first_name: 'Quân' }, text, ...extra } }, '@shop_anphat_bot')
  expect((g({ entities: [{ type: 'mention', offset: 0, length: 16 }] }, '@shop_anphat_bot giá sỉ?') as { message: { mentionsBot: boolean } }).message.mentionsBot).toBe(true)
  expect((g({ reply_to_message: { message_id: 1, from: { id: 1, is_bot: true, username: 'shop_anphat_bot' } } }, 'còn hàng không') as { message: { mentionsBot: boolean } }).message.mentionsBot).toBe(true)
  expect((g({}, 'mọi người ơi') as { message: { mentionsBot: boolean; thread: { title?: string } } }).message).toMatchObject({ mentionsBot: false, thread: { kind: 'group', externalId: '-9', title: 'Đại lý miền Nam' } })
  expect(parseTelegramUpdate({ update_id: 3, my_chat_member: { chat: { id: -9, type: 'supergroup', title: 'Đại lý miền Nam' }, new_chat_member: { status: 'member' } } }, '@shop_anphat_bot'))
    .toEqual({ type: 'joined_group', thread: { kind: 'group', externalId: '-9', title: 'Đại lý miền Nam' } })
  expect(parseTelegramUpdate({ update_id: 4, message: { message_id: 7, date: 1, chat: { id: 501, type: 'private' }, from: { id: 9, is_bot: true, first_name: 'x' }, text: 'y' } }, '@shop_anphat_bot')).toBeNull()
  expect(parseTelegramUpdate({ update_id: 5, message: { message_id: 8, date: 1, chat: { id: 501, type: 'private' }, from: { id: 501, is_bot: false, first_name: 'Hạnh' }, photo: [{}] } }, '@shop_anphat_bot'))
    .toMatchObject({ message: { text: '[Ảnh]' } })
})

const fail = async (p: Promise<unknown>) => p.then(() => { throw new Error('phải lỗi') }, (x: SendError) => x)
const TOKEN = '7000000001:AAE-gia-e2e-token-khong-dung-that-0001'
const adF = (f: typeof fetch, extra: Record<string, unknown> = {}) => new TelegramAdapter({ token: TOKEN, apiUrl: 'http://x', fetch: f, ...extra })
const T = { kind: 'direct' as const, externalId: '501' }
const jsonRes = (status: number, body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers })

test('token sai định dạng bị từ chối ngay trong constructor, không in token; toJSON không lộ token', () => {
  expect(() => new TelegramAdapter({ token: 'abc:SECRET', apiUrl: 'http://x' })).toThrow(SendError)
  try { new TelegramAdapter({ token: 'abc:SECRET', apiUrl: 'http://x' }) } catch (e) { expect(String((e as Error).message) + (e as Error).stack).not.toContain('SECRET') }
  const a = ad()
  expect(JSON.stringify(a)).toBe('{"kind":"telegram"}')
  expect(JSON.stringify({ ...a })).not.toContain(tg.token)
})

test('lỗi mạng: thông điệp, stack, JSON không chứa token', async () => {
  const f = (async () => { throw new TypeError(`fetch failed: http://x/bot${TOKEN}/sendMessage`) }) as unknown as typeof fetch
  const e = await fail(adF(f).send(T, { text: 'a' }))
  expect([e.kind, e.code]).toEqual(['temporary', 'network'])
  for (const t of [e.message, e.stack ?? '', JSON.stringify(e), String(e)]) expect(t).not.toContain('AAE-gia')
})

test('timeout là lỗi tạm thời network', async () => {
  const f = ((_u: string, init: RequestInit) => new Promise((_r, rej) => init.signal!.addEventListener('abort', () => rej(init.signal!.reason)))) as unknown as typeof fetch
  const e = await fail(adF(f, { timeoutMs: 30 }).send(T, { text: 'a' }))
  expect([e.kind, e.code]).toEqual(['temporary', 'network'])
})

test('400 chat not found là permanent gone', async () => {
  tg.failNext({ status: 400, description: 'Bad Request: chat not found' })
  const e = await fail(ad().send(T, { text: 'a' }))
  expect([e.kind, e.code]).toEqual(['permanent', 'gone'])
})

test('phản hồi quá 1 MB: temporary upstream', async () => {
  const big = new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array(600_000)); c.enqueue(new Uint8Array(600_000)); c.close() } }), { status: 200 })
  const e = await fail(adF((async () => big) as unknown as typeof fetch).send(T, { text: 'a' }))
  expect([e.kind, e.code]).toEqual(['temporary', 'upstream'])
})

test('200 nhưng body hỏng hoặc không ok: temporary upstream', async () => {
  for (const r of [() => new Response('<html>', { status: 200 }), () => jsonRes(200, { ok: false })]) {
    const e = await fail(adF((async () => r()) as unknown as typeof fetch).send(T, { text: 'a' }))
    expect([e.kind, e.code]).toEqual(['temporary', 'upstream'])
  }
})

test('retry_after trần 300 giây; đọc header Retry-After khi body không JSON', async () => {
  const e1 = await fail(adF((async () => jsonRes(429, { ok: false, error_code: 429, parameters: { retry_after: 99999 } })) as unknown as typeof fetch).send(T, { text: 'a' }))
  expect(e1.retryAfterMs).toBe(300_000)
  const e2 = await fail(adF((async () => new Response('slow down', { status: 429, headers: { 'retry-after': '12' } })) as unknown as typeof fetch).send(T, { text: 'a' }))
  expect([e2.code, e2.retryAfterMs]).toEqual(['rate', 12_000])
})

test('404 là auth cho mọi method', async () => {
  const e = await fail(adF((async () => jsonRes(404, { ok: false, error_code: 404, description: 'Not Found' })) as unknown as typeof fetch).send(T, { text: 'a' }))
  expect([e.kind, e.code]).toEqual(['permanent', 'auth'])
})

test('tệp quá lớn bị chặn trước khi gọi; ảnh 400 thử lại bằng sendDocument; multipart có timeout riêng', async () => {
  let calls = 0
  const counting = (async () => { calls++; return jsonRes(200, { ok: true, result: { message_id: 1 } }) }) as unknown as typeof fetch
  const a = adF(counting)
  const e1 = await fail(a.send(T, { file: { name: 'a.pdf', mime: 'application/pdf', data: Buffer.alloc(50 * 1024 * 1024 + 1) } }))
  expect([e1.code, calls]).toEqual(['bad_request', 0])
  // Ảnh trên 10 MB sendPhoto không nhận: gửi dưới dạng tệp.
  const big: string[] = []
  await adF((async (u: string) => { big.push(u.split('/').pop()!); return jsonRes(200, { ok: true, result: { message_id: 1 } }) }) as unknown as typeof fetch).send(T, { file: { name: 'a.png', mime: 'image/png', data: Buffer.alloc(10 * 1024 * 1024 + 1) } })
  expect(big).toEqual(['sendDocument'])
  const methods: string[] = []
  const timeouts: Array<boolean> = []
  const f = (async (u: string, init: RequestInit) => {
    methods.push(u.split('/').pop()!); timeouts.push(init.body instanceof FormData)
    return methods.length === 1 ? jsonRes(400, { ok: false, error_code: 400, description: 'Bad Request: PHOTO_INVALID_DIMENSIONS' }) : jsonRes(200, { ok: true, result: { message_id: 9 } })
  }) as unknown as typeof fetch
  expect((await adF(f).send(T, { file: { name: 'a.png', mime: 'image/png', data: Buffer.from('x') } })).externalId).toBe('9')
  expect(methods).toEqual(['sendPhoto', 'sendDocument'])
  // multipart dùng fileTimeoutMs, không dùng timeoutMs của JSON
  const slow = (async () => { await new Promise((r) => setTimeout(r, 80)); return jsonRes(200, { ok: true, result: { message_id: 2 } }) }) as unknown as typeof fetch
  expect((await adF(slow, { timeoutMs: 10 }).send(T, { file: { name: 'a.pdf', mime: 'application/pdf', data: Buffer.from('x') } })).externalId).toBe('2')
})

test('cắt chuỗi không làm hỏng cặp surrogate', () => {
  const s = 'a'.repeat(7999) + '😀' + 'z'
  const c = cutText(s, 8000)
  expect(c).toBe('a'.repeat(7999))
  expect(cutText('😀😀', 3)).toBe('😀')
  const u = parseTelegramUpdate({ update_id: 1, message: { message_id: 1, date: 1, chat: { id: 5, type: 'private' }, from: { id: 5, is_bot: false, first_name: 'A' }, text: s } }, '@b')
  expect((u as { message: { text: string } }).message.text).toBe('a'.repeat(7999))
})

test('parseTelegramUpdate an toàn khi thiếu chat; /lenh@tenbot trong nhóm là nhắc bot', () => {
  expect(parseTelegramUpdate({ message: { message_id: 1, date: 1, from: { id: 1, is_bot: false }, text: 'x' } }, '@b')).toBeNull()
  expect(parseTelegramUpdate({ my_chat_member: { new_chat_member: { status: 'member' } } }, '@b')).toBeNull()
  expect(parseTelegramUpdate(null, '@b')).toBeNull()
  const g = (text: string) => parseTelegramUpdate({ message: { message_id: 1, date: 1, chat: { id: -9, type: 'group', title: 'G' }, from: { id: 7, is_bot: false, first_name: 'Q' }, text } }, '@shop_anphat_bot') as { message: { mentionsBot: boolean } }
  expect(g('/gia@shop_anphat_bot').message.mentionsBot).toBe(true)
  expect(g('/gia@bot_khac').message.mentionsBot).toBe(false)
})

test('start kiểm webhookSecret hợp lệ', async () => {
  for (const secret of ['', 'có dấu', 'a'.repeat(257), 'a b']) {
    await expect(new TelegramAdapter({ token: tg.token, apiUrl: tg.url, webhookUrl: 'http://127.0.0.1:1/h', webhookSecret: secret }).start()).rejects.toThrow()
  }
})

test('Telegram giả trả 400 khi JSON hỏng', async () => {
  const r = await fetch(`${tg.url}/bot${tg.token}/sendMessage`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{hong' })
  expect(r.status).toBe(400)
})

test('6E3: tin nhóm có danh sách nhắc (chữ thường, theo thứ tự), người được trả lời, @username người gửi; bot khác trong nhóm là người gửi tự động', () => {
  const g = (extra: Record<string, unknown>, text: string, from: Record<string, unknown> = { id: 7, is_bot: false, first_name: 'Quân', username: 'Quan_AP' }) =>
    parseTelegramUpdate({ update_id: 2, message: { message_id: 6, date: 1, chat: { id: -9, type: 'supergroup', title: 'Khách sỉ An Phát' }, from, text, ...extra } }, '@mai_anphat_bot') as { message: Inbound } | null
  const two = g({ entities: [{ type: 'mention', offset: 0, length: 15 }, { type: 'mention', offset: 16, length: 15 }] }, '@Tin_AnPhat_Bot @mai_anphat_bot giá?')!
  expect(two.message).toMatchObject({ mentions: ['@tin_anphat_bot', '@mai_anphat_bot'], mentionsBot: true, from: { externalId: '7', handle: '@quan_ap' } })
  expect(g({ reply_to_message: { message_id: 1, from: { id: 2, is_bot: true, username: 'tin_anphat_bot' } } }, 'còn hàng?')!.message).toMatchObject({ replyTo: '@tin_anphat_bot', mentionsBot: false })
  expect(g({}, 'tin tự động', { id: 3, is_bot: true, first_name: 'Đơn hàng', username: 'donhang_bot' })!.message.from).toMatchObject({ automated: true, handle: '@donhang_bot' })
  // Tin của chính bot này: bỏ.
  expect(g({}, 'x', { id: 4, is_bot: true, first_name: 'Mai', username: 'mai_anphat_bot' })).toBeNull()
  // Tin riêng: không có trường mới (hình cũ giữ nguyên).
  const dm = parseTelegramUpdate({ update_id: 1, message: { message_id: 5, date: 1, chat: { id: 501, type: 'private' }, from: { id: 501, is_bot: false, first_name: 'Hạnh' }, text: 'a' } }, '@mai_anphat_bot') as { message: Inbound }
  expect('mentions' in dm.message || 'replyTo' in dm.message).toBe(false)
})

test('parseTelegramReactions: thêm 👍 và gỡ 👎 ra hai sự kiện; custom_emoji bỏ qua', () => {
  const evs = parseTelegramReactions({ update_id: 9, message_reaction: { chat: { id: 501, type: 'private' }, message_id: 42, user: { id: 501, is_bot: false, first_name: 'Hạnh' }, date: 1800000000, old_reaction: [{ type: 'emoji', emoji: '👎' }], new_reaction: [{ type: 'emoji', emoji: '👍' }, { type: 'custom_emoji', custom_emoji_id: 'x' }] } })
  // Gỡ đứng trước thêm.
  expect(evs).toEqual([
    expect.objectContaining({ emoji: '👎', added: false }),
    expect.objectContaining({ type: 'reaction', externalMessageId: '42', emoji: '👍', added: true, platform: 'telegram', thread: { kind: 'direct', externalId: '501' }, from: { externalId: '501', name: 'Hạnh' }, at: new Date(1800000000 * 1000) }),
  ])
})

test('parseTelegramReactions: emoji giữ nguyên ở cả hai bên không ra sự kiện; nhóm; ẩn danh (actor_chat) và bot bị bỏ', () => {
  const m = (o: Record<string, unknown>) => ({ message_reaction: { chat: { id: -100, type: 'supergroup' }, message_id: 7, date: 1, old_reaction: [], new_reaction: [{ type: 'emoji', emoji: '❤' }], ...o } })
  expect(parseTelegramReactions(m({ user: { id: 5, is_bot: false, first_name: 'An' }, old_reaction: [{ type: 'emoji', emoji: '👍' }], new_reaction: [{ type: 'emoji', emoji: '👍' }] }))).toEqual([])
  expect(parseTelegramReactions(m({ user: { id: 5, is_bot: false, first_name: 'An' } }))).toEqual([expect.objectContaining({ emoji: '❤', added: true, thread: { kind: 'group', externalId: '-100' } })])
  expect(parseTelegramReactions(m({ actor_chat: { id: -100, type: 'supergroup' } }))).toEqual([])
  expect(parseTelegramReactions(m({ user: { id: 6, is_bot: true, first_name: 'Bot' } }))).toEqual([])
  expect(parseTelegramReactions(m({ user: { id: 5, is_bot: false, first_name: 'An' }, new_reaction: [{ type: 'paid' }] }))).toEqual([])
  expect(parseTelegramReactions({ update_id: 1, message: {} })).toEqual([])
  expect(parseTelegramUpdate({ update_id: 9, message_reaction: { chat: { id: 5, type: 'private' }, message_id: 1, user: { id: 5, is_bot: false }, date: 1, new_reaction: [] } }, '@x')).toBeNull()
})
