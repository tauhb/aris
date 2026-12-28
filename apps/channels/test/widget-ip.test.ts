import { afterEach, describe, expect, it } from 'vitest'
import { Hono } from 'hono'
import { clientIp } from '../src/widget/ip.ts'

const app = new Hono().get('/', (c) => c.text(clientIp(c)))
/** Gọi với địa chỉ socket giả (getConnInfo đọc env.incoming.socket); không có `socket` thì như gọi trong tiến trình. */
const ipOf = async (o: { socket?: string; xff?: string }) => (await app.request('/', { headers: o.xff ? { 'x-forwarded-for': o.xff } : {} },
  o.socket ? { incoming: { socket: { remoteAddress: o.socket, remotePort: 5000, remoteFamily: 'IPv4' } } } : {})).text()

afterEach(() => { delete process.env.ARIS_TRUST_PROXY })

describe('clientIp', () => {
  it('mặc định: socket ngoài loopback thì lấy socket, bỏ qua X-Forwarded-For', async () => {
    expect(await ipOf({ socket: '198.51.100.7', xff: '1.2.3.4' })).toBe('198.51.100.7')
  })
  it('mặc định: socket loopback (proxy cùng máy) thì lấy mục phải nhất của X-Forwarded-For', async () => {
    expect(await ipOf({ socket: '127.0.0.1', xff: '1.2.3.4, 203.0.113.5' })).toBe('203.0.113.5')
    expect(await ipOf({ socket: '127.0.0.1' })).toBe('127.0.0.1')
  })
  it('ARIS_TRUST_PROXY=1: tin mục phải nhất của X-Forwarded-For dù socket không phải loopback; thiếu header thì lấy socket', async () => {
    process.env.ARIS_TRUST_PROXY = '1'
    expect(await ipOf({ socket: '10.0.0.2', xff: '1.2.3.4, 203.0.113.5' })).toBe('203.0.113.5')
    expect(await ipOf({ socket: '10.0.0.2' })).toBe('10.0.0.2')
  })
})

it('ARIS_TRUSTED_PROXY_CIDR: chỉ tin X-Forwarded-For khi socket nằm trong dải của proxy', async () => {
  process.env.ARIS_TRUST_PROXY = '1'
  process.env.ARIS_TRUSTED_PROXY_CIDR = '10.213.17.0/26'
  try {
    expect(await ipOf({ socket: '10.213.17.3', xff: '203.0.113.5' })).toBe('203.0.113.5')
    expect(await ipOf({ socket: '::ffff:10.213.17.3', xff: '203.0.113.5' })).toBe('203.0.113.5')
    expect(await ipOf({ socket: '10.213.17.70', xff: '203.0.113.5' })).toBe('10.213.17.70')
  } finally { delete process.env.ARIS_TRUSTED_PROXY_CIDR }
})
