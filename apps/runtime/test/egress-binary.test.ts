import { afterAll, beforeAll, expect, test } from 'vitest'
import { createServer, type Server } from 'node:https'
import type { AddressInfo } from 'node:net'
import { selfSigned } from '@aris/testkit'
import { safeFetch, type SafeFetchOptions } from '../src/secrets/egress.ts'

const BIN = Buffer.from([0x25, 0x50, 0x44, 0x46, 0xff, 0xfe, 0x00, 0x80, 0x81])
const tls = selfSigned()
let server: Server, srv: { url: string; port: number; ca: string }
const opts = (maxBytes = 1000): SafeFetchOptions => ({ timeoutMs: 5000, maxBytes, ca: srv.ca, ports: [srv.port], lookup: async () => ['127.0.0.1'], isBlocked: () => false })

beforeAll(async () => {
  server = createServer(tls, (_req, res) => { res.writeHead(200, { 'content-type': 'application/pdf' }); res.end(BIN) })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const port = (server.address() as AddressInfo).port
  srv = { port, url: `https://api.test.vn:${port}`, ca: tls.cert }
})
afterAll(async () => { await new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()) }) })

test('binary: true trả thêm bytes nguyên dạng; body vẫn là chuỗi', async () => {
  const r = await safeFetch(`${srv.url}/x`, { binary: true }, opts())
  expect(r.bytes).toBeInstanceOf(Buffer)
  expect(r.bytes!.equals(BIN)).toBe(true)
  expect(typeof r.body).toBe('string')
})
test('không đặt binary thì không có bytes (hành vi cũ)', async () => {
  const r = await safeFetch(`${srv.url}/x`, {}, opts())
  expect(r.bytes).toBeUndefined()
  expect(r.body).toBe(BIN.toString('utf8'))
})
test('binary với thân bị cắt: bytes dài đúng maxBytes, truncated', async () => {
  const r = await safeFetch(`${srv.url}/x`, { binary: true }, opts(4))
  expect(r.truncated).toBe(true)
  expect(r.bytes!.equals(BIN.subarray(0, 4))).toBe(true)
})
