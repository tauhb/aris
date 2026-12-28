import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomBytes } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { loadWidgetChannel, putFile, schema } from '@aris/db'
import { startHarness } from './harness.ts'
import { connectWidget, updateWidget } from '../src/internal.ts'
import { publicApp } from '../src/server.ts'
import { enqueue, insertMessage } from '../src/store.ts'
import { sniffMime } from '../src/widget/files.ts'
import { signToken, verifyToken } from '../src/widget/sign.ts'
import { visitorHash } from '../src/widget/visitor.ts'

let h: Awaited<ReturnType<typeof startHarness>>, key: string, base: string, app: ReturnType<typeof publicApp>
const tok = () => randomBytes(32).toString('base64url')
let ipN = 0
const nextIp = () => `198.51.100.${++ipN}`
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('dữ liệu ảnh')])
const hdr = (v: string, ip = nextIp()) => ({ origin: h.d.env.publicUrl, 'x-aris-visitor': v, 'x-forwarded-for': ip })
const upload = (v: string, data: Buffer | string, name = 'anh.png', ip?: string) => {
  const fd = new FormData(); fd.append('file', new File([new Uint8Array(typeof data === 'string' ? Buffer.from(data) : data)], name))
  return app.request(`${base}/files`, { method: 'POST', body: fd, headers: hdr(v, ip) })
}
const json = (path: string, v: string, init: RequestInit = {}) => app.request(`${base}${path}`, { ...init, headers: { 'content-type': 'application/json', ...hdr(v) } })
const send = (v: string, body: unknown) => json('/messages', v, { method: 'POST', body: JSON.stringify(body) })
const history = async (v: string) => (await (await json('/messages', v)).json()) as { items: Array<{ id: string; text: string; sender: string; files: Array<{ name: string; mime: string; size: number; url: string }> }> }
const setFiles = async (allowFiles: boolean) => { const ch = (await loadWidgetChannel(h.d.sys, key))!; await updateWidget(h.d, { channelId: ch.id, actorId: 'lan', widget: { ...ch.widget!, allowFiles } }) }

beforeAll(async () => {
  h = await startHarness()
  key = (await connectWidget(h.d, { orgId: 'o1', spaceId: 's1', ownerId: 'lan', botId: 'b1', name: 'Website', origins: ['https://an-phat.vn'] })).publicKey
  base = `/w/${key}`; app = publicApp(h.d)
  await setFiles(true)
})
afterAll(async () => { await h.close() })

/** Tệp bot gửi: file + tin bot + outbox đã gửi. */
async function botSends(v: string, text: string | null, name: string, replacesId?: string) {
  const ch = (await loadWidgetChannel(h.d.sys, key))!, th = await h.thread(visitorHash(v))
  return h.db.transaction(async (tx) => {
    const f = await putFile(tx, h.master, { botId: 'b1', name, mime: 'application/pdf', data: Buffer.from('%PDF-1.7 bảng giá'), createdBy: null })
    const id = (await insertMessage(tx, h.master, { ch, threadId: th.id, direction: 'out', sender: 'bot', text, fileId: f.id, at: h.d.now(), ...(replacesId ? { replacesId } : {}) }))!
    await enqueue(tx, ch, id, h.d.now())
    await tx.update(schema.channelOutbox).set({ state: 'sent' }).where(eq(schema.channelOutbox.messageId, id))
    return { id, fileId: f.id }
  })
}

