// web_fetch của bot đi qua luật egress của aris: phân giải DNS, chặn mạng nội bộ, nối đúng IP đã kiểm, chỉ theo redirect cùng origin.
import { createServer as createHttp, type IncomingMessage, type Server as HttpServer, type ServerResponse } from 'node:http'
import { createServer as createHttps, type Server as HttpsServer } from 'node:https'
import type { AddressInfo } from 'node:net'
import { gzipSync } from 'node:zlib'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { selfSigned } from '@aris/testkit'
import { WEB_NET, WebFetchCalls, webFetch, checkLinkVia, type WebFetchNet, type WebFetchResult } from '../src/web-fetch.ts'

let http: HttpServer, https: HttpsServer, httpPort: number, httpsPort: number, ca: string
/** Số kết nối TCP mỗi máy chủ đã nhận: lời gọi bị chặn không được mở kết nối nào. */
const conns = { http: 0, https: 0 }
const hits: string[] = []
/** Kết nối http còn mở phía máy chủ. */
const open = new Set<import('node:net').Socket>()

function route(req: IncomingMessage, res: ServerResponse) {
  hits.push(req.url ?? '')
  const u = req.url ?? '/'
  if (u === '/trang') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end('<html><body><h1>Tiêu đề</h1><p>Nội dung <b>đậm</b></p></body></html>'); return }
  if (u === '/van-ban') { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('dòng chữ thường'); return }
  if (u === '/json') { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"a":1}'); return }
  if (u === '/latin1') { res.writeHead(200, { 'content-type': 'text/plain; charset=iso-8859-1' }); res.end(Buffer.from([0x63, 0x61, 0x66, 0xe9])); return }
  if (u === '/anh') { res.writeHead(200, { 'content-type': 'image/png' }); res.end(Buffer.alloc(16)); return }
  if (u === '/khong-loai') { res.writeHead(200); res.end('x'); return }
  if (u === '/to-khai') { res.writeHead(200, { 'content-type': 'text/plain', 'content-length': String(64 * 1024) }); res.end(Buffer.alloc(64 * 1024, 97)); return }
  if (u === '/to-luong') { res.writeHead(200, { 'content-type': 'text/plain' }); res.write(Buffer.alloc(40 * 1024, 98)); res.end(Buffer.alloc(40 * 1024, 98)); return }
  if (u === '/gzip') { res.writeHead(200, { 'content-type': 'text/plain', 'content-encoding': 'gzip' }); res.end(gzipSync('đã nén')); return }
  if (u === '/404') { res.writeHead(404, { 'content-type': 'text/html' }); res.end('<p>không có</p>'); return }
  if (u === '/redir-cung') { res.writeHead(302, { location: '/trang' }); res.end(); return }
  if (u === '/redir-noi-bo') { res.writeHead(302, { location: 'http://10.0.0.1/' }); res.end(); return }
  if (u === '/redir-metadata') { res.writeHead(301, { location: 'http://169.254.169.254/latest/meta-data/' }); res.end(); return }
  if (u === '/redir-localhost') { res.writeHead(307, { location: `http://localhost:${httpPort}/trang` }); res.end(); return }
  if (u === '/redir-khac') { res.writeHead(302, { location: `http://khac.test.vn:${httpPort}/trang` }); res.end(); return }
  if (u === '/redir-dai') { res.writeHead(302, { location: '/trang', 'content-type': 'text/plain' }); const t = setInterval(() => res.write(Buffer.alloc(16 * 1024, 120)), 5); res.on('close', () => clearInterval(t)); return }
  if (u === '/nen-hai-lop') { res.writeHead(200, { 'content-type': 'text/plain', 'content-encoding': 'gzip, br' }); res.end('x'); return }
  if (u === '/nen-la') { res.writeHead(200, { 'content-type': 'text/plain', 'content-encoding': 'compress' }); res.end('x'); return }
  if (u === '/redir-vong') { res.writeHead(302, { location: '/redir-vong' }); res.end(); return }
  if (u === '/redir-khong-dich') { res.writeHead(302); res.end(); return }
  if (u === '/cham') { setTimeout(() => { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('muộn') }, 2000); return }
  res.writeHead(200, { 'content-type': 'text/plain' }); res.end('ok')
}

