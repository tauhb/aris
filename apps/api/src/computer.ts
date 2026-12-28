import { createHmac, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, Server } from 'node:http'
import type { Duplex } from 'node:stream'
import WebSocket, { WebSocketServer } from 'ws'
import type { RuntimeClient } from './runtime-client.ts'

export interface Cap { botId: string; kind: 'vnc' | 'pty'; mode: 'view' | 'control'; userId: string; exp: number; orgId?: string }

const b64 = (b: Buffer | string) => Buffer.from(b).toString('base64url')
const mac = (secret: string, body: string) => createHmac('sha256', secret).update(body).digest('base64url')

/** Capability mở luồng máy: hạn 60 giây, ký HMAC, dùng một lần. */
export function signCap(secret: string, cap: Cap): string {
  const body = b64(JSON.stringify(cap))
  return `${body}.${mac(secret, body)}`
}

const used = new Map<string, number>()
export function useCap(secret: string, token: string): Cap | null {
  const [body, sig] = token.split('.')
  if (!body || !sig) return null
  const want = Buffer.from(mac(secret, body)), got = Buffer.from(sig)
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null
  let cap: Cap
  try { cap = JSON.parse(Buffer.from(body, 'base64url').toString()) } catch { return null }
  const now = Date.now()
  for (const [k, exp] of used) if (exp < now) used.delete(k)
  if (cap.exp < now || used.has(sig)) return null
  used.set(sig, cap.exp)
  return cap
}

/** Luồng máy đang mở theo người, và mốc chặn capability đã cấp trước khi bị gỡ (trong tiến trình, như danh sách capability đã dùng). */
const openStreams = new Map<string, Set<WebSocket>>()
const cutUntil = new Map<string, number>()

/** Người vừa bị gỡ khỏi công ty: đóng luồng đang mở, capability còn hạn cũng không dùng được nữa. */
export function closeStreamsOf(userId: string, orgId: string): void {
  const k = `${orgId}:${userId}`
  cutUntil.set(k, Date.now() + 60_000)
  for (const ws of openStreams.get(k) ?? []) ws.close(4403, 'không còn quyền')
}

/**
 * WS `/api/computer/stream?cap=…`: kiểm capability rồi nối với luồng nội bộ của runtime.
 * Chế độ view: runtime lọc phím và chuột (viewOnly=1); control: API đã kiểm lease khi cấp capability.
 */
export function attachComputerProxy(server: Server, runtime: RuntimeClient) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16 << 20 })
  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const url = new URL(req.url ?? '/', 'http://x')
    if (url.pathname !== '/api/computer/stream') return
    const cap = useCap(runtime.secret, url.searchParams.get('cap') ?? '')
    if (!cap || cap.exp <= (cutUntil.get(`${cap.orgId}:${cap.userId}`) ?? 0)) { socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); return socket.destroy() }
    wss.handleUpgrade(req, socket, head, (client) => {
      const k = `${cap.orgId}:${cap.userId}`
      const mine = openStreams.get(k) ?? new Set<WebSocket>()
      openStreams.set(k, mine.add(client))
      client.on('close', () => { mine.delete(client); if (!mine.size) openStreams.delete(k) })
      const q: Record<string, string> = { botId: cap.botId, kind: cap.kind }
      if (cap.mode === 'view') q.viewOnly = '1'
      for (const k of ['cols', 'rows']) { const v = url.searchParams.get(k); if (v) q[k] = v }
      const up = new WebSocket(runtime.streamUrl(q), { headers: { 'x-aris-internal': runtime.secret } })
      const early: Array<[WebSocket.RawData, boolean]> = []
      client.on('message', (d, bin) => { if (up.readyState === 1) up.send(d, { binary: bin }); else early.push([d, bin]) })
      up.on('open', () => { for (const [d, bin] of early) up.send(d, { binary: bin }); early.length = 0 })
      up.on('message', (d, bin) => { if (client.readyState === 1) client.send(d, { binary: bin }) })
      const code = (c: number) => (c >= 4000 && c < 5000 ? c : 1011)
      up.on('close', (c, r) => { if (client.readyState <= 1) client.close(code(c), r) })
      up.on('error', () => client.close(1011, 'runtime không phản hồi'))
      client.on('close', () => up.close())
    })
  })
  return { close: () => wss.close() }
}
