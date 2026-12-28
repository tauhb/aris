import { lookup as dnsLookup } from 'node:dns/promises'
import { request } from 'node:https'
import { isIP, type LookupFunction } from 'node:net'
import { BLOCKED_CIDRS, isBlockedIp } from '@aris/contracts/model-egress'
import { HandError } from '../computers/hub.ts'

export { BLOCKED_CIDRS, isBlockedIp }

export interface SafeFetchInit {
  method?: string; headers?: Record<string, string>; body?: string
  /** Trả thêm `bytes` (thân nguyên dạng nhị phân); `body` vẫn là chuỗi utf8 như cũ. */
  binary?: boolean
}
export interface SafeFetchOptions {
  timeoutMs: number; maxBytes: number
  /** Chỉ test đặt: DNS giả, chứng chỉ tin cậy riêng, cổng và luật chặn IP. */
  lookup?: (host: string) => Promise<string[]>; ca?: string; ports?: number[]; isBlocked?: (ip: string) => boolean
}
export interface SafeResponse { status: number; headers: Record<string, string>; body: string; truncated: boolean; bytes?: Buffer
  /** Số lần chuyển hướng đã theo (cùng origin). */ hops?: number }

const MAX_REDIRECTS = 5

/** Gọi HTTPS ra ngoài từ runtime: chỉ cổng 443, kiểm IP sau khi phân giải, nối đúng IP đã kiểm, không theo redirect khác origin. */
export async function safeFetch(url: string, init: SafeFetchInit, o: SafeFetchOptions): Promise<SafeResponse> {
  let u: URL
  try { u = new URL(url) } catch { throw new HandError('BAD_PARAMS', 'url không hợp lệ') }
  const start = u.origin
  for (let hop = 0; ; hop++) {
    let r: Awaited<ReturnType<typeof once>>
    // Lỗi sau khi đã theo chuyển hướng ≥1 lần: yêu cầu đã tới máy chủ (ghi `hops` lên lỗi để nơi gọi biết).
    try { r = await once(u, init, o) } catch (e) { if (hop > 0 && e instanceof Error) (e as Error & { hops?: number }).hops = hop; throw e }
    if (r.location === undefined) return hop > 0 ? { ...r.res, hops: hop } : r.res
    if (hop >= MAX_REDIRECTS) throw Object.assign(new HandError('DENIED', 'quá nhiều lần chuyển hướng'), { hops: hop })
    let next: URL
    try { next = new URL(r.location, u) } catch { throw Object.assign(new HandError('BAD_PARAMS', 'địa chỉ chuyển hướng không hợp lệ'), { hops: hop + 1 }) }
    if (next.origin !== start) throw Object.assign(new HandError('DENIED', `máy chủ chuyển hướng sang origin khác (${next.origin}); không theo`), { hops: hop + 1 })
    u = next
  }
}

async function checkedAddress(u: URL, o: SafeFetchOptions): Promise<{ ip: string; port: number }> {
  if (u.protocol !== 'https:') throw new HandError('DENIED', 'chỉ gọi được https')
  const port = u.port ? Number(u.port) : 443
  if (!(o.ports ?? [443]).includes(port)) throw new HandError('DENIED', 'chỉ gọi được cổng 443')
  return { ip: await resolveChecked(u.hostname.replace(/^\[|\]$/g, ''), o), port }
}

/**
 * Phân giải tên miền rồi kiểm từng IP theo BLOCKED_CIDRS; trả IP để nối (nối đúng IP này bằng pinnedLookup).
 * Ném HandError DENIED khi không có IP hoặc có IP bị chặn. Dùng chung cho safeFetch và web_fetch của bot.
 */
export async function resolveChecked(host: string, o: Pick<SafeFetchOptions, 'lookup' | 'isBlocked'>): Promise<string> {
  const bad = o.isBlocked ?? isBlockedIp
  const ips = isIP(host) ? [host] : o.lookup ? await o.lookup(host) : (await dnsLookup(host, { all: true })).map((a) => a.address)
  if (!ips.length) throw new HandError('DENIED', 'không phân giải được tên miền')
  // Một địa chỉ bị chặn là chặn cả tên miền, tránh đổi IP giữa chừng.
  if (ips.some(bad)) throw new HandError('DENIED', 'địa chỉ đích thuộc mạng nội bộ hoặc bị chặn')
  return ips[0]!
}

/** lookup cho http/https.request: luôn trả đúng IP đã kiểm, không phân giải lại (chống đổi DNS giữa lúc kiểm và lúc nối). */
export function pinnedLookup(ip: string): LookupFunction {
  const family = isIP(ip)
  return (_h, opts, cb) => {
    if ((opts as { all?: boolean }).all) (cb as unknown as (e: null, a: Array<{ address: string; family: number }>) => void)(null, [{ address: ip, family }])
    else cb(null, ip, family)
  }
}

async function once(u: URL, init: SafeFetchInit, o: SafeFetchOptions): Promise<{ res: SafeResponse; location?: string }> {
  const { ip, port } = await checkedAddress(u, o)
  const host = u.hostname.replace(/^\[|\]$/g, '')
  // Nối đúng IP đã kiểm; TLS vẫn kiểm theo tên miền.
  const lookup = pinnedLookup(ip)
  return new Promise((resolve, reject) => {
    const req = request({
      host, port, path: `${u.pathname}${u.search}`, method: init.method ?? 'GET', headers: init.headers, lookup,
      servername: isIP(host) ? undefined : host, ca: o.ca, timeout: o.timeoutMs, agent: false,
    }, (res) => {
      const status = res.statusCode ?? 0
      const headers: Record<string, string> = {}
      for (const [k, v] of Object.entries(res.headers)) if (v !== undefined && k !== 'set-cookie') headers[k] = Array.isArray(v) ? v.join(', ') : v
      if (status >= 300 && status < 400 && typeof res.headers.location === 'string') {
        res.resume(); resolve({ res: { status, headers, body: '', truncated: false }, location: res.headers.location }); return
      }
      const chunks: Buffer[] = []
      let size = 0, truncated = false
      res.on('data', (c: Buffer) => {
        if (truncated) return
        const room = o.maxBytes - size
        if (c.length > room) { chunks.push(c.subarray(0, room)); size += room; truncated = true; res.destroy(); finish(); return }
        chunks.push(c); size += c.length
      })
      let done = false
      const finish = () => { if (done) return; done = true; clearTimeout(timer); const raw = Buffer.concat(chunks); resolve({ res: { status, headers, body: raw.toString('utf8'), truncated, ...(init.binary ? { bytes: raw } : {}) } }) }
      res.on('end', finish)
      res.on('error', (e) => { if (truncated) finish(); else { clearTimeout(timer); reject(e) } })
    })
    const timer = setTimeout(() => req.destroy(new HandError('TIMEOUT', 'quá thời gian chờ phản hồi')), o.timeoutMs)
    req.on('timeout', () => req.destroy(new HandError('TIMEOUT', 'quá thời gian chờ phản hồi')))
    req.on('error', (e) => { clearTimeout(timer); reject(e instanceof HandError ? e : new HandError('NETWORK', e.message)) })
    if (init.body !== undefined) req.write(init.body)
    req.end()
  })
}
