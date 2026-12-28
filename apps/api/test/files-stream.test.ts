// Việc 4: tải lên và tải xuống đi theo luồng qua HTTP thật, bộ nhớ không tăng theo cỡ tệp nhân số tệp cùng lúc.
import { createHash, randomBytes } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { serve } from '@hono/node-server'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { schema } from '@aris/db'
import { createApp } from '../src/app.ts'
import { rpcClient, startTestApi, type TestApi } from './helpers.ts'

const MB = 1 << 20
let api: TestApi, cookie: string, botId: string, base: string, close: () => void
beforeAll(async () => {
  api = await startTestApi()
  cookie = await api.signUp('a@anphat.vn', 'Minh Anh')
  botId = (await rpcClient(api, cookie).bots.list({}))[0].id
  const server = serve({ fetch: createApp(api.deps).fetch, port: 0, hostname: '127.0.0.1' })
  await new Promise<void>((r) => server.once('listening', () => r()))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  close = () => { server.close(); (server as { closeAllConnections?: () => void }).closeAllConnections?.() }
})
afterAll(async () => { close?.(); await api?.close() })

const block = randomBytes(MB)
/** Mỗi mảnh đổi vài byte đầu để 50 mảnh khác nhau mà không giữ 50 MB trong test. */
const piece = (i: number) => { const b = Buffer.from(block); b.writeUInt32BE(i, 0); return b }
function body(count: number, hash?: ReturnType<typeof createHash>) {
  let i = 0
  return new ReadableStream<Uint8Array>({ pull(c) { if (i >= count) return c.close(); const b = piece(i++); hash?.update(b); c.enqueue(b) } })
}
const headers = (size: number) => ({ cookie, origin: 'http://localhost:3100', 'content-type': 'application/octet-stream', 'x-bot-id': botId, 'x-file-name': 'lon.bin', 'x-file-size': String(size) })

test('5 tệp 50 MB cùng lúc: khớp sha256, bộ nhớ tăng ít', async () => {
  // Đo bộ đệm còn sống (ép GC trước mỗi lần đo): RSS phụ thuộc lúc V8 dọn rác nên không ổn định.
  setFlagsFromString('--expose-gc')
  const gc = runInNewContext('gc') as () => void
  const live = () => { gc(); return process.memoryUsage().arrayBuffers }
  const start = live()
  let peak = start
  const timer = setInterval(() => { peak = Math.max(peak, live()) }, 25)
  try {
    await Promise.all(Array.from({ length: 5 }, async () => {
      const sent = createHash('sha256'), got = createHash('sha256')
      // redirect 'error': nếu không, fetch của Node giữ lại cả thân đã gửi (ở phía test) để phòng chuyển hướng.
      const up = await fetch(`${base}/api/files/upload`, { method: 'POST', headers: headers(50 * MB), body: body(50, sent), duplex: 'half', redirect: 'error' } as RequestInit)
      expect(up.status).toBe(201)
      const { id } = await up.json() as { id: string }
      const dl = await fetch(`${base}/api/files/${id}`, { headers: { cookie } })
      for await (const c of dl.body as unknown as AsyncIterable<Uint8Array>) got.update(c)
      expect(got.digest('hex')).toBe(sent.digest('hex'))
    }))
  } finally { clearInterval(timer) }
  const grown = Math.round((peak - start) / MB)
  // Giữ cả tệp trong RAM thì riêng nội dung 5 tệp đã hơn 250 MB.
  expect(grown).toBeLessThan(150)
}, 120_000)

test('người gửi đứt giữa chừng: không còn dòng nào', async () => {
  const stop = new AbortController()
  let i = 0
  const slow = new ReadableStream<Uint8Array>({ async pull(c) { if (i++ < 3) return c.enqueue(piece(i)); await new Promise((r) => setTimeout(r, 30_000)) } })
  const sent = fetch(`${base}/api/files/upload`, { method: 'POST', headers: headers(10 * MB), body: slow, duplex: 'half', signal: stop.signal } as RequestInit).catch(() => null)
  const left = async () => Number(((await api.deps.systemDb.execute(sql`select count(*) n from file where ready = false`)) as unknown as { rows: Array<{ n: string }> }).rows[0]!.n)
  await vi.waitFor(async () => expect(await left()).toBe(1), { timeout: 10_000, interval: 50 })
  stop.abort()
  await sent
  await vi.waitFor(async () => expect(await left()).toBe(0), { timeout: 10_000, interval: 50 })
  expect(await api.deps.systemDb.select().from(schema.file).where(eq(schema.file.ready, false))).toEqual([])
}, 60_000)
