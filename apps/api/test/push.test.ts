import { createECDH, randomBytes } from 'node:crypto'
import { createServer, type Server } from 'node:https'
import { createRequire } from 'node:module'
import type { AddressInfo } from 'node:net'
import { eq } from 'drizzle-orm'
import webpush from 'web-push'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { notify, schema, type NotificationRow } from '@aris/db'
import { selfSigned } from '@aris/testkit'
import type { DeliveryItem } from '../src/notifications/adapters.ts'
import { pushAdapter } from '../src/notifications/push.ts'
import { rpcClient, startTestApi, type TestApi } from './helpers.ts'

// Khoá sinh lúc chạy; không có khoá thật và không gọi dịch vụ push nào.
const keys = webpush.generateVAPIDKeys()
const vapid = { publicKey: keys.publicKey, privateKey: keys.privateKey, subject: 'mailto:ops@example.com' }
const PUBLIC_IP = '93.184.216.34'
const lookup = async (host: string) => (host === 'noi-bo.example.com' ? ['10.1.2.3'] : [PUBLIC_IP])
const device = createECDH('prime256v1'); device.generateKeys()
const p256dh = device.getPublicKey('base64url'), auth = randomBytes(16).toString('base64url')
const sub = (name: string) => ({ endpoint: `https://push.example.com/${name}`, p256dh, auth, label: 'Chrome trên macOS' })

let api: TestApi, a: ReturnType<typeof rpcClient>, b: ReturnType<typeof rpcClient>, orgId: string, aId: string, bId: string

beforeAll(async () => {
  api = await startTestApi({ env: { ARIS_VAPID_PUBLIC_KEY: vapid.publicKey, ARIS_VAPID_PRIVATE_KEY: vapid.privateKey, ARIS_VAPID_SUBJECT: vapid.subject } })
  api.deps.env.connectorEgress = { lookup }
  a = rpcClient(api, await api.signUp('a@anphat.vn', 'Minh Anh'))
  const me = await a.me.get(); orgId = me.org.id; aId = me.user.id
  b = rpcClient(api, await api.signUp('b@khac.vn', 'Bảo'))
  bId = (await b.me.get()).user.id
})
afterAll(async () => { await api?.close() })
beforeEach(async () => { await api.deps.systemDb.delete(schema.pushSubscription); await api.deps.systemDb.delete(schema.notification) })

const rows = () => api.deps.systemDb.select().from(schema.pushSubscription)
const note = async (userId = aId): Promise<NotificationRow> => {
  await notify(api.deps.systemDb, { orgId, userIds: [userId], type: 'card.approval', title: 'Lan đang chờ bạn duyệt', body: 'Chat riêng', link: '/app/waiting?card=m1', data: { secret: 'khong-duoc-gui' }, dedupeKey: `card:${crypto.randomUUID()}` })
  const all = await api.deps.systemDb.select().from(schema.notification)
  return all.at(-1)!
}
const item = (n: NotificationRow): DeliveryItem => ({ deliveryId: 'd1', notification: n, email: null, emailVerified: false })
const adapter = (send: ReturnType<typeof vi.fn>) =>
  pushAdapter({ db: api.deps.systemDb, master: api.deps.env.masterKey, vapid, egress: { lookup }, fetch: send as never })
const reply = (status: number) => ({ status, headers: {}, body: '', truncated: false })
/** Giải mã như trình duyệt: chỉ thiết bị giữ khoá riêng mới đọc được. */
const ece = createRequire(createRequire(import.meta.url).resolve('web-push'))('http_ece') as { decrypt(b: Buffer, o: object): Buffer }
const read = (body: Buffer) => JSON.parse(ece.decrypt(body, { version: 'aes128gcm', privateKey: device, authSecret: auth }).toString('utf8')) as Record<string, unknown>

