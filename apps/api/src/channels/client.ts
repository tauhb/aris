import type { WidgetConfig } from '@aris/contracts/widget'
import type { ConnectEmailT, OAuthConnectResultT, OAuthPageT, OAuthPopupResult, ReconnectEmailT, ZaloLoginT } from '@aris/contracts/channels'

export type ZaloStartP = { ownerId: string } & ({ orgId: string; spaceId: string; botId: string } | { channelId: string })

/** Nối Zalo Bot, Slack, Lark (GĐ 6E1): mới (orgId, spaceId, botId) hoặc nối lại (channelId, chỉ người nối). Token chỉ đi qua. */
export type ConnectAppP = { ownerId: string; orgId?: string; spaceId?: string; botId?: string; channelId?: string } & (
  | { kind: 'zalo_bot'; token: string }
  | { kind: 'slack'; botToken: string; appToken: string }
  | { kind: 'lark'; appId: string; appSecret: string; domain: 'lark' | 'feishu' }
)

/** GĐ 6E2: bắt đầu nối bằng đăng nhập: mới (botId) hoặc nối lại (channelId, chỉ người nối). userId luôn từ phiên aris. */
export type OAuthStartP = { provider: 'meta' | 'zalo'; userId: string; orgId: string; spaceId: string; botId?: string; channelId?: string }
export type OAuthDone = Exclude<OAuthPopupResult, { status: 'error' }>

/** NC4 Email: nối mới (orgId, spaceId, ownerId, botId do API đặt) hoặc nối lại. Mật khẩu chỉ đi qua. */
export type ConnectEmailP = Omit<ConnectEmailT, 'botId'> & { orgId: string; spaceId: string; ownerId: string; botId: string }

export interface ChannelsClient {
  connectEmail(p: ConnectEmailP): Promise<{ channelId: string }>
  reconnectEmail(p: ReconnectEmailT): Promise<void>
  connectApp(p: ConnectAppP): Promise<{ channelId: string }>
  connectTelegram(p: { orgId: string; spaceId: string; ownerId: string; botId: string; token: string }): Promise<{ channelId: string }>
  reconnect(p: { channelId: string; token?: string }): Promise<void>
  /** NC8a: kênh website chat widget. actorId luôn từ phiên aris; chỉ người nối sửa được. */
  widgetConnect(p: { orgId: string; spaceId: string; ownerId: string; botId: string; name: string; origins: string[] }): Promise<{ channelId: string; publicKey: string }>
  widgetUpdate(p: { channelId: string; actorId: string; widget?: WidgetConfig; origins?: string[] }): Promise<void>
  widgetRotate(p: { channelId: string; actorId: string }): Promise<{ publicKey: string }>
  remove(p: { channelId: string }): Promise<void>
  leave(p: { threadId: string }): Promise<void>
  /** Nhắc hàng đợi gửi ngay (best-effort; worker vẫn tự quét mỗi giây). */
  kick(): Promise<void>
  /** Chờ tới khi có mã QR đầu tiên (tối đa ~20 giây). */
  zaloStart(p: ZaloStartP): Promise<{ loginId: string; login: ZaloLoginT }>
  zaloStatus(p: { loginId: string; userId: string }): Promise<ZaloLoginT>
  zaloCancel(p: { loginId: string; userId: string }): Promise<void>
  /** GĐ 6E2: app Meta/Zalo đã cấu hình ở apps/channels chưa (secret không rời apps/channels). */
  oauthProviders(): Promise<{ meta: boolean; zalo: boolean }>
  oauthStart(p: OAuthStartP): Promise<{ url: string }>
  /** code/state chỉ đi qua, không lưu, không log. */
  oauthCallback(p: { provider: 'meta' | 'zalo'; userId: string; state: string; code?: string }): Promise<OAuthDone>
  oauthPages(p: { oauthId: string; userId: string }): Promise<OAuthPageT[]>
  oauthConnect(p: { oauthId: string; userId: string; pages: string[]; instagram: string[] }): Promise<OAuthConnectResultT>
  /** GĐ 6E3: vừa bật "Mọi tin" ở phòng Thành viên — bot nhắn câu báo vào nhóm. */
  roomListenOn(p: { roomId: string }): Promise<void>
  /** GĐ 6E3: phòng Thành viên vừa mất chủ phòng (tắt Phòng ở bot chính) — báo người nối kênh bot chính mới. */
  /** declined: chủ phòng tự từ chối (kiểu báo room_owner_declined). */
  roomOwnerCleared(p: { roomId: string; declined?: boolean }): Promise<void>
}

