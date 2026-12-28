import { createHash, randomBytes } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { schema } from '@aris/db'
import { rpcClient, seedCredential, startTestApi, type TestApi, runtimeCalls } from './helpers.ts'

let api: TestApi, cookieA: string, cookieB: string, a: ReturnType<typeof rpcClient>, botId: string
beforeAll(async () => {
  api = await startTestApi()
  cookieA = await api.signUp('a@anphat.vn', 'Minh Anh'); cookieB = await api.signUp('b@khac.vn', 'Khác')
  a = rpcClient(api, cookieA)
  botId = (await a.bots.list({}))[0].id
  // Runtime trong test là noop: chỉ cần bot có model để send không bị chặn.
  const me = await a.me.get()
  await seedCredential(api, { id: 'c', orgId: me.org.id, ownerId: me.user.id, models: ['m'] })
  await api.deps.systemDb.update(schema.bot).set({ modelProvider: 'c', modelId: 'm' }).where(eq(schema.bot.id, botId))
})
afterAll(async () => { await api?.close() })

const upload = (cookie: string, bot: string, name: string, body: string, type = 'text/plain') => {
  const fd = new FormData(); fd.set('botId', bot); fd.set('file', new File([body], name, { type }))
  return api.request('/api/files', { method: 'POST', headers: { cookie, origin: 'http://localhost:3100' }, body: fd })
}

test('tải lên, gửi kèm tin; runtime nhận danh sách tệp; tải về đúng nội dung', async () => {
  const res = await upload(cookieA, botId, 'bao-gia.txt', 'giá 1.280.000 đ')
  expect(res.status).toBe(201)
  const meta = await res.json()
  const sent = await a.threads.send({ botId, text: '', fileIds: [meta.id], clientNonce: 'f-1' })
  const h = await a.threads.history({ botId })
  expect(h.messages.find((m) => m.id === sent.messageId)?.blocks).toEqual([{ type: 'file', fileId: meta.id, name: 'bao-gia.txt', mime: 'text/plain', size: 17 }])
  const call = runtimeCalls(api).filter(([k]) => k === 'prompt').at(-1)![1]
  expect(call.files).toEqual([{ id: meta.id, name: 'bao-gia.txt' }])
  const dl = await api.request(`/api/files/${meta.id}`, { headers: { cookie: cookieA } })
  expect(await dl.text()).toBe('giá 1.280.000 đ')
})

test('người tổ chức khác không tải lên vào bot của A, không tải về tệp của A', async () => {
  expect((await upload(cookieB, botId, 'x.txt', 'x')).status).toBe(404)
  const meta = await (await upload(cookieA, botId, 'y.txt', 'bí mật')).json()
  expect((await api.request(`/api/files/${meta.id}`, { headers: { cookie: cookieB } })).status).toBe(404)
})

