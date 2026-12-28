import { lookup as dnsLookup } from 'node:dns/promises'
import { request as httpRequest, type IncomingMessage } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { BlockList, isIP, type LookupFunction } from 'node:net'
import { isBlockedIp } from './model-egress.ts'

/**
 * Bộ chặn địa chỉ của GĐ 5E: một chỗ cho tải tệp mô tả, introspection GraphQL, gọi thao tác nguồn API, gọi GitHub và tải tarball.
 * Phân giải DNS, kiểm mọi IP, nối đúng IP đã kiểm (giữ Host/SNI), chuyển hướng tối đa 3 lần và kiểm lại mỗi lần.
 * Dải nội bộ (BLOCKED_CIDRS) chỉ mở bằng internal_allow của công ty; nhóm "luôn chặn" (loopback, metadata, multicast, địa chỉ của aris) không mở được.
 */
export const SOURCE_TIMEOUT_MS = 30_000
export const SOURCE_MAX_REDIRECTS = 3
export const SOURCE_MSG = {
  internal: 'Địa chỉ nội bộ bị chặn', badUrl: 'Chỉ nhận địa chỉ http hoặc https', dns: 'Không phân giải được tên miền',
  redirects: 'Chuyển hướng quá 3 lần', timeout: 'Quá 30 giây chưa có phản hồi', network: 'Không gọi được địa chỉ này',
} as const
export type SourceErrorCode = 'BAD_URL' | 'DENIED_INTERNAL' | 'DENIED_ALWAYS' | 'DNS' | 'TOO_MANY_REDIRECTS' | 'TIMEOUT' | 'NETWORK'
/** Lỗi của bộ chặn: thông điệp là câu tiếng Việt đưa thẳng cho người dùng; không bao giờ chứa header hay khoá. */
export class SourceEgressError extends Error {
  /** Số chặng đã gửi và nhận phản hồi chuyển hướng trước khi lỗi này xảy ra (≥1: yêu cầu đã tới một máy chủ). */
  hops = 0
  constructor(public code: SourceErrorCode, message: string) { super(message); this.name = 'SourceEgressError' }
}

export interface SourceNet {
  /** org_policy.internal_allow: tên miền (khớp đúng hoặc tên miền con) hoặc CIDR. */
  allow: string[]
  /** Địa chỉ của aris, luôn chặn: CIDR mạng container aris-* và host:port của Postgres, API, runtime. */
  self: { cidrs: string[]; hostPorts: string[] }
  /**
   * Chỉ test đặt: DNS giả, CA tự ký, luật "luôn chặn" thay thế.
   * Mã chạy thật không bao giờ đặt ba trường này, cũng không đọc chúng từ biến môi trường hay cấu hình (selfFromEnv chỉ trả `self`).
   */
  lookup?: (host: string) => Promise<string[]>; ca?: string; alwaysBlocked?: (ip: string, port: number, host: string) => boolean
}
export interface SourceFetchInit { method?: string; headers?: Record<string, string>; body?: string; maxBytes: number; timeoutMs?: number; /** Header chứa khoá: bỏ khi chuyển hướng sang origin khác. */ secretHeaders?: string[]
  /** Tham số query chứa khoá (api_key `in: query`): giá trị bị che `***` trong `SourceResponse.url`. */ secretQuery?: string[] }
export interface SourceResponse { status: number; headers: Record<string, string>; body: Buffer; truncated: boolean; /** URL cuối cùng sau chuyển hướng. */ url: string; /** Số lần chuyển hướng đã theo (0: không chuyển hướng). */ hops: number }

/** Một CIDR (hay IP lẻ) hợp lệ: [địa chỉ, số bit, họ]; sai thì null. */
function parseCidr(c: string): [string, number, 'ipv4' | 'ipv6'] | null {
  const [net, bits, more] = c.split('/')
  if (more !== undefined || !net) return null
  const v = isIP(net)
  if (!v) return null
  const max = v === 6 ? 128 : 32
  if (bits !== undefined && !/^\d{1,3}$/.test(bits)) return null
  const n = bits === undefined ? max : Number(bits)
  if (n > max) return null
  return [net, n, v === 6 ? 'ipv6' : 'ipv4']
}

