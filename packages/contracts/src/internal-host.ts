import { BlockList, isIP } from 'node:net'

const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost'])

/** Địa chỉ nghe của các cổng nội bộ giữa api, runtime, channels (ARIS_INTERNAL_HOST). Nghe ngoài loopback thì khoá nội bộ phải đủ dài. */
export function internalHost(src: Record<string, string | undefined> = process.env): string {
  const host = src.ARIS_INTERNAL_HOST || '127.0.0.1'
  if (!LOOPBACK.has(host) && (src.ARIS_INTERNAL_SECRET ?? '').length < 32) throw new Error('ARIS_INTERNAL_HOST nghe ngoài loopback thì ARIS_INTERNAL_SECRET phải dài ít nhất 32 ký tự')
  return host
}

/**
 * Có tin X-Forwarded-For của kết nối này không. Cần ARIS_TRUST_PROXY=1; đặt thêm ARIS_TRUSTED_PROXY_CIDR (dải của proxy)
 * thì socket phải nằm trong dải, để máy khác ở mạng nội bộ (runner) không tự khai IP.
 */
export function trustsForwarded(addr: string | undefined, src: Record<string, string | undefined> = process.env): boolean {
  if (src.ARIS_TRUST_PROXY !== '1') return false
  const cidr = src.ARIS_TRUSTED_PROXY_CIDR
  if (!cidr) return true
  if (!addr || !isIP(addr)) return false
  const [net, bits] = cidr.split('/')
  const list = new BlockList()
  list.addSubnet(net!, Number(bits), 'ipv4')
  return list.check(addr, isIP(addr) === 6 ? 'ipv6' : 'ipv4')
}
