import { createServer, type IncomingHttpHeaders, type Server } from 'node:http'
import { readFileSync } from 'node:fs'
import { createServer as createHttpsServer } from 'node:https'
import type { AddressInfo } from 'node:net'
import type { TLSSocket } from 'node:tls'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { applyApiAuth, checkSourceUrl, ipVerdict, normalizeAllowList, SELF_MISSING_WARNING, selfFromEnv, sourceFetch, SourceEgressError, validateAllowEntry, warnIfSelfMissing, type SourceNet } from '../src/source-egress.ts'

const NET: SourceNet = { allow: [], self: { cidrs: ['172.30.0.0/16'], hostPorts: ['10.9.0.5:5432', 'postgres:5432'] } }
const allow = (...a: string[]): SourceNet => ({ ...NET, allow: a })

test.each([
  // [ip, cổng, host, allow, kỳ vọng]
  ['93.184.216.34', 443, 'vi-du.test', [], 'ok'],
  ['2606:4700::1111', 443, 'vi-du.test', [], 'ok'],
  ['10.0.3.12', 443, '10.0.3.12', [], 'internal'],
  ['172.16.5.1', 80, 'x', [], 'internal'],
  ['192.168.1.10', 80, 'x', [], 'internal'],
  ['100.64.0.1', 80, 'x', [], 'internal'],
  ['fd00::1', 80, 'x', [], 'internal'],
  ['127.0.0.1', 80, 'x', [], 'always'],
  ['127.0.0.1', 80, 'x', ['127.0.0.0/8'], 'always'],
  ['::1', 80, 'x', ['::1/128'], 'always'],
  ['0.0.0.0', 80, 'x', [], 'always'],
  ['169.254.169.254', 80, 'x', ['169.254.0.0/16'], 'always'],
  ['224.0.0.1', 80, 'x', [], 'always'],
  ['255.255.255.255', 80, 'x', [], 'always'],
  ['fe80::1', 80, 'x', [], 'always'],
  ['::ffff:10.0.0.1', 80, 'x', [], 'internal'],
  ['::ffff:a00:1', 80, 'x', [], 'internal'],
  ['::ffff:7f00:1', 80, 'x', ['127.0.0.0/8'], 'always'],
  ['::ffff:a9fe:a9fe', 80, 'x', [], 'always'],
  ['10.20.4.4', 443, 'x', ['10.20.0.0/16'], 'ok'],
  ['10.21.4.4', 443, 'x', ['10.20.0.0/16'], 'internal'],
  ['10.20.4.4', 443, 'erp.anphat.local', ['erp.anphat.local'], 'ok'],
  ['10.20.4.4', 443, 'api.erp.anphat.local', ['erp.anphat.local'], 'ok'],
  ['10.20.4.4', 443, 'erp.anphat.local.evil.test', ['erp.anphat.local'], 'internal'],
  ['172.30.1.9', 443, 'x', ['172.16.0.0/12'], 'always'],
  ['10.9.0.5', 5432, 'x', ['10.9.0.0/16'], 'always'],
  ['10.9.0.5', 443, 'x', ['10.9.0.0/16'], 'ok'],
  ['10.9.0.7', 5432, 'postgres', ['10.9.0.0/16'], 'always'],
  ['khong-phai-ip', 80, 'x', [], 'always'],
] as const)('ipVerdict %s:%i host %s allow %j → %s', (ip, port, host, a, want) => {
  expect(ipVerdict(ip, port, host, allow(...a))).toBe(want)
})

test('validateAllowEntry: tên miền và CIDR hợp lệ; từ chối mục quá rộng hay sai', () => {
  expect(validateAllowEntry(' ERP.AnPhat.local ')).toBe('erp.anphat.local')
  expect(validateAllowEntry('10.20.0.0/16')).toBe('10.20.0.0/16')
  expect(validateAllowEntry('10.20.0.7')).toBe('10.20.0.7/32')
  expect(validateAllowEntry('fd12::/48')).toBe('fd12::/48')
  for (const bad of ['*', '0.0.0.0/0', '::/0', '10.0.0.0/7', 'fd00::/8', 'http://x.vn', 'a b', '10.0.0.0/33', '']) expect(validateAllowEntry(bad)).toBeNull()
  expect(normalizeAllowList(['erp.anphat.local', '*', '10.20.0.0/16', 'erp.anphat.local'])).toEqual({ ok: ['erp.anphat.local', '10.20.0.0/16'], bad: ['*'] })
})

