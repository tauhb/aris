import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { schema } from '@aris/db'
import { startHarness } from './harness.ts'
import { connectWidget, updateWidget } from '../src/internal.ts'
import { publicApp } from '../src/server.ts'
import { insertMessage, enqueue } from '../src/store.ts'
import { loadWidgetChannel } from '@aris/db'
import { visitorHash } from '../src/widget/visitor.ts'

let h: Awaited<ReturnType<typeof startHarness>>, key: string, base: string
const tok = () => randomBytes(32).toString('base64url')
let app: ReturnType<typeof publicApp> // một app cho cả file: bộ đếm giới hạn nằm trong app
const req = (path: string, init: RequestInit & { visitor?: string; ip?: string } = {}) =>
  app.request(`${base}${path}`, { ...init, headers: { 'content-type': 'application/json', origin: h.d.env.publicUrl, ...(init.visitor ? { 'x-aris-visitor': init.visitor } : {}), ...(init.ip ? { 'x-forwarded-for': init.ip } : {}), ...(init.headers ?? {}) } })
const post = (path: string, v: string, body: unknown, ip?: string) => req(path, { method: 'POST', visitor: v, body: JSON.stringify(body), ...(ip ? { ip } : {}) })
const realFeatures = () => h.d.features

beforeAll(async () => {
  h = await startHarness()
  key = (await connectWidget(h.d, { orgId: 'o1', spaceId: 's1', ownerId: 'lan', botId: 'b1', name: 'Website', origins: ['https://an-phat.vn'] })).publicKey
  base = `/w/${key}`
  app = publicApp(h.d)
})
afterAll(async () => { await h.close() })
const saved = () => h.d.features
let orig: ReturnType<typeof saved>
beforeAll(() => { orig = realFeatures() })
afterEach(() => { h.d.features = orig })

