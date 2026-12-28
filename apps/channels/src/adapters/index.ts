import { openChannelCredential, type ChannelRow } from '@aris/db'
import { TelegramAdapter } from './telegram.ts'
import { SlackAdapter } from './slack.ts'
import { LarkAdapter } from './lark.ts'
import type { LarkClient, LarkCreds } from '../lark/client.ts'
import { ZaloBotAdapter } from './zalo-bot.ts'
import { MetaAdapter } from './meta.ts'
import { ZaloOaAdapter } from './zalo-oa.ts'
import { WebWidgetAdapter } from './web-widget.ts'
import { EmailAdapter } from './email.ts'
import type { ZaloTokenSource } from '../zalo-oa/tokens.ts'
import type { ChannelAdapter, ChannelKind, ZaloLive } from './types.ts'
import { detachedZalo } from './zalo-personal.ts'
import type { ChannelCredential } from '@aris/db'
import type { LiveKind, LiveSet } from '../live/hub.ts'

export interface Adapters {
  /** `start()` của bộ nối Telegram không cần sink (webhook), nên tham số tuỳ chọn ở kiểu trả về cụ thể. */
  telegram(o: { token: string; webhookUrl?: string; webhookSecret?: string }): TelegramAdapter
  /** Bộ nối Zalo Bot cho luồng nối/nối lại (kiểm token, đặt webhook). */
  zaloBot(o: { token: string; webhookUrl?: string; webhookSecret?: string }): ZaloBotAdapter
  /** Bộ nối Slack cho luồng nối/nối lại (kiểm hai token). */
  slack(o: { botToken: string; appToken: string }): SlackAdapter
  /** Bộ nối Lark cho luồng nối/nối lại (kiểm App ID/App Secret, Bot đã bật). */
  lark(o: LarkCreds): LarkAdapter
  /** Bộ nối Email cho luồng nối/nối lại (kiểm IMAP + SMTP bằng credential chưa lưu). */
  email(cred: CredOf<'email'>): EmailAdapter
  /** Bộ nối của một kênh đã lưu, mở credential trong bộ nhớ (không giữ lại). Điều phối theo `cred.kind`;
   *  kind chưa có bộ nối thì ném lỗi rõ. Zalo cá nhân: bộ nối do ZaloManager giữ (`zalo`), phiên mới do ZaloManager ghi lại. */
  forChannel(ch: ChannelRow): ChannelAdapter
}

