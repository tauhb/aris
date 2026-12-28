import { lookup as dnsLookup } from 'node:dns/promises'
import { request } from 'node:https'
import { isIP, type LookupFunction } from 'node:net'
import { isBlockedIp } from '@aris/contracts/model-egress'

/**
 * Luật mạng khi api gọi máy chủ MCP dán tay và máy chủ uỷ quyền của nó (cùng luật safeFetch của runtime):
 * chỉ https cổng 443, kiểm mọi IP sau phân giải và nối đúng IP đã kiểm, không theo chuyển hướng, có hạn giờ và trần kích thước.
 * Không có danh sách host nội bộ được mở (ARIS_MODEL_INTERNAL_HOSTS chỉ dành cho model). Các trường dưới chỉ test đặt.
 */
export interface ConnectorEgress {
  lookup?: (host: string) => Promise<string[]>; ca?: string; ports?: number[]; isBlocked?: (ip: string) => boolean
}

export const CONNECTOR_EGRESS_DENIED = 'Địa chỉ này không được phép. Chỉ nhận địa chỉ https công khai, cổng 443.'
export class ConnectorEgressDenied extends Error {
  constructor() { super(CONNECTOR_EGRESS_DENIED); this.name = 'ConnectorEgressDenied' }
}

/** Máy chủ trả 3xx: vẫn là bị từ chối (không theo), tách riêng để nơi thử máy chủ nói rõ. */
export class ConnectorRedirected extends ConnectorEgressDenied {}

export interface ConnectorResponse { status: number; headers: Record<string, string>; body: string; truncated: boolean }
export interface ConnectorFetchInit { method?: string; headers?: Record<string, string>; body?: string | Buffer; timeoutMs: number; maxBytes: number }

const hostOf = (u: URL) => u.hostname.replace(/^\[|\]$/g, '').toLowerCase()

/** Kiểm dạng URL, không gọi mạng: https, không user:pass, không #, đúng cổng, không localhost hay IP bị chặn. */
export function validateConnectorUrl(raw: string, o: ConnectorEgress): URL {
  let u: URL
  try { u = new URL(raw) } catch { throw new ConnectorEgressDenied() }
  if (u.protocol !== 'https:' || u.username || u.password || raw.includes('#')) throw new ConnectorEgressDenied()
  if (!(o.ports ?? [443]).includes(u.port ? Number(u.port) : 443)) throw new ConnectorEgressDenied()
  const host = hostOf(u), bad = o.isBlocked ?? isBlockedIp
  if (isIP(host) ? bad(host) : host === 'localhost' || host.endsWith('.localhost')) throw new ConnectorEgressDenied()
  return u
}

/** Kiểm URL và mọi IP của host sau phân giải (đường dẫn chỉ trình duyệt mở, như trang đăng nhập, cũng phải qua). Trả IP đầu đã kiểm. */
export async function checkConnectorUrl(raw: string, o: ConnectorEgress): Promise<{ url: URL; ip: string }> {
  const u = validateConnectorUrl(raw, o)
  const host = hostOf(u), bad = o.isBlocked ?? isBlockedIp
  let ips: string[]
  try { ips = isIP(host) ? [host] : o.lookup ? await o.lookup(host) : (await dnsLookup(host, { all: true })).map((a) => a.address) } catch { throw new ConnectorEgressDenied() }
  // Một địa chỉ bị chặn là chặn cả tên miền, tránh đổi IP giữa chừng.
  if (!ips.length || ips.some(bad)) throw new ConnectorEgressDenied()
  return { url: u, ip: ips[0]! }
}

/** `lookup` luôn trả đúng IP đã kiểm, để kết nối không phân giải lại. */
const pinnedLookup = (ip: string): LookupFunction => (_h, opts, cb) => {
  const family = isIP(ip)
  if ((opts as { all?: boolean }).all) (cb as unknown as (e: null, a: Array<{ address: string; family: number }>) => void)(null, [{ address: ip, family }])
  else cb(null, ip, family)
}

/** Gọi một lần, không theo chuyển hướng (3xx là bị từ chối). Thân phản hồi gom tối đa `maxBytes`; vượt thì `truncated`. */
export async function connectorFetch(url: string, init: ConnectorFetchInit, o: ConnectorEgress): Promise<ConnectorResponse> {
  const { url: u, ip } = await checkConnectorUrl(url, o)
  const host = hostOf(u)
  const pinned = pinnedLookup(ip)
  return new Promise((resolve, reject) => {
    const req = request({
      host, port: u.port ? Number(u.port) : 443, path: `${u.pathname}${u.search}`, method: init.method ?? 'GET', headers: init.headers, lookup: pinned,
      servername: isIP(host) ? undefined : host, ca: o.ca, timeout: init.timeoutMs, agent: false,
    }, (res) => {
      const status = res.statusCode ?? 0
      if (status >= 300 && status < 400) { res.resume(); clearTimeout(timer); reject(new ConnectorRedirected()); return }
      const headers: Record<string, string> = {}
      for (const [k, v] of Object.entries(res.headers)) if (v !== undefined && k !== 'set-cookie') headers[k] = Array.isArray(v) ? v.join(', ') : v
      const chunks: Buffer[] = []
      let size = 0, truncated = false, done = false
      const finish = () => { if (done) return; done = true; clearTimeout(timer); resolve({ status, headers, body: Buffer.concat(chunks).toString('utf8'), truncated }) }
      res.on('data', (c: Buffer) => {
        if (truncated) return
        const room = init.maxBytes - size
        if (c.length > room) { chunks.push(c.subarray(0, room)); size += room; truncated = true; res.destroy(); finish(); return }
        chunks.push(c); size += c.length
      })
      res.on('end', finish)
      res.on('error', (e) => { if (truncated) finish(); else { clearTimeout(timer); reject(e) } })
    })
    const timer = setTimeout(() => req.destroy(new Error('quá thời gian chờ phản hồi')), init.timeoutMs)
    req.on('timeout', () => req.destroy(new Error('quá thời gian chờ phản hồi')))
    req.on('error', (e) => { clearTimeout(timer); reject(e) })
    req.end(init.body)
  })
}
