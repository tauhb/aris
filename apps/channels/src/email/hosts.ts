// NC4 Kênh Email: máy chủ thư dựng sẵn (Google, Zoho theo vùng) và chặn máy chủ nội bộ (SSRF).
import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { isBlockedIp } from '@aris/contracts/model-egress'
import type { MailHost } from '@aris/db'
import { InternalError } from '../internal.ts'

export type ZohoRegion = 'com' | 'eu' | 'in'
export const zohoHosts = (region: ZohoRegion): { imap: MailHost; smtp: MailHost } => ({
  imap: { host: `imap.zoho.${region}`, port: 993, secure: 'tls' },
  smtp: { host: `smtp.zoho.${region}`, port: 465, secure: 'tls' },
})

export const PROVIDERS: Record<'google' | 'zoho', { imap: MailHost; smtp: MailHost; help: string }> = {
  google: {
    imap: { host: 'imap.gmail.com', port: 993, secure: 'tls' },
    smtp: { host: 'smtp.gmail.com', port: 465, secure: 'tls' },
    help: 'Bật xác minh 2 bước cho tài khoản Google, tạo Mật khẩu ứng dụng rồi dán vào đây (không dùng mật khẩu đăng nhập Gmail).',
  },
  zoho: { ...zohoHosts('com'), help: 'Bật IMAP trong Zoho Mail, tạo Mật khẩu ứng dụng rồi dán vào đây. Chọn đúng vùng dữ liệu của tài khoản (com, eu, in).' },
}

const REJECTED = () => new InternalError('APP_REJECTED', 'Máy chủ thư không hợp lệ')

/**
 * Phân giải host một lần, từ chối nếu có IP riêng/loopback/link-local (cùng bộ kiểm `isBlockedIp` với đường ra của mô hình/nguồn)
 * và trả IP để nối thẳng (chống DNS đổi đáp án giữa lúc kiểm và lúc nối). `allowPrivate`: môi trường dev/test, trả nguyên host.
 */
export async function resolvePublicHost(host: string, allowPrivate: boolean): Promise<string> {
  if (allowPrivate) return host
  const h = host.trim().replace(/^\[|\]$/g, '')
  if (!h) throw REJECTED()
  let ips: string[]
  if (isIP(h)) ips = [h]
  else {
    try { ips = (await lookup(h, { all: true })).map((a) => a.address) } catch { throw REJECTED() }
  }
  if (ips.length === 0 || ips.some(isBlockedIp)) throw REJECTED()
  return ips[0]!
}

/** Từ chối host phân giải ra IP riêng/loopback/link-local. `allowPrivate`: môi trường dev/test. */
export async function assertPublicHost(host: string, allowPrivate: boolean): Promise<void> {
  await resolvePublicHost(host, allowPrivate)
}