/** field (kênh email): khối nhập bị từ chối ('imap' | 'smtp' | 'password' | null), đi nguyên tới web. */
export class ChannelsError extends Error { constructor(public code: string, message: string, public field?: 'imap' | 'smtp' | 'password' | null) { super(message) } }

/**
 * Hạn chờ mỗi lời gọi nội bộ. Nối và nối lại gọi Telegram hai lần nối tiếp (getMe rồi setWebhook, mỗi lần adapter chờ tới 20 giây)
 * cộng ghi DB, nên cần 60 giây: 45 giây cũ có thể cắt giữa chừng khi kênh đã được lưu và webhook đã đặt. Phần khác giữ 45 giây.
 */
export function channelsTimeoutMs(path: string): number {
  if (path === '/internal/telegram/connect' || path === '/internal/channels/reconnect' || path === '/internal/channels/connect') return 60_000
  // Email: kiểm IMAP rồi SMTP, mỗi bước tối đa 20 giây.
  if (path === '/internal/email/connect' || path === '/internal/email/reconnect') return 60_000
  // GĐ 6E2: đổi mã + gọi Graph/Zalo nối tiếp.
  if (path === '/internal/oauth/callback' || path === '/internal/oauth/connect') return 60_000
  if (path === '/internal/zalo/login/start') return 30_000
  if (path === '/internal/zalo/login/status' || path === '/internal/zalo/login/cancel') return 10_000
  return 45_000
}

/** Token đi trong thân request nội bộ, không bao giờ ghi log; lỗi chỉ mang mã và câu tiếng Việt của apps/channels. */
export function httpChannelsClient(baseUrl: string, secret: string): ChannelsClient {
  const call = async <T>(path: string, body: unknown): Promise<T> => {
    let res: Response
    try {
      res = await fetch(`${baseUrl}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-aris-internal': secret }, body: JSON.stringify(body), signal: AbortSignal.timeout(channelsTimeoutMs(path)) })
    } catch { throw new ChannelsError('UNAVAILABLE', 'Máy chủ kênh chưa chạy, thử lại sau') }
    const j = await res.json().catch(() => ({})) as { code?: string; message?: string; field?: 'imap' | 'smtp' | 'password' | null }
    if (!res.ok) throw new ChannelsError(j.code ?? 'INTERNAL', j.message ?? 'Lỗi máy chủ kênh', j.field)
    return j as T
  }
  return {
    connectApp: (p) => call('/internal/channels/connect', p),
    connectEmail: (p) => call('/internal/email/connect', p),
    reconnectEmail: async (p) => { await call('/internal/email/reconnect', p) },
    connectTelegram: (p) => call('/internal/telegram/connect', p),
    reconnect: async (p) => { await call('/internal/channels/reconnect', p) },
    widgetConnect: (p) => call('/internal/widget/connect', p),
    widgetUpdate: async (p) => { await call('/internal/widget/update', p) },
    widgetRotate: (p) => call('/internal/widget/rotate', p),
    remove: async (p) => { await call('/internal/channels/remove', p) },
    leave: async (p) => { await call('/internal/threads/leave', p) },
    zaloStart: (p) => call('/internal/zalo/login/start', p),
    zaloStatus: (p) => call('/internal/zalo/login/status', p),
    zaloCancel: async (p) => { await call('/internal/zalo/login/cancel', p) },
    oauthProviders: () => call('/internal/oauth/providers', {}),
    oauthStart: (p) => call('/internal/oauth/start', p),
    oauthCallback: (p) => call('/internal/oauth/callback', p),
    oauthPages: (p) => call('/internal/oauth/pages', p),
    oauthConnect: (p) => call('/internal/oauth/connect', p),
    roomListenOn: async (p) => { await call('/internal/rooms/listen-on', p) },
    roomOwnerCleared: async (p) => { await call('/internal/rooms/owner-cleared', p) },
    kick: async () => { await call('/internal/outbox/kick', {}).catch(() => {}) },
  }
}
