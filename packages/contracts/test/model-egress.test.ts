import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { BLOCKED_CIDRS, checkedLookup, isBlockedIp, modelEgressFromEnv, ModelEgressDenied, modelFetch, readJsonLimited, validateModelUrl, type ModelEgressPolicy } from '../src/model-egress.ts'

const none: ModelEgressPolicy = { internalHosts: [] }
let srv: Server, port = 0, hits: string[] = []
beforeAll(async () => {
  srv = createServer((req, res) => {
    hits.push(req.url!)
    if (req.url === '/redirect') { res.writeHead(302, { location: '/bi-mat' }); res.end(); return }
    if (req.url === '/stream') { res.writeHead(200); res.write('mot'); setTimeout(() => res.end('hai'), 150); return }
    if (req.url === '/lon') { res.writeHead(200); res.end('x'.repeat(2048)); return }
    res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true}')
  })
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r))
  port = (srv.address() as AddressInfo).port
})
afterAll(() => { srv.closeAllConnections(); srv.close() })

test.each([
  'http://api.openai.com/v1', 'https://api.openai.com:8443/v1', 'https://a:b@api.openai.com/v1',
  'https://api.openai.com/v1?x=', 'https://api.openai.com/v1?', 'https://api.openai.com/v1#', 'file:///etc/passwd', 'gopher://x/1', 'không phải url',
  'https://127.0.0.1/v1', 'https://2130706433/v1', 'https://0x7f.1/v1', 'https://[::ffff:7f00:1]/v1', 'https://[::1]/v1',
  'https://169.254.169.254/latest', 'https://10.0.0.1/v1', 'https://localhost/v1', 'https://a.localhost/v1',
])('từ chối %s', (u) => {
  expect(() => validateModelUrl(u, none)).toThrow(ModelEgressDenied)
})

test.each(['https://api.openai.com/v1', 'https://api.openai.com:443/v1/', 'https://generativelanguage.googleapis.com/v1beta/openai'])('nhận %s', (u) => {
  expect(validateModelUrl(u, none)).toBeInstanceOf(URL)
})

test('danh sách nội bộ khớp đúng host và cổng, chỉ người vận hành đặt', () => {
  const p = modelEgressFromEnv({ ARIS_MODEL_INTERNAL_HOSTS: 'ollama.lan:11434, Localhost:1234' })
  expect(validateModelUrl('http://ollama.lan:11434/v1', p)).toBeInstanceOf(URL)
  expect(validateModelUrl('http://localhost:1234/v1', p)).toBeInstanceOf(URL)
  expect(() => validateModelUrl('http://ollama.lan:8080/v1', p)).toThrow(ModelEgressDenied)
  expect(() => validateModelUrl('http://ollama.lan:11434/admin?x=', p)).toThrow(ModelEgressDenied)
  expect(modelEgressFromEnv({}).internalHosts).toEqual([])
})

test('ARIS_MODEL_INTERNAL_HOSTS từ chối dạng host:*; chỉ biến dev riêng mới mở mọi cổng của host', () => {
  expect(() => modelEgressFromEnv({ ARIS_MODEL_INTERNAL_HOSTS: '127.0.0.1:*' })).toThrow('host:cổng')
  expect(() => modelEgressFromEnv({ ARIS_MODEL_INTERNAL_HOSTS: 'ollama.lan:11434,10.0.0.5:*' })).toThrow()
  const dev = modelEgressFromEnv({ ARIS_MODEL_INTERNAL_HOSTS: 'ollama.lan:11434', ARIS_DEV_MODEL_ANY_PORT_HOSTS: '127.0.0.1, Localhost' })
  expect(dev.internalHosts).toEqual(['ollama.lan:11434', '127.0.0.1:*', 'localhost:*'])
  expect(validateModelUrl('http://127.0.0.1:5555/v1', dev)).toBeInstanceOf(URL)
  expect(() => validateModelUrl('http://127.0.0.1:5555/v1', modelEgressFromEnv({}))).toThrow(ModelEgressDenied)
})

