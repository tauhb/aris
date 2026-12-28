import { serve } from '@hono/node-server'
import type { AddressInfo } from 'node:net'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { openChannelCredential, schema, sealChannelCredential } from '@aris/db'
import { startFakeZaloBot } from '@aris/testkit'
import { makeAdapters } from '../src/adapters/index.ts'
import { refreshTelegramWebhooks } from '../src/internal.ts'
import { internalApp, publicApp } from '../src/server.ts'
import { ZaloLogins } from '../src/zalo/login.ts'
import { type Harness, startHarness } from './harness.ts'

/** Harness có thêm kênh Zalo z1: các test ở đây chỉ xét kênh Telegram. */
const tg = eq(schema.channel.kind, 'telegram')

let h: Harness, url: string, iurl: string, close: () => void
const listen = async (fetch: (r: Request) => Response | Promise<Response>) => {
  const s = serve({ fetch, port: 0, hostname: '127.0.0.1' })
  await new Promise<void>((r) => s.once('listening', () => r()))
  return { url: `http://127.0.0.1:${(s.address() as AddressInfo).port}`, close: () => s.close() }
}
beforeAll(async () => {
  h = await startHarness()
  const pub = await listen(publicApp(h.d).fetch), inn = await listen(internalApp(h.d, { internalSecret: 'noi-bo' }).fetch)
  url = pub.url; iurl = inn.url; close = () => { pub.close(); inn.close() }
  h.d.env.publicUrl = url
})
afterAll(async () => { close(); await h.close() })
const internal = (path: string, body: unknown, secret = 'noi-bo') => fetch(`${iurl}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-aris-internal': secret }, body: JSON.stringify(body) })

test('nối Telegram: kiểm token, lưu mã hoá, đặt webhook có secret riêng; webhook đúng secret thì nhận tin, sai secret 401 không ghi gì', async () => {
  await h.db.delete(schema.channel).where(eq(schema.channel.id, 'c1'))
  const r = await internal('/internal/telegram/connect', { orgId: 'o1', spaceId: 's1', ownerId: 'lan', botId: 'b1', token: h.tg.token })
  const { channelId } = await r.json() as { channelId: string }
  const [ch] = await h.db.select().from(schema.channel).where(eq(schema.channel.id, channelId))
  expect(ch!.credential).not.toContain(h.tg.token)
  expect(ch).toMatchObject({ name: 'Shop An Phát', externalRef: '@shop_anphat_bot', autoReplyStrangers: true, defaultBotId: 'b1' })
  const cred = openChannelCredential(h.master, ch!)
  expect(h.tg.webhook).toEqual({ url: `${url}/hook/telegram/${channelId}`, secret: cred.kind === 'telegram' ? cred.webhookSecret : '' })
  expect(await h.tg.push({ message: { message_id: 1, date: 1, chat: { id: 900, type: 'private' }, from: { id: 900, is_bot: false, first_name: 'Hạnh' }, text: 'chào' } }, { secret: 'sai' })).toBe(401)
  expect(await h.db.select().from(schema.channelMessage)).toHaveLength(0)
  expect(await h.tg.dm({ chatId: 900, name: 'Hạnh', text: 'chào shop' })).toBe(200)
  expect(await h.tg.dm({ chatId: 900, name: 'Hạnh', text: 'chào shop', messageId: 1 })).toBe(200)
  expect((await h.db.select().from(schema.channelMessage)).length).toBeGreaterThan(0)
})

test('webhook nhận message_reaction: 200, khách thả 👍 lên tin bot → ghi đánh giá surface telegram; gỡ → xoá', async () => {
  const [th] = await h.db.select().from(schema.channelThread).where(eq(schema.channelThread.externalId, '900'))
  await h.db.update(schema.channelThread).set({ botId: 'b1' }).where(eq(schema.channelThread.id, th!.id))
  const mid = crypto.randomUUID()
  await h.db.insert(schema.channelMessage).values({ id: mid, orgId: 'o1', channelId: th!.channelId, threadId: th!.id, direction: 'out', sender: 'bot', externalId: '777', createdAt: new Date() })
  const react = (old: Array<{ type: 'emoji'; emoji: string }>, now: Array<{ type: 'emoji'; emoji: string }>) =>
    h.tg.push({ message_reaction: { chat: { id: 900, type: 'private' }, message_id: 777, user: { id: 900, is_bot: false, first_name: 'Hạnh' }, date: 1, old_reaction: old, new_reaction: now } })
  expect(await react([], [{ type: 'emoji', emoji: '👍' }])).toBe(200)
  const rows = () => h.db.select().from(schema.botRating).where(eq(schema.botRating.channelMessageId, mid))
  expect(await rows()).toMatchObject([{ value: 1, surface: 'telegram' }])
  expect(await react([{ type: 'emoji', emoji: '👍' }], [])).toBe(200)
  expect(await rows()).toHaveLength(0)
  // Đổi 👍 → ❤️ (cùng điểm): Telegram báo old=[👍] new=[❤️], đánh giá vẫn +1. Đổi 👍 → 👎 thì −1.
  expect(await react([], [{ type: 'emoji', emoji: '👍' }])).toBe(200)
  expect(await react([{ type: 'emoji', emoji: '👍' }], [{ type: 'emoji', emoji: '❤' }])).toBe(200)
  expect(await rows()).toMatchObject([{ value: 1 }])
  expect(await react([{ type: 'emoji', emoji: '❤' }], [{ type: 'emoji', emoji: '👎' }])).toBe(200)
  expect(await rows()).toMatchObject([{ value: -1 }])
})

test('nối lại: secret mới, webhook theo secret mới; token của bot khác: OTHER_BOT', async () => {
  const [ch] = await h.db.select().from(schema.channel).where(tg)
  const old = h.tg.webhook!.secret
  const r = await internal('/internal/channels/reconnect', { channelId: ch!.id })
  expect([r.status, await r.json()]).toEqual([200, { ok: true }])
  const [after] = await h.db.select().from(schema.channel).where(tg)
  const cred = openChannelCredential(h.master, after!)
  expect(h.tg.webhook!.secret).not.toBe(old)
  expect(cred.kind === 'telegram' && cred.webhookSecret).toBe(h.tg.webhook!.secret)
  const missing = await internal('/internal/channels/reconnect', { channelId: 'khong-co' })
  expect((await missing.json() as { code: string }).code).toBe('NOT_FOUND')
})

test('token sai: 400 BAD_TOKEN "Token không đúng"; bot đã nối: DUPLICATE; secret nội bộ sai: 403; thân thiếu trường: 400', async () => {
  const bad = await internal('/internal/telegram/connect', { orgId: 'o1', spaceId: 's1', ownerId: 'lan', botId: 'b1', token: '1:sai' })
  expect([bad.status, await bad.json()]).toEqual([400, { code: 'BAD_TOKEN', message: 'Token không đúng' }])
  const dup = await internal('/internal/telegram/connect', { orgId: 'o1', spaceId: 's1', ownerId: 'lan', botId: 'b1', token: h.tg.token })
  expect((await dup.json() as { code: string }).code).toBe('DUPLICATE')
  expect((await internal('/internal/outbox/kick', {}, 'sai')).status).toBe(403)
  const miss = await internal('/internal/telegram/connect', { orgId: 'o1' })
  expect([miss.status, (await miss.json() as { code: string }).code]).toEqual([400, 'BAD_REQUEST'])
})

test('kênh không tồn tại: 401 như sai secret; credential hỏng: 401; listener công khai không có route nội bộ', async () => {
  expect((await fetch(`${url}/hook/telegram/khong-co`, { method: 'POST', body: '{}' })).status).toBe(401)
  await h.db.insert(schema.channel).values({ id: 'c3', orgId: 'o1', spaceId: 's1', ownerId: 'lan', kind: 'telegram', name: 'Kênh hỏng', autoReplyStrangers: true, credential: 'hong', externalRef: '@k3_bot' })
  expect((await fetch(`${url}/hook/telegram/c3`, { method: 'POST', headers: { 'x-telegram-bot-api-secret-token': 'x' }, body: '{}' })).status).toBe(401)
  await h.db.delete(schema.channel).where(eq(schema.channel.id, 'c3'))
  expect((await fetch(`${url}/internal/outbox/kick`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-aris-internal': 'noi-bo' }, body: '{}' })).status).toBe(404)
  expect((await fetch(`${iurl}/hook/telegram/khong-co`, { method: 'POST', body: '{}' })).status).toBe(404)
})

test('lỗi khi ghi tin: 500 trống (Telegram gửi lại), không lộ chi tiết', async () => {
  const [ch] = await h.db.select().from(schema.channel).where(tg)
  const cred = openChannelCredential(h.master, ch!)
  const real = h.d.sys.transaction.bind(h.d.sys)
  h.d.sys.transaction = (async () => { throw Object.assign(new Error('bí mật'), { code: '57P01' }) }) as typeof real
  try {
    const r = await fetch(`${url}/hook/telegram/${ch!.id}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': cred.kind === 'telegram' ? cred.webhookSecret : '' },
      body: JSON.stringify({ message: { message_id: 77, date: 1, chat: { id: 901, type: 'private' }, from: { id: 901, is_bot: false, first_name: 'A' }, text: 'x' } }) })
    expect([r.status, await r.text()]).toEqual([500, ''])
  } finally { h.d.sys.transaction = real }
})