test('selfFromEnv đọc ARIS_SELF_CIDRS, ARIS_SELF_HOSTS', () => {
  expect(selfFromEnv({ ARIS_SELF_CIDRS: '172.30.0.0/16, 172.31.0.0/16', ARIS_SELF_HOSTS: 'postgres:5432,runtime:3200' })).toEqual({ cidrs: ['172.30.0.0/16', '172.31.0.0/16'], hostPorts: ['postgres:5432', 'runtime:3200'] })
  expect(selfFromEnv({})).toEqual({ cidrs: [], hostPorts: [] })
})

test('checkSourceUrl: chỉ http/https, không user:pass; một IP bị chặn là chặn cả tên miền', async () => {
  const lookup = async (h: string) => (h === 'hai-ip.test' ? ['93.184.216.34', '10.0.0.8'] : h === 'cong-khai.test' ? ['93.184.216.34'] : [])
  await expect(checkSourceUrl('ftp://cong-khai.test/x', { ...NET, lookup })).rejects.toMatchObject({ code: 'BAD_URL' })
  await expect(checkSourceUrl('https://u:p@cong-khai.test/x', { ...NET, lookup })).rejects.toMatchObject({ code: 'BAD_URL' })
  await expect(checkSourceUrl('https://hai-ip.test/x', { ...NET, lookup })).rejects.toMatchObject({ code: 'DENIED_INTERNAL', message: 'Địa chỉ nội bộ bị chặn' })
  await expect(checkSourceUrl('https://khong-co.test/x', { ...NET, lookup })).rejects.toMatchObject({ code: 'DNS' })
  await expect(checkSourceUrl('https://10.0.3.12/openapi.json', NET)).rejects.toMatchObject({ code: 'DENIED_INTERNAL' })
  await expect(checkSourceUrl('http://[::ffff:7f00:1]:8080/', NET)).rejects.toMatchObject({ code: 'DENIED_ALWAYS' })
  expect(await checkSourceUrl('https://cong-khai.test:8443/x', { ...NET, lookup })).toMatchObject({ ip: '93.184.216.34', port: 8443 })
})

// Máy chủ giả ở 127.0.0.1: thay luật "luôn chặn" bằng hàm chỉ-test và mở 127.0.0.1 bằng allow (R1).
let srv: Server, other: Server, port = 0, otherPort = 0
const seen: Array<{ path: string; headers: IncomingHttpHeaders }> = []
beforeAll(async () => {
  srv = createServer((req, res) => {
    seen.push({ path: req.url ?? '', headers: req.headers })
    if (req.url === '/to-meta') { res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data' }); return void res.end() }
    if (req.url?.startsWith('/hop/')) { const n = Number(req.url.slice(5)); res.writeHead(302, { location: `/hop/${n + 1}` }); return void res.end() }
    if (req.url === '/to-other') { res.writeHead(307, { location: `http://khac.test:${otherPort}/nhan` }); return void res.end() }
    if (req.url === '/lon') { res.writeHead(200); return void res.end(Buffer.alloc(5000, 97)) }
    if (req.url === '/cham') { setTimeout(() => res.end('muộn'), 2000); return }
    res.writeHead(200, { 'content-type': 'application/json', 'set-cookie': 'a=b' }); res.end('{"ok":true}')
  })
  other = createServer((req, res) => { seen.push({ path: `khac${req.url}`, headers: req.headers }); res.end('đã tới') })
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()))
  await new Promise<void>((r) => other.listen(0, '127.0.0.1', () => r()))
  port = (srv.address() as AddressInfo).port; otherPort = (other.address() as AddressInfo).port
})
afterAll(async () => { await new Promise((r) => srv.close(r)); await new Promise((r) => other.close(r)) })

const LOCAL: SourceNet = { allow: ['127.0.0.1/32'], self: { cidrs: [], hostPorts: [] }, alwaysBlocked: () => false, lookup: async () => ['127.0.0.1'] }

test('sourceFetch: chưa mở 127.0.0.1 bằng allow thì bị chặn; mở rồi thì gọi được, bỏ set-cookie', async () => {
  await expect(sourceFetch(`http://api.thu.test:${port}/`, { maxBytes: 1000 }, { ...LOCAL, allow: [] })).rejects.toMatchObject({ code: 'DENIED_INTERNAL' })
  const r = await sourceFetch(`http://api.thu.test:${port}/`, { maxBytes: 1000 }, LOCAL)
  expect(r.status).toBe(200)
  expect(r.body.toString()).toBe('{"ok":true}')
  expect(r.headers['set-cookie']).toBeUndefined()
})

