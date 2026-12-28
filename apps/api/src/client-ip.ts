// IP máy gọi cho các bộ giới hạn trong bộ nhớ. Một chỗ cho ba luật đang dùng; mỗi nơi gọi giữ đúng luật cũ của nó.
import { trustsForwarded } from '@aris/contracts/internal-host'
import { getConnInfo } from '@hono/node-server/conninfo'
import type { Context } from 'hono'

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])

export const trustProxy = (c: Context): boolean => trustsForwarded(socketAddr(c))

function socketAddr(c: Context): string | undefined {
  try { return getConnInfo(c).remote.address } catch { return undefined }
}

/** Phần tử phải nhất của X-Forwarded-For (do proxy gần nhất thêm). Phần tử bên trái do client tự gửi, giả được. */
function forwardedRightmost(c: Context): string | undefined {
  return c.req.header('x-forwarded-for')?.split(',').map((x) => x.trim()).filter(Boolean).at(-1)
}

/** Luật NC11 (`/v1`): địa chỉ socket; chỉ tin X-Forwarded-For khi socket là loopback (proxy cùng máy) hoặc không có socket. */
export function loopbackClientIp(c: Context): string {
  const addr = socketAddr(c)
  if (addr && !LOOPBACK.has(addr)) return addr
  return forwardedRightmost(c) || addr || 'local'
}

/** Luật ghép đôi máy ngoài (`/api/hand`): ARIS_TRUST_PROXY=1 thì X-Forwarded-For, không thì chỉ socket. */
export function proxyClientIp(c: Context): string {
  if (trustProxy(c)) { const f = forwardedRightmost(c); if (f) return f }
  return socketAddr(c) ?? 'unknown'
}

/** Luật trang App (NC8b): ARIS_TRUST_PROXY=1 thì X-Forwarded-For (proxy ở máy khác), không thì luật loopback của NC11. */
export function clientIp(c: Context): string {
  if (trustProxy(c)) { const f = forwardedRightmost(c); if (f) return f }
  return loopbackClientIp(c)
}