describe('tệp widget', () => {
  it('sniffMime nhận đúng và từ chối video, exe', () => {
    expect(sniffMime(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), 'a.png')).toBe('image/png')
    expect(sniffMime(Buffer.from([0xff, 0xd8, 0xff, 0xe0]), 'a.jpg')).toBe('image/jpeg')
    expect(sniffMime(Buffer.from('GIF89a'), 'a.gif')).toBe('image/gif')
    expect(sniffMime(Buffer.from('RIFF\0\0\0\0WEBP'), 'a.webp')).toBe('image/webp')
    expect(sniffMime(Buffer.from('%PDF-1.7'), 'a.pdf')).toBe('application/pdf')
    expect(sniffMime(Buffer.from([0x50, 0x4b, 0x03, 0x04]), 'a.docx')).toBe('application/vnd.openxmlformats-officedocument.wordprocessingml.document')
    expect(sniffMime(Buffer.from([0x50, 0x4b, 0x03, 0x04]), 'a.xlsx')).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    expect(sniffMime(Buffer.from([0x50, 0x4b, 0x03, 0x04]), 'a.zip')).toBeNull()
    expect(sniffMime(Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]), 'v.mov')).toBeNull()
    expect(sniffMime(Buffer.from('MZ'), 'a.exe')).toBeNull()
    expect(sniffMime(Buffer.from('xin chào'), 'a.txt')).toBe('text/plain')
    expect(sniffMime(Buffer.from([0x61, 0x00, 0x62]), 'a.txt')).toBeNull()
    expect(sniffMime(Buffer.from([0xff, 0xfe, 0x41]), 'a.txt')).toBeNull()
    expect(sniffMime(Buffer.from('MZ'), 'a.png')).toBeNull() // đuôi giả
  })
  it('chữ ký: đúng thì qua, hết hạn hoặc sửa thì không', () => {
    const t = signToken('s', ['w1', 'f1'], 1000)
    expect(verifyToken('s', t, ['w1', 'f1'], 999)).toBe(true)
    expect(verifyToken('s', t, ['w1', 'f1'], 1001)).toBe(false)
    expect(verifyToken('s', t, ['w1', 'f2'], 999)).toBe(false)
    expect(verifyToken('khác', t, ['w1', 'f1'], 999)).toBe(false)
    expect(verifyToken('s', 'rác', ['w1', 'f1'], 999)).toBe(false)
  })
  it('tải lên ảnh rồi gửi kèm tin: tin nháp ẩn tới lúc gắn; khách khác không dùng được fileId đó', async () => {
    const v = tok(), hash = visitorHash(v)
    const r = await upload(v, PNG)
    expect(r.status).toBe(200)
    const up = await r.json() as { fileId: string; name: string; size: number; mime: string }
    expect(up).toMatchObject({ name: 'anh.png', mime: 'image/png', size: PNG.length })
    const th = await h.thread(hash)
    const M = schema.channelMessage
    const rows = () => h.db.select().from(M).where(and(eq(M.threadId, th.id), eq(M.fileId, up.fileId)))
    expect(await rows()).toMatchObject([{ draft: true, sender: 'contact', direction: 'in', text: null }])
    expect((await history(v)).items).toEqual([])
    // khách khác: 400 tiếng Việt
    const bad = await send(tok(), { text: 'lấy hộ', clientNonce: 'x', fileIds: [up.fileId] })
    expect(bad.status).toBe(400)
    expect((await bad.json()).message).toBe('Tệp đính kèm không hợp lệ, hãy tải lại.')
    expect(await rows()).toMatchObject([{ draft: true }])
    // chính khách: gắn vào tin
    expect((await send(v, { text: 'Ảnh máy lọc', clientNonce: 'n1', fileIds: [up.fileId] })).status).toBe(202)
    expect(await rows()).toMatchObject([{ draft: false, sender: 'contact' }])
    const items = (await history(v)).items
    expect(items.map((i) => i.text)).toEqual(['Ảnh máy lọc', ''])
    expect(items[1]!.files).toMatchObject([{ name: 'anh.png', mime: 'image/png', size: PNG.length }])
    // gửi lại cùng nonce vẫn 202, không nhân đôi
    expect((await send(v, { text: 'Ảnh máy lọc', clientNonce: 'n1', fileIds: [up.fileId] })).status).toBe(202)
    expect((await history(v)).items).toHaveLength(2)
    // tải bằng link có chữ ký, nội dung đúng và đầu trang an toàn
    const dl = await app.request(new URL(items[1]!.files[0]!.url).pathname + new URL(items[1]!.files[0]!.url).search, { headers: { origin: h.d.env.publicUrl } })
    expect(dl.status).toBe(200)
    expect(Buffer.from(await dl.arrayBuffer()).equals(PNG)).toBe(true)
    expect(dl.headers.get('content-disposition')).toBe("attachment; filename*=UTF-8''anh.png")
    expect(dl.headers.get('content-security-policy')).toBe("sandbox; default-src 'none'")
    expect(dl.headers.get('x-content-type-options')).toBe('nosniff')
  })
  it('hội thoại có bot khác bot mặc định của kênh: tệp vẫn gắn và hiện trong lịch sử; tên tệp mã hoá RFC 5987', async () => {
    const v = tok(), hash = visitorHash(v)
    const up = await (await upload(v, PNG, "a'(b)*!.png")).json() as { fileId: string }
    const th = await h.thread(hash)
    await h.db.update(schema.channelThread).set({ botId: 'b9' }).where(eq(schema.channelThread.id, th.id))
    expect((await send(v, { text: 'ảnh', clientNonce: 'k1', fileIds: [up.fileId] })).status).toBe(202)
    const items = (await history(v)).items
    expect(items.map((i) => i.files.length)).toEqual([0, 1])
    const u = new URL(items[1]!.files[0]!.url)
    const dl = await app.request(u.pathname + u.search, { headers: { origin: h.d.env.publicUrl } })
    expect(dl.headers.get('content-disposition')).toBe("attachment; filename*=UTF-8''a%27%28b%29%2A%21.png")
  })
  it('fileIds lạ hoặc tệp không phải của khách: 400', async () => {
    const v = tok()
    await json('/session', v, { method: 'POST', body: '{}' })
    expect((await send(v, { text: 'a', clientNonce: 'a', fileIds: ['khong-co'] })).status).toBe(400)
    const other = await botSends(v, 'x', 'bang-gia.pdf')
    expect((await send(v, { text: 'a', clientNonce: 'b', fileIds: [other.fileId] })).status).toBe(400)
  })
  it('kênh tắt allowFiles: 403', async () => {
    await setFiles(false)
    try {
      const r = await upload(tok(), PNG)
      expect(r.status).toBe(403)
      expect((await r.json()).message).toBe('Kênh này chưa nhận tệp.')
    } finally { await setFiles(true) }
  })
  it('quá 10 MB: 413 với câu tiếng Việt; kiểu sai: 400', async () => {
    const big = Buffer.concat([PNG, Buffer.alloc(10 * 1024 * 1024)])
    const r = await upload(tok(), big)
    expect(r.status).toBe(413)
    expect((await r.json()).message).toBe('Tệp tối đa 10 MB.')
    const exe = await upload(tok(), 'MZ\x90\x00', 'virus.png')
    expect(exe.status).toBe(400)
    expect((await exe.json()).message).toBe('Chỉ nhận ảnh, PDF, Word, Excel, txt; tối đa 10 MB.')
    const none = await app.request(`${base}/files`, { method: 'POST', body: new FormData(), headers: hdr(tok()) })
    expect(none.status).toBe(400)
  })
  it('quá 20 tệp/giờ/khách: 429 (mỗi lần một IP khác để không dính giới hạn IP)', async () => {
    const v = tok()
    for (let i = 0; i < 20; i++) expect((await upload(v, PNG, `a${i}.png`)).status).toBe(200)
    expect((await upload(v, PNG, 'z.png')).status).toBe(429)
    expect((await upload(tok(), PNG)).status).toBe(200) // khách khác không sao
    h.advance(3_600_000 + 1000)
    expect((await upload(v, PNG, 'z.png')).status).toBe(200)
  })
  it('lịch sử có link tệp bot gửi (không là bong bóng rỗng); link hết hạn sau 24 giờ trả 404', async () => {
    const v = tok()
    await json('/session', v, { method: 'POST', body: '{}' })
    const b = await botSends(v, null, 'bảng giá.pdf')
    const items = (await history(v)).items
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ id: b.id, sender: 'bot', text: '', files: [{ name: 'bảng giá.pdf', mime: 'application/pdf' }] })
    const url = new URL(items[0]!.files[0]!.url)
    expect(url.pathname).toBe(`${base}/files/${b.fileId}`)
    const get = (u: URL) => app.request(u.pathname + u.search, { headers: { origin: h.d.env.publicUrl } })
    const ok = await get(url)
    expect(ok.status).toBe(200)
    expect(ok.headers.get('content-disposition')).toContain(encodeURIComponent('bảng giá.pdf'))
    // sửa chữ ký / thiếu chữ ký / id khác: 404
    const tampered = new URL(url); tampered.searchParams.set('sig', 'AAAA')
    expect((await get(tampered)).status).toBe(404)
    expect((await get(new URL(url.origin + url.pathname))).status).toBe(404)
    expect((await get(new URL(url.href.replace(b.fileId, 'khac')))).status).toBe(404)
    h.advance(25 * 3600_000)
    expect((await get(url)).status).toBe(404)
    // link mới (cấp lại khi tải lịch sử) dùng được
    const again = new URL((await history(v)).items[0]!.files[0]!.url)
    expect((await get(again)).status).toBe(200)
  })
  it('lịch sử ẩn tin đã bị thay (replaces_id): chỉ hiện bản mới nhất', async () => {
    const v = tok()
    await json('/session', v, { method: 'POST', body: '{}' })
    const a = await botSends(v, 'bản cũ', 'a.pdf')
    expect((await history(v)).items.map((i) => i.text)).toEqual(['bản cũ'])
    await botSends(v, 'bản mới', 'b.pdf', a.id)
    expect((await history(v)).items.map((i) => i.text)).toEqual(['bản mới'])
  })
  it('lỗi zod không có câu tiếng Việt: trả câu dự phòng', async () => {
    const r = await send(tok(), { text: 'a', clientNonce: 'a', fileIds: 'không phải mảng' })
    expect(r.status).toBe(400)
    expect((await r.json()).message).toBe('Dữ liệu chưa đúng.')
    const r2 = await send(tok(), { text: 'a' })
    expect((await r2.json()).message).toBe('Dữ liệu chưa đúng.')
  })
})

describe('tệp đã xoá', () => {
  it('link tệp trả 404, lịch sử hiện [Tệp đã xoá] thay cho tin rỗng', async () => {
    const v = tok()
    await json('/session', v, { method: 'POST', body: '{}' })
    await botSends(v, null, 'bang-gia-cu.pdf')
    const before = (await history(v)).items.at(-1)!
    expect(before.files).toHaveLength(1)
    const url = before.files[0]!.url
    const at = url.indexOf('/w/')
    expect((await app.request(url.slice(at), { headers: hdr(v) })).status).toBe(200)
    await h.db.update(schema.file).set({ deletedAt: new Date() }).where(eq(schema.file.name, 'bang-gia-cu.pdf'))
    expect((await app.request(url.slice(at), { headers: hdr(v) })).status).toBe(404)
    expect((await history(v)).items.at(-1)).toMatchObject({ files: [], text: '[Tệp đã xoá]' })
    await h.db.delete(schema.file).where(eq(schema.file.name, 'bang-gia-cu.pdf'))
    expect((await history(v)).items.at(-1)).toMatchObject({ files: [], text: '[Tệp đã xoá]' })
  })
})
