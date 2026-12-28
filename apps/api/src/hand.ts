import { createHash, randomBytes, randomInt } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { IncomingMessage, Server } from 'node:http'
import { resolve } from 'node:path'
import type { Duplex } from 'node:stream'
import { schema } from '@aris/db'
import { and, eq, gt, sql } from 'drizzle-orm'
import { Hono, type Context } from 'hono'
import WebSocket, { WebSocketServer } from 'ws'
import type { AppDeps } from './app.ts'
import { proxyClientIp, trustProxy } from './client-ip.ts'
import type { RuntimeClient } from './runtime-client.ts'

/** Bỏ 0 O 1 I cho khỏi nhầm khi gõ. */
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
export const PAIR_TTL_MS = 10 * 60_000
const sha = (s: string) => createHash('sha256').update(s).digest('hex')
export const newPairCode = () => Array.from({ length: 8 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('')
export const pairCodeHash = (code: string) => sha(code.replace(/-/g, '').toUpperCase())

/** Giới hạn mã sai theo IP: quá 10 lần trong 10 phút thì chặn. Chỉ trong bộ nhớ. */
function failLimiter(max = 10, windowMs = 10 * 60_000) {
  const hits = new Map<string, number[]>()
  const recent = (ip: string) => (hits.get(ip) ?? []).filter((t) => t > Date.now() - windowMs)
  return {
    blocked: (ip: string) => recent(ip).length >= max,
    fail(ip: string) {
      const r = [...recent(ip), Date.now()]
      hits.set(ip, r)
      if (hits.size > 10_000) for (const [k] of hits) if (!recent(k).length) hits.delete(k)
    },
  }
}

const clientIp = proxyClientIp
function hubUrlOf(c: Context): string {
  const u = new URL(c.req.url)
  const proto = (trustProxy(c) && c.req.header('x-forwarded-proto')) || u.protocol.replace(':', '')
  const host = (trustProxy(c) && c.req.header('x-forwarded-host')) || u.host
  return `${proto === 'https' ? 'wss' : 'ws'}://${host}/hand`
}

const OS = new Set(['darwin', 'linux']), ARCH = new Set(['amd64', 'arm64'])
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')

/** `/api/hand/*`: ghép đôi máy ngoài bằng mã một lần, tải bản build aris-hand. */
export function handRoutes(deps: AppDeps): Hono {
  const app = new Hono()
  const limit = failLimiter()
  const bad = (c: Context, ip: string) => { limit.fail(ip); return c.json({ error: 'MÃ_KHÔNG_ĐÚNG' }, 400) }

  app.post('/pair', async (c) => {
    const ip = clientIp(c)
    if (limit.blocked(ip)) return c.json({ error: 'THỬ_QUÁ_NHIỀU' }, 429)
    const b = await c.req.json().catch(() => ({})) as Record<string, unknown>
    const code = str(b.code, 32)
    if (!code) return bad(c, ip)
    const pc = schema.computerPairCode
    const token = randomBytes(32).toString('base64url')
    const r = await deps.systemDb.transaction(async (tx) => {
      // Đánh dấu dùng ngay trong điều kiện: hai lần gửi cùng mã chỉ một lần thắng.
      const [row] = await tx.update(pc).set({ usedAt: new Date() })
        .where(and(eq(pc.codeHash, pairCodeHash(code)), sql`${pc.usedAt} is null`, gt(pc.expiresAt, new Date()))).returning()
      if (!row) return null
      const device = row.target !== 'remote'
      const [comp] = await tx.insert(schema.computer).values({
        orgId: row.orgId, spaceId: row.spaceId, kind: device ? 'private' : 'team', target: device ? 'device' : 'remote', provider: 'external', tokenHash: sha(token),
      }).returning()
      const hostname = str(b.hostname, 255) || 'máy'
      await tx.insert(schema.computerDevice).values({
        computerId: comp.id, orgId: row.orgId, spaceId: row.spaceId, ownerUserId: device ? row.userId : null,
        name: str(b.name, 100) || hostname, os: str(b.os, 32), arch: str(b.arch, 32), hostname,
      })
      await tx.update(pc).set({ computerId: comp.id }).where(eq(pc.id, row.id))
      const [sp] = await tx.select({ name: schema.space.name }).from(schema.space).where(eq(schema.space.id, row.spaceId))
      return { machineId: comp.id, target: comp.target, spaceName: sp?.name ?? '' }
    })
    if (!r) return bad(c, ip)
    return c.json({ machineId: r.machineId, token, hubUrl: hubUrlOf(c), target: r.target, spaceName: r.spaceName })
  })

  app.get('/download/:os/:arch', async (c) => {
    // Công khai: file chỉ là chương trình, không chứa bí mật; quyền vào aris đến từ mã ghép đôi một lần.
    const { os, arch } = c.req.param()
    if (!OS.has(os) || !ARCH.has(arch)) return c.json({ error: 'NOT_FOUND' }, 404)
    const dir = process.env.ARIS_HAND_DIST ?? resolve(import.meta.dirname, '../../../dist/hand')
    const name = `aris-hand-${os}-${arch}`
    const data = await readFile(resolve(dir, name)).catch(() => null)
    if (!data) return c.json({ error: 'NOT_FOUND' }, 404)
    return c.body(new Uint8Array(data), 200, { 'content-type': 'application/octet-stream', 'content-disposition': `attachment; filename="${name}"` })
  })
  return app
}

/**
 * WSS `/hand`: máy ngoài nối vào đây, API chuyển nguyên luồng (text và binary) tới hub của runtime.
 * Hub vẫn là nơi kiểm token trong frame hello.
 */
export function attachHandProxy(server: Server, runtime: RuntimeClient, o: { pingMs?: number } = {}) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16 << 20 })
  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    if (new URL(req.url ?? '/', 'http://x').pathname !== '/hand') return
    wss.handleUpgrade(req, socket, head, (client) => {
      const up = new WebSocket(runtime.handUrl(), { headers: { 'x-aris-internal': runtime.secret } })
      const early: Array<[WebSocket.RawData, boolean]> = []
      client.on('message', (d, bin) => { if (up.readyState === 1) up.send(d, { binary: bin }); else early.push([d, bin]) })
      up.on('open', () => { for (const [d, bin] of early) up.send(d, { binary: bin }); early.length = 0 })
      up.on('message', (d, bin) => { if (client.readyState === 1) client.send(d, { binary: bin }) })
      const code = (c: number) => (c >= 4000 && c < 5000 ? c : 1011)
      up.on('close', (c, r) => { if (client.readyState <= 1) client.close(code(c), r) })
      up.on('error', () => { if (client.readyState <= 1) client.close(1011, 'runtime không phản hồi') })
      // Hub ping kết nối API–runtime, nên API tự ping phía máy để phát hiện máy mất mạng.
      let alive = true
      client.on('pong', () => { alive = true })
      const beat = setInterval(() => { if (!alive) return client.terminate(); alive = false; client.ping() }, o.pingMs ?? 20_000)
      client.on('close', () => { clearInterval(beat); up.close() })
    })
  })
  return { close: () => wss.close() }
}
