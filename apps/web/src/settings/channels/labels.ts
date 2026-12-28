export const CHANNEL_KIND_LABEL = { telegram: 'Telegram', zalo_personal: 'Zalo cá nhân', zalo_bot: 'Zalo Bot', slack: 'Slack', lark: 'Lark', messenger: 'Messenger', instagram: 'Instagram', zalo_oa: 'Zalo OA', web_widget: 'Website', email: 'Email' } as const
/** Kênh dán token, nối (và nối lại) bằng hộp ConnectApp; Telegram có hộp riêng (6D1). */
export const isAppKind = (k: string): k is 'zalo_bot' | 'slack' | 'lark' => k === 'zalo_bot' || k === 'slack' || k === 'lark'
/** Nhãn nhỏ dưới tin người dùng nhắn từ Slack/Lark, và dòng trên thẻ duyệt của lượt đó. */
export const VIA_LABEL = { slack: 'qua Slack', lark: 'qua Lark', telegram: 'qua Telegram', zalo_bot: 'qua Zalo', zalo_personal: 'qua Zalo' } as const
export const SENT_TO_LABEL = { slack: 'Đã gửi nút duyệt sang Slack', lark: 'Đã gửi nút duyệt sang Lark', telegram: 'Đã gửi yêu cầu duyệt sang Telegram', zalo_bot: 'Đã gửi yêu cầu duyệt sang Zalo', zalo_personal: 'Đã gửi yêu cầu duyệt sang Zalo' } as const
export const CHANNEL_STATUS_LABEL = { connected: 'Đã nối', disconnected: 'Mất kết nối', kicked: 'Bị đăng xuất' } as const
type K = keyof typeof CHANNEL_KIND_LABEL
/** Dòng phụ dưới tên kênh: "Telegram" / "Zalo cá nhân · 0912 *** 456" (bản vẽ nhiều kênh Zalo). */
export const kindLine = (c: { kind: K; externalLabel: string | null }) => (c.externalLabel ? `${CHANNEL_KIND_LABEL[c.kind]} · ${c.externalLabel}` : CHANNEL_KIND_LABEL[c.kind])
/** Kênh Zalo cần quét lại: bị đăng xuất, hoặc phiên đã lưu hỏng (Mất kết nối, status_detail 'open_failed'). */
export const needsRescan = (c: { kind: K; status: keyof typeof CHANNEL_STATUS_LABEL; statusDetail?: string | null }) =>
  c.kind === 'zalo_personal' && (c.status === 'kicked' || (c.status === 'disconnected' && c.statusDetail === 'open_failed'))
/** Chấm trạng thái: Bị đăng xuất màu cảnh báo (không dùng đỏ lỗi), Mất kết nối đỏ. */
export const statusTone = (s: keyof typeof CHANNEL_STATUS_LABEL) => (s === 'connected' ? 'ok' : s === 'kicked' ? 'warn' : 'down')
/** Ô lọc kênh ở hộp thư: hai số Zalo có thể trùng tên tài khoản nên kèm số che. */
export const channelOption = (c: { name: string; externalLabel: string | null }) => (c.externalLabel ? `${c.name} · ${c.externalLabel}` : c.name)
/** Nhãn ngắn của từng kênh: tên kênh, nhưng kênh trùng tên với kênh khác thì kèm số che ("An Phát · 0912 *** 456"). */
export const channelLabels = (cs: Array<{ id: string; name: string; externalLabel: string | null }>) =>
  new Map(cs.map((c) => [c.id, cs.some((o) => o.id !== c.id && o.name === c.name) ? channelOption(c) : c.name]))

/** NC4 Email: nhà cung cấp hộp thư ở hộp "Nối Email"; help là trang hướng dẫn tạo mật khẩu ứng dụng (Khác không có). */
export const MAIL_PROVIDERS = {
  google: { label: 'Google', help: 'https://support.google.com/accounts/answer/185833' },
  zoho: { label: 'Zoho', help: 'https://www.zoho.com/mail/help/adminconsole/two-factor-authentication.html' },
  other: { label: 'Khác', help: null },
} as const
export type MailProvider = keyof typeof MAIL_PROVIDERS
/** Nối lại: nhà cung cấp đoán từ máy chủ IMAP đã lưu (Gmail, Zoho); máy chủ khác thì không có link. */
export const providerOfImap = (host: string | undefined): MailProvider => (/(^|\.)gmail\.com$|(^|\.)googlemail\.com$/i.test(host ?? '') ? 'google' : /(^|\.)zoho\.[a-z.]+$/i.test(host ?? '') ? 'zoho' : 'other')
