import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { createRouterClient } from '@orpc/server'
import { eq } from 'drizzle-orm'
import { API_KEY_RE, UNAUTHORIZED_MESSAGE, type ApiKeyLevel } from '@aris/contracts/public-api'
import { hashApiKey, schema } from '@aris/db'
import type { AppDeps } from '../app.ts'
import { clientIp } from '../client-ip.ts'
import { apiError, FALLBACK, toApiError } from './errors.ts'
import type { Router, V1Env } from './guards.ts'
import { registerManage } from './manage.ts'
import { registerRead } from './read.ts'
import { registerRuns } from './runs.ts'
import { openApiDoc } from './openapi.ts'
import { resolveKey } from './principal.ts'
import { slidingWindow } from './rate-limit.ts'

export const PUBLIC_ROUTES = [
  { method: 'GET', path: '/v1/me', level: 'read', summary: 'Khoá, space và người đang dùng' },
  { method: 'GET', path: '/v1/openapi.json', level: null, summary: 'Tài liệu OpenAPI' },
  { method: 'GET', path: '/v1/bots', level: 'read', summary: 'Bot trong space' },
  { method: 'GET', path: '/v1/bots/:id', level: 'read', summary: 'Một bot' },
  { method: 'GET', path: '/v1/channels', level: 'read', summary: 'Kênh của space' },
  { method: 'GET', path: '/v1/conversations', level: 'read', summary: 'Hội thoại của chủ khoá' },
  { method: 'GET', path: '/v1/conversations/:id/messages', level: 'read', summary: 'Tin nhắn theo trang' },
  { method: 'GET', path: '/v1/search', level: 'read', summary: 'Tìm transcript' },
  { method: 'GET', path: '/v1/runs/:id', level: 'read', summary: 'Trạng thái lượt, chờ tới khi xong' },
  { method: 'GET', path: '/v1/tasks', level: 'read', summary: 'Việc của bot' },
  { method: 'POST', path: '/v1/bots/:id/runs', level: 'run', summary: 'Chạy một lượt' },
  { method: 'POST', path: '/v1/runs/:id/stop', level: 'run', summary: 'Ngắt lượt' },
  { method: 'POST', path: '/v1/conversations/:id/new-session', level: 'run', summary: 'Mở phiên mới cho hội thoại' },
  { method: 'GET', path: '/v1/conversations/:id/events', level: 'run', summary: 'SSE của hội thoại API' },
  { method: 'POST', path: '/v1/bots', level: 'manage', summary: 'Tạo bot' },
  { method: 'PATCH', path: '/v1/bots/:id', level: 'manage', summary: 'Sửa bot' },
  { method: 'PATCH', path: '/v1/channels/:id', level: 'manage', summary: 'Đổi bot mặc định của kênh' },
  { method: 'POST', path: '/v1/tasks', level: 'manage', summary: 'Tạo việc' },
  { method: 'PATCH', path: '/v1/tasks/:id', level: 'manage', summary: 'Sửa việc' },
  { method: 'POST', path: '/v1/teams/apply', level: 'manage', summary: 'Áp đội từ tệp NC10' },
] as const satisfies ReadonlyArray<{ method: 'GET' | 'POST' | 'PATCH'; path: string; level: ApiKeyLevel | null; summary: string }>

export function publicRoutes(deps: AppDeps, router: Router): Hono<V1Env> {
  const app = new Hono<V1Env>()
  const perKey = slidingWindow({ windowMs: 60_000, max: 600 })
  const badPerIp = slidingWindow({ windowMs: 60_000, max: 10 })
  const unauth = () => apiError('unauthorized', UNAUTHORIZED_MESSAGE)

  app.onError((e) => toApiError(e))
  // Thân yêu cầu tối đa 5 MB (input dài nhất 20.000 ký tự, tệp đội vài chục KB): chặn trước khi đọc hết vào bộ nhớ.
  app.use('*', bodyLimit({ maxSize: 5 * 1024 * 1024, onError: () => apiError('too_large', FALLBACK.too_large) }))
  app.get('/openapi.json', (c) => c.json(openApiDoc(PUBLIC_ROUTES, deps.env.baseUrl)))
  const limited = (retryAfterSec: number) => apiError('rate_limited', FALLBACK.rate_limited, { 'retry-after': String(retryAfterSec) })
  app.use('*', async (c, next) => {
    const raw = c.req.header('authorization') ?? ''
    const key = raw.startsWith('Bearer ') ? raw.slice(7).trim() : undefined
    const ip = clientIp(c)
    // IP đã đoán sai quá nhiều: chặn trước khi tra khoá, kể cả khoá đúng.
    const blocked = badPerIp.peek(ip)
    if (!blocked.ok) return limited(blocked.retryAfterSec)
    // Chỉ đếm khoá đúng dạng để rác ngẫu nhiên không đẩy bộ đếm của khoá thật ra khỏi bộ nhớ.
    if (key && API_KEY_RE.test(key)) {
      const lim = perKey(hashApiKey(key))
      if (!lim.ok) return limited(lim.retryAfterSec)
    }
    const p = await resolveKey(deps, key)
    if (!p) {
      const bad = badPerIp(ip)
      if (!bad.ok) return limited(bad.retryAfterSec)
      return unauth()
    }
    c.set('principal', p)
    c.set('rpc', createRouterClient(router, { context: { deps, headers: new Headers(), principal: p } }))
    await next()
  })

  app.get('/me', async (c) => {
    const p = c.var.principal
    const [sp] = await deps.systemDb.select({ name: schema.space.name }).from(schema.space).where(eq(schema.space.id, p.spaceId))
    const [k] = await deps.systemDb.select({ name: schema.apiKey.name, expiresAt: schema.apiKey.expiresAt }).from(schema.apiKey).where(eq(schema.apiKey.id, p.apiKeyId))
    return c.json({ key: { prefix: p.prefix, name: k?.name ?? '', level: p.level, expiresAt: k?.expiresAt ?? null }, space: { id: p.spaceId, name: sp?.name ?? '' }, user: { id: p.userId, name: p.name } })
  })

  registerRuns(app, deps)
  registerRead(app, deps)
  registerManage(app, deps)
  // Mount bằng app.route() không thừa kế notFound của app con, nên dùng bắt-mọi-đường ở cuối.
  app.all('*', () => apiError('not_found', FALLBACK.not_found))
  return app
}