test.each(['127.0.0.1', '10.0.0.1', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.100.100.200', '168.63.129.16', '192.0.0.192', '198.18.0.1', '224.0.0.1', '240.0.0.1', '255.255.255.255', '::1', '::ffff:7f00:1', '::ffff:127.0.0.1', '64:ff9b::a00:1', '2002:7f00:1::', '::127.0.0.1', 'fd00:ec2::254', 'fe80::1', 'ff02::1'])('chặn IP %s', (ip) => {
  expect(isBlockedIp(ip)).toBe(true)
})
test.each(['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111'])('không chặn IP công khai %s', (ip) => {
  expect(isBlockedIp(ip)).toBe(false)
})
// Site-local cũ, Teredo (mang IPv4 bất kỳ), NAT64 nội bộ, dải discard, IPv4-translated (SIIT).
test.each(['fec0::1', 'feff::1', '2001::1', '2001:0:a00:1::', '64:ff9b:1::a00:1', '100::1', '::ffff:0:a00:1', '::ffff:0:7f00:1'])('chặn IP đặc biệt %s', (ip) => {
  expect(isBlockedIp(ip)).toBe(true)
})
test.each(['2001:4860:4860::8888', '2001:db9::1', '64:ff9b:2::1'])('không chặn IPv6 công khai cạnh các dải chặn %s', (ip) => {
  expect(isBlockedIp(ip)).toBe(false)
})
test('danh sách chặn giống hệt aris-egress (machines/egress/policy.go)', () => {
  const go = readFileSync(fileURLToPath(new URL('../../../machines/egress/policy.go', import.meta.url)), 'utf8')
  const block = /var blockedCIDRs = \[\]string\{([\s\S]*?)\n\}/.exec(go)?.[1] ?? ''
  expect([...block.matchAll(/"([^"]+)"/g)].map((m) => m[1])).toEqual([...BLOCKED_CIDRS])
})

const look = (ips: string[], opts: object = {}) => new Promise<unknown>((resolve, reject) => {
  checkedLookup(async () => ips)('x.vn', opts as never, ((e: Error | null, a?: unknown) => (e ? reject(e) : resolve(a))) as never)
})
test('DNS: một IP nội bộ là chặn cả tên miền; IP công khai thì nối đúng IP đó', async () => {
  await expect(look(['8.8.8.8', '10.0.0.1'])).rejects.toBeInstanceOf(ModelEgressDenied)
  await expect(look([])).rejects.toBeInstanceOf(ModelEgressDenied)
  expect(await look(['8.8.8.8'])).toBe('8.8.8.8')
  expect(await look(['8.8.8.8'], { all: true })).toEqual([{ address: '8.8.8.8', family: 4 }])
})

test('modelFetch: tên miền phân giải vào nội bộ bị chặn lúc nối và báo đúng lỗi', async () => {
  await expect(modelFetch('https://noi-bo.vn/v1/models', {}, { internalHosts: [], lookup: async () => ['127.0.0.1'] })).rejects.toBeInstanceOf(ModelEgressDenied)
})

test('modelFetch: địa chỉ bị chặn không gọi ra ngoài', async () => {
  hits = []
  await expect(modelFetch(`http://127.0.0.1:${port}/bi-mat`, {}, none)).rejects.toBeInstanceOf(ModelEgressDenied)
  expect(hits).toEqual([])
})

test('modelFetch: 3xx là lỗi, không gọi tiếp', async () => {
  hits = []
  await expect(modelFetch(`http://127.0.0.1:${port}/redirect`, {}, { internalHosts: ['127.0.0.1:*'] })).rejects.toBeInstanceOf(ModelEgressDenied)
  expect(hits).toEqual(['/redirect'])
})

test('modelFetch: luồng về từng phần, không gom lại', async () => {
  const res = await modelFetch(`http://127.0.0.1:${port}/stream`, {}, { internalHosts: [`127.0.0.1:${port}`] })
  const parts: string[] = []
  for await (const c of res.body!) parts.push(Buffer.from(c as Uint8Array).toString())
  expect(parts.join('')).toBe('mothai')
  expect(parts.length).toBeGreaterThan(1)
})

test('readJsonLimited chặn phản hồi quá lớn', async () => {
  const p = { internalHosts: ['127.0.0.1:*'] }
  expect(await readJsonLimited(await modelFetch(`http://127.0.0.1:${port}/`, {}, p))).toEqual({ ok: true })
  await expect(readJsonLimited(await modelFetch(`http://127.0.0.1:${port}/lon`, {}, p), 1024)).rejects.toThrow('quá lớn')
})

test('modelFetch: query do mã aris đặt đi kèm URL đã kiểm; URL có sẵn query vẫn bị chặn', async () => {
  const seen: string[] = []
  const p = { internalHosts: [], fetch: (async (u: string) => { seen.push(String(u)); return new Response('{}') }) as never }
  await modelFetch('https://chatgpt.com/backend-api/codex/models', {}, p, 'client_version=1')
  expect(seen).toEqual(['https://chatgpt.com/backend-api/codex/models?client_version=1'])
  await expect(modelFetch('https://chatgpt.com/models?x=1', {}, p)).rejects.toBeInstanceOf(ModelEgressDenied)
})
