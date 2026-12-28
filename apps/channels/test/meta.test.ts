import { serve } from '@hono/node-server'
import { createHmac } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { schema, sealChannelCredential } from '@aris/db'
import { startFakeMeta, type FakeMeta } from '@aris/testkit'
import { makeAdapters } from '../src/adapters/index.ts'
import { MetaAdapter, parseMetaWebhook } from '../src/adapters/meta.ts'
import { createFileLink } from '../src/files.ts'
import { removeChannel } from '../src/internal.ts'
import { publicApp } from '../src/server.ts'
import { enqueue, insertMessage, loadChannel } from '../src/store.ts'
import { startHarness, type Harness } from './harness.ts'
import { seedFile } from './zalo-bot-harness.ts'

let h: Harness, meta: FakeMeta, pub = ''
beforeAll(async () => {
  h = await startHarness(); meta = await startFakeMeta()
  const s = serve({ fetch: publicApp(h.d).fetch, port: 0, hostname: '127.0.0.1' })
  await new Promise<void>((r) => s.once('listening', () => r()))
  pub = `http://127.0.0.1:${(s.address() as AddressInfo).port}`
  h.d.env.publicUrl = pub; h.d.mediaLocal = true
  h.d.meta = { appId: meta.appId, appSecret: meta.appSecret, verifyToken: meta.verifyToken, graphUrl: meta.url, dialogUrl: meta.dialogUrl }
  h.d.adapters = makeAdapters({ master: h.master, telegramApiUrl: h.tg.url, publicUrl: pub, metaGraphUrl: meta.url, metaAppSecret: meta.appSecret, linkFor: (p) => createFileLink(h.d, p), zalo: () => null })
  meta.webhookUrl = `${pub}/hook/meta`
  const add = (id: string, kind: 'messenger' | 'instagram', ref: string) => h.db.insert(schema.channel).values({ id, orgId: 'o1', spaceId: 's1', ownerId: 'lan', kind, name: id, defaultBotId: 'b1', autoReplyStrangers: true,
    credential: sealChannelCredential(h.master, id, kind === 'messenger' ? { kind, pageId: '1001', pageToken: 'page-token-1001' } : { kind, pageId: '1001', igUserId: ref, pageToken: 'page-token-1001' }), externalRef: ref })
  await add('ms1', 'messenger', '1001'); await add('ig1', 'instagram', '17841400000000001')
  meta.profiles.set('psid-1', { name: 'Chị Hạnh', pic: meta.media('hanh.png') })
})
afterAll(async () => { await meta.close(); await h.close() })

const get = (q: string) => fetch(`${pub}/hook/meta?${q}`).then(async (r) => [r.status, await r.text()] as const)

test('GET /hook/meta: verify_token đúng trả hub.challenge; sai → 403', async () => {
  expect(await get(`hub.mode=subscribe&hub.verify_token=${meta.verifyToken}&hub.challenge=12345`)).toEqual([200, '12345'])
  expect((await get('hub.mode=subscribe&hub.verify_token=sai&hub.challenge=1'))[0]).toBe(403)
})

test('POST /hook/meta: sai chữ ký → 401, không ghi; đúng → hội thoại, tên tạm rồi tên thật + ảnh đại diện; trùng mid bỏ', async () => {
  expect(await meta.push({ object: 'page', entry: [{ id: '1001', messaging: [{ sender: { id: 'psid-x' }, recipient: { id: '1001' }, timestamp: Date.now(), message: { mid: 'm-x', text: 'a' } }] }] }, { badSignature: true })).toBe(401)
  expect(await h.db.select().from(schema.channelThread).where(eq(schema.channelThread.externalId, 'psid-x'))).toEqual([])
  expect(await meta.dm({ pageId: '1001', psid: 'psid-1', text: 'Shop ơi', mid: 'm-1', at: h.now().getTime() })).toBe(200)
  expect(await meta.dm({ pageId: '1001', psid: 'psid-1', text: 'Shop ơi', mid: 'm-1', at: h.now().getTime() })).toBe(200)
  expect((await h.texts((await h.thread('psid-1')).id)).filter((m) => m.sender === 'contact')).toHaveLength(1)
  await vi.waitFor(async () => {
    const [k] = await h.db.select().from(schema.channelContact).where(eq(schema.channelContact.externalId, 'psid-1'))
    expect(k).toMatchObject({ displayName: 'Chị Hạnh' }); expect(k!.avatarFileId).toBeTruthy()
  })
})

test('echo: tin aris gửi (app_id của aris) bỏ; gõ từ Facebook → tin người trực, bot im', async () => {
  expect(await meta.echo({ pageId: '1001', psid: 'psid-1', text: 'aris gửi', appId: meta.appId, mid: 'e-1' })).toBe(200)
  expect(await meta.echo({ pageId: '1001', psid: 'psid-1', text: 'Lan gõ từ Facebook', mid: 'e-2' })).toBe(200)
  const texts = await h.texts((await h.thread('psid-1')).id)
  expect(texts.filter((m) => m.sender === 'staff').map((m) => m.text)).toEqual(['Lan gõ từ Facebook'])
  expect((await h.thread('psid-1')).state).toBe('human')
})