/** DNS giả: *.test.vn về 127.0.0.1 (chỉ test cho phép riêng), noi-bo.vn về 10.x, đổi-ip.test.vn lần đầu công khai lần sau nội bộ. */
let rebind = 0
const lookup = async (host: string) => {
  if (host === 'noi-bo.vn') return ['10.1.2.3']
  if (host === 'metadata.vn') return ['169.254.169.254']
  if (host === 'hai-ip.vn') return ['127.0.0.1', '192.168.1.5']
  if (host === 'doi-ip.test.vn') return rebind++ === 0 ? ['127.0.0.1'] : ['10.9.9.9']
  if (host.endsWith('.test.vn')) return ['127.0.0.1']
  return ['93.184.216.34']
}
/** Mạng thử: chỉ 127.0.0.1 được coi là công khai, cổng của hai máy chủ thử. */
const testNet = (extra: Partial<WebFetchNet> = {}): WebFetchNet => ({ ...WEB_NET, timeoutMs: 5000, lookup, ca, ports: [httpPort, httpsPort], isBlocked: (ip) => ip !== '127.0.0.1', ...extra })
/** Mạng thật (luật chặn mặc định) nhưng cho phép cổng thử, để chứng minh 127.0.0.1 bị chặn trước khi nối. */
const realRules = (): WebFetchNet => ({ ...WEB_NET, timeoutMs: 5000, ports: [80, 443, httpPort, httpsPort] })

beforeAll(async () => {
  const tls = selfSigned()
  ca = tls.cert
  http = createHttp(route)
  https = createHttps(tls, route)
  http.on('connection', (sock) => { conns.http++; open.add(sock); sock.on('close', () => open.delete(sock)) })
  https.on('connection', () => { conns.https++ })
  await new Promise<void>((r) => http.listen(0, '127.0.0.1', () => r()))
  await new Promise<void>((r) => https.listen(0, '127.0.0.1', () => r()))
  httpPort = (http.address() as AddressInfo).port
  httpsPort = (https.address() as AddressInfo).port
})
afterAll(async () => {
  http.closeAllConnections(); https.closeAllConnections()
  await new Promise<void>((r) => http.close(() => r()))
  await new Promise<void>((r) => https.close(() => r()))
})

const snap = () => ({ ...conns })

