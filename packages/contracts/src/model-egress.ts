import { lookup as dnsLookup } from 'node:dns/promises'
import { BlockList, isIP, type LookupFunction } from 'node:net'
import { Agent, fetch as undiciFetch, type RequestInit, type Response } from 'undici'

/** Giữ cùng danh sách với aris-egress (machines/egress/policy.go). */
export const BLOCKED_CIDRS = [
  '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16',
  '127.0.0.0/8', '169.254.0.0/16', '100.64.0.0/10', '0.0.0.0/8',
  '192.0.0.0/24', '192.0.2.0/24', '192.88.99.0/24', '198.18.0.0/15', '198.51.100.0/24', '203.0.113.0/24',
  '168.63.129.16/32', '224.0.0.0/4', '240.0.0.0/4',
  '::1/128', 'fc00::/7', 'fe80::/10', '::/96', '64:ff9b::/96', '2002::/16', 'ff00::/8',
  'fec0::/10', '2001::/32', '64:ff9b:1::/48', '100::/64', '::ffff:0:0:0/96',
]
const blocked = new BlockList()
for (const c of BLOCKED_CIDRS) {
  const [net, bits] = c.split('/') as [string, string]
  blocked.addSubnet(net, Number(bits), isIP(net) === 6 ? 'ipv6' : 'ipv4')
}

export function isBlockedIp(ip: string): boolean {
  const v = isIP(ip)
  if (!v) return true
  // IPv6 ánh xạ IPv4 (::ffff:10.0.0.1) kiểm theo IPv4.
  const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)
  if (m) return blocked.check(m[1]!, 'ipv4')
  return blocked.check(ip, v === 6 ? 'ipv6' : 'ipv4')
}

export const MODEL_EGRESS_DENIED = 'Địa chỉ này không được phép. Chỉ nhận địa chỉ https công khai, cổng 443.'
export class ModelEgressDenied extends Error {
  constructor() { super(MODEL_EGRESS_DENIED); this.name = 'ModelEgressDenied' }
}

/** `internalHosts`: `host:port` người vận hành mở (ARIS_MODEL_INTERNAL_HOSTS). Dạng `host:*` chỉ do ARIS_DEV_MODEL_ANY_PORT_HOSTS tạo ra, và chỉ stack dev và test đặt biến đó. */
export interface ModelEgressPolicy {
  internalHosts: string[]
  /** Chỉ test đặt: DNS giả và lời gọi giả cho tên miền thật. */
  lookup?: (host: string) => Promise<string[]>; fetch?: (url: string, init: RequestInit) => Promise<Response>
}

const list = (v: string | undefined) => (v ?? '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean)

export function modelEgressFromEnv(src: Record<string, string | undefined> = process.env): ModelEgressPolicy {
  const hosts = list(src.ARIS_MODEL_INTERNAL_HOSTS)
  // `host:*` mở mọi cổng của host, quá rộng cho máy chủ thật: khai báo đúng cổng, hoặc dùng biến dev nếu là stack dev.
  if (hosts.some((h) => h.endsWith(':*'))) throw new Error('ARIS_MODEL_INTERNAL_HOSTS chỉ nhận dạng host:cổng, không nhận host:*')
  return { internalHosts: [...hosts, ...list(src.ARIS_DEV_MODEL_ANY_PORT_HOSTS).map((h) => `${h}:*`)] }
}

const portOf = (u: URL) => u.port || (u.protocol === 'https:' ? '443' : '80')
const hostOf = (u: URL) => u.hostname.replace(/^\[|\]$/g, '').toLowerCase()

export function isInternalAllowed(u: URL, p: ModelEgressPolicy): boolean {
  return p.internalHosts.includes(`${hostOf(u)}:${portOf(u)}`) || p.internalHosts.includes(`${hostOf(u)}:*`)
}

/** Kiểm dạng URL, không gọi mạng. Dùng cả lúc nhập lẫn lúc gọi, vì dòng cũ trong DB có thể sai. */
export function validateModelUrl(raw: string, p: ModelEgressPolicy): URL {
  let u: URL
  try { u = new URL(raw) } catch { throw new ModelEgressDenied() }
  // `?` hay `#` để trống vẫn nuốt phần đường dẫn nối phía sau, nên kiểm trên chuỗi gốc.
  if (raw.includes('?') || raw.includes('#') || u.username || u.password) throw new ModelEgressDenied()
  if (isInternalAllowed(u, p)) {
    if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new ModelEgressDenied()
    return u
  }
  if (u.protocol !== 'https:' || portOf(u) !== '443') throw new ModelEgressDenied()
  const host = hostOf(u)
  if (isIP(host) ? isBlockedIp(host) : host === 'localhost' || host.endsWith('.localhost')) throw new ModelEgressDenied()
  return u
}

/** Kiểm mọi IP đúng lúc nối: đổi DNS giữa chừng không qua được, và nối đúng IP đã kiểm. */
export function checkedLookup(resolve: (host: string) => Promise<string[]> = async (h) => (await dnsLookup(h, { all: true })).map((a) => a.address)): LookupFunction {
  return (host, options, cb) => {
    const done = cb as unknown as (e: Error | null, a?: unknown, f?: number) => void
    resolve(host).then((ips) => {
      if (!ips.length || ips.some(isBlockedIp)) throw new ModelEgressDenied()
      if ((options as { all?: boolean }).all) done(null, ips.map((address) => ({ address, family: isIP(address) })))
      else done(null, ips[0], isIP(ips[0]!))
    }).catch((e: Error) => done(e))
  }
}

const plainAgent = new Agent()
const guardedAgents = new WeakMap<ModelEgressPolicy, Agent>()
function guardedAgent(p: ModelEgressPolicy): Agent {
  let a = guardedAgents.get(p)
  if (!a) { a = new Agent({ connect: { lookup: checkedLookup(p.lookup) } }); guardedAgents.set(p, a) }
  return a
}

function deniedInChain(e: unknown): boolean {
  for (let c = e as { cause?: unknown } | undefined, i = 0; c && i < 6; c = c.cause as typeof c, i++) if (c instanceof ModelEgressDenied) return true
  return false
}

/** Mọi lời gọi tới base_url của nhà cung cấp đi qua đây. Không theo redirect: 3xx là lỗi. `search`: chuỗi query do mã aris đặt, không nằm trong URL người dùng nhập. */
export async function modelFetch(url: string, init: RequestInit, p: ModelEgressPolicy, search?: string): Promise<Response> {
  const u = validateModelUrl(url, p)
  try {
    const res = await (p.fetch ?? undiciFetch)(search ? `${url}?${search}` : url, { ...init, redirect: 'manual', dispatcher: isInternalAllowed(u, p) ? plainAgent : guardedAgent(p) })
    if (res.status >= 300 && res.status < 400) { await res.body?.cancel(); throw new ModelEgressDenied() }
    return res
  } catch (e) {
    throw deniedInChain(e) ? new ModelEgressDenied() : e
  }
}

/** Đọc JSON có giới hạn dung lượng: endpoint là URL người dùng nhập. */
export async function readJsonLimited<T>(res: Response, maxBytes = 4 * 1024 * 1024): Promise<T> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const c of res.body ?? []) {
    size += (c as Uint8Array).length
    if (size > maxBytes) throw new Error('phản hồi quá lớn')
    chunks.push(Buffer.from(c as Uint8Array))
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as T
}