const list = (v: string | undefined) => (v ?? '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean)
/** Đọc địa chỉ của aris từ ARIS_SELF_CIDRS, ARIS_SELF_HOSTS. CIDR sai thì ném lỗi lúc khởi động, không lặng lẽ bỏ qua. */
export function selfFromEnv(src: Record<string, string | undefined> = process.env): SourceNet['self'] {
  const cidrs = list(src.ARIS_SELF_CIDRS)
  const bad = cidrs.filter((c) => !parseCidr(c))
  if (bad.length) throw new Error(`ARIS_SELF_CIDRS có mục sai: ${bad.join(', ')}`)
  return { cidrs, hostPorts: list(src.ARIS_SELF_HOSTS) }
}

export const SELF_MISSING_WARNING = '[nguồn API] ARIS_SELF_CIDRS và ARIS_SELF_HOSTS đều trống khi NODE_ENV=production: bot gọi được Postgres, API, runtime nếu chúng ở dải nội bộ mà công ty mở bằng internal_allow. Đặt hai biến này ở máy chủ thật.'
let selfWarned = false
/** Máy chủ thật (NODE_ENV=production) chưa khai địa chỉ của aris: cảnh báo một lần mỗi tiến trình. Trả true khi đã cảnh báo lần này. */
export function warnIfSelfMissing(src: Record<string, string | undefined> = process.env, warn: (m: string) => void = console.warn): boolean {
  if (selfWarned || src.NODE_ENV !== 'production' || list(src.ARIS_SELF_CIDRS).length || list(src.ARIS_SELF_HOSTS).length) return false
  selfWarned = true
  warn(SELF_MISSING_WARNING)
  return true
}

/** BlockList tách theo họ: BlockList của Node so chéo họ (IPv4 khớp dải `::/16`, `::ffff:0:0/96`), nên mỗi họ một danh sách riêng. */
interface FamilyLists { ipv4: BlockList; ipv6: BlockList }
function listsOf(cidrs: string[]): FamilyLists {
  const out: FamilyLists = { ipv4: new BlockList(), ipv6: new BlockList() }
  for (const c of cidrs) {
    const p = parseCidr(c)
    if (p) out[p[2]].addSubnet(p[0], p[1], p[2])
  }
  return out
}
const fam = (ip: string) => (isIP(ip) === 6 ? 'ipv6' : 'ipv4')
const inLists = (l: FamilyLists, ip: string) => l[fam(ip)].check(ip, fam(ip))

const ALWAYS_CIDRS = ['127.0.0.0/8', '0.0.0.0/8', '169.254.0.0/16', '224.0.0.0/4', '240.0.0.0/4', '::1/128', '::/128', '::/96', 'fe80::/10', 'ff00::/8']
const ALWAYS = listsOf(ALWAYS_CIDRS)

/** Tám nhóm 16 bit của một địa chỉ IPv6 (hỗ trợ `::` và đuôi IPv4 chấm); sai dạng thì null. */
function v6Groups(ip: string): number[] | null {
  let s = ip.toLowerCase().replace(/%.*$/, '')
  const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(s)
  if (dotted) {
    const p = dotted[1]!.split('.').map(Number)
    if (p.some((x) => x > 255)) return null
    s = `${s.slice(0, -dotted[1]!.length)}${((p[0]! << 8) | p[1]!).toString(16)}:${((p[2]! << 8) | p[3]!).toString(16)}`
  }
  const [head, tail, extra] = s.split('::')
  if (extra !== undefined) return null
  const h = head ? head.split(':') : [], t = tail !== undefined && tail ? tail.split(':') : []
  const fill = tail !== undefined ? 8 - h.length - t.length : 0
  if (fill < 0) return null
  const all = [...h, ...Array(fill).fill('0'), ...t]
  if (all.length !== 8 || all.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null
  return all.map((g) => parseInt(g, 16))
}
const v4Of = (hi: number, lo: number) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`
/** IPv4 ánh xạ trong IPv6 (`::ffff:a.b.c.d`, kể cả dạng hex `::ffff:a00:1`) đổi về IPv4 để kiểm theo dải IPv4. */
function canon(ip: string): string {
  if (isIP(ip) !== 6) return ip
  const g = v6Groups(ip)
  if (!g) return ip
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return v4Of(g[6]!, g[7]!)
  return ip
}
/**
 * IPv4 nằm trong các dải IPv6 mang IPv4 khác (IPv4-translated `::ffff:0:a.b.c.d`, NAT64 `64:ff9b::/96`, 6to4 `2002::/16`).
 * Các dải này đã là "nội bộ" theo BLOCKED_CIDRS; trích IPv4 ra để mở dải đó bằng internal_allow cũng không chạm được nhóm "luôn chặn".
 */
function embeddedV4(ip: string): string | null {
  if (isIP(ip) !== 6) return null
  const g = v6Groups(ip)
  if (!g) return null
  if (g.slice(0, 4).every((x) => x === 0) && g[4] === 0xffff && g[5] === 0) return v4Of(g[6]!, g[7]!)
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return v4Of(g[6]!, g[7]!)
  if (g[0] === 0x2002) return v4Of(g[1]!, g[2]!)
  return null
}

const HOST_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/

/**
 * Mục internal_allow chuẩn hoá (chữ thường, IP lẻ thành /32 hay /128); mục sai hay quá rộng: null.
 * Quá rộng: CIDR v4 ngắn hơn /8, v6 ngắn hơn /16, tên miền một nhãn (`com`, `vn`, `local` sẽ khớp mọi tên miền con).
 */
export function validateAllowEntry(raw: string): string | null {
  const s = raw.trim().toLowerCase()
  if (!s) return null
  const [net, bits] = s.split('/')
  if (isIP(net!)) {
    const p = parseCidr(s)
    if (!p || p[1] < (p[2] === 'ipv6' ? 16 : 8)) return null
    return `${p[0]}/${p[1]}`
  }
  if (bits !== undefined) return null
  return HOST_RE.test(s) && s.includes('.') ? s : null
}
export function normalizeAllowList(input: string[]): { ok: string[]; bad: string[] } {
  const ok: string[] = [], bad: string[] = []
  for (const raw of input) {
    const v = validateAllowEntry(raw)
    if (!v) { if (raw.trim()) bad.push(raw.trim()); continue }
    if (!ok.includes(v)) ok.push(v)
  }
  return { ok, bad }
}

/** Tên miền trong allow khớp tên miền con chỉ khi có từ hai nhãn trở lên; một nhãn chỉ khớp đúng tên đó. */
function domainMatches(entry: string, host: string): boolean {
  if (host === entry) return true
  return entry.includes('.') && host.endsWith(`.${entry}`)
}

/**
 * Kiểm lại từng mục mỗi lần gọi: mục sai hay quá rộng lọt vào DB (vd. `0.0.0.0/0`) bị bỏ, không mở gì.
 * Riêng tên miền một nhãn còn sót trong DB (validate giờ từ chối) chỉ khớp đúng tên đó, không khớp tên miền con.
 */
function allowed(ip: string, host: string, allow: string[]): boolean {
  const cidrs: string[] = []
  for (const raw of allow) {
    const e = validateAllowEntry(raw)
    if (e?.includes('/')) cidrs.push(e)
    else if (e) { if (domainMatches(e, host)) return true }
    else {
      const one = raw.trim().toLowerCase()
      if (HOST_RE.test(one) && !one.includes('.') && host === one) return true
    }
  }
  return cidrs.length > 0 && inLists(listsOf(cidrs), ip)
}

/** 'ok': gọi được; 'internal': dải nội bộ chưa mở bằng internal_allow; 'always': nhóm luôn chặn (kể cả địa chỉ của aris). */
export function ipVerdict(ip: string, port: number, host: string, net: SourceNet): 'ok' | 'internal' | 'always' {
  const v = canon(ip)
  if (!isIP(v)) return 'always'
  const self = net.self, h = host.toLowerCase().replace(/\.$/, '')
  const selfLists = listsOf(self.cidrs)
  const alwaysIp = (x: string) => inLists(ALWAYS, x) || inLists(selfLists, x)
  const inner = embeddedV4(v)
  const always = net.alwaysBlocked
    ? net.alwaysBlocked(v, port, h)
    : alwaysIp(v) || (inner !== null && alwaysIp(inner))
      || self.hostPorts.includes(`${v}:${port}`) || self.hostPorts.includes(`[${v}]:${port}`) || self.hostPorts.includes(`${h}:${port}`)
  if (always) return 'always'
  if (!isBlockedIp(v)) return 'ok'
  return allowed(v, h, net.allow) ? 'ok' : 'internal'
}

const deny = (v: 'internal' | 'always') => new SourceEgressError(v === 'always' ? 'DENIED_ALWAYS' : 'DENIED_INTERNAL', SOURCE_MSG.internal)
const hostOf = (u: URL) => u.hostname.replace(/^\[|\]$/g, '').toLowerCase()
const portOf = (u: URL) => (u.port ? Number(u.port) : u.protocol === 'https:' ? 443 : 80)

/** Kiểm URL và mọi IP sau phân giải; trả IP đầu tiên để nối. Một IP bị chặn là chặn cả tên miền (tránh đổi IP giữa chừng). */
export async function checkSourceUrl(raw: string, net: SourceNet): Promise<{ url: URL; ip: string; port: number }> {
  let u: URL
  try { u = new URL(raw) } catch { throw new SourceEgressError('BAD_URL', SOURCE_MSG.badUrl) }
  if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.username || u.password) throw new SourceEgressError('BAD_URL', SOURCE_MSG.badUrl)
  const host = hostOf(u), port = portOf(u)
  if (!host) throw new SourceEgressError('BAD_URL', SOURCE_MSG.badUrl)
  let ips: string[]
  if (isIP(host)) ips = [host]
  else {
    try { ips = net.lookup ? await net.lookup(host) : (await dnsLookup(host, { all: true })).map((a) => a.address) } catch { ips = [] }
  }
  if (!ips.length) throw new SourceEgressError('DNS', SOURCE_MSG.dns)
  for (const ip of ips) { const v = ipVerdict(ip, port, host, net); if (v !== 'ok') throw deny(v) }
  return { url: u, ip: ips[0]!, port }
}

function pinned(ip: string): LookupFunction {
  const family = isIP(ip)
  return (_h, opts, cb) => {
    if ((opts as { all?: boolean }).all) (cb as unknown as (e: null, a: Array<{ address: string; family: number }>) => void)(null, [{ address: ip, family }])
    else cb(null, ip, family)
  }
}

/** Chờ `p` nhưng dừng ngay khi đồng hồ chung hết giờ (DNS chậm cũng tính vào 30 giây). */
function untilAbort<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new Error('aborted'))
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Error('aborted'))
    signal.addEventListener('abort', onAbort, { once: true })
    p.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort))
  })
}

const STRIP_CROSS = ['authorization', 'cookie', 'proxy-authorization']
/** Header hop-by-hop: phía gọi không được đặt (tránh smuggling, upgrade, lộ khoá proxy). */
const HOP_BY_HOP = new Set(['transfer-encoding', 'connection', 'te', 'upgrade', 'proxy-authorization', 'keep-alive', 'trailer'])

/** URL trả ra ngoài: che giá trị các tham số query chứa khoá. */
function maskUrl(u: URL, secretQuery: string[]): string {
  if (!secretQuery.length) return u.toString()
  const m = new URL(u.toString())
  const names = new Set(secretQuery.map((x) => x.toLowerCase()))
  for (const k of [...new Set(m.searchParams.keys())]) {
    if (names.has(k.toLowerCase())) { const n = m.searchParams.getAll(k).length; m.searchParams.delete(k); for (let i = 0; i < n; i++) m.searchParams.append(k, '***') }
  }
  return m.toString()
}
const REDIRECT = new Set([301, 302, 303, 307, 308])

/** Gọi qua bộ chặn; theo chuyển hướng tối đa 3 lần, kiểm lại địa chỉ mỗi chặng; một đồng hồ cho cả lời gọi. Thân gom tối đa maxBytes (vượt thì truncated). */
export async function sourceFetch(url: string, init: SourceFetchInit, net: SourceNet): Promise<SourceResponse> {
  const limit = init.timeoutMs ?? SOURCE_TIMEOUT_MS
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), limit)
  let method = (init.method ?? 'GET').toUpperCase(), body = init.body
  let headers: Record<string, string> = { 'user-agent': 'aris/1.0', 'accept-encoding': 'identity' }
  for (const [k, v] of Object.entries(init.headers ?? {})) { const n = k.toLowerCase(); if (!HOP_BY_HOP.has(n)) headers[n] = v }
  const secret = (init.secretHeaders ?? []).map((x) => x.toLowerCase())
  let cur = url, hops = 0
  try {
    for (let hop = 0; ; hop++) {
      const { url: u, ip, port } = await untilAbort(checkSourceUrl(cur, net), ctl.signal)
      const r = await once(u, ip, port, method, headers, body, init.maxBytes, net, ctl.signal)
      if (r.location === undefined) return { ...r.res, url: maskUrl(u, init.secretQuery ?? []), hops }
      hops = hop + 1 // đã nhận phản hồi chuyển hướng: yêu cầu chặng này đã tới máy chủ, lỗi nào ném tiếp (Location hỏng, quá số lần...) cũng tính chặng này
      if (hop >= SOURCE_MAX_REDIRECTS) throw new SourceEgressError('TOO_MANY_REDIRECTS', SOURCE_MSG.redirects)
      let next: URL
      try { next = new URL(r.location, u) } catch { throw new SourceEgressError('BAD_URL', SOURCE_MSG.badUrl) }
      if (next.origin !== u.origin) {
        const drop = new Set([...STRIP_CROSS, ...secret])
        headers = Object.fromEntries(Object.entries(headers).filter(([k]) => !drop.has(k)))
      }
      if (r.res.status === 303 || ((r.res.status === 301 || r.res.status === 302) && method === 'POST')) {
        method = 'GET'; body = undefined
        delete headers['content-type']; delete headers['content-length']
      }
      cur = next.toString()
    }
  } catch (e) {
    const out = e instanceof SourceEgressError ? e : new SourceEgressError(ctl.signal.aborted ? 'TIMEOUT' : 'NETWORK', ctl.signal.aborted ? SOURCE_MSG.timeout : SOURCE_MSG.network)
    out.hops = hops
    throw out
  } finally {
    clearTimeout(timer)
  }
}

function once(u: URL, ip: string, port: number, method: string, headers: Record<string, string>, body: string | undefined, maxBytes: number, net: SourceNet, signal: AbortSignal):
  Promise<{ res: Omit<SourceResponse, 'url' | 'hops'>; location?: string }> {
  const host = hostOf(u)
  const sendHeaders: Record<string, string> = { ...headers, host: u.host }
  if (body !== undefined) sendHeaders['content-length'] = String(Buffer.byteLength(body))
  const opts = {
    host, port, path: `${u.pathname}${u.search}`, method, headers: sendHeaders, lookup: pinned(ip), agent: false as const, signal,
  }
  return new Promise((resolve, reject) => {
    const onRes = (res: IncomingMessage) => {
      const status = res.statusCode ?? 0
      const out: Record<string, string> = {}
      for (const [k, v] of Object.entries(res.headers)) if (v !== undefined && k !== 'set-cookie') out[k] = Array.isArray(v) ? v.join(', ') : v
      if (REDIRECT.has(status) && typeof res.headers.location === 'string') {
        // Không đọc thân của chuyển hướng: máy chủ có thể đẩy vô hạn.
        const location = res.headers.location
        res.destroy(); resolve({ res: { status, headers: out, body: Buffer.alloc(0), truncated: false }, location }); return
      }
      const chunks: Buffer[] = []
      let size = 0, truncated = false, done = false
      const finish = () => { if (done) return; done = true; resolve({ res: { status, headers: out, body: Buffer.concat(chunks), truncated } }) }
      res.on('data', (c: Buffer) => {
        if (truncated) return
        const room = maxBytes - size
        if (c.length > room) { chunks.push(c.subarray(0, room)); size = maxBytes; truncated = true; res.destroy(); finish(); return }
        chunks.push(c); size += c.length
      })
      res.on('end', finish)
      res.on('error', (e) => (truncated ? finish() : reject(e)))
      // Kết nối đóng giữa chừng mà không có 'end'/'error': báo lỗi thay vì treo.
      res.on('close', () => { if (!done && !res.complete) reject(new Error('closed')); else finish() })
    }
    const req = u.protocol === 'https:'
      ? httpsRequest({ ...opts, servername: isIP(host) ? undefined : host, ca: net.ca }, onRes)
      : httpRequest(opts, onRes)
    req.on('error', reject)
    if (body !== undefined) req.write(body)
    req.end()
  })
}

/** Gắn khoá theo kiểu đăng nhập của nguồn API; trả tên các header chứa khoá (để bỏ khi chuyển hướng khác origin). */
export function applyApiAuth(headers: Record<string, string>, url: URL, auth: { type: 'none' | 'api_key' | 'bearer' | 'basic'; in?: 'header' | 'query'; name?: string }, secret: string | null): string[] {
  if (auth.type === 'none' || !secret) return []
  if (auth.type === 'bearer') { headers.authorization = `Bearer ${secret}`; return [] }
  if (auth.type === 'basic') { headers.authorization = `Basic ${Buffer.from(secret).toString('base64')}`; return [] }
  const name = auth.name ?? 'X-Api-Key'
  if (auth.in === 'query') { url.searchParams.set(name, secret); return [] }
  headers[name.toLowerCase()] = secret
  return [name.toLowerCase()]
}