describe('API widget', () => {
  it('config công khai, không lộ credential', async () => {
    const r = await req('/config', { visitor: tok() })
    expect(r.status).toBe(200)
    expect(r.headers.get('access-control-allow-origin')).toBe(h.d.env.publicUrl)
    const b = await r.json()
    expect(b).toMatchObject({ state: 'on', title: 'Website', position: 'right', bot: { name: 'Tín', avatarUrl: null } })
    expect(JSON.stringify(b)).not.toMatch(/signSecret|credential/)
  })
  it('khoá sai: 404 trung tính', async () => {
    expect((await app.request('/w/khongco/config', { headers: { 'x-aris-visitor': tok() } })).status).toBe(404)
  })
  it('config không cần mã khách; route khác thiếu hoặc sai mã khách: 401', async () => {
    expect((await req('/config')).status).toBe(200)
    expect((await req('/messages')).status).toBe(401)
    expect((await req('/messages', { visitor: 'short' })).status).toBe(401)
    expect((await req('/session', { method: 'POST', body: '{}' })).status).toBe(401)
  })
  it('mở phiên: lưu băm, không lưu mã gốc; last_page không có query', async () => {
    const v = tok()
    const r = await post('/session', v, { page: 'https://an-phat.vn/may-loc/ap-900?utm=1#x' })
    expect(r.status).toBe(200)
    expect(await r.json()).toMatchObject({ threadState: 'bot', needsContact: false })
    const rows = await h.db.select().from(schema.channelContact).where(eq(schema.channelContact.externalId, visitorHash(v)))
    expect(rows).toHaveLength(1)
    const dump = JSON.stringify(await h.db.select().from(schema.channelContact)) + JSON.stringify(await h.db.select().from(schema.channelThread))
    expect(dump).not.toContain(v)
    expect(rows[0]!.lastPage).toBe('an-phat.vn/may-loc/ap-900')
    expect(rows[0]!.displayName).toMatch(/^Khách web #[0-9a-f]{4}$/)
  })
  it('mở phiên, xin vé nhiều lần: hội thoại không có last_message_at (chưa vào hộp thư); tin đầu tiên mới đặt mốc', async () => {
    const v = tok(), hash = visitorHash(v)
    expect((await post('/session', v, {})).status).toBe(200)
    expect((await post('/session', v, {})).status).toBe(200)
    expect((await post('/stream-ticket', v, {})).status).toBe(200)
    const th = await h.thread(hash)
    expect(th.lastMessageAt).toBeNull()
    // Xin vé khi chưa có phiên cũng không đặt mốc.
    const v2 = tok()
    expect((await post('/stream-ticket', v2, {})).status).toBe(200)
    expect((await h.thread(visitorHash(v2))).lastMessageAt).toBeNull()
    expect((await post('/messages', v, { text: 'chào shop', clientNonce: 'lm1' })).status).toBe(202)
    expect((await h.thread(hash)).lastMessageAt).not.toBeNull()
    // Mở phiên lại sau đó không đẩy mốc.
    const t1 = (await h.thread(hash)).lastMessageAt!.getTime()
    h.advance(60_000)
    await post('/session', v, {})
    expect((await h.thread(hash)).lastMessageAt!.getTime()).toBe(t1)
  })
  it('form bắt buộc: đòi liên hệ tới khi đủ; sai định dạng 400', async () => {
    const ch = (await loadWidgetChannel(h.d.sys, key))!
    await updateWidget(h.d, { channelId: ch.id, actorId: 'lan', widget: { ...ch.widget!, contactForm: 'required', contactFields: ['name', 'phone'] } })
    const v = tok()
    expect(await (await post('/session', v, {})).json()).toMatchObject({ needsContact: true })
    expect((await post('/session', v, { contact: { phone: '12' } })).status).toBe(400)
    const r = await post('/session', v, { contact: { name: 'Chị Hoa', phone: '0912 345 678' } })
    expect(await r.json()).toMatchObject({ needsContact: false })
    // mở lại phiên không có contact: giữ thông tin cũ
    expect(await (await post('/session', v, {})).json()).toMatchObject({ needsContact: false })
    await updateWidget(h.d, { channelId: ch.id, actorId: 'lan', widget: ch.widget! })
  })
  it('gửi tin đi qua ingest, chống gửi trùng bằng clientNonce, trả id', async () => {
    const v = tok()
    await post('/session', v, {})
    const body = { text: 'AP-900 lắp chung cư được không?', clientNonce: 'n1', page: 'https://an-phat.vn/a?x=1' }
    const r1 = await post('/messages', v, body), r2 = await post('/messages', v, body)
    expect(r1.status).toBe(202); expect(r2.status).toBe(202)
    const id1 = (await r1.json()).id as string
    expect(id1).toBeTruthy(); expect((await r2.json()).id).toBe(id1)
    const th = await h.thread(visitorHash(v))
    expect((await h.texts(th.id)).filter((t) => t.text === 'AP-900 lắp chung cư được không?')).toHaveLength(1)
    expect(th.state).toBe('bot')
    const [c] = await h.db.select().from(schema.channelContact).where(eq(schema.channelContact.externalId, visitorHash(v)))
    expect(c!.lastPage).toBe('an-phat.vn/a')
  })
  it('thân sai: 400 tiếng Việt', async () => {
    const r = await post('/messages', tok(), { text: '', clientNonce: 'a' })
    expect(r.status).toBe(400)
    expect((await r.json()).message).toBe('Tin trống.')
  })
  it('lịch sử chỉ có tin khách thấy (không nháp, không ghi chú nội bộ, không tin nhân viên chưa gửi)', async () => {
    const v = tok(), hash = visitorHash(v)
    await post('/session', v, {})
    await post('/messages', v, { text: 'xin chào', clientNonce: 'a' })
    const ch = (await loadWidgetChannel(h.d.sys, key))!
    const th = await h.thread(hash)
    const t = new Date('2026-11-11T03:10:00Z')
    const { items: _x } = await (await req('/messages', { visitor: v })).json()
    void _x
    await h.db.transaction(async (tx) => {
      await insertMessage(tx, h.master, { ch, threadId: th.id, direction: 'out', sender: 'bot', text: 'NHÁP BOT', draft: true, at: t })
      await insertMessage(tx, h.master, { ch, threadId: th.id, direction: 'out', sender: 'staff', staffId: 'lan', text: 'CHƯA GỬI', at: t })
      await insertMessage(tx, h.master, { ch, threadId: th.id, direction: 'out', sender: 'system', text: 'GHI CHÚ NỘI BỘ', at: t })
      const sent = await insertMessage(tx, h.master, { ch, threadId: th.id, direction: 'out', sender: 'staff', staffId: 'lan', text: 'ĐÃ GỬI', at: new Date('2026-11-11T03:11:00Z') })
      await enqueue(tx, ch, sent!, t)
      await tx.update(schema.channelOutbox).set({ state: 'sent' }).where(eq(schema.channelOutbox.messageId, sent!))
    })
    const b = await (await req('/messages', { visitor: v })).json() as { items: Array<{ text: string; sender: string; staffName?: string }>; more: boolean }
    expect(b.items.map((i) => i.text)).toEqual(['xin chào', 'ĐÃ GỬI'])
    expect(b.items[1]).toMatchObject({ sender: 'staff', staffName: 'Lan' })
    // khách khác không thấy
    expect((await (await req('/messages', { visitor: tok() })).json()).items).toEqual([])
    // ẩn tên nhân viên
    await updateWidget(h.d, { channelId: ch.id, actorId: 'lan', widget: { ...ch.widget!, hideStaffName: true } })
    expect((await (await req('/messages', { visitor: v })).json()).items[1].staffName).toBe('Nhân viên')
    await updateWidget(h.d, { channelId: ch.id, actorId: 'lan', widget: ch.widget! })
  })
  it('lịch sử phân trang 50, cũ → mới, before=<id>', async () => {
    const v = tok(), hash = visitorHash(v)
    await post('/session', v, {})
    const ch = (await loadWidgetChannel(h.d.sys, key))!
    const th = await h.thread(hash)
    await h.db.transaction(async (tx) => {
      for (let i = 0; i < 60; i++) await insertMessage(tx, h.master, { ch, threadId: th.id, direction: 'in', sender: 'contact', text: `tin ${i}`, externalId: `p${i}`, at: new Date(Date.UTC(2026, 10, 12, 0, 0, i)) })
    })
    const p1 = await (await req('/messages', { visitor: v })).json() as { items: Array<{ id: string; text: string }>; more: boolean }
    expect(p1.items).toHaveLength(50); expect(p1.more).toBe(true)
    expect(p1.items[0]!.text).toBe('tin 10'); expect(p1.items[49]!.text).toBe('tin 59')
    const p2 = await (await req(`/messages?before=${p1.items[0]!.id}`, { visitor: v })).json() as typeof p1
    expect(p2.items.map((i) => i.text)).toEqual(Array.from({ length: 10 }, (_, i) => `tin ${i}`)); expect(p2.more).toBe(false)
  })
  it('công tắc Chăm sóc khách tắt: config off, gửi tin 503', async () => {
    h.d.features = { on: async () => false } as never
    const v = tok()
    expect((await (await req('/config', { visitor: v })).json()).state).toBe('off')
    const r = await post('/messages', v, { text: 'x', clientNonce: 'z' })
    expect(r.status).toBe(503); expect(r.headers.get('retry-after')).toBe('300')
    const msg = (await r.json()).message
    // Mở phiên và tải tệp cũng 503 cùng câu, không tạo liên hệ hay hội thoại.
    const rs = await post('/session', v, {})
    expect(rs.status).toBe(503); expect((await rs.json()).message).toBe(msg)
    const fd = new FormData(); fd.append('file', new File([Buffer.from('xin chào')], 'a.txt'))
    const rf = await app.request(`${base}/files`, { method: 'POST', headers: { origin: h.d.env.publicUrl, 'x-aris-visitor': v }, body: fd })
    expect(rf.status).toBe(503); expect((await rf.json()).message).toBe(msg)
    expect(await h.db.select().from(schema.channelContact).where(eq(schema.channelContact.externalId, visitorHash(v)))).toEqual([])
  })
  it('OPTIONS preflight: 204, chỉ cho origin của publicUrl', async () => {
    const r = await req('/messages', { method: 'OPTIONS' })
    expect(r.status).toBe(204)
    expect(r.headers.get('access-control-allow-origin')).toBe(h.d.env.publicUrl)
    expect(r.headers.get('access-control-allow-headers')).toContain('x-aris-visitor')
  })
  it('vượt giới hạn IP: 429 có Retry-After và câu tiếng Việt', async () => {
    const ip = '203.0.113.9'
    for (let i = 0; i < 20; i++) expect((await post('/session', tok(), {}, ip)).status).toBe(200)
    const r = await post('/session', tok(), {}, ip)
    expect(r.status).toBe(429)
    expect(Number(r.headers.get('retry-after'))).toBeGreaterThan(0)
    expect((await r.json()).message).toContain('thử lại sau')
    expect((await post('/session', tok(), {}, '203.0.113.10')).status).toBe(200)
  })
  it('fileIds: gắn tệp guest-uploads đã có nháp của chính khách thành tin vào; id lạ bị từ chối 400', async () => {
    const v = tok(), hash = visitorHash(v)
    const ok = 'f-ok', other = 'f-other'
    await h.db.insert(schema.file).values([
      { id: ok, orgId: 'o1', spaceId: 's1', botId: 'b1', name: 'a.png', mime: 'image/png', size: 1, data: 'x', folder: 'guest-uploads' },
      { id: other, orgId: 'o1', spaceId: 's1', botId: 'b1', name: 'b.png', mime: 'image/png', size: 1, data: 'x', folder: null },
    ])
    await post('/session', v, {})
    const th = await h.thread(hash), ch = (await loadWidgetChannel(h.d.sys, key))!
    await h.db.transaction((tx) => insertMessage(tx, h.master, { ch, threadId: th.id, direction: 'in', sender: 'contact', fileId: ok, draft: true, at: new Date('2026-11-11T03:00:00Z') }))
    expect((await post('/messages', v, { text: 'xem ảnh', clientNonce: 'f1', fileIds: [ok, other, 'khong-co'] })).status).toBe(400)
    expect((await post('/messages', v, { text: 'xem ảnh', clientNonce: 'f1', fileIds: [ok] })).status).toBe(202)
    const msgs = await h.texts(th.id)
    expect(msgs.filter((m) => m.fileId).map((m) => m.fileId)).toEqual([ok])
  })
})