/** live: kênh đang giữ kết nối theo loại (LiveHub của Slack/Lark…), cho FACTORIES của các loại giữ kết nối. */
/** linkFor: dựng link tệp tạm (Zalo Bot, Messenger, Instagram nhận tệp bằng URL công khai). long: link dài hạn (chữ kèm link, người nhận bấm sau). */
type LinkFor = (p: { channelId: string; orgId: string; fileId: string; long?: boolean }) => Promise<string>
type Ctx = { publicUrl: string; apiUrl: string; zaloBotApiUrl?: string; slackApiUrl?: string; metaGraphUrl?: string; metaAppSecret?: string; lark?: () => LarkClient; fetch?: typeof fetch; zalo?: () => ZaloLive | null; live?: (kind: LiveKind) => LiveSet | null; linkFor?: LinkFor; zaloOa?: ZaloOaCtx; mailAllowPrivate?: boolean }
/** Zalo OA: gốc OA API + nguồn mã truy cập theo kênh (ZaloOaTokens, làm mới có khoá). */
type ZaloOaCtx = { apiUrl: string; tokens(channelId: string): ZaloTokenSource }
type CredOf<K extends ChannelKind> = Extract<ChannelCredential, { kind: K }>
/** Bảng ánh xạ kind -> hàm dựng bộ nối. */
const FACTORIES: Partial<{ [K in ChannelKind]: (c: CredOf<K>, ch: ChannelRow, ctx: Ctx) => ChannelAdapter }> = {
  telegram: (c, ch, ctx) => new TelegramAdapter({
    token: c.token, webhookUrl: `${ctx.publicUrl}/hook/telegram/${ch.id}`, webhookSecret: c.webhookSecret, apiUrl: ctx.apiUrl, ...(ctx.fetch ? { fetch: ctx.fetch } : {}),
  }),
  // Zalo cá nhân: kết nối do ZaloManager giữ; không giữ ở đây thì bộ nối "tách rời" (gửi báo lỗi tạm, stop nhả kênh).
  zalo_personal: (_c, ch, ctx) => ctx.zalo?.()?.adapter(ch.id) ?? detachedZalo(ch.id, ctx.zalo?.() ?? null),
  zalo_bot: (c, ch, ctx) => {
    if (!ctx.zaloBotApiUrl) throw new Error('thiếu zaloBotApiUrl')
    const linkFor = ctx.linkFor
    return new ZaloBotAdapter({ token: c.token, apiUrl: ctx.zaloBotApiUrl, webhookUrl: `${ctx.publicUrl}/hook/zalo-bot/${ch.id}`, webhookSecret: c.webhookSecret,
      ...(ctx.fetch ? { fetch: ctx.fetch } : {}), ...(linkFor ? { linkFor: (fileId: string) => linkFor({ channelId: ch.id, orgId: ch.orgId, fileId }) } : {}) })
  },
  // Slack: gửi bằng Web API ở mọi tiến trình; nhận tin do LiveHub Slack giữ. stop() nhả kênh ở hub (nếu tiến trình này giữ).
  slack: (c, ch, ctx) => {
    if (!ctx.slackApiUrl) throw new Error('thiếu slackApiUrl')
    return new SlackAdapter({ channelId: ch.id, botToken: c.botToken, appToken: c.appToken, apiUrl: ctx.slackApiUrl, teamId: (ch.externalRef ?? '').split(':')[0] ?? '', ...(ctx.fetch ? { fetch: ctx.fetch } : {}), live: ctx.live?.('slack') ?? null })
  },
  // Lark: gửi bằng Open API ở mọi tiến trình; nhận tin do LiveHub Lark giữ. stop() nhả kênh ở hub (nếu tiến trình này giữ).
  lark: (c, ch, ctx) => {
    if (!ctx.lark) throw new Error('thiếu LarkClient')
    return new LarkAdapter({ channelId: ch.id, client: ctx.lark(), creds: { appId: c.appId, appSecret: c.appSecret, domain: c.domain }, live: ctx.live?.('lark') ?? null })
  },
  // Messenger/Instagram (GĐ 6E2): gửi bằng token Page; nhận qua webhook /hook/meta.
  messenger: (c, ch, ctx) => metaAdapter('messenger', c.pageId, c.pageToken, ch, ctx),
  instagram: (c, ch, ctx) => metaAdapter('instagram', c.pageId, c.pageToken, ch, ctx),
  // Website chat widget (NC8a): không có credential dùng để gửi; tin đi qua channel_message và SSE.
  web_widget: (_c, ch) => new WebWidgetAdapter(ch),
  // Email (NC4): gửi bằng SMTP; nhận thư do LiveHub email giữ. allowPrivate chỉ bật ở dev/test (máy chủ thư giả trên vòng lặp cục bộ).
  email: (c, ch, ctx) => new EmailAdapter({ channelId: ch.id, cred: c, allowPrivate: ctx.mailAllowPrivate === true }),
  // Zalo OA (GĐ 6E2): mã truy cập lấy qua ZaloOaTokens (làm mới có khoá); nhận tin qua webhook /hook/zalo-oa.
  zalo_oa: (c, ch, ctx) => {
    if (!ctx.zaloOa) throw new Error('thiếu cấu hình Zalo OA')
    const linkFor = ctx.linkFor
    return new ZaloOaAdapter({ oaId: c.oaId, apiUrl: ctx.zaloOa.apiUrl, tokens: ctx.zaloOa.tokens(ch.id),
      ...(linkFor ? { linkFor: (fileId: string, o?: { long?: boolean }) => linkFor({ channelId: ch.id, orgId: ch.orgId, fileId, ...(o?.long ? { long: true } : {}) }) } : {}) })
  },
}

function metaAdapter(kind: 'messenger' | 'instagram', pageId: string, pageToken: string, ch: ChannelRow, ctx: Ctx): MetaAdapter {
  if (!ctx.metaGraphUrl) throw new Error('thiếu metaGraphUrl')
  const linkFor = ctx.linkFor
  return new MetaAdapter({ kind, pageId, pageToken, graphUrl: ctx.metaGraphUrl, ...(ctx.metaAppSecret ? { appSecret: ctx.metaAppSecret } : {}),
    ...(linkFor ? { linkFor: (fileId: string, o?: { long?: boolean }) => linkFor({ channelId: ch.id, orgId: ch.orgId, fileId, ...(o?.long ? { long: true } : {}) }) } : {}) })
}