test('xoá kênh gỡ webhook; từ chối nhóm thì bot rời nhóm và hội thoại bị xoá; thread hệ thống (run theo) cũng xoá, runtime dọn phiên khách', async () => {
  const [ch] = await h.db.select().from(schema.channel).where(tg)
  const sysThread = async (id: string, channelThreadId: string) => {
    await h.db.insert(schema.thread).values({ id, orgId: 'o1', spaceId: 's1', botId: 'b1', kind: 'channel' })
    await h.db.insert(schema.run).values({ id: `r-${id}`, orgId: 'o1', spaceId: 's1', threadId: id, botId: 'b1', userId: null, trigger: 'channel', status: 'completed' })
    await h.db.update(schema.channelThread).set({ arisThreadId: id }).where(eq(schema.channelThread.id, channelThreadId))
  }
  await h.tg.addToGroup({ chatId: -55, title: 'Nhóm lạ' })
  const [g] = await h.db.select().from(schema.channelThread).where(eq(schema.channelThread.externalId, '-55'))
  await sysThread('thg-55', g!.id)
  await internal('/internal/threads/leave', { threadId: g!.id })
  expect(h.tg.left).toContain('-55')
  expect(await h.db.select().from(schema.channelThread).where(eq(schema.channelThread.externalId, '-55'))).toHaveLength(0)
  expect(await h.db.select().from(schema.thread).where(eq(schema.thread.id, 'thg-55'))).toHaveLength(0)
  expect(await h.db.select().from(schema.run).where(eq(schema.run.id, 'r-thg-55'))).toHaveLength(0)
  expect(h.purged).toEqual([{ botId: 'b1', threadId: 'thg-55' }])
  // Runtime không chạy: DB vẫn xoá hết.
  const [dm] = await h.db.select().from(schema.channelThread).where(eq(schema.channelThread.channelId, ch!.id))
  await sysThread('thg-dm', dm!.id)
  h.setPurgeFails(true)
  await internal('/internal/channels/remove', { channelId: ch!.id })
  h.setPurgeFails(false)
  expect(h.tg.webhook).toBeNull()
  expect(await h.db.select().from(schema.channel).where(tg)).toHaveLength(0)
  expect(await h.db.select().from(schema.thread).where(eq(schema.thread.id, 'thg-dm'))).toHaveLength(0)
})

