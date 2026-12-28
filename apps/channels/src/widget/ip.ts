import { trustsForwarded } from '@aris/contracts/internal-host'
import { getConnInfo } from '@hono/node-server/conninfo'
import type { Context } from 'hono'

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])

/**
 * IP máy gọi. `ARIS_TRUST_PROXY=1` (chạy sau proxy tin cậy, như apps/api): lấy mục bên phải nhất của X-Forwarded-For (do proxy gần nhất thêm,
 * client không giả được; có ARIS_TRUSTED_PROXY_CIDR thì chỉ tin socket trong dải đó). Không đặt: địa chỉ socket; chỉ tin X-Forwarded-For khi socket là loopback (proxy cùng máy) hoặc không có socket.
 */
export function clientIp(c: Context): string {
  const xff = c.req.header('x-forwarded-for')?.split(',').map((x) => x.trim()).filter(Boolean).at(-1)
  let addr: string | undefined
  try { addr = getConnInfo(c).remote.address } catch { addr = undefined }
  if (xff && trustsForwarded(addr)) return xff
  if (addr && !LOOPBACK.has(addr)) return addr
  return xff || addr || 'local'
}