test('tệp quá 10 MB bị từ chối; tin rỗng không tệp bị từ chối', async () => {
  expect((await upload(cookieA, botId, 'lon.bin', 'x'.repeat(10 * 1024 * 1024 + 1))).status).toBe(413)
  await expect(a.threads.send({ botId, text: '  ', clientNonce: 'f-2' })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
})

test('PDF: tải về mặc định, ?view=1 thì mở trong trình duyệt; kiểu khác không mở được bằng ?view=1', async () => {
  const pdf = await (await upload(cookieA, botId, 'hop-dong.pdf', '%PDF-1.4', 'application/pdf')).json()
  const dispo = async (id: string, q = '') => (await api.request(`/api/files/${id}${q}`, { headers: { cookie: cookieA } })).headers.get('content-disposition')
  expect(await dispo(pdf.id)).toMatch(/^attachment;/)
  expect(await dispo(pdf.id, '?view=1')).toMatch(/^inline;/)
  const html = await (await upload(cookieA, botId, 'x.html', '<script>1</script>', 'text/html')).json()
  expect(await dispo(html.id, '?view=1')).toMatch(/^attachment;/)
})

test('mọi tệp trả về có header cứng: CSP sandbox, không cho nhúng khung, CORP cùng origin, nosniff', async () => {
  const pdf = await (await upload(cookieA, botId, 'xem.pdf', '%PDF-1.4', 'application/pdf')).json()
  for (const q of ['', '?view=1']) {
    const h = (await api.request(`/api/files/${pdf.id}${q}`, { headers: { cookie: cookieA } })).headers
    expect(h.get('content-security-policy')).toBe("sandbox; default-src 'none'; frame-ancestors 'none'")
    expect(h.get('cross-origin-resource-policy')).toBe('same-origin')
    expect(h.get('x-content-type-options')).toBe('nosniff')
  }
})

test('thư mục "Cho khách": chủ bot tải lên 201, người khác 403; không lẫn tệp thường; người khác không xoá được', async () => {
  const fd = (name: string, folder?: string) => { const f = new FormData(); f.set('botId', botId); f.set('file', new File(['giá sỉ'], name, { type: name.endsWith('.pdf') ? 'application/pdf' : 'text/plain' })); if (folder) f.set('folder', folder); return f }
  const post = (cookie: string, body: FormData) => api.request('/api/files', { method: 'POST', headers: { cookie, origin: 'http://localhost:3100' }, body })
  const up = await post(cookieA, fd('bang-gia.txt', 'guest-docs'))
  expect(up.status).toBe(201)
  const meta = await up.json()
  expect((await post(cookieB, fd('x.txt', 'guest-docs'))).status).toBe(404)
  const plain = await (await post(cookieA, fd('thuong.txt'))).json()
  expect((await a.files.list({ botId, folder: 'guest-docs' })).items.map((f) => f.name)).toEqual(['bang-gia.txt'])
  expect((await a.files.list({ botId })).items.map((f) => f.id)).not.toContain(meta.id)
  const del = (cookie: string, id: string) => api.request(`/api/files/${id}`, { method: 'DELETE', headers: { cookie, origin: 'http://localhost:3100' } })
  expect((await del(cookieA, plain.id)).status).toBe(200)
  expect((await del(cookieB, meta.id)).status).toBe(404)
  expect((await del(cookieA, meta.id)).status).toBe(200)
  expect((await a.files.list({ botId, folder: 'guest-docs' })).items).toEqual([])
})

const MB = 1 << 20
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')
const raw = (cookie: string, bot: string, name: string, body: Buffer, o: { size?: string; type?: string } = {}) =>
  api.request('/api/files/upload', { method: 'POST', body: new Uint8Array(body), headers: { cookie, origin: 'http://localhost:3100', 'content-type': o.type ?? 'application/octet-stream', 'x-bot-id': bot, 'x-file-name': encodeURIComponent(name), ...(o.size === '' ? {} : { 'x-file-size': o.size ?? String(body.length) }) } })
const rows = async () => Number(((await api.deps.systemDb.execute(sql`select count(*) n from file`)) as unknown as { rows: Array<{ n: string }> }).rows[0]!.n)

test('tải lên thân thô: 50 MB lên và về khớp sha256, tên tiếng Việt giữ nguyên', async () => {
  const data = randomBytes(50 * MB)
  const res = await raw(cookieA, botId, 'bản vẽ số 1.bin', data)
  expect(res.status).toBe(201)
  const meta = await res.json()
  expect(meta).toEqual({ id: expect.any(String), name: 'bản vẽ số 1.bin', mime: 'application/octet-stream', size: data.length })
  const dl = await api.request(`/api/files/${meta.id}`, { headers: { cookie: cookieA } })
  expect(dl.headers.get('content-length')).toBe(String(data.length))
  expect(dl.headers.get('cache-control')).toBe('private, no-cache')
  expect(sha(Buffer.from(await dl.arrayBuffer()))).toBe(sha(data))
  expect((await api.request(`/api/files/${meta.id}`, { headers: { cookie: cookieB } })).status).toBe(404)
}, 60_000)

test('tải lên thân thô: quá trần 413, thiếu cỡ 411, khai sai cỡ 400, bot ngoài quyền 404, không để lại dòng', async () => {
  const before = await rows()
  const small = Buffer.from('abcdef')
  expect((await raw(cookieA, botId, 'a', small, { size: String(50 * MB + 1) })).status).toBe(413)
  expect((await raw(cookieA, botId, 'a', Buffer.alloc(50 * MB + 1))).status).toBe(413)
  expect((await raw(cookieA, botId, 'a', small, { size: '' })).status).toBe(411)
  expect((await raw(cookieA, botId, 'a', small, { size: '5' })).status).toBe(400)
  expect((await raw(cookieA, botId, 'a', small, { size: '7' })).status).toBe(400)
  expect((await raw(cookieB, botId, 'a', small)).status).toBe(404)
  expect((await raw('', botId, 'a', small)).status).toBe(401)
  expect(await rows()).toBe(before)
}, 60_000)

test('Range qua ranh giới mảnh cho mọi loại tệp; PDF trả 206', async () => {
  const data = randomBytes(2 * MB + 100)
  for (const type of ['application/pdf', 'application/octet-stream']) {
    const meta = await (await raw(cookieA, botId, 'r', data, { type })).json()
    const r = await api.request(`/api/files/${meta.id}`, { headers: { cookie: cookieA, range: `bytes=${MB - 5}-${MB + 4}` } })
    expect(r.status).toBe(206)
    expect(r.headers.get('accept-ranges')).toBe('bytes')
    expect(r.headers.get('content-range')).toBe(`bytes ${MB - 5}-${MB + 4}/${data.length}`)
    expect(Buffer.from(await r.arrayBuffer()).equals(data.subarray(MB - 5, MB + 5))).toBe(true)
    expect((await api.request(`/api/files/${meta.id}`, { headers: { cookie: cookieA, range: `bytes=${data.length}-` } })).status).toBe(416)
  }
})

test('đường multipart cũ giữ trần 10 MB, kể cả "Cho khách", và chặn thân quá cỡ trước khi đọc form', async () => {
  const fd = new FormData(); fd.set('botId', botId); fd.set('folder', 'guest-docs'); fd.set('file', new File(['x'.repeat(10 * MB + 1)], 'to.txt', { type: 'text/plain' }))
  expect((await api.request('/api/files', { method: 'POST', headers: { cookie: cookieA, origin: 'http://localhost:3100' }, body: fd })).status).toBe(413)
  const big = await api.request('/api/files', { method: 'POST', headers: { cookie: cookieA, origin: 'http://localhost:3100', 'content-type': 'multipart/form-data; boundary=x', 'content-length': String(30 * MB) }, body: new Uint8Array(30 * MB) })
  expect(big.status).toBe(413)
})