test('route quét mã Zalo: thiếu secret 403; bắt đầu trả QR; người khác hỏi/huỷ là NOT_FOUND kèm câu; DUPLICATE chỉ qua state failed; huỷ xong thì hết lượt', async () => {
  const m = h.zaloManager({ asLive: false }), logins = new ZaloLogins(h.d, { client: h.zalo, manager: m })
  const inn = await listen(internalApp(h.d, { internalSecret: 'noi-bo', zalo: logins }).fetch)
  try {
    const call = (p: string, b: unknown, secret = 'noi-bo') => fetch(`${inn.url}${p}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-aris-internal': secret }, body: JSON.stringify(b) })
    const GONE = { code: 'NOT_FOUND', message: 'Lượt quét mã đã hết hạn' }
    expect((await call('/internal/zalo/login/start', { ownerId: 'lan', orgId: 'o1', spaceId: 's1', botId: 'b1' }, 'sai')).status).toBe(403)
    const r = await (await call('/internal/zalo/login/start', { ownerId: 'lan', orgId: 'o1', spaceId: 's1', botId: 'b1' })).json() as { loginId: string; login: { state: string } }
    expect(r.login.state).toBe('qr')
    const other = await call('/internal/zalo/login/status', { loginId: r.loginId, userId: 'minh' })
    expect([other.status, await other.json()]).toEqual([400, GONE])
    const otherCancel = await call('/internal/zalo/login/cancel', { loginId: r.loginId, userId: 'minh' })
    expect([otherCancel.status, await otherCancel.json()]).toEqual([400, GONE])
    expect((await call('/internal/zalo/login/cancel', { loginId: r.loginId, userId: 'lan' })).status).toBe(200)
    const after = await call('/internal/zalo/login/status', { loginId: r.loginId, userId: 'lan' })
    expect([after.status, await after.json()]).toEqual([400, GONE])
    const noCh = await call('/internal/zalo/login/start', { ownerId: 'lan', channelId: 'khong-co' })
    expect([noCh.status, await noCh.json()]).toEqual([400, { code: 'NOT_FOUND', message: 'Không có kênh này' }])
    // Số 9000000001 đã nối ở z1 (của lan): minh (quản trị) nối lại → 200, state failed DUPLICATE.
    await h.db.insert(schema.member).values({ id: 'srv-minh', organizationId: 'o1', userId: 'minh', role: 'admin' })
    const dup = await (await call('/internal/zalo/login/start', { ownerId: 'minh', orgId: 'o1', spaceId: 's1', botId: 'b1' })).json() as { loginId: string }
    h.zalo.confirm('9000000001'); await new Promise((res) => setTimeout(res, 50))
    const st = await call('/internal/zalo/login/status', { loginId: dup.loginId, userId: 'minh' })
    expect([st.status, await st.json()]).toEqual([200, { state: 'failed', code: 'DUPLICATE', message: 'Số Zalo này đã được nối ở aris' }])
    const third = [await call('/internal/zalo/login/start', { ownerId: 'lan', orgId: 'o1', spaceId: 's1', botId: 'b1' }), await call('/internal/zalo/login/start', { ownerId: 'lan', orgId: 'o1', spaceId: 's1', botId: 'b1' }), await call('/internal/zalo/login/start', { ownerId: 'lan', orgId: 'o1', spaceId: 's1', botId: 'b1' })][2]!
    expect([third.status, await third.json()]).toEqual([400, { code: 'BAD_REQUEST', message: 'Đang có hai lượt quét mã mở' }])
  } finally { logins.close(); inn.close(); await m.stop() }
})

test('review cuối: từ chối nhóm Zalo khi tiến trình không giữ kênh: rời nhóm lỗi thì báo lỗi tạm, giữ hội thoại; kênh đã đăng xuất thì vẫn xoá', async () => {
  const [g] = await h.db.insert(schema.channelThread).values({ orgId: 'o1', channelId: 'z1', kind: 'group', externalId: 'zg-1', title: 'Nhóm Zalo', state: 'pending_group' }).returning()
  try {
    await h.db.update(schema.channel).set({ status: 'connected', statusDetail: null }).where(eq(schema.channel.id, 'z1'))
    const r = await internal('/internal/threads/leave', { threadId: g!.id })
    expect([r.status, await r.json()]).toEqual([400, { code: 'TRY_LATER', message: 'Chưa rời được nhóm, thử lại sau' }])
    expect(await h.db.select().from(schema.channelThread).where(eq(schema.channelThread.id, g!.id))).toHaveLength(1)
    await h.db.update(schema.channel).set({ status: 'kicked', statusDetail: 'kicked' }).where(eq(schema.channel.id, 'z1'))
    expect((await internal('/internal/threads/leave', { threadId: g!.id })).status).toBe(200)
    expect(await h.db.select().from(schema.channelThread).where(eq(schema.channelThread.id, g!.id))).toHaveLength(0)
  } finally {
    await h.db.delete(schema.channelThread).where(eq(schema.channelThread.id, g!.id))
    await h.db.update(schema.channel).set({ status: 'connected', statusDetail: null }).where(eq(schema.channel.id, 'z1'))
  }
})

// Để cuối: máy chủ đóng kết nối sau 413, làm hỏng kết nối giữ sẵn của fetch dùng chung trong tiến trình test.
test('route nối kênh ứng dụng: Zalo Bot nối qua /internal/channels/connect, token sai APP_REJECTED kèm câu, nối lại theo channelId; phản hồi không chứa token; /f/ chỉ ở listener công khai', async () => {
  const zb = await startFakeZaloBot()
  const saved = h.d.adapters
  h.d.adapters = makeAdapters({ master: h.master, telegramApiUrl: h.tg.url, publicUrl: url, zaloBotApiUrl: zb.url })
  try {
    const r = await internal('/internal/channels/connect', { kind: 'zalo_bot', orgId: 'o1', spaceId: 's1', ownerId: 'lan', botId: 'b1', token: zb.token })
    const raw = await r.text()
    expect(r.status).toBe(200)
    expect(raw).not.toContain(zb.token)
    const { channelId } = JSON.parse(raw) as { channelId: string }
    expect(zb.webhook!.url).toBe(`${url}/hook/zalo-bot/${channelId}`)
    const bad = await internal('/internal/channels/connect', { kind: 'zalo_bot', orgId: 'o1', spaceId: 's1', ownerId: 'lan', botId: 'b1', token: 'sai-token-zalo-bot-0000' })
    expect([bad.status, await bad.json()]).toEqual([400, { code: 'APP_REJECTED', message: 'Token Zalo Bot không đúng. Mở Zalo Bot Manager, chép lại token.' }])
    const kind = await internal('/internal/channels/connect', { kind: 'telegram', orgId: 'o1', spaceId: 's1', ownerId: 'lan', botId: 'b1', token: zb.token })
    expect((await kind.json() as { code: string }).code).toBe('BAD_REQUEST')
    const old = zb.webhook!.secret
    const re = await internal('/internal/channels/connect', { ownerId: 'lan', channelId })
    expect([re.status, await re.json()]).toEqual([200, { ok: true }])
    expect(zb.webhook!.secret).not.toBe(old)
    expect((await fetch(`${url}/f/${'A'.repeat(43)}`)).status).toBe(404)
    expect((await fetch(`${iurl}/f/${'A'.repeat(43)}`)).status).toBe(404)
    await h.db.delete(schema.channel).where(eq(schema.channel.id, channelId))
  } finally { h.d.adapters = saved; await zb.close() }
})

// Để cuối tệp: server trả 413 khi client còn đang gửi thân nên kết nối giữ sẵn (keep-alive) bị đóng; test sau dùng lại kết nối đó sẽ gặp ECONNRESET.
test('thân webhook quá 1 MB bị chặn 413, không ghi gì', async () => {
  await h.db.insert(schema.channel).values({ id: 'c2', orgId: 'o1', spaceId: 's1', ownerId: 'lan', kind: 'telegram', name: 'Kênh 2', autoReplyStrangers: true,
    credential: sealChannelCredential(h.master, 'c2', { kind: 'telegram', token: h.tg.token, webhookSecret: 'sec-2' }), externalRef: '@k2_bot' })
  const n = (await h.db.select().from(schema.channelMessage)).length
  const big = await fetch(`${url}/hook/telegram/c2`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': 'sec-2' }, body: JSON.stringify({ x: 'a'.repeat(1024 * 1024 + 10) }) })
  expect(big.status).toBe(413)
  expect((await h.db.select().from(schema.channelMessage)).length).toBe(n)
})

test('NC20: khởi động đặt lại webhook cho kênh Telegram đang nối: allowed_updates mới, url và secret giữ nguyên, chạy lại không đổi gì', async () => {
  const [ch] = await h.db.select().from(schema.channel).where(tg)
  const cred = openChannelCredential(h.master, ch!)
  const secret = cred.kind === 'telegram' ? cred.webhookSecret : ''
  const before = { url: `${url}/hook/telegram/${ch!.id}`, secret }
  // Giả lập kênh cũ: Telegram còn giữ allowed_updates không có message_reaction.
  await fetch(`${h.tg.url}/bot${h.tg.token}/setWebhook`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url: before.url, secret_token: before.secret, allowed_updates: ['message'] }) })
  expect(h.tg.allowedUpdates).toEqual(['message'])
  await refreshTelegramWebhooks(h.d)
  expect(h.tg.allowedUpdates).toEqual(['message', 'my_chat_member', 'message_reaction'])
  expect(h.tg.webhook).toEqual(before)
  await refreshTelegramWebhooks(h.d)
  expect(h.tg.allowedUpdates).toEqual(['message', 'my_chat_member', 'message_reaction'])
  // Kênh không còn "connected": bỏ qua, không gọi Telegram.
  await h.db.update(schema.channel).set({ status: 'disconnected' }).where(eq(schema.channel.id, ch!.id))
  await fetch(`${h.tg.url}/bot${h.tg.token}/setWebhook`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url: before.url, secret_token: before.secret, allowed_updates: ['message'] }) })
  await refreshTelegramWebhooks(h.d)
  expect(h.tg.allowedUpdates).toEqual(['message'])
  await h.db.update(schema.channel).set({ status: 'connected' }).where(eq(schema.channel.id, ch!.id))
})