describe('push RPC', () => {
  it('config trả khoá công khai, không có khoá riêng', async () => {
    expect(await a.push.config({})).toEqual({ publicKey: vapid.publicKey })
  })
  it('đăng ký: endpoint và khoá được mã hoá; đăng ký lại không nhân đôi', async () => {
    await a.push.subscribe(sub('may-1'))
    await a.push.subscribe(sub('may-1'))
    const [r, ...rest] = await rows()
    expect(rest).toEqual([])
    expect(r).toMatchObject({ orgId, userId: aId, label: 'Chrome trên macOS' })
    expect(JSON.stringify(r)).not.toContain('push.example.com')
    expect(JSON.stringify(r)).not.toContain(auth)
  })
  it.each([
    'http://push.example.com/x', 'https://127.0.0.1/x', 'https://10.0.0.1/x', 'https://169.254.169.254/latest', 'https://[::1]/x', 'https://[::ffff:10.0.0.1]/x', 'https://[::ffff:a9fe:a9fe]/x', 'https://[fd00::1]/x', 'https://0x7f.1/x',
    'https://localhost/x', 'https://noi-bo.example.com/x', 'https://push.example.com:8443/x',
  ])('từ chối endpoint %s lúc đăng ký', async (endpoint) => {
    await expect(a.push.subscribe({ ...sub('x'), endpoint })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
    expect(await rows()).toEqual([])
  })
  it('cùng trình duyệt đăng nhập tài khoản khác thì chuyển thiết bị, không gửi cho cả hai', async () => {
    await a.push.subscribe(sub('may-chung'))
    await b.push.subscribe(sub('may-chung'))
    const all = await rows()
    expect(all.map((r) => r.userId)).toEqual([bId])
  })
  it('chỉ gỡ được thiết bị của mình', async () => {
    await a.push.subscribe(sub('may-a'))
    await b.push.unsubscribe({ endpoint: sub('may-a').endpoint })
    expect(await rows()).toHaveLength(1)
    await a.push.unsubscribe({ endpoint: sub('may-a').endpoint })
    expect(await rows()).toEqual([])
  })
  it('mỗi người giữ tối đa 10 thiết bị, bỏ cái cũ nhất', async () => {
    for (let i = 0; i < 12; i++) await a.push.subscribe(sub(`may-${i}`))
    expect(await rows()).toHaveLength(10)
  })
  it('cài đặt có cột push khi đã cấu hình, ẩn khi thiếu khoá', async () => {
    const on = await a.notifications.prefs({})
    expect(on.channels).toContain('push')
    expect(on.cells.find((c) => c.type === 'card.approval' && c.channel === 'push')).toMatchObject({ enabled: true })
    const keep = api.deps.env.vapid
    api.deps.env.vapid = null
    try {
      const off = await a.notifications.prefs({})
      expect(off.channels).not.toContain('push')
      expect(off.cells.some((c) => c.channel === 'push')).toBe(false)
      expect(await a.push.config({})).toEqual({ publicKey: null })
      await expect(a.push.subscribe(sub('x'))).rejects.toMatchObject({ code: 'BAD_REQUEST' })
    } finally { api.deps.env.vapid = keep }
  })
})

describe('pushAdapter', () => {
  it('gửi tới mọi thiết bị của người nhận; payload chỉ có title, body, link, tag', async () => {
    await a.push.subscribe(sub('1')); await a.push.subscribe(sub('2')); await b.push.subscribe(sub('cua-b'))
    const send = vi.fn(async () => reply(201))
    const n = await note()
    expect(await adapter(send).deliver([item(n)])).toEqual(['ok'])
    const calls = send.mock.calls as unknown as Array<[string, { headers: Record<string, string>; body: Buffer }]>
    expect(calls.map((c) => c[0]).sort()).toEqual([sub('1').endpoint, sub('2').endpoint])
    const { headers, body } = calls[0]![1]
    expect(read(body)).toEqual({ title: 'Lan đang chờ bạn duyệt', body: 'Chat riêng', link: '/app/waiting?card=m1', tag: n.id })
    expect(headers).toMatchObject({ TTL: '86400', Urgency: 'high', 'Content-Encoding': 'aes128gcm', Authorization: expect.stringMatching(/^vapid /) })
    expect((await rows()).filter((r) => r.userId === aId).every((r) => r.lastOkAt)).toBe(true)
  })
  it('ok nếu ít nhất một thiết bị nhận', async () => {
    await a.push.subscribe(sub('1')); await a.push.subscribe(sub('2'))
    const send = vi.fn().mockResolvedValueOnce(reply(500)).mockResolvedValueOnce(reply(201))
    expect(await adapter(send).deliver([item(await note())])).toEqual(['ok'])
  })
  it.each([404, 410])('%i thì xoá thiết bị', async (code) => {
    await a.push.subscribe(sub('het-han'))
    const send = vi.fn().mockResolvedValue(reply(code))
    expect(await adapter(send).deliver([item(await note())])).toEqual(['drop'])
    expect(await rows()).toEqual([])
  })
  it.each([429, 500, 503])('%i thì thử lại, giữ thiết bị', async (code) => {
    await a.push.subscribe(sub('ban'))
    const send = vi.fn().mockResolvedValue(reply(code))
    expect(await adapter(send).deliver([item(await note())])).toEqual(['retry'])
    expect(await rows()).toHaveLength(1)
  })
  it('lỗi mạng (không có mã) thì thử lại', async () => {
    await a.push.subscribe(sub('mang'))
    expect(await adapter(vi.fn().mockRejectedValue(new Error('ECONNRESET'))).deliver([item(await note())])).toEqual(['retry'])
  })
  it('không có thiết bị thì bỏ', async () => {
    const send = vi.fn()
    expect(await adapter(send).deliver([item(await note())])).toEqual(['drop'])
    expect(send).not.toHaveBeenCalled()
  })
  it('một thiết bị hỏng dữ liệu không chặn thiết bị khác', async () => {
    await a.push.subscribe(sub('hong')); await a.push.subscribe(sub('tot'))
    const first = (await rows())[0]!
    await api.deps.systemDb.update(schema.pushSubscription).set({ endpointEnc: 'hong' }).where(eq(schema.pushSubscription.id, first.id))
    const send = vi.fn(async () => reply(201))
    expect(await adapter(send).deliver([item(await note())])).toEqual(['ok'])
    expect(send).toHaveBeenCalledTimes(1)
  })

  describe('máy chủ push thật (nội bộ test)', () => {
    let server: Server, hits = 0, handler: (r: import('node:http').ServerResponse) => void
    const tls = selfSigned()
    beforeAll(async () => {
      server = createServer(tls, (_q, r) => { hits++; handler(r) })
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    })
    afterAll(() => { server.closeAllConnections(); server.close() })
    beforeEach(() => { hits = 0 })
    const port = () => (server.address() as AddressInfo).port
    const real = (over: object = {}) => pushAdapter({ db: api.deps.systemDb, master: api.deps.env.masterKey, vapid, timeoutMs: 400, egress: { lookup: async () => ['127.0.0.1'], ports: [port()], ca: tls.cert, isBlocked: () => false, ...over } })
    const register = async () => {
      const keep = api.deps.env.connectorEgress
      api.deps.env.connectorEgress = { lookup, ports: [port()] }
      try { await a.push.subscribe({ ...sub('x'), endpoint: `https://api.test.vn:${port()}/x` }) } finally { api.deps.env.connectorEgress = keep }
    }
    it('trả lời nhỏ giọt mãi không giữ được worker', async () => {
      await register()
      handler = (r) => { r.writeHead(201); const timer = setInterval(() => r.write('x'), 50); r.on('close', () => clearInterval(timer)) }
      const t0 = Date.now()
      expect(await real().deliver([item(await note())])).toEqual(['retry'])
      expect(Date.now() - t0).toBeLessThan(3_000)
    })
    it('không theo chuyển hướng', async () => {
      await register()
      handler = (r) => { r.writeHead(307, { location: `https://api.test.vn:${port()}/noi-bo` }); r.end() }
      expect(await real().deliver([item(await note())])).not.toEqual(['ok'])
      expect(hits).toBe(1)
    })
    it('tên miền đổi sang IP nội bộ sau khi đăng ký thì không gửi', async () => {
      await register()
      handler = (r) => { r.writeHead(201); r.end() }
      expect(await real({ isBlocked: undefined }).deliver([item(await note())])).not.toEqual(['ok'])
      expect(hits).toBe(0)
      expect(await real().deliver([item(await note())])).toEqual(['ok'])
      expect(hits).toBe(1)
    })
  })
})