describe('chặn đích nội bộ, không mở kết nối', () => {
  test('127.0.0.1, localhost, [::1], 10.x, 169.254.169.254 bị từ chối với lỗi rõ ràng', async () => {
    const c = snap()
    for (const url of [
      `http://127.0.0.1:${httpPort}/trang`, `https://127.0.0.1:${httpsPort}/trang`, `http://localhost:${httpPort}/trang`,
      `http://[::1]:${httpPort}/`, 'http://10.0.0.5/', 'http://169.254.169.254/latest/meta-data/', 'http://192.168.1.1/', 'http://[::ffff:127.0.0.1]/',
      'http://0.0.0.0/', 'http://2130706433/',
    ]) {
      await expect(webFetch(url, realRules()), url).rejects.toMatchObject({ code: 'WEB_BLOCKED_URL', message: expect.stringContaining('[WEB_BLOCKED_URL]') })
    }
    expect(conns).toEqual(c)
  })
  test('tên miền phân giải về IP nội bộ (một trong nhiều IP cũng tính) bị từ chối', async () => {
    const c = snap()
    for (const host of ['noi-bo.vn', 'metadata.vn', 'hai-ip.vn']) {
      await expect(webFetch(`http://${host}/`, testNet({ ports: undefined })), host).rejects.toMatchObject({ code: 'WEB_BLOCKED_URL' })
    }
    // localhost bị chặn theo tên, kể cả khi DNS giả trả IP được phép.
    await expect(webFetch(`http://localhost:${httpPort}/`, testNet({ lookup: async () => ['127.0.0.1'] }))).rejects.toMatchObject({ code: 'WEB_BLOCKED_URL' })
    await expect(webFetch(`http://may.localhost:${httpPort}/`, testNet({ lookup: async () => ['127.0.0.1'] }))).rejects.toMatchObject({ code: 'WEB_BLOCKED_URL' })
    expect(conns).toEqual(c)
  })
  test('redirect sang IP nội bộ, metadata, localhost: không theo, không nối tới đích mới', async () => {
    for (const path of ['/redir-noi-bo', '/redir-metadata', '/redir-localhost']) {
      const n = hits.length
      await expect(webFetch(`http://trang.test.vn:${httpPort}${path}`, testNet()), path).rejects.toMatchObject({ code: expect.stringMatching(/^WEB_(REDIRECT|BLOCKED)/) })
      expect(hits.slice(n)).toEqual([path])
    }
  })
  test('redirect cùng origin mà DNS đổi sang IP nội bộ ở bước sau: bị chặn trước khi nối lại', async () => {
    rebind = 0
    const c = snap()
    await expect(webFetch(`http://doi-ip.test.vn:${httpPort}/redir-cung`, testNet())).rejects.toMatchObject({ code: 'WEB_BLOCKED_URL' })
    expect(conns.http - c.http).toBe(1)
  })
  test('cổng: http chỉ 80, https chỉ 443; lỗi nói rõ cho model', async () => {
    const c = snap()
    const deny = webFetch(`http://trang.test.vn:${httpPort}/trang`, testNet({ ports: undefined }))
    await expect(deny).rejects.toMatchObject({ code: 'WEB_BLOCKED_URL' })
    await expect(webFetch(`http://trang.test.vn:${httpPort}/trang`, testNet({ ports: undefined }))).rejects.toThrow(/cổng 80.*cổng 443/)
    await expect(webFetch('https://trang.vn:8443/', { ...WEB_NET, lookup })).rejects.toMatchObject({ code: 'WEB_BLOCKED_URL' })
    expect(conns).toEqual(c)
  })
  test('scheme lạ, URL hỏng, mật khẩu trong URL, URL quá dài', async () => {
    await expect(webFetch('file:///etc/passwd', testNet())).rejects.toMatchObject({ code: 'WEB_INVALID_URL' })
    await expect(webFetch('ftp://trang.test.vn/', testNet())).rejects.toMatchObject({ code: 'WEB_INVALID_URL' })
    await expect(webFetch('khong phai url', testNet())).rejects.toMatchObject({ code: 'WEB_INVALID_URL' })
    await expect(webFetch(`http://a:b@trang.test.vn:${httpPort}/`, testNet())).rejects.toMatchObject({ code: 'WEB_BLOCKED_URL' })
    await expect(webFetch(`http://trang.test.vn:${httpPort}/${'a'.repeat(2100)}`, testNet())).rejects.toMatchObject({ code: 'WEB_INVALID_URL' })
  })
})

