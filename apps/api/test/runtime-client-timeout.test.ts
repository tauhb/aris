// httpRuntimeClient.internal có hạn chờ tuỳ chọn: runtime treo thì lời gọi ném lỗi thay vì chờ mãi.
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { httpRuntimeClient } from '../src/runtime-client.ts'

let server: Server, url: string
beforeAll(async () => {
  // Không bao giờ trả lời.
  server = createServer(() => {})
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(async () => { server.closeAllConnections(); await new Promise((r) => server.close(r)) })

it('internal với timeoutMs: runtime treo thì ném lỗi đúng hạn', async () => {
  const rt = httpRuntimeClient(url, 's')
  const t0 = Date.now()
  await expect(rt.internal('apps/answer', {}, { timeoutMs: 200 })).rejects.toThrow()
  expect(Date.now() - t0).toBeLessThan(2000)
}, 10_000)