test('Instagram: object instagram → kênh Instagram; ảnh khách gửi tải về', async () => {
  expect(await meta.igDm({ igId: '17841400000000001', igsid: 'igsid-1', text: 'Còn size M không?', mid: 'ig-1', at: h.now().getTime() })).toBe(200)
  expect((await h.thread('igsid-1')).channelId).toBe('ig1')
  await meta.dm({ pageId: '1001', psid: 'psid-2', mid: 'm-img', image: meta.media('ao.png'), at: h.now().getTime() })
  await vi.waitFor(async () => {
    const [m] = await h.db.select().from(schema.channelMessage).where(eq(schema.channelMessage.externalId, 'm-img'))
    expect(m!.fileId).toBeTruthy()
  })
})

test('parse: tin không có chữ lẫn tệp, sự kiện không phải message, object lạ → bỏ', () => {
  expect(parseMetaWebhook({ object: 'user', entry: [] }, meta.appId)).toEqual([])
  expect(parseMetaWebhook({ object: 'page', entry: [{ id: '1001', messaging: [{ sender: { id: 'p' }, recipient: { id: '1001' }, read: { watermark: 1 } }] }] }, meta.appId)).toEqual([])
  expect(parseMetaWebhook({ object: 'page', entry: [{ id: '1001', messaging: [{ sender: { id: 'p' }, recipient: { id: '1001' }, timestamp: 1, message: { mid: 'x', attachments: [{ type: 'image', payload: { url: 'https://scontent.fbcdn.net/a.jpg' } }] } }] }] }, meta.appId)[0])
    .toMatchObject({ kind: 'messenger', ref: '1001', ev: { type: 'message', message: { text: '[Ảnh]', from: { provisional: true }, attachments: [{ kind: 'image' }] } } })
})

test('gửi: RESPONSE; HUMAN_AGENT khi người trực ngoài 24 giờ; chữ dài cắt 2000 (Instagram 1000); ảnh bằng link tạm; Instagram tệp khác: chữ kèm link', async () => {
  const a = h.d.adapters.forChannel((await loadChannel(h.db, 'ms1'))!)
  await a.send({ kind: 'direct', externalId: 'psid-1' }, { text: 'chào' })
  expect(meta.sent.at(-1)).toMatchObject({ recipient: 'psid-1', messagingType: 'RESPONSE', text: 'chào' })
  expect(meta.sent.at(-1)!.tag).toBeUndefined()
  await a.send({ kind: 'direct', externalId: 'psid-1' }, { text: 'muộn' }, { humanAgent: true })
  expect(meta.sent.at(-1)).toMatchObject({ messagingType: 'MESSAGE_TAG', tag: 'HUMAN_AGENT' })
  const n = meta.sent.length
  await a.send({ kind: 'direct', externalId: 'psid-1' }, { text: 'a'.repeat(4500) })
  expect(meta.sent.slice(n).map((s) => s.text!.length)).toEqual([2000, 2000, 500])
  const ig = h.d.adapters.forChannel((await loadChannel(h.db, 'ig1'))!)
  const m = meta.sent.length
  await ig.send({ kind: 'direct', externalId: 'igsid-1' }, { text: 'b'.repeat(1500) })
  expect(meta.sent.slice(m).map((s) => s.text!.length)).toEqual([1000, 500])
  const img = await seedFile(h, 'ms1', { name: 'ao.png', mime: 'image/png', folder: 'guest-docs' })
  await a.send({ kind: 'direct', externalId: 'psid-1' }, { file: { id: img, name: 'ao.png', mime: 'image/png', data: Buffer.alloc(0) } })
  expect(meta.sent.at(-1)!.attachment).toMatchObject({ type: 'image' })
  expect(meta.sent.at(-1)!.attachment!.url).toMatch(/\/f\/[A-Za-z0-9_-]{43}$/)
  const pdf = await seedFile(h, 'ig1', { name: 'bang-gia.pdf', mime: 'application/pdf', folder: 'guest-docs' })
  await ig.send({ kind: 'direct', externalId: 'igsid-1' }, { file: { id: pdf, name: 'bang-gia.pdf', mime: 'application/pdf', data: Buffer.alloc(0) } })
  expect(meta.sent.at(-1)!.text).toMatch(/^bang-gia\.pdf: http:\/\/127\.0\.0\.1:\d+\/f\/[A-Za-z0-9_-]{43}$/)
})

