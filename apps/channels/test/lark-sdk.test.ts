import { expect, test } from 'vitest'
import { larkErrorKind, LarkError } from '../src/lark/client.ts'
import { larkSdkClient } from '../src/lark/sdk.ts'

test('SDK 1.74.0 có đủ phần aris dùng (bắt lỗi khi nâng bản)', async () => {
  const s = await import('@larksuiteoapi/node-sdk')
  expect(typeof s.WSClient).toBe('function')
  expect(typeof s.EventDispatcher).toBe('function')
  expect(typeof s.Client).toBe('function')
  expect(s.LoggerLevel.warn).toBe(2)
  expect([s.Domain.Feishu, s.Domain.Lark]).toEqual([0, 1])
  // Callback trạng thái kết nối dài mà sdk.ts dựa vào (onReconnecting làm tín hiệu đóng).
  const src = String(s.WSClient)
  for (const k of ['onReady', 'onError', 'onReconnecting', 'pingTimeout']) expect(src).toContain(k)
})

test('larkErrorKind và larkSdkClient (không gọi mạng)', async () => {
  expect([99991663, 10014, 10003, 99991400, 230002, 503, 1234].map(larkErrorKind)).toEqual(['auth', 'auth', 'auth', 'rate', 'gone', 'upstream', 'bad_request'])
  const c = larkSdkClient()
  expect(typeof c.api({ appId: 'cli_a1b2c3d4e5f60718', appSecret: 'x', domain: 'lark' }).botInfo).toBe('function')
  // App ID SDK không nhận: từ chối ngay (auth), không mở kết nối.
  const e = await c.connect({ appId: 'cli_zzzzzzzzzzzzzzzz', appSecret: 'x', domain: 'lark' }, { message: async () => {}, action: async () => ({}), reaction: async () => {}, ready: () => {}, closed: () => {} }).catch((x: unknown) => x)
  expect(e).toBeInstanceOf(LarkError)
  expect(e).toMatchObject({ kind: 'auth' })
})

/** Open API giả tối thiểu (http 127.0.0.1) cho SDK thật: lấy tenant token theo secret, bot/v3/info theo token, gửi tin thì treo. */
async function fakeOpenApi() {
  const { createServer } = await import('node:http')
  const hits: string[] = []
  const hung: Array<() => void> = []
  const server = createServer((req, res) => {
    let raw = ''
    req.on('data', (c: Buffer) => { raw += c.toString() })
    req.on('end', () => {
      const path = (req.url ?? '').split('?')[0]!
      hits.push(path)
      const json = (b: unknown) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(b)) }
      if (path === '/open-apis/auth/v3/tenant_access_token/internal') {
        const b = JSON.parse(raw || '{}') as { app_secret?: string }
        return json(b.app_secret === 'secret-dung' ? { code: 0, msg: 'ok', tenant_access_token: 't-token-cua-secret-dung', expire: 7200 } : { code: 10014, msg: 'app secret invalid' })
      }
      if (path === '/open-apis/bot/v3/info') {
        return json(req.headers.authorization === 'Bearer t-token-cua-secret-dung' ? { code: 0, bot: { open_id: 'ou_bot', app_name: 'Tín' } } : { code: 99991663, msg: 'invalid token' })
      }
      if (path === '/open-apis/im/v1/messages') { hung.push(() => res.destroy()); return }
      if (path.startsWith('/open-apis/contact/v3/users/')) {
        const id = path.split('/').pop()!
        const u = (status: Record<string, boolean> | undefined) => json({ code: 0, data: { user: { enterprise_email: `${id}@anphat.vn`, ...(status ? { status } : {}) } } })
        if (id === 'ou_on') return u({ is_activated: true })
        if (id === 'ou_thieu') return u(undefined)
        if (id === 'ou_off') return u({ is_activated: false })
        if (id === 'ou_5xx') { res.writeHead(503, { 'content-type': 'application/json' }); res.end('{}'); return }
        if (id === 'ou_rate') return json({ code: 99991400, msg: 'rate' })
        return json({ code: 41050, msg: 'no permission' })
      }
      json({ code: 404 })
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  return { url, hits, close: () => new Promise<void>((r) => { for (const f of hung) f(); server.close(() => r()) }) }
}

test('review T5: tenant token đệm riêng theo secret — verify secret sai sau một lần đúng (cùng App ID) vẫn bị từ chối', async () => {
  const api = await fakeOpenApi()
  try {
    const c = larkSdkClient({ domainUrl: api.url })
    const appId = 'cli_a1b2c3d4e5f60718'
    expect(await c.api({ appId, appSecret: 'secret-dung', domain: 'lark' }).botInfo()).toEqual({ openId: 'ou_bot', name: 'Tín' })
    await expect(c.api({ appId, appSecret: 'secret-sai', domain: 'lark' }).botInfo()).rejects.toBeInstanceOf(LarkError)
    // Secret đúng lần nữa: dùng lại token đã đệm (không lấy token mới).
    const before = api.hits.filter((p) => p.includes('tenant_access_token')).length
    await c.api({ appId, appSecret: 'secret-dung', domain: 'lark' }).botInfo()
    expect(api.hits.filter((p) => p.includes('tenant_access_token')).length).toBe(before)
  } finally { await api.close() }
})

test('review T5: lời gọi Open API treo bị cắt theo hạn giờ (LarkError network), không treo mãi', async () => {
  const api = await fakeOpenApi()
  try {
    const c = larkSdkClient({ domainUrl: api.url, timeoutMs: 300 })
    const t0 = Date.now()
    const e = await c.api({ appId: 'cli_a1b2c3d4e5f60718', appSecret: 'secret-dung', domain: 'lark' }).sendText('oc_1', 'chào').catch((x: unknown) => x)
    expect(e).toMatchObject({ name: 'LarkError', kind: 'network' })
    expect(Date.now() - t0).toBeLessThan(3000)
  } finally { await api.close() }
})

test('review T5: logger SDK trải mảng đối số, chỉ in chuỗi đã che token; 230001 → bad_request', async () => {
  const { sdkLogText } = await import('../src/lark/sdk.ts')
  expect(sdkLogText([['[ws]', 'lỗi', { config: { data: 'app_secret=abc' }, headers: { Authorization: 'Bearer t-abcdefghijk' } }, 'Bearer t-abcdefghijk']])).toBe('[ws] lỗi Bearer [token]')
  expect(sdkLogText(['token=xyz123', { a: 1 }])).toBe('token=[ẩn]')
  expect([230001, 230002, 230011].map(larkErrorKind)).toEqual(['bad_request', 'gone', 'gone'])
})

test('review T6: userEmail chỉ khớp tài khoản is_activated === true; lỗi tạm (5xx, giới hạn tốc độ) ném LarkError để thử lại sau; lỗi khác → null', async () => {
  const api = await fakeOpenApi()
  try {
    const a = larkSdkClient({ domainUrl: api.url }).api({ appId: 'cli_a1b2c3d4e5f60718', appSecret: 'secret-dung', domain: 'lark' })
    expect(await a.userEmail('ou_on')).toBe('ou_on@anphat.vn')
    expect(await a.userEmail('ou_thieu')).toBeNull()
    expect(await a.userEmail('ou_off')).toBeNull()
    expect(await a.userEmail('ou_ngoai')).toBeNull()
    await expect(a.userEmail('ou_5xx')).rejects.toMatchObject({ name: 'LarkError', kind: 'upstream' })
    await expect(a.userEmail('ou_rate')).rejects.toMatchObject({ name: 'LarkError', kind: 'rate' })
  } finally { await api.close() }
})