test('sourceFetch: ghim IP đã kiểm — đổi DNS giữa chừng không làm đổi đích, DNS chỉ hỏi một lần mỗi chặng', async () => {
  let calls = 0
  const flip = async () => (++calls === 1 ? ['127.0.0.1'] : ['10.0.0.5'])
  const r = await sourceFetch(`http://doi-dns.test:${port}/`, { maxBytes: 1000 }, { ...LOCAL, lookup: flip })
  expect(r.status).toBe(200)
  expect(calls).toBe(1)
})

test('sourceFetch: chuyển hướng kiểm lại địa chỉ mỗi lần; quá 3 lần thì dừng', async () => {
  await expect(sourceFetch(`http://api.thu.test:${port}/to-meta`, { maxBytes: 1000 }, { ...LOCAL, alwaysBlocked: (ip) => ip.startsWith('169.254.') })).rejects.toMatchObject({ code: 'DENIED_ALWAYS' })
  await expect(sourceFetch(`http://api.thu.test:${port}/hop/0`, { maxBytes: 1000 }, LOCAL)).rejects.toMatchObject({ code: 'TOO_MANY_REDIRECTS', message: 'Chuyển hướng quá 3 lần' })
  seen.length = 0
  await expect(sourceFetch(`http://api.thu.test:${port}/hop/1`, { maxBytes: 1000 }, LOCAL)).rejects.toMatchObject({ code: 'TOO_MANY_REDIRECTS' })
  expect(seen.map((s) => s.path)).toEqual(['/hop/1', '/hop/2', '/hop/3', '/hop/4'])
})

test('sourceFetch: chuyển hướng sang origin khác bỏ header đăng nhập và header khoá', async () => {
  seen.length = 0
  const r = await sourceFetch(`http://api.thu.test:${port}/to-other`, { method: 'POST', body: '{}', maxBytes: 1000, headers: { authorization: 'Bearer bi-mat', 'x-api-key': 'khoa-1234', 'content-type': 'application/json' }, secretHeaders: ['x-api-key'] }, LOCAL)
  expect(r.body.toString()).toBe('đã tới')
  expect(r.url).toBe(`http://khac.test:${otherPort}/nhan`)
  const last = seen.at(-1)!
  expect(last.path).toBe('khac/nhan')
  expect(last.headers.authorization).toBeUndefined()
  expect(last.headers['x-api-key']).toBeUndefined()
})

test('sourceFetch: vượt maxBytes thì cắt và báo truncated; quá giờ thì TIMEOUT', async () => {
  const r = await sourceFetch(`http://api.thu.test:${port}/lon`, { maxBytes: 1000 }, LOCAL)
  expect(r.truncated).toBe(true)
  expect(r.body.length).toBe(1000)
  await expect(sourceFetch(`http://api.thu.test:${port}/cham`, { maxBytes: 1000, timeoutMs: 300 }, LOCAL)).rejects.toBeInstanceOf(SourceEgressError)
  await expect(sourceFetch(`http://api.thu.test:${port}/cham`, { maxBytes: 1000, timeoutMs: 300 }, LOCAL)).rejects.toMatchObject({ code: 'TIMEOUT' })
})

test('applyApiAuth: khoá header/query, bearer, basic; trả tên header chứa khoá', () => {
  const h: Record<string, string> = {}
  const u = new URL('https://kho.test/stock')
  expect(applyApiAuth(h, u, { type: 'api_key', in: 'header', name: 'X-Api-Key' }, 'k1')).toEqual(['x-api-key'])
  expect(h['x-api-key']).toBe('k1')
  const q = new URL('https://kho.test/stock')
  expect(applyApiAuth({}, q, { type: 'api_key', in: 'query', name: 'api_key' }, 'k2')).toEqual([])
  expect(q.searchParams.get('api_key')).toBe('k2')
  const b: Record<string, string> = {}
  applyApiAuth(b, u, { type: 'bearer' }, 't3')
  expect(b.authorization).toBe('Bearer t3')
  const c: Record<string, string> = {}
  applyApiAuth(c, u, { type: 'basic' }, 'lan:mat-khau')
  expect(c.authorization).toBe(`Basic ${Buffer.from('lan:mat-khau').toString('base64')}`)
  expect(applyApiAuth({}, u, { type: 'none' }, null)).toEqual([])
})