test('phân loại lỗi Meta: 190 auth, 10/2018278 window, 4 rate (tạm), 551 blocked', async () => {
  const a = h.d.adapters.forChannel((await loadChannel(h.db, 'ms1'))!)
  const t = { kind: 'direct' as const, externalId: 'psid-1' }
  meta.failNext({ code: 190 }); await expect(a.send(t, { text: 'x' })).rejects.toMatchObject({ kind: 'permanent', code: 'auth' })
  meta.failNext({ code: 10, subcode: 2018278 }); await expect(a.send(t, { text: 'x' })).rejects.toMatchObject({ kind: 'permanent', code: 'window' })
  meta.failNext({ code: 4 }); await expect(a.send(t, { text: 'x' })).rejects.toMatchObject({ kind: 'temporary', code: 'rate', retryAfterMs: 60_000 })
  meta.failNext({ code: 551, subcode: 1545041 }); await expect(a.send(t, { text: 'x' })).rejects.toMatchObject({ kind: 'permanent', code: 'blocked' })
  expect(a).toBeInstanceOf(MetaAdapter)
})

test('review I1: echo không app_id (Instagram) — echo tới trước khi outbox ghi mã và echo mọi phần của tin cắt 2 phần đều bỏ; tin khác → người trực', async () => {
  const ch = (await loadChannel(h.db, 'ig1'))!
  const th = await h.thread('igsid-1')
  expect(th.state).toBe('bot')
  const id = await h.db.transaction(async (tx) => { const id = (await insertMessage(tx, h.master, { ch, threadId: th.id, direction: 'out', sender: 'bot', text: 'c'.repeat(1500), at: h.now() }))!; await enqueue(tx, ch, id, h.now()); return id })
  const echo = (mid: string, text: string) => meta.push({ object: 'instagram', entry: [{ id: '17841400000000001', time: 1, messaging: [{ sender: { id: '17841400000000001' }, recipient: { id: 'igsid-1' }, timestamp: h.now().getTime(), message: { mid, text, is_echo: true } }] }] })
  expect(await echo('ig-early', 'c'.repeat(1000))).toBe(200)
  await h.outbox.tick()
  const [row] = await h.db.select().from(schema.channelMessage).where(eq(schema.channelMessage.id, id))
  const parts = row!.externalId!.split(' ')
  expect(parts).toHaveLength(2)
  for (const p of parts) expect(await echo(p, 'c')).toBe(200)
  expect((await h.texts(th.id)).filter((m) => m.sender === 'staff')).toEqual([])
  expect((await h.thread('igsid-1')).state).toBe('bot')
  expect(await echo('ig-staff', 'Lan gõ từ Instagram')).toBe(200)
  expect((await h.texts(th.id)).filter((m) => m.sender === 'staff').map((m) => m.text)).toEqual(['Lan gõ từ Instagram'])
  expect((await h.thread('igsid-1')).state).toBe('human')
})

test('review I2: bộ nối gọi Graph kèm appsecret_proof = HMAC-SHA256(token Page, secret app)', async () => {
  const spy = vi.spyOn(globalThis, 'fetch')
  try {
    const a = h.d.adapters.forChannel((await loadChannel(h.db, 'ms1'))!)
    await a.send({ kind: 'direct', externalId: 'psid-1' }, { text: 'proof' })
    await a.profile!('psid-1')
    const want = createHmac('sha256', meta.appSecret).update('page-token-1001').digest('hex')
    const urls = spy.mock.calls.map((c) => new URL(String(c[0]))).filter((u) => u.origin === meta.url)
    expect(urls.length).toBeGreaterThanOrEqual(2)
    for (const u of urls) expect(u.searchParams.get('appsecret_proof')).toBe(want)
  } finally { spy.mockRestore() }
})

test('review Minor 4: một tin lỗi trong lô chỉ bỏ tin đó (200, tin khác vẫn ghi); DB không trả lời → 500', async () => {
  const ev = (psid: string, mid: string) => ({ sender: { id: psid }, recipient: { id: '1001' }, timestamp: h.now().getTime(), message: { mid, text: 'lô' } })
  expect(await meta.push({ object: 'page', entry: [{ id: '1001', time: 1, messaging: [ev('psid-\u0000bad', 'm-bad'), ev('psid-ok', 'm-ok')] }] })).toBe(200)
  expect((await h.thread('psid-ok')).channelId).toBe('ms1')
  const sys = h.d.sys
  h.d.sys = new Proxy(sys, { get: (t, k) => (k === 'select' || k === 'execute' ? () => { throw new Error('down') } : Reflect.get(t, k)) })
  try { expect(await meta.push({ object: 'page', entry: [{ id: '1001', time: 1, messaging: [ev('psid-down', 'm-down')] }] })).toBe(500) } finally { h.d.sys = sys }
})

// Để cuối tệp: xoá kênh.
test('xoá kênh: còn kênh khác cùng Page thì giữ đăng ký nhận tin; kênh cuối của Page thì gỡ subscribed_apps', async () => {
  meta.subscribed.add('1001')
  await removeChannel(h.d, 'ig1')
  expect(meta.subscribed.has('1001')).toBe(true)
  await removeChannel(h.d, 'ms1')
  expect(meta.subscribed.has('1001')).toBe(false)
})