describe('đích công khai', () => {
  test('http: trả html để dsh đổi sang markdown, URL cuối, mã trạng thái', async () => {
    const r = await webFetch(`http://trang.test.vn:${httpPort}/trang`, testNet())
    expect(r).toEqual({ url: `http://trang.test.vn:${httpPort}/trang`, statusCode: 200, body: { kind: 'html', content: expect.stringContaining('<h1>Tiêu đề</h1>') }, truncated: false })
  })
  test('https: nối IP đã kiểm, TLS vẫn kiểm theo tên miền', async () => {
    const r = await webFetch(`https://api.test.vn:${httpsPort}/trang`, testNet())
    expect(r.body).toEqual({ kind: 'html', content: expect.stringContaining('Tiêu đề') })
    // Tên miền không khớp chứng chỉ: lỗi TLS, không bỏ qua kiểm tra.
    await expect(webFetch(`https://khac.test.vn:${httpsPort}/trang`, testNet())).rejects.toMatchObject({ code: 'WEB_PROVIDER_ERROR' })
    // Không có CA riêng: chứng chỉ tự ký bị từ chối.
    await expect(webFetch(`https://api.test.vn:${httpsPort}/trang`, testNet({ ca: undefined }))).rejects.toMatchObject({ code: 'WEB_PROVIDER_ERROR' })
  })
  test('redirect cùng origin được theo; quá 5 lần thì dừng; redirect thiếu Location là lỗi', async () => {
    const r = await webFetch(`http://trang.test.vn:${httpPort}/redir-cung`, testNet())
    expect(r.url).toBe(`http://trang.test.vn:${httpPort}/trang`)
    expect(r.body.kind).toBe('html')
    const n = hits.length
    await expect(webFetch(`http://trang.test.vn:${httpPort}/redir-vong`, testNet())).rejects.toMatchObject({ code: 'WEB_REDIRECT_BLOCKED' })
    expect(hits.length - n).toBe(6)
    await expect(webFetch(`http://trang.test.vn:${httpPort}/redir-khong-dich`, testNet())).rejects.toMatchObject({ code: 'WEB_PROVIDER_ERROR' })
  })
  test('redirect sang origin công khai khác: không theo, bảo model gọi lại địa chỉ đó', async () => {
    const n = hits.length
    await expect(webFetch(`http://trang.test.vn:${httpPort}/redir-khac`, testNet())).rejects.toMatchObject({ code: 'WEB_REDIRECT_BLOCKED', message: expect.stringContaining(`http://khac.test.vn:${httpPort}`) })
    expect(hits.slice(n)).toEqual(['/redir-khac'])
  })
  test('loại nội dung: text, json, charset khai báo, gzip; ảnh và không khai loại bị từ chối', async () => {
    expect((await webFetch(`http://trang.test.vn:${httpPort}/van-ban`, testNet())).body).toEqual({ kind: 'text', content: 'dòng chữ thường' })
    expect((await webFetch(`http://trang.test.vn:${httpPort}/json`, testNet())).body).toEqual({ kind: 'text', content: '{"a":1}' })
    expect((await webFetch(`http://trang.test.vn:${httpPort}/latin1`, testNet())).body.content).toBe('café')
    expect((await webFetch(`http://trang.test.vn:${httpPort}/gzip`, testNet())).body.content).toBe('đã nén')
    await expect(webFetch(`http://trang.test.vn:${httpPort}/anh`, testNet())).rejects.toMatchObject({ code: 'WEB_UNSUPPORTED_CONTENT_TYPE' })
    await expect(webFetch(`http://trang.test.vn:${httpPort}/khong-loai`, testNet())).rejects.toMatchObject({ code: 'WEB_UNSUPPORTED_CONTENT_TYPE' })
  })
  test('trạng thái khác 2xx là kết quả, không phải lỗi', async () => {
    expect(await webFetch(`http://trang.test.vn:${httpPort}/404`, testNet())).toMatchObject({ statusCode: 404, body: { kind: 'html' } })
  })
  test('giới hạn: Content-Length quá trần bị từ chối, luồng quá trần bị cắt, chữ quá trần bị cắt', async () => {
    await expect(webFetch(`http://trang.test.vn:${httpPort}/to-khai`, testNet({ maxBytes: 32 * 1024 }))).rejects.toMatchObject({ code: 'WEB_FETCH_TOO_LARGE' })
    const cut = await webFetch(`http://trang.test.vn:${httpPort}/to-luong`, testNet({ maxBytes: 50 * 1024 }))
    expect(cut.truncated).toBe(true)
    expect(cut.body.content.length).toBe(50 * 1024)
    const chars = await webFetch(`http://trang.test.vn:${httpPort}/to-luong`, testNet({ maxBodyChars: 1000 }))
    expect(chars).toMatchObject({ truncated: true, body: { content: 'b'.repeat(1000) } })
  })
  test('quá giờ và bị huỷ', async () => {
    await expect(webFetch(`http://trang.test.vn:${httpPort}/cham`, testNet({ timeoutMs: 300 }))).rejects.toMatchObject({ code: 'WEB_FETCH_TIMEOUT' })
    const ac = new AbortController()
    const p = webFetch(`http://trang.test.vn:${httpPort}/cham`, testNet(), ac.signal)
    setTimeout(() => ac.abort(), 100)
    await expect(p).rejects.toMatchObject({ code: 'WEB_ABORTED' })
  })
})