// Gia cố thêm ngoài brief (xem task-2-report.md).
test.each([
  // BlockList của Node so chéo họ: mục v6 rộng không được mở dải IPv4.
  ['10.0.0.1', 80, 'x', ['::/16'], 'internal'],
  ['10.0.0.1', 80, 'x', ['::ffff:0:0/96'], 'internal'],
  // Mục sai hay quá rộng lọt vào DB bị bỏ lúc gọi.
  ['10.0.0.1', 80, 'x', ['0.0.0.0/0'], 'internal'],
  ['10.0.0.1', 80, 'x', ['*'], 'internal'],
  // IPv4 nhúng trong NAT64, 6to4, IPv4-translated: dải đã mở vẫn không chạm "luôn chặn".
  ['64:ff9b::7f00:1', 80, 'x', ['64:ff9b::/96'], 'always'],
  ['64:ff9b::a9fe:a9fe', 80, 'x', ['64:ff9b::/96'], 'always'],
  ['2002:7f00:1::', 80, 'x', ['2002::/16'], 'always'],
  ['::ffff:0:7f00:1', 80, 'x', ['::ffff:0:0:0/96'], 'always'],
  ['64:ff9b::a00:1', 80, 'x', ['64:ff9b::/96'], 'ok'],
  ['::ffff:127.0.0.1', 80, 'x', [], 'always'],
  ['::127.0.0.1', 80, 'x', ['::/16'], 'always'],
  // Tên miền có dấu chấm cuối vẫn khớp allow và hostPorts của aris.
  ['10.20.4.4', 443, 'erp.anphat.local.', ['erp.anphat.local'], 'ok'],
  ['10.9.0.7', 5432, 'postgres.', ['10.9.0.0/16'], 'always'],
  // Địa chỉ aris dạng IPv4 ánh xạ.
  ['::ffff:ac1e:109', 443, 'x', ['172.16.0.0/12'], 'always'],
] as const)('gia cố: ipVerdict %s:%i host %s allow %j → %s', (ip, port, host, a, want) => {
  expect(ipVerdict(ip, port, host, allow(...a))).toBe(want)
})

test('selfFromEnv từ chối CIDR sai thay vì lặng lẽ bỏ qua', () => {
  expect(() => selfFromEnv({ ARIS_SELF_CIDRS: '172.30.0.0/16,abc' })).toThrow('ARIS_SELF_CIDRS')
  expect(() => selfFromEnv({ ARIS_SELF_CIDRS: '172.30.0.0/40' })).toThrow()
})

test('checkSourceUrl: luật mặc định chặn 127.0.0.1 dù allow có 127.0.0.0/8 (R1)', async () => {
  await expect(checkSourceUrl('http://127.0.0.1:8080/', allow('127.0.0.0/8'))).rejects.toMatchObject({ code: 'DENIED_ALWAYS' })
  await expect(checkSourceUrl('http://2130706433/', allow('127.0.0.0/8'))).rejects.toMatchObject({ code: 'DENIED_ALWAYS' })
  await expect(checkSourceUrl('http://lo.test/', { ...allow('lo.test'), lookup: async () => ['127.0.0.1'] })).rejects.toMatchObject({ code: 'DENIED_ALWAYS' })
})

test('sourceFetch: DNS treo cũng bị đồng hồ chung cắt', async () => {
  const hang = () => new Promise<string[]>(() => {})
  await expect(sourceFetch('http://treo.test/', { maxBytes: 10, timeoutMs: 200 }, { ...LOCAL, lookup: hang })).rejects.toMatchObject({ code: 'TIMEOUT' })
})

// Sửa sau review bảo mật.
test('allow: tên miền một nhãn bị từ chối khi lưu; nếu còn trong DB thì chỉ khớp đúng tên, không khớp tên miền con', () => {
  for (const one of ['com', 'vn', 'local', ' LOCAL ']) expect(validateAllowEntry(one)).toBeNull()
  expect(normalizeAllowList(['vn', 'erp.anphat.local'])).toEqual({ ok: ['erp.anphat.local'], bad: ['vn'] })
  expect(ipVerdict('10.0.0.5', 443, 'evil.com', allow('com'))).toBe('internal')
  expect(ipVerdict('10.0.0.5', 443, 'erp.local', allow('local'))).toBe('internal')
  expect(ipVerdict('10.0.0.5', 443, 'erp', allow('erp'))).toBe('ok')
  expect(ipVerdict('10.0.0.5', 443, 'x.erp', allow('erp'))).toBe('internal')
  expect(ipVerdict('10.0.0.5', 443, 'api.anphat.vn', allow('anphat.vn'))).toBe('ok')
})