export function makeAdapters(o: {
  master: Buffer; telegramApiUrl: string; publicUrl: string; fetch?: typeof fetch; zalo?: () => ZaloLive | null; live?: (kind: LiveKind) => LiveSet | null
  /** Gốc Zalo Bot API; thiếu thì kênh Zalo Bot không dựng được bộ nối (không bao giờ tự gọi API thật). */
  zaloBotApiUrl?: string; linkFor?: LinkFor
  /** Gốc Slack Web API; thiếu thì kênh Slack không dựng được bộ nối (không bao giờ tự gọi API thật). */
  slackApiUrl?: string
  /** Gốc Graph API (Messenger/Instagram); thiếu thì hai loại kênh này không dựng được bộ nối. */
  metaGraphUrl?: string
  /** Secret app Meta: lời gọi Graph của bộ nối kèm appsecret_proof. */
  metaAppSecret?: string
  /** Zalo OA: gốc OA API và nguồn mã theo kênh; thiếu thì kênh Zalo OA không dựng được bộ nối. */
  zaloOa?: ZaloOaCtx
  /** LarkClient (bản thật larkSdkClient, test FakeLark); thiếu thì kênh Lark không dựng được bộ nối. */
  lark?: () => LarkClient
  /** Email: cho phép máy chủ thư nội bộ/vòng lặp (ARIS_MAIL_ALLOW_PRIVATE, chỉ dev/test). */
  mailAllowPrivate?: boolean
}): Adapters {
  const telegram = (p: { token: string; webhookUrl?: string; webhookSecret?: string }) => new TelegramAdapter({ ...p, apiUrl: o.telegramApiUrl, ...(o.fetch ? { fetch: o.fetch } : {}) })
  const zaloBot = (p: { token: string; webhookUrl?: string; webhookSecret?: string }) => {
    if (!o.zaloBotApiUrl) throw new Error('thiếu zaloBotApiUrl')
    return new ZaloBotAdapter({ ...p, apiUrl: o.zaloBotApiUrl, ...(o.fetch ? { fetch: o.fetch } : {}) })
  }
  const slack = (p: { botToken: string; appToken: string }) => {
    if (!o.slackApiUrl) throw new Error('thiếu slackApiUrl')
    return new SlackAdapter({ ...p, apiUrl: o.slackApiUrl, ...(o.fetch ? { fetch: o.fetch } : {}) })
  }
  const lark = (p: LarkCreds) => {
    if (!o.lark) throw new Error('thiếu LarkClient')
    return new LarkAdapter({ client: o.lark(), creds: p })
  }
  return {
    telegram, zaloBot, slack, lark,
    email: (cred) => new EmailAdapter({ channelId: 'verify', cred, allowPrivate: o.mailAllowPrivate === true }),
    forChannel(ch) {
      const cred = openChannelCredential(o.master, ch)
      const make = FACTORIES[cred.kind] as ((c: ChannelCredential, ch: ChannelRow, ctx: Ctx) => ChannelAdapter) | undefined
      if (!make) throw new Error(`chưa có bộ nối cho kênh loại ${cred.kind}`)
      return make(cred, ch, { publicUrl: o.publicUrl, apiUrl: o.telegramApiUrl, ...(o.zaloBotApiUrl ? { zaloBotApiUrl: o.zaloBotApiUrl } : {}), ...(o.slackApiUrl ? { slackApiUrl: o.slackApiUrl } : {}), ...(o.metaGraphUrl ? { metaGraphUrl: o.metaGraphUrl } : {}), ...(o.metaAppSecret ? { metaAppSecret: o.metaAppSecret } : {}), ...(o.lark ? { lark: o.lark } : {}), ...(o.fetch ? { fetch: o.fetch } : {}),
        ...(o.zalo ? { zalo: o.zalo } : {}), ...(o.live ? { live: o.live } : {}), ...(o.linkFor ? { linkFor: o.linkFor } : {}), ...(o.zaloOa ? { zaloOa: o.zaloOa } : {}), ...(o.mailAllowPrivate ? { mailAllowPrivate: true } : {}) })
    },
  }
}
export type { InboundSink, ZaloLive } from './types.ts'