test('mặc định: http cổng 80, https cổng 443, các trần giống provider http của dsh', () => {
  expect(WEB_NET).toMatchObject({ timeoutMs: 30_000, maxBytes: 5_000_000, maxBodyChars: 100_000, maxRedirects: 5 })
  expect(WEB_NET.ports).toBeUndefined()
  expect(WEB_NET.lookup).toBeUndefined()
})

describe('dọn kết nối và giới hạn', () => {
  test('redirect có thân dài vô tận rồi trang thường: trả xong thì không còn kết nối nào mở', async () => {
    const r = await webFetch(`http://trang.test.vn:${httpPort}/redir-dai`, testNet())
    expect(r.body.content).toContain('Tiêu đề')
    await vi.waitFor(() => expect(open.size).toBe(0), { timeout: 2000, interval: 20 })
  })
  test('lỗi giữa chừng (redirect sang origin khác) cũng đóng kết nối đang chảy', async () => {
    await expect(webFetch(`http://trang.test.vn:${httpPort}/redir-dai`, testNet({ maxRedirects: 0 }))).rejects.toMatchObject({ code: 'WEB_REDIRECT_BLOCKED' })
    await vi.waitFor(() => expect(open.size).toBe(0), { timeout: 2000, interval: 20 })
  })
  test('DNS treo: hết giờ hoặc bị huỷ thì trả ngay, không chờ DNS', async () => {
    const hang = () => new Promise<string[]>(() => {})
    const t0 = Date.now()
    await expect(webFetch('http://cham.vn/', testNet({ lookup: hang, timeoutMs: 200, ports: undefined }))).rejects.toMatchObject({ code: 'WEB_FETCH_TIMEOUT' })
    expect(Date.now() - t0).toBeLessThan(1500)
    const ac = new AbortController()
    const p = webFetch('http://cham.vn/', testNet({ lookup: hang, ports: undefined }), ac.signal)
    setTimeout(() => ac.abort(), 50)
    await expect(p).rejects.toMatchObject({ code: 'WEB_ABORTED' })
  })
  test('Content-Encoding nhiều lớp hoặc lạ: lỗi rõ ràng', async () => {
    await expect(webFetch(`http://trang.test.vn:${httpPort}/nen-hai-lop`, testNet())).rejects.toMatchObject({ code: 'WEB_UNSUPPORTED_CONTENT_TYPE', message: expect.stringContaining('gzip, br') })
    await expect(webFetch(`http://trang.test.vn:${httpPort}/nen-la`, testNet())).rejects.toMatchObject({ code: 'WEB_UNSUPPORTED_CONTENT_TYPE' })
  })
})