test('sourceFetch: url trả về che giá trị tham số khoá ở query; máy chủ vẫn nhận khoá thật', async () => {
  seen.length = 0
  const r = await sourceFetch(`http://api.thu.test:${port}/q?api_key=bi-mat-9&x=1`, { maxBytes: 1000, secretQuery: ['API_KEY'] }, LOCAL)
  expect(r.url).not.toContain('bi-mat-9')
  expect(new URL(r.url).searchParams.get('api_key')).toBe('***')
  expect(new URL(r.url).searchParams.get('x')).toBe('1')
  expect(seen.at(-1)!.path).toBe('/q?api_key=bi-mat-9&x=1')
})

test('sourceFetch: bỏ header hop-by-hop do phía gọi đưa vào (không phân biệt hoa thường)', async () => {
  seen.length = 0
  const r = await sourceFetch(`http://api.thu.test:${port}/`, {
    maxBytes: 1000,
    headers: { Connection: 'keep-alive, X-Giu', 'Transfer-Encoding': 'chunked', TE: 'trailers', Upgrade: 'websocket', 'Proxy-Authorization': 'Basic eA==', 'Keep-Alive': 'timeout=99', Trailer: 'x-cuoi', 'X-Giu': 'co' },
  }, LOCAL)
  expect(r.status).toBe(200)
  const h = seen.at(-1)!.headers
  for (const k of ['transfer-encoding', 'te', 'upgrade', 'proxy-authorization', 'keep-alive', 'trailer']) expect(h[k]).toBeUndefined()
  expect(h.connection).not.toContain('X-Giu')
  expect(h['x-giu']).toBe('co')
})

test('sourceFetch https tự ký: ghim IP nhưng giữ đúng Host và SNI', async () => {
  const fx = (f: string) => readFileSync(fileURLToPath(new URL(`./fixtures/${f}`, import.meta.url)), 'utf8')
  const ca = fx('self-signed.crt')
  let sni: string | undefined, hostHdr: string | undefined
  const tls = createHttpsServer({ key: fx('self-signed.key'), cert: ca }, (req, res) => {
    sni = (req.socket as TLSSocket & { servername?: string | false }).servername || undefined; hostHdr = req.headers.host; res.end('an toàn')
  })
  await new Promise<void>((r) => tls.listen(0, '127.0.0.1', () => r()))
  const p = (tls.address() as AddressInfo).port
  try {
    const r = await sourceFetch(`https://api.thu.test:${p}/x`, { maxBytes: 1000 }, { ...LOCAL, ca })
    expect(r.body.toString()).toBe('an toàn')
    expect(sni).toBe('api.thu.test')
    expect(hostHdr).toBe(`api.thu.test:${p}`)
    // Không có CA tự ký thì chứng chỉ bị từ chối; tên khác chứng chỉ cũng bị từ chối dù cùng IP.
    await expect(sourceFetch(`https://api.thu.test:${p}/x`, { maxBytes: 1000 }, LOCAL)).rejects.toMatchObject({ code: 'NETWORK' })
    await expect(sourceFetch(`https://ten-khac.test:${p}/x`, { maxBytes: 1000 }, { ...LOCAL, ca })).rejects.toMatchObject({ code: 'NETWORK' })
  } finally {
    await new Promise((r) => tls.close(r))
  }
})

test('warnIfSelfMissing: chỉ cảnh báo khi NODE_ENV=production mà ARIS_SELF_CIDRS, ARIS_SELF_HOSTS đều trống; một lần mỗi tiến trình', () => {
  const seen: string[] = []
  const warn = (m: string) => seen.push(m)
  expect(warnIfSelfMissing({ NODE_ENV: 'development' }, warn)).toBe(false)
  expect(warnIfSelfMissing({ NODE_ENV: 'production', ARIS_SELF_HOSTS: 'postgres:5432' }, warn)).toBe(false)
  expect(warnIfSelfMissing({ NODE_ENV: 'production', ARIS_SELF_CIDRS: ' , ' }, warn)).toBe(true)
  expect(warnIfSelfMissing({ NODE_ENV: 'production' }, warn)).toBe(false)
  expect(seen).toEqual([SELF_MISSING_WARNING])
})
