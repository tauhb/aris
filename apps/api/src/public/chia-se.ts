// NC23a: GET /public/share/<key>: bản chụp chỉ đọc của một đoạn hội thoại. Không đăng nhập, không cookie, không CORS.
import { Hono } from 'hono'
import { SHARE_KEY_RE } from '@aris/contracts'
import { openShare, type Db } from '@aris/db'
import { renderShared } from '../chat-share.ts'
import { clientIp } from '../client-ip.ts'
import type { slidingWindow } from './rate-limit.ts'

export type RateLimiter = ReturnType<typeof slidingWindow>
const HEADERS = { 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff' } as const

export function chatShareRoutes(d: { db: Db; master: Buffer; limiter: RateLimiter }): Hono {
  const app = new Hono()
  // Lỗi bất ngờ: vẫn đủ header an toàn, không lộ chi tiết (chỉ ghi tên lỗi).
  app.onError((e, c) => {
    console.warn('[chia-se] lỗi', e instanceof Error ? e.name : 'lỗi lạ')
    return c.json({ code: 'INTERNAL' }, 500, { ...HEADERS })
  })
  // Đường cũ /public/chia-se giữ vĩnh viễn: trang web bản cũ còn mở vẫn gọi.
  app.on('GET', ['/public/share/:key', '/public/chia-se/:key'], async (c) => {
    const send = (body: unknown, status: 200 | 404 | 429, extra: Record<string, string> = {}) => c.json(body, status, { ...HEADERS, ...extra })
    const lim = d.limiter(clientIp(c))
    if (!lim.ok) return send({ code: 'RATE_LIMITED' }, 429, { 'retry-after': String(lim.retryAfterSec) })
    const key = c.req.param('key')
    if (!SHARE_KEY_RE.test(key)) return send({ code: 'NOT_FOUND' }, 404)
    const got = await openShare(d.db, key, new Date())
    if (!got) return send({ code: 'GONE' }, 404)
    return send(await renderShared(d.db, d.master, got.share, got.thread), 200)
  })
  return app
}