describe('WebFetchCalls: tin web.fetch của runner', () => {
  const ok: WebFetchResult = { url: 'http://x/', statusCode: 200, body: { kind: 'text', content: 'ok' }, truncated: false }
  /** fetch giả treo tới khi test mở; đếm số lời gọi đang chạy. */
  function harness(limits: { perScope?: number; total?: number } = {}) {
    const sent: Array<{ scope: string; m: Record<string, unknown> }> = []
    const pending: Array<{ url: string; signal: AbortSignal; done: (r: WebFetchResult) => void }> = []
    const calls = new WebFetchCalls({ ...limits, net: () => WEB_NET, send: (scope, m) => { sent.push({ scope, m }) },
      fetch: (url, _net, signal) => new Promise((resolve, reject) => {
        pending.push({ url, signal: signal!, done: resolve })
        signal!.addEventListener('abort', () => reject(new Error('aborted')))
      }) })
    return { sent, pending, calls }
  }
  const conn = {}
  test('mỗi runner tối đa 4 lời gọi cùng lúc, cả runtime tối đa 16: quá thì báo bận, không tải', async () => {
    const h = harness()
    for (let i = 0; i < 5; i++) h.calls.handle('s1', { type: 'web.fetch', callId: `a${i}`, url: 'http://x/' }, conn)
    expect(h.pending).toHaveLength(4)
    expect(h.sent).toEqual([{ scope: 's1', m: { type: 'web.result', callId: 'a4', ok: false, code: 'WEB_PROVIDER_ERROR', message: expect.stringMatching(/^\[WEB_PROVIDER_ERROR\] .*bận/) } }])
    for (let s = 2; s <= 5; s++) for (let i = 0; i < 4; i++) h.calls.handle(`s${s}`, { type: 'web.fetch', callId: `c${i}`, url: 'http://x/' }, conn)
    expect(h.pending).toHaveLength(16)
    expect(h.sent.filter((x) => x.m.ok === false)).toHaveLength(5)
    // Xong một lời gọi thì có chỗ cho lời gọi mới.
    h.pending[0]!.done(ok)
    await vi.waitFor(() => expect(h.sent.some((x) => x.m.callId === 'a0' && x.m.ok === true)).toBe(true))
    h.calls.handle('s1', { type: 'web.fetch', callId: 'a9', url: 'http://x/' }, conn)
    expect(h.pending).toHaveLength(17)
    h.calls.abortAll()
  })
  test('callId trùng lời gọi đang chạy: giữ lời gọi đầu, bỏ lời gọi sau, không gửi gì cho mã đó', async () => {
    const h = harness()
    h.calls.handle('s1', { type: 'web.fetch', callId: 'x', url: 'http://dau/' }, conn)
    h.calls.handle('s1', { type: 'web.fetch', callId: 'x', url: 'http://sau/' }, conn)
    expect(h.pending.map((p) => p.url)).toEqual(['http://dau/'])
    expect(h.sent).toEqual([])
    h.pending[0]!.done(ok)
    await vi.waitFor(() => expect(h.sent).toEqual([{ scope: 's1', m: { type: 'web.result', callId: 'x', ok: true, result: ok } }]))
  })
  test('web.cancel và mất kết nối huỷ đúng lời gọi của runner đó', () => {
    const h = harness()
    const other = {}
    h.calls.handle('s1', { type: 'web.fetch', callId: 'a', url: 'http://x/' }, conn)
    h.calls.handle('s1', { type: 'web.fetch', callId: 'b', url: 'http://x/' }, conn)
    h.calls.handle('s2', { type: 'web.fetch', callId: 'a', url: 'http://x/' }, other)
    expect(h.calls.handle('s1', { type: 'web.cancel', callId: 'a' }, conn)).toBe(true)
    expect(h.pending.map((p) => p.signal.aborted)).toEqual([true, false, false])
    h.calls.abortConn('s1', conn)
    expect(h.pending.map((p) => p.signal.aborted)).toEqual([true, true, false])
    expect(h.calls.handle('s1', { type: 'computer.call' }, conn)).toBe(false)
    h.calls.abortAll()
  })
})

describe('checkLinkVia (lint của Thủ thư)', () => {
  const at = (path: string) => `http://ok.test.vn:${httpPort}${path}`
  test('2xx sống, 404 hỏng, redirect khác origin / loại lạ / quá lớn vẫn sống, địa chỉ nội bộ và quá giờ là hỏng', async () => {
    expect(await checkLinkVia(at('/trang'), testNet())).toEqual({ ok: true, status: 200 })
    expect(await checkLinkVia(at('/404'), testNet())).toEqual({ ok: false, status: 404 })
    expect(await checkLinkVia(at('/redir-khac'), testNet())).toEqual({ ok: true, status: 0 })
    expect(await checkLinkVia(at('/anh'), testNet())).toEqual({ ok: true, status: 0 })
    expect((await checkLinkVia(at('/to-luong'), testNet())).ok).toBe(true)
    expect(await checkLinkVia(`http://10.0.0.5/`, realRules())).toEqual({ ok: false, status: 0 })
    expect(await checkLinkVia(at('/cham'), testNet(), AbortSignal.abort())).toEqual({ ok: false, status: 0 })
  })
})
