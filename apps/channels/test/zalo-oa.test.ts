import { serve } from '@hono/node-server'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { openChannelCredential, schema, sealChannelCredential } from '@aris/db'
import { startFakeZaloOa, type FakeZaloOa } from '@aris/testkit'
import { makeAdapters } from '../src/adapters/index.ts'
import { parseZaloOaWebhook, ZaloOaAdapter } from '../src/adapters/zalo-oa.ts'
import { createFileLink } from '../src/files.ts'
import { publicApp } from '../src/server.ts'
import { enqueue, insertMessage, loadChannel } from '../src/store.ts'
import { refreshContact } from '../src/guest-media.ts'
import { catchUpZaloOa } from '../src/zalo-oa/catchup.ts'
import { ZaloOaKeeper } from '../src/zalo-oa/keeper.ts'
import { ZaloOaTokens } from '../src/zalo-oa/tokens.ts'
import { startHarness, type Harness } from './harness.ts'
import { seedFile } from './zalo-bot-harness.ts'

let h: Harness, zo: FakeZaloOa, pub = '', tokens: ZaloOaTokens
beforeAll(async () => {
  h = await startHarness(); zo = await startFakeZaloOa({ refreshDelayMs: 200 })
  const s = serve({ fetch: publicApp(h.d).fetch, port: 0, hostname: '127.0.0.1' })
  await new Promise<void>((r) => s.once('listening', () => r()))
  pub = `http://127.0.0.1:${(s.address() as AddressInfo).port}`
  h.d.env.publicUrl = pub; h.d.mediaLocal = true
  h.d.zaloOa = { appId: zo.appId, appSecret: zo.appSecret, oauthUrl: zo.oauthUrl, apiUrl: zo.apiUrl }
  tokens = new ZaloOaTokens(h.d)
  h.d.adapters = makeAdapters({ master: h.master, telegramApiUrl: h.tg.url, publicUrl: pub, linkFor: (p) => createFileLink(h.d, p), zalo: () => null, zaloOa: { apiUrl: zo.apiUrl, tokens: (id) => tokens.source(id) } })
  zo.webhookUrl = `${pub}/hook/zalo-oa`
  // Cặp mã hợp lệ của máy giả: đi một lượt đổi mã thật.
  const verifier = 'v'.repeat(43)
  const ch = new URL((await fetch(`${zo.oauthUrl}/oa/permission?app_id=${zo.appId}&redirect_uri=http%3A%2F%2Fx%2Fcb&code_challenge=${(await import('node:crypto')).createHash('sha256').update(verifier).digest('base64url')}&state=s`, { redirect: 'manual' })).headers.get('location')!)
  const t = await (await fetch(`${zo.oauthUrl}/oa/access_token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', secret_key: zo.appSecret }, body: new URLSearchParams({ app_id: zo.appId, code: ch.searchParams.get('code')!, grant_type: 'authorization_code', code_verifier: verifier }) })).json()
  await h.db.insert(schema.channel).values({ id: 'zo1', orgId: 'o1', spaceId: 's1', ownerId: 'lan', kind: 'zalo_oa', name: 'An Phát CSKH', defaultBotId: 'b1', autoReplyStrangers: true,
    credential: sealChannelCredential(h.master, 'zo1', { kind: 'zalo_oa', oaId: zo.oa.id, accessToken: t.access_token, refreshToken: t.refresh_token, accessExpiresAt: new Date(h.now().getTime() + 25 * 3_600_000).toISOString() }),
    externalRef: zo.oa.id, refreshExpiresAt: new Date(h.now().getTime() + 90 * 86_400_000) })
  zo.users.set('zu-1', { name: 'Chị Hạnh', avatar: zo.media('hanh.png') })
})
afterAll(async () => { await zo.close(); await h.close() })
const adapter = async () => h.d.adapters.forChannel((await loadChannel(h.db, 'zo1'))!) as ZaloOaAdapter
const cred = async () => openChannelCredential(h.master, (await loadChannel(h.db, 'zo1'))!) as { accessToken: string; refreshToken: string; accessExpiresAt: string }

test('webhook: chữ ký đúng → hội thoại, tên khách lấy sau; sai chữ ký → 401 không ghi; sự kiện quá cũ → bỏ', async () => {
  expect(await zo.dm({ userId: 'zu-1', text: 'Shop ơi', msgId: 'zi-1', at: h.now().getTime() })).toBe(200)
  expect((await h.thread('zu-1')).channelId).toBe('zo1')
  expect(await zo.push({ app_id: zo.appId, event_name: 'user_send_text', timestamp: String(h.now().getTime()), sender: { id: 'zu-x' }, recipient: { id: zo.oa.id }, message: { msg_id: 'zx', text: 'a' } }, { badSignature: true })).toBe(401)
  expect(await zo.dm({ userId: 'zu-old', text: 'cũ', msgId: 'zi-old', at: h.now().getTime() - 16 * 60_000 })).toBe(200)
  expect(await h.db.select().from(schema.channelThread).where(eq(schema.channelThread.externalId, 'zu-old'))).toEqual([])
  expect(await h.db.select().from(schema.channelThread).where(eq(schema.channelThread.externalId, 'zu-x'))).toEqual([])
  await new Promise((r) => setTimeout(r, 300))
  const [k] = await h.db.select().from(schema.channelContact).where(eq(schema.channelContact.externalId, 'zu-1'))
  expect(k!.displayName).toBe('Chị Hạnh')
})

test('echo: msg_id trùng tin aris đã gửi → bỏ; tin aris đang gửi (chưa có mã) trong 2 phút → bỏ; gõ từ Zalo → người trực, free_sent +1', async () => {
  const a = await adapter()
  const { externalId } = await a.send({ kind: 'direct', externalId: 'zu-1' }, { text: 'aris trả lời' })
  const th = await h.thread('zu-1')
  await h.db.insert(schema.channelMessage).values({ orgId: 'o1', channelId: 'zo1', threadId: th.id, direction: 'out', sender: 'bot', externalId })
  expect(await zo.echo({ userId: 'zu-1', text: 'aris trả lời', msgId: externalId, at: h.now().getTime() })).toBe(200)
  const before = (await h.db.select().from(schema.channelContact).where(eq(schema.channelContact.externalId, 'zu-1')))[0]!.freeSent
  expect(await zo.echo({ userId: 'zu-1', text: 'Lan gõ từ Zalo', msgId: 'zout-lan', at: h.now().getTime() })).toBe(200)
  const staff = (await h.texts(th.id)).filter((m) => m.sender === 'staff')
  expect(staff.map((m) => m.text)).toEqual(['Lan gõ từ Zalo'])
  expect((await h.db.select().from(schema.channelContact).where(eq(schema.channelContact.externalId, 'zu-1')))[0]!.freeSent).toBe(before + 1)
  // Tin aris đang gửi (externalId null, dòng hàng đợi còn queued) → echo không rõ mã cũng bỏ.
  const [race] = await h.db.insert(schema.channelMessage).values({ orgId: 'o1', channelId: 'zo1', threadId: th.id, direction: 'out', sender: 'bot', createdAt: h.now() }).returning()
  const [ob] = await h.db.insert(schema.channelOutbox).values({ orgId: 'o1', channelId: 'zo1', messageId: race!.id, nextAt: h.now() }).returning()
  expect(await zo.echo({ userId: 'zu-1', text: 'đang gửi', msgId: 'zout-race', at: h.now().getTime() })).toBe(200)
  expect((await h.texts(th.id)).filter((m) => m.text === 'đang gửi')).toEqual([])
  await h.db.update(schema.channelOutbox).set({ state: 'failed' }).where(eq(schema.channelOutbox.id, ob!.id))
})

test('gửi: chữ cắt 2000; ảnh JPG/PNG ≤ 1 MB tải lên rồi gửi; PDF tải lên kiểu tệp; ảnh quá 1 MB → chữ kèm link', async () => {
  const a = await adapter(); const t = { kind: 'direct' as const, externalId: 'zu-1' }
  const n = zo.sent.length
  await a.send(t, { text: 'a'.repeat(4100) })
  expect(zo.sent.slice(n).map((s) => s.text!.length)).toEqual([2000, 2000, 100])
  await a.send(t, { file: { id: 'f1', name: 'ao.png', mime: 'image/png', data: Buffer.alloc(500_000) } })
  expect(zo.uploads.at(-1)).toMatchObject({ kind: 'image', name: 'ao.png' }); expect(zo.sent.at(-1)!.attachmentId).toMatch(/^att-/)
  await a.send(t, { file: { id: 'f2', name: 'bang-gia.pdf', mime: 'application/pdf', data: Buffer.alloc(1000) } })
  expect(zo.uploads.at(-1)).toMatchObject({ kind: 'file' }); expect(zo.sent.at(-1)!.fileToken).toMatch(/^ftok-/)
  const big = await seedFile(h, 'zo1', { name: 'to.png', mime: 'image/png', folder: 'guest-docs', data: Buffer.alloc(1_100_000) })
  await a.send(t, { file: { id: big, name: 'to.png', mime: 'image/png', data: Buffer.alloc(1_100_000) } })
  expect(zo.sent.at(-1)!.text).toMatch(/^to\.png: http:\/\/127\.0\.0\.1:\d+\/f\/[A-Za-z0-9_-]{43}$/)
})

test('mã truy cập bị từ chối (-216): làm mới một lần rồi gửi lại; mã mới ghi vào credential', async () => {
  const a = await adapter()
  const r0 = zo.calls.refresh
  zo.expireAccess()
  await a.send({ kind: 'direct', externalId: 'zu-1' }, { text: 'sau làm mới' })
  expect(zo.sent.at(-1)!.text).toBe('sau làm mới')
  expect(zo.calls.refresh).toBe(r0 + 1)
  expect((await cred()).accessToken).toBe(zo.access)
})

test('hai nơi cùng làm mới (cùng mã cũ) → chỉ một lần gọi Zalo, cả hai nhận mã mới', async () => {
  const stale = (await cred()).accessToken
  const r0 = zo.calls.refresh
  const t2 = new ZaloOaTokens(h.d)
  const [a, b] = await Promise.all([tokens.refresh('zo1', { stale }), t2.refresh('zo1', { stale })])
  expect(a).toBe(b); expect(a).toBe(zo.access)
  expect(zo.calls.refresh).toBe(r0 + 1)
})

test('mã còn dưới 1 giờ: access() tự làm mới; mã làm mới bị thu hồi → kênh Mất kết nối, keeper email người nối', async () => {
  const c = await cred()
  await h.db.update(schema.channel).set({ credential: sealChannelCredential(h.master, 'zo1', { kind: 'zalo_oa', oaId: zo.oa.id, accessToken: c.accessToken, refreshToken: c.refreshToken, accessExpiresAt: new Date(h.now().getTime() + 30 * 60_000).toISOString() }) }).where(eq(schema.channel.id, 'zo1'))
  const r0 = zo.calls.refresh
  await tokens.access('zo1')
  expect(zo.calls.refresh).toBe(r0 + 1)
  const c2 = await cred()
  await h.db.update(schema.channel).set({ credential: sealChannelCredential(h.master, 'zo1', { kind: 'zalo_oa', oaId: zo.oa.id, accessToken: c2.accessToken, refreshToken: c2.refreshToken, accessExpiresAt: new Date(h.now().getTime() + 30 * 60_000).toISOString() }) }).where(eq(schema.channel.id, 'zo1'))
  zo.revokeRefresh()
  const before = h.mailer.outbox.length
  await new ZaloOaKeeper(h.d, tokens).tick()
  expect(await loadChannel(h.db, 'zo1')).toMatchObject({ status: 'disconnected', statusDetail: 'auth' })
  expect(h.mailer.outbox.slice(before).map((m) => [m.to, m.subject])).toEqual([['lan@anphat.vn', '[aris] An Phát CSKH: Kênh mất kết nối']])
})

test('keeper: mã làm mới còn ≤ 7 ngày → email "Nối lại Zalo OA" một lần', async () => {
  const exp = new Date(h.now().getTime() + 6 * 86_400_000)
  await h.db.update(schema.channel).set({ status: 'connected', statusDetail: null, refreshExpiresAt: exp, refreshNoticedAt: null,
    credential: sealChannelCredential(h.master, 'zo1', { kind: 'zalo_oa', oaId: zo.oa.id, accessToken: zo.access, refreshToken: zo.refresh, accessExpiresAt: new Date(h.now().getTime() + 20 * 3_600_000).toISOString() }) }).where(eq(schema.channel.id, 'zo1'))
  const k = new ZaloOaKeeper(h.d, tokens)
  const before = h.mailer.outbox.length
  await k.tick(); await k.tick()
  expect(h.mailer.outbox.slice(before).map((m) => [m.to, m.subject])).toEqual([['lan@anphat.vn', '[aris] An Phát CSKH: Nối lại Zalo OA']])
  expect(h.mailer.outbox.at(-1)!.text).toContain('/app?settings=channels')
  expect((await loadChannel(h.db, 'zo1'))!.refreshNoticedAt).toEqual(h.now())
})

test('lấy bù 24 giờ khi nối lại: tin khách và tin OA trong 24 giờ vào hội thoại, cũ hơn bỏ; chạy lại không trùng', async () => {
  const now = h.now().getTime()
  // Bỏ lịch sử của các test trên (máy giả ghi theo đồng hồ thật), chỉ giữ ba tin của test này.
  zo.history.splice(0)
  zo.history.push(
    { userId: 'zu-9', msgId: 'h-1', text: 'Chị hỏi lúc mất kết nối', time: now - 3 * 3_600_000, fromOa: false },
    { userId: 'zu-9', msgId: 'h-2', text: 'OA trả lời từ Zalo', time: now - 2 * 3_600_000, fromOa: true },
    { userId: 'zu-9', msgId: 'h-0', text: 'quá cũ', time: now - 30 * 3_600_000, fromOa: false },
  )
  expect(await catchUpZaloOa(h.d, 'zo1')).toBe(2)
  const texts = (await h.texts((await h.thread('zu-9')).id)).map((m) => [m.sender, m.text])
  expect(texts).toEqual([['contact', 'Chị hỏi lúc mất kết nối'], ['staff', 'OA trả lời từ Zalo']])
  expect(await catchUpZaloOa(h.d, 'zo1')).toBe(0)
})

test('lấy bù sau khôi phục: tin khách và câu OA trả lời trước lúc bật lại: vẫn chờ người, bot không trả lời', async () => {
  const now = h.now().getTime()
  zo.history.splice(0)
  zo.history.push(
    { userId: 'zu-10', msgId: 'k-1', text: 'Chị hỏi một', time: now - 300_000, fromOa: false },
    { userId: 'zu-10', msgId: 'k-2', text: 'Máy cũ trả lời', time: now - 280_000, fromOa: true },
    { userId: 'zu-10', msgId: 'k-3', text: 'Chị hỏi hai', time: now - 260_000, fromOa: false },
  )
  h.d.hold = Object.assign((at: Date | null | undefined) => !at || at.getTime() < now - 60_000, { until: 0 })
  try { expect(await catchUpZaloOa(h.d, 'zo1')).toBe(3) } finally { h.d.hold = undefined; zo.history.splice(0) }
  const th = await h.thread('zu-10')
  expect(th).toMatchObject({ state: 'needs_human', turnDueAt: null })
  const [ho] = await h.db.select().from(schema.channelHandoff).where(eq(schema.channelHandoff.threadId, th.id))
  expect(ho).toMatchObject({ reason: 'stale', answeredAt: null, closedAt: null })
})

test('phân loại lỗi Zalo: -230 window, -32 rate tạm, mã khác bad_request với detail zalo:<mã>; parse bỏ sự kiện lạ', async () => {
  const a = await adapter(); const t = { kind: 'direct' as const, externalId: 'zu-1' }
  zo.failNext({ error: -230 }); await expect(a.send(t, { text: 'x' })).rejects.toMatchObject({ kind: 'permanent', code: 'window' })
  zo.failNext({ error: -32 }); await expect(a.send(t, { text: 'x' })).rejects.toMatchObject({ kind: 'temporary', code: 'rate' })
  zo.failNext({ error: -201 }); await expect(a.send(t, { text: 'x' })).rejects.toMatchObject({ kind: 'permanent', code: 'bad_request', detail: 'zalo:-201' })
  expect(parseZaloOaWebhook({ event_name: 'follow', timestamp: '1', sender: { id: 'u' }, recipient: { id: 'oa' } })).toBeNull()
})

// ——— Sửa review Task 6 ———

const K = schema.channelContact
const contact = async () => (await h.db.select().from(K).where(eq(K.externalId, 'zu-1')))[0]!
const setFree = (n: number) => h.db.update(K).set({ freeSent: n, lastInboundAt: h.now() }).where(eq(K.externalId, 'zu-1'))
const setState = async (state: 'bot' | 'human') => h.db.update(schema.channelThread).set({ state, humanUntil: null }).where(eq(schema.channelThread.id, (await h.thread('zu-1')).id))
const queue = async (sender: 'bot' | 'staff', text: string, paidOk = false) => {
  const ch = (await loadChannel(h.db, 'zo1'))!, th = await h.thread('zu-1')
  return h.db.transaction(async (tx) => {
    const id = (await insertMessage(tx, h.master, { ch, threadId: th.id, direction: 'out', sender, ...(sender === 'staff' ? { staffId: 'lan' } : {}), text, at: h.now() }))!
    if (paidOk) await tx.update(schema.channelMessage).set({ paidOk: true }).where(eq(schema.channelMessage.id, id))
    await enqueue(tx, ch, id, h.now())
    return id
  })
}
const drain = async () => { while (await h.outbox.tick()) { /* gửi hết */ } }
const extId = async (id: string) => (await h.db.select().from(schema.channelMessage).where(eq(schema.channelMessage.id, id)))[0]!.externalId

/** Máy chủ tạm cho các phản hồi máy giả không làm được (429, tải lên thiếu mã). */
let stub: (req: IncomingMessage, res: ServerResponse) => void = (_q, r) => { r.writeHead(404); r.end() }
const stubHits: string[] = []
const stubSrv = createServer((q, r) => { stubHits.push(new URL(q.url ?? '/', 'http://x').pathname); q.resume(); q.on('end', () => stub(q, r)) })
const stubUrl = async () => { if (!stubSrv.listening) await new Promise<void>((r) => stubSrv.listen(0, '127.0.0.1', () => r())); return `http://127.0.0.1:${(stubSrv.address() as AddressInfo).port}` }
afterAll(() => new Promise<void>((r) => (stubSrv.listening ? stubSrv.close(() => r()) : r())))
const json = (status: number, b: unknown) => (_q: IncomingMessage, r: ServerResponse) => { r.writeHead(status, { 'content-type': 'application/json' }); r.end(JSON.stringify(b)) }

test('review I1+I2: free_sent đếm theo phần; bot chỉ gửi khi đủ lượt cho mọi phần; mã mọi phần được lưu, echo và lấy bù của từng phần bị bỏ; tin tính phí cộng đúng số phần', async () => {
  await setState('bot'); await setFree(6)
  const n = zo.sent.length
  // 6 + 3 phần > 8: không gửi phần nào, hội thoại sang Cần người.
  await queue('bot', 'b'.repeat(4100)); await drain()
  expect(zo.sent.length).toBe(n)
  expect((await h.thread('zu-1')).state).toBe('needs_human')
  // 5 + 3 = 8: vừa đủ.
  await setState('bot'); await setFree(5)
  zo.history.splice(0)
  const id = await queue('bot', 'b'.repeat(4100)); await drain()
  const sent = zo.sent.slice(n).map((x) => x.messageId)
  expect(sent).toHaveLength(3)
  expect((await extId(id))!.split(' ')).toEqual(sent)
  expect((await contact()).freeSent).toBe(8)
  const staffBefore = (await h.texts((await h.thread('zu-1')).id)).filter((m) => m.sender === 'staff').length
  for (const m of sent) expect(await zo.echo({ userId: 'zu-1', text: 'b', msgId: m, at: h.now().getTime() })).toBe(200)
  expect(await catchUpZaloOa(h.d, 'zo1')).toBe(0)
  expect((await h.texts((await h.thread('zu-1')).id)).filter((m) => m.sender === 'staff')).toHaveLength(staffBefore)
  expect((await h.thread('zu-1')).state).toBe('bot')
  expect((await contact()).freeSent).toBe(8)
  // Đã đủ 8: bot không gửi; người trực đã xác nhận tính phí gửi 2 phần → +2.
  await queue('bot', 'x'); await drain()
  expect(zo.sent.length).toBe(n + 3)
  await setState('bot')
  await queue('staff', 'p'.repeat(2100), true); await drain()
  expect(zo.sent.length).toBe(n + 5)
  expect((await contact()).freeSent).toBe(10)
})

test('review m1: cửa sổ "aris đang gửi" chỉ tính tin còn queued trong 30 giây; tin đã failed hay tới hạn quá 30 giây không nuốt tin người trực', async () => {
  await setState('bot')
  const th = await h.thread('zu-1')
  const out = async (state: 'queued' | 'failed', ago: number) => {
    const at = new Date(h.now().getTime() - ago)
    const [m] = await h.db.insert(schema.channelMessage).values({ orgId: 'o1', channelId: 'zo1', threadId: th.id, direction: 'out', sender: 'bot', createdAt: at }).returning()
    const [o] = await h.db.insert(schema.channelOutbox).values({ orgId: 'o1', channelId: 'zo1', messageId: m!.id, nextAt: at, state }).returning()
    return o!.id
  }
  const a = await out('failed', 0)
  expect(await zo.echo({ userId: 'zu-1', text: 'sau tin hỏng', msgId: 'zm1-a', at: h.now().getTime() })).toBe(200)
  await h.db.delete(schema.channelOutbox).where(eq(schema.channelOutbox.id, a))
  const b = await out('queued', 40_000)
  expect(await zo.echo({ userId: 'zu-1', text: 'sau 40 giây', msgId: 'zm1-b', at: h.now().getTime() })).toBe(200)
  await h.db.update(schema.channelOutbox).set({ state: 'failed' }).where(eq(schema.channelOutbox.id, b))
  const c = await out('queued', 10_000)
  expect(await zo.echo({ userId: 'zu-1', text: 'đang gửi 10 giây', msgId: 'zm1-c', at: h.now().getTime() })).toBe(200)
  await h.db.update(schema.channelOutbox).set({ state: 'failed' }).where(eq(schema.channelOutbox.id, c))
  const texts = (await h.texts(th.id)).map((m) => m.text)
  expect(texts).toContain('sau tin hỏng'); expect(texts).toContain('sau 40 giây'); expect(texts).not.toContain('đang gửi 10 giây')
})

test('review m6: timestamp giây (10 chữ số) nhận đúng; timestamp sai dạng bỏ', async () => {
  const ev = (uid: string, ts: string) => ({ app_id: zo.appId, event_name: 'user_send_text', timestamp: ts, sender: { id: uid }, recipient: { id: zo.oa.id }, message: { msg_id: `m-${uid}`, text: 'chào' } })
  expect(await zo.push(ev('zu-sec', String(Math.floor(h.now().getTime() / 1000))))).toBe(200)
  const [m] = await h.db.select().from(schema.channelMessage).where(eq(schema.channelMessage.externalId, 'm-zu-sec'))
  expect(m!.createdAt.getTime()).toBe(Math.floor(h.now().getTime() / 1000) * 1000)
  expect(await zo.push(ev('zu-bad', `${h.now().getTime()}0`))).toBe(200)
  expect(await zo.push(ev('zu-old-s', String(Math.floor(h.now().getTime() / 1000) - 16 * 60)))).toBe(200)
  expect(await h.db.select().from(schema.channelThread).where(eq(schema.channelThread.externalId, 'zu-bad'))).toEqual([])
  expect(await h.db.select().from(schema.channelThread).where(eq(schema.channelThread.externalId, 'zu-old-s'))).toEqual([])
})

test('review m7: HTTP 429 → rate tạm; tải lên thiếu attachment_id/token → lỗi tạm, không gửi tin', async () => {
  const a = new ZaloOaAdapter({ oaId: 'oa', apiUrl: await stubUrl(), tokens: { get: async () => 't', refresh: async () => 't' } })
  const t = { kind: 'direct' as const, externalId: 'u' }
  stub = json(429, {})
  await expect(a.send(t, { text: 'x' })).rejects.toMatchObject({ kind: 'temporary', code: 'rate' })
  stub = json(200, { error: 0, data: {} })
  stubHits.splice(0)
  await expect(a.send(t, { file: { id: 'f', name: 'a.png', mime: 'image/png', data: Buffer.alloc(10) } })).rejects.toMatchObject({ kind: 'temporary', code: 'upstream' })
  await expect(a.send(t, { file: { id: 'f', name: 'a.pdf', mime: 'application/pdf', data: Buffer.alloc(10) } })).rejects.toMatchObject({ kind: 'temporary', code: 'upstream' })
  expect(stubHits).toEqual(['/v2.0/oa/upload/image', '/v2.0/oa/upload/file'])
})

test('review m3: làm mới gặp 429, 5xx, thân lạ hay mã khác → lỗi tạm, kênh vẫn connected, không email', async () => {
  const saved = h.d.zaloOa!
  h.d.zaloOa = { ...saved, oauthUrl: await stubUrl() }
  const before = h.mailer.outbox.length
  const stale = (await cred()).accessToken
  try {
    for (const r of [json(429, {}), json(503, {}), (_q: IncomingMessage, res: ServerResponse) => { res.writeHead(200); res.end('<html>bảo trì</html>') }, json(200, { error: -32 })]) {
      stub = r
      await expect(tokens.refresh('zo1', { stale })).rejects.toMatchObject({ kind: 'temporary' })
    }
  } finally { h.d.zaloOa = saved }
  expect(await loadChannel(h.db, 'zo1')).toMatchObject({ status: 'connected' })
  expect((await cred()).accessToken).toBe(stale)
  expect(h.mailer.outbox.length).toBe(before)
})

test('review I3: mã làm mới bị từ chối ở đường gửi tin hay hồ sơ khách → Mất kết nối, đúng một email; hồ sơ không đánh dấu đã hỏi', async () => {
  const mails = () => h.mailer.outbox.filter((m) => m.subject === '[aris] An Phát CSKH: Kênh mất kết nối').length
  // Đường gửi tin (outbox): tokens chuyển kênh và email; outbox không email lần nữa.
  await setState('bot'); await setFree(0)
  let before = mails()
  zo.expireAccess(); zo.revokeRefresh()
  await queue('bot', 'sau khi mất quyền'); await drain()
  expect(await loadChannel(h.db, 'zo1')).toMatchObject({ status: 'disconnected', statusDetail: 'auth' })
  expect(mails()).toBe(before + 1)
  await new ZaloOaKeeper(h.d, tokens).tick()
  await expect(tokens.refresh('zo1')).rejects.toMatchObject({ code: 'auth' })
  expect(mails()).toBe(before + 1)
  // Nối lại (cặp mã hiện hành của máy giả), rồi đường hồ sơ khách.
  await h.db.update(schema.channel).set({ status: 'connected', statusDetail: null,
    credential: sealChannelCredential(h.master, 'zo1', { kind: 'zalo_oa', oaId: zo.oa.id, accessToken: zo.access, refreshToken: zo.refresh, accessExpiresAt: new Date(h.now().getTime() + 20 * 3_600_000).toISOString() }) }).where(eq(schema.channel.id, 'zo1'))
  await h.db.update(K).set({ profileAt: null }).where(eq(K.externalId, 'zu-1'))
  before = mails()
  zo.expireAccess(); zo.revokeRefresh()
  await refreshContact(h.d, 'zo1', 'zu-1')
  expect(await loadChannel(h.db, 'zo1')).toMatchObject({ status: 'disconnected', statusDetail: 'auth' })
  expect(mails()).toBe(before + 1)
  expect((await contact()).profileAt).toBeNull()
})
