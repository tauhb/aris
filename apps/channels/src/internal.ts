import { randomBytes, randomUUID } from 'node:crypto'
import { and, eq, inArray, isNotNull } from 'drizzle-orm'
import { deleteGuestThreads, openChannelCredential, schema, sealChannelCredential, type ChannelCredential, type GuestThreadRef } from '@aris/db'
import { CARE } from '@aris/contracts/channels'
import { WidgetConfigZ, defaultWidgetConfig, originPatternOk, WIDGET_BATCH_SEC, type WidgetConfig } from '@aris/contracts/widget'
import { SendError } from './adapters/types.ts'
import { MailBoxError } from './email/imap.ts'
import { assertPublicHost, PROVIDERS, zohoHosts } from './email/hosts.ts'
import type { MailHost } from '@aris/db'
import { SLACK_HINTS, SlackError } from './slack/api.ts'
import { asLarkError, LARK_SDK_APP_ID } from './lark/client.ts'
import type { Deps } from './deps.ts'
import { loadChannel } from './store.ts'
import { roomOwnerCleared } from './member/room.ts'
import { exitRoom, retryConflict } from './rooms/ingest.ts'
import { metaGraph } from './oauth/meta.ts'

/** APP_REJECTED: nền tảng từ chối thông tin nối (token sai…); thông điệp tiếng Việt cụ thể của bộ nối, đi nguyên về web. */
export type InternalCode = 'BAD_TOKEN' | 'DUPLICATE' | 'WEBHOOK' | 'UPSTREAM' | 'OTHER_BOT' | 'NOT_FOUND' | 'BAD_REQUEST' | 'BUSY' | 'TRY_LATER' | 'APP_REJECTED'
  | 'NOT_CONFIGURED' | 'BAD_STATE' | 'NO_PAGES' | 'OTHER_PAGE' | 'BAD_ORIGIN' | 'FORBIDDEN'
/** field (kênh email): khối nhập bị từ chối, để web viền đúng khối ('imap' | 'smtp' | 'password'; null: không thuộc khối nào). */
export type InternalField = 'imap' | 'smtp' | 'password' | null
export class InternalError extends Error { constructor(public code: InternalCode, message: string, public field?: InternalField) { super(message) } }
const hookUrl = (d: Deps, id: string) => `${d.env.publicUrl}/hook/telegram/${id}`
/** base64url: đúng bộ ký tự Telegram nhận cho secret_token ([A-Za-z0-9_-], 43 ký tự). */
const newSecret = () => randomBytes(32).toString('base64url')
/** Vi phạm chỉ mục duy nhất (23505), kể cả khi drizzle bọc lỗi pg trong `cause`. */
export const isUnique = (e: unknown) => (e as { code?: string }).code === '23505' || (e as { cause?: { code?: string } }).cause?.code === '23505'

async function verifyToken(d: Deps, token: string) {
  // `telegram({token})` ném SendError auth đồng bộ khi token sai định dạng: nằm trong try.
  try { return await d.adapters.telegram({ token }).verify() } catch (e) {
    if (e instanceof SendError && e.code === 'auth') throw new InternalError('BAD_TOKEN', 'Token không đúng')
    throw new InternalError('UPSTREAM', 'Chưa gọi được Telegram, thử lại sau')
  }
}

/** API đã kiểm quyền (thành viên space, quyền sửa bot, bot không phải CLI). Ở đây: kiểm token, lưu mã hoá, đặt webhook. */
export async function connectTelegram(d: Deps, p: { orgId: string; spaceId: string; ownerId: string; botId: string; token: string }): Promise<{ channelId: string }> {
  const me = await verifyToken(d, p.token)
  const [dup] = await d.sys.select({ id: schema.channel.id }).from(schema.channel).where(and(eq(schema.channel.kind, 'telegram'), eq(schema.channel.externalRef, me.externalRef)))
  if (dup) throw new InternalError('DUPLICATE', 'Bot này đã được nối ở aris')
  const id = randomUUID(), webhookSecret = newSecret()
  try {
    await d.sys.insert(schema.channel).values({
      id, orgId: p.orgId, spaceId: p.spaceId, ownerId: p.ownerId, kind: 'telegram', name: me.name, defaultBotId: p.botId, autoReplyStrangers: true, hoursFrom: CARE.defaultFrom, hoursTo: CARE.defaultTo,
      credential: sealChannelCredential(d.master, id, { kind: 'telegram', token: p.token, webhookSecret }), externalRef: me.externalRef, status: 'connected',
    })
  } catch (e) {
    // Hai lần nối cùng lúc: chỉ mục duy nhất (kind, external_ref) chặn lần sau.
    if (isUnique(e)) throw new InternalError('DUPLICATE', 'Bot này đã được nối ở aris')
    throw e
  }
  try { await d.adapters.telegram({ token: p.token, webhookUrl: hookUrl(d, id), webhookSecret }).start() } catch {
    await d.sys.delete(schema.channel).where(eq(schema.channel.id, id))
    throw new InternalError('WEBHOOK', 'Telegram không nhận địa chỉ webhook')
  }
  return { channelId: id }
}

/** Nối lại: token mới (phải cùng bot) hoặc token đã lưu; luôn sinh secret mới. */
export async function reconnectChannel(d: Deps, p: { channelId: string; token?: string }): Promise<void> {
  const ch = await loadChannel(d.sys, p.channelId)
  if (!ch || ch.kind !== 'telegram') throw new InternalError('NOT_FOUND', 'Không có kênh này')
  const cur = openChannelCredential(d.master, ch)
  const token = p.token ?? (cur.kind === 'telegram' ? cur.token : '')
  const me = await verifyToken(d, token)
  if (me.externalRef !== ch.externalRef) throw new InternalError('OTHER_BOT', 'Token này của bot khác')
  const webhookSecret = newSecret()
  // Lưu secret mới trước khi đặt webhook: Telegram bắt đầu gửi secret mới ngay khi setWebhook xong.
  const prev = { credential: ch.credential, status: ch.status, statusDetail: ch.statusDetail, name: ch.name, grantedScopes: ch.grantedScopes }
  await d.sys.update(schema.channel).set({ credential: sealChannelCredential(d.master, ch.id, { kind: 'telegram', token, webhookSecret }), status: 'connected', statusDetail: null, name: me.name })
    .where(eq(schema.channel.id, ch.id))
  try { await d.adapters.telegram({ token, webhookUrl: hookUrl(d, ch.id), webhookSecret }).start() } catch {
    await d.sys.update(schema.channel).set(prev).where(eq(schema.channel.id, ch.id))
    throw new InternalError('WEBHOOK', 'Telegram không nhận địa chỉ webhook')
  }
}

/**
 * NC20: đặt lại webhook cho mọi kênh Telegram đang nối (cùng url, cùng secret) để Telegram nhận thêm `message_reaction`
 * (allowed_updates chỉ đổi lúc setWebhook). Chạy lúc khởi động, idempotent; lỗi từng kênh chỉ ghi log, không chặn khởi động.
 */
export async function refreshTelegramWebhooks(d: Deps): Promise<void> {
  const rows = await d.sys.select({ id: schema.channel.id }).from(schema.channel).where(and(eq(schema.channel.kind, 'telegram'), eq(schema.channel.status, 'connected')))
  for (const { id } of rows) {
    try {
      const ch = await loadChannel(d.sys, id)
      if (!ch) continue
      const cred = openChannelCredential(d.master, ch)
      if (cred.kind !== 'telegram') continue
      await d.adapters.telegram({ token: cred.token, webhookUrl: hookUrl(d, id), webhookSecret: cred.webhookSecret }).start()
    } catch (e) { console.error(`[channels] đặt lại webhook Telegram lỗi: kênh ${id} (${(e as Error).name})`) }
  }
}

type AppKind = 'zalo_bot' | 'slack' | 'lark'
type AppCred = Extract<ChannelCredential, { kind: AppKind }>
/** Mỗi loại: dựng credential từ thân request, kiểm với nền tảng (trả externalRef + tên), bật nhận tin (Zalo Bot: setWebhook). Lỗi người dùng → APP_REJECTED kèm câu tiếng Việt. */
interface AppConnector<C extends AppCred> {
  cred(b: Record<string, string>, prev?: C): C
  verify(d: Deps, c: C): Promise<{ externalRef: string; name: string; grantedScopes?: string[] | null }>
  activate?(d: Deps, id: string, c: C): Promise<void>
}
const CONNECTORS: { [K in AppKind]?: AppConnector<Extract<AppCred, { kind: K }>> } = {
  zalo_bot: {
    // Luôn sinh secret webhook mới (nối và nối lại).
    cred: (b, prev) => ({ kind: 'zalo_bot', token: b.token || prev?.token || '', webhookSecret: newSecret() }),
    async verify(d, c) {
      // `zaloBot({token})` ném SendError auth đồng bộ khi token sai định dạng: nằm trong try.
      try { return await d.adapters.zaloBot({ token: c.token }).verify() } catch (e) {
        if (e instanceof SendError && (e.code === 'auth' || e.code === 'bad_request')) throw new InternalError('APP_REJECTED', 'Token Zalo Bot không đúng. Mở Zalo Bot Manager, chép lại token.')
        throw new InternalError('UPSTREAM', 'Chưa gọi được Zalo Bot, thử lại sau')
      }
    },
    async activate(d, id, c) {
      try { await d.adapters.zaloBot({ token: c.token, webhookUrl: `${d.env.publicUrl}/hook/zalo-bot/${id}`, webhookSecret: c.webhookSecret }).start() } catch {
        throw new InternalError('WEBHOOK', 'Zalo Bot không nhận địa chỉ webhook')
      }
    },
  },
  // Slack: không có bước bật (Socket Mode do LiveHub mở ở lượt sync kế; connectApp gọi syncLive để nối ngay).
  slack: {
    cred: (b, prev) => ({ kind: 'slack', botToken: (b.botToken || prev?.botToken || '').trim(), appToken: (b.appToken || prev?.appToken || '').trim() }),
    async verify(d, c) {
      if (!c.botToken.startsWith('xoxb-')) throw new InternalError('APP_REJECTED', 'Bot token phải bắt đầu bằng xoxb- (OAuth & Permissions → Bot User OAuth Token)')
      if (!c.appToken.startsWith('xapp-')) throw new InternalError('APP_REJECTED', 'App token phải bắt đầu bằng xapp- (Basic Information → App-Level Tokens)')
      try { return await d.adapters.slack({ botToken: c.botToken, appToken: c.appToken }).verify() } catch (e) {
        // Chỉ câu dựng sẵn theo mã lỗi; không bao giờ đưa thông điệp gốc (có thể chứa token/URL) vào lỗi.
        const hint = e instanceof SlackError ? SLACK_HINTS[e.code] : undefined
        if (hint) throw new InternalError('APP_REJECTED', hint)
        throw new InternalError('UPSTREAM', 'Chưa gọi được Slack, thử lại sau')
      }
    },
  },
  // Lark: không có bước bật (kết nối dài do LiveHub Lark mở ở lượt sync kế; connectApp gọi syncLive để nối ngay).
  lark: {
    cred: (b, prev) => ({ kind: 'lark', appId: (b.appId || prev?.appId || '').trim(), appSecret: (b.appSecret || prev?.appSecret || '').trim(), domain: (b.domain || prev?.domain) === 'feishu' ? 'feishu' : 'lark' }),
    async verify(d, c) {
      // App ID thật là cli_ + 16 ký tự hex (WSClient của SDK chỉ nhận dạng này, khác thì im lặng không nối).
      if (!LARK_SDK_APP_ID.test(c.appId)) throw new InternalError('APP_REJECTED', 'App ID không đúng định dạng (cli_ và 16 ký tự, lấy ở Credentials & Basic Info)')
      if (!c.appSecret) throw new InternalError('APP_REJECTED', 'App ID hoặc App Secret không đúng')
      try { return await d.adapters.lark({ appId: c.appId, appSecret: c.appSecret, domain: c.domain }).verify() } catch (e) {
        // Chỉ câu dựng sẵn theo mã lỗi; không bao giờ đưa thông điệp gốc vào lỗi.
        const x = asLarkError(e)
        if (x && (x.code === -1 || x.code === 10003)) throw new InternalError('APP_REJECTED', 'App chưa bật tính năng Bot hoặc chưa phát hành phiên bản')
        if (x && (x.kind === 'auth' || x.kind === 'bad_request')) throw new InternalError('APP_REJECTED', 'App ID hoặc App Secret không đúng')
        throw new InternalError('UPSTREAM', 'Chưa gọi được Lark, thử lại sau')
      }
    },
  },
}
/** Nối xong: hub của loại giữ kết nối mở kênh ngay (không chờ lượt sync 30 giây). Lỗi thì bỏ: lượt sync sau mở. */
const syncLive = (d: Deps, kind: AppKind) => { if (kind === 'slack' || kind === 'lark') void d.syncLive?.(kind).catch(() => {}) }

/** Nối kênh ứng dụng (Zalo Bot, Slack, Lark). API đã kiểm quyền. Lưu credential mã hoá, rồi bật nhận tin; bật lỗi thì xoá dòng. */
export async function connectApp(d: Deps, p: { kind: AppKind; orgId: string; spaceId: string; ownerId: string; botId: string; cred: Record<string, string> }): Promise<{ channelId: string }> {
  const k = CONNECTORS[p.kind] as AppConnector<AppCred> | undefined
  if (!k) throw new InternalError('BAD_REQUEST', 'Loại kênh chưa hỗ trợ')
  const cred = k.cred(p.cred)
  const me = await k.verify(d, cred)
  const id = randomUUID()
  try {
    await d.sys.insert(schema.channel).values({ id, orgId: p.orgId, spaceId: p.spaceId, ownerId: p.ownerId, kind: p.kind, name: me.name, defaultBotId: p.botId, autoReplyStrangers: true, hoursFrom: CARE.defaultFrom, hoursTo: CARE.defaultTo,
      credential: sealChannelCredential(d.master, id, cred), externalRef: me.externalRef, status: 'connected', ...(me.grantedScopes !== undefined ? { grantedScopes: me.grantedScopes } : {}) })
  } catch (e) { if (isUnique(e)) throw new InternalError('DUPLICATE', 'Kênh này đã được nối ở aris'); throw e }
  try { await k.activate?.(d, id, cred) } catch (e) { await d.sys.delete(schema.channel).where(eq(schema.channel.id, id)); throw e }
  syncLive(d, p.kind)
  return { channelId: id }
}

/** Nối lại: token mới (phải cùng bot/app) hoặc để trống dùng token đã lưu; luôn sinh secret mới (Zalo Bot). Lưu trước khi bật (nền tảng dùng secret mới ngay), bật lỗi thì trả lại như cũ. */
export async function reconnectApp(d: Deps, p: { channelId: string; cred: Record<string, string> }): Promise<void> {
  const ch = await loadChannel(d.sys, p.channelId)
  const k = ch && (CONNECTORS[ch.kind as AppKind] as AppConnector<AppCred> | undefined)
  if (!ch || !k) throw new InternalError('NOT_FOUND', 'Không có kênh này')
  const cur = openChannelCredential(d.master, ch)
  if (cur.kind !== ch.kind) throw new InternalError('NOT_FOUND', 'Không có kênh này')
  const cred = k.cred(p.cred, cur as AppCred)
  const me = await k.verify(d, cred)
  if (me.externalRef !== ch.externalRef) throw new InternalError('OTHER_BOT', 'Token này của bot hoặc app khác')
  const prev = { credential: ch.credential, status: ch.status, statusDetail: ch.statusDetail, name: ch.name }
  await d.sys.update(schema.channel).set({ credential: sealChannelCredential(d.master, ch.id, cred), status: 'connected', statusDetail: null, name: me.name, ...(me.grantedScopes !== undefined ? { grantedScopes: me.grantedScopes } : {}) }).where(eq(schema.channel.id, ch.id))
  try { await k.activate?.(d, ch.id, cred) } catch (e) { await d.sys.update(schema.channel).set(prev).where(eq(schema.channel.id, ch.id)); throw e }
  // Slack/Lark: kết nối đang giữ (token cũ) nhả ngay rồi mở bằng token mới; không có refreshLive thì như nối mới (sync).
  const kind = ch.kind as AppKind
  if ((kind === 'slack' || kind === 'lark') && d.refreshLive) void d.refreshLive(kind, ch.id).catch(() => {})
  else syncLive(d, kind)
}

// NC4 Kênh Email: nối bằng địa chỉ + mật khẩu ứng dụng + máy chủ IMAP/SMTP. Kiểm bằng EmailAdapter.verify (IMAP mở được, SMTP đăng nhập được).
type MailCred = Extract<ChannelCredential, { kind: 'email' }>
export type EmailConnectP = { provider: MailCred['provider']; zohoRegion?: 'com' | 'eu' | 'in'; address: string; username?: string; password: string; imap?: MailHost; smtp?: MailHost }
const MAIL_ADDR = /^[^\s@<>,;"]{1,64}@[^\s@<>,;"]{1,190}\.[^\s@<>,;"]{2,}$/
const MSG = {
  imapPass: 'IMAP: sai mật khẩu', imapNet: 'IMAP: không kết nối được máy chủ', smtpPass: 'SMTP: sai mật khẩu', smtpNet: 'SMTP: không kết nối được máy chủ',
  oauth: 'Máy chủ yêu cầu đăng nhập bằng OAuth (chưa hỗ trợ)', badHost: 'Máy chủ thư không hợp lệ',
  /** Trùng địa chỉ: câu trung tính (không lộ công ty khác đang giữ hộp thư); chỉ khi chính công ty người nối đang giữ thì nói rõ. */
  dup: 'Không nối được hộp thư này. Nếu đây là hộp của bạn, liên hệ hỗ trợ aris.', dupSameOrg: 'Hộp thư này đã nối ở công ty bạn.',
  googleZohoUser: 'Với Google/Zoho, tên đăng nhập phải là chính địa chỉ email.',
}

/** Dựng credential: Google luôn dùng máy chủ dựng sẵn (bỏ imap/smtp trong thân), Zoho theo vùng, còn lại bắt buộc có imap và smtp. Địa chỉ và tên đăng nhập cắt khoảng trắng, địa chỉ chữ thường. */
function emailCred(p: EmailConnectP): MailCred {
  const address = p.address.trim().toLowerCase()
  if (address.length > 254 || !MAIL_ADDR.test(address)) throw new InternalError('BAD_REQUEST', 'Địa chỉ email không hợp lệ')
  if (!p.password) throw new InternalError('BAD_REQUEST', 'Thiếu mật khẩu')
  const username = p.username?.trim() || address
  // Google/Zoho: hộp thư là danh tính đăng nhập; tên đăng nhập khác địa chỉ thì không chứng minh được quyền với địa chỉ.
  if ((p.provider === 'google' || p.provider === 'zoho') && username.toLowerCase() !== address) throw new InternalError('BAD_REQUEST', MSG.googleZohoUser, null)
  const base = { kind: 'email' as const, address, username, password: p.password, sentFolder: null }
  if (p.provider === 'google') return { ...base, provider: 'google', ...PROVIDERS.google }
  if (p.provider === 'zoho') { const zohoRegion = p.zohoRegion ?? 'com'; const { imap, smtp } = zohoHosts(zohoRegion); return { ...base, provider: 'zoho', zohoRegion, imap, smtp } }
  if (!p.imap || !p.smtp) throw new InternalError('BAD_REQUEST', 'Thiếu máy chủ IMAP hoặc SMTP')
  return { ...base, provider: 'other', imap: p.imap, smtp: p.smtp }
}

/** Dịch lỗi của verify sang câu tiếng Việt dựng sẵn (không bao giờ đưa thông điệp gốc: có thể chứa địa chỉ). IMAP kiểm trước, SMTP sau. */
function emailVerifyError(e: unknown): InternalError {
  if (e instanceof InternalError) return e
  if (e instanceof MailBoxError) {
    if (e.kind === 'auth') return e.code === 'OAUTH_ONLY' ? new InternalError('APP_REJECTED', MSG.oauth, null) : new InternalError('APP_REJECTED', MSG.imapPass, 'password')
    return new InternalError('APP_REJECTED', e.code === 'APP_REJECTED' ? MSG.badHost : MSG.imapNet, 'imap')
  }
  if (e instanceof SendError) return e.code === 'auth' ? new InternalError('APP_REJECTED', MSG.smtpPass, 'smtp') : new InternalError('APP_REJECTED', MSG.smtpNet, 'smtp')
  // Quá giờ chờ IMAP (withTimeout) không phải MailBoxError.
  return new InternalError('APP_REJECTED', MSG.imapNet, 'imap')
}

/** Chặn máy chủ nội bộ (SSRF) trước khi nối: đúng khối bị từ chối. */
async function assertMailHosts(d: Deps, c: MailCred): Promise<void> {
  const allow = d.mailAllowPrivate === true
  for (const [f, h] of [['imap', c.imap], ['smtp', c.smtp]] as const) {
    try { await assertPublicHost(h.host, allow) } catch { throw new InternalError('APP_REJECTED', MSG.badHost, f) }
  }
}
async function verifyEmail(d: Deps, c: MailCred): Promise<{ externalRef: string; name: string; sentFolder: string | null }> {
  await assertMailHosts(d, c)
  try { return await d.adapters.email(c).verify() } catch (e) { throw emailVerifyError(e) }
}

export async function connectEmail(d: Deps, p: { orgId: string; spaceId: string; ownerId: string; botId: string; name?: string } & EmailConnectP): Promise<{ channelId: string }> {
  const cred = emailCred(p)
  const me = await verifyEmail(d, cred)
  const stored: MailCred = { ...cred, sentFolder: me.sentFolder }
  const dupMsg = async () => {
    const [x] = await d.sys.select({ orgId: schema.channel.orgId }).from(schema.channel).where(and(eq(schema.channel.kind, 'email'), eq(schema.channel.externalRef, me.externalRef)))
    return x?.orgId === p.orgId ? MSG.dupSameOrg : MSG.dup
  }
  const [dup] = await d.sys.select({ id: schema.channel.id }).from(schema.channel).where(and(eq(schema.channel.kind, 'email'), eq(schema.channel.externalRef, me.externalRef)))
  if (dup) throw new InternalError('DUPLICATE', await dupMsg())
  const id = randomUUID()
  try {
    await d.sys.insert(schema.channel).values({ id, orgId: p.orgId, spaceId: p.spaceId, ownerId: p.ownerId, kind: 'email', name: p.name?.trim() || me.name, defaultBotId: p.botId, autoReplyStrangers: true, batchSec: 30,
      hoursFrom: CARE.defaultFrom, hoursTo: CARE.defaultTo, credential: sealChannelCredential(d.master, id, stored), externalRef: me.externalRef, externalLabel: me.externalRef, status: 'connected' })
  } catch (e) { if (isUnique(e)) throw new InternalError('DUPLICATE', await dupMsg()); throw e }
  void d.syncLive?.('email').catch(() => {})
  return { channelId: id }
}

/** Nối lại: mật khẩu mới (và tuỳ chọn tên đăng nhập, máy chủ); cùng hộp thư. Giữ con trỏ IMAP, không đụng cột nào khác ngoài credential và trạng thái. */
export async function reconnectEmail(d: Deps, p: { channelId: string; password: string; username?: string; imap?: MailHost; smtp?: MailHost }): Promise<void> {
  const ch = await loadChannel(d.sys, p.channelId)
  if (!ch || ch.kind !== 'email') throw new InternalError('NOT_FOUND', 'Không có kênh này')
  const cur = openChannelCredential(d.master, ch)
  if (cur.kind !== 'email') throw new InternalError('NOT_FOUND', 'Không có kênh này')
  const cred = emailCred({ provider: cur.provider, ...(cur.zohoRegion ? { zohoRegion: cur.zohoRegion } : {}), address: cur.address, username: p.username ?? cur.username, password: p.password, imap: p.imap ?? cur.imap, smtp: p.smtp ?? cur.smtp })
  const me = await verifyEmail(d, cred)
  if (me.externalRef !== ch.externalRef) throw new InternalError('OTHER_BOT', 'Đây là hộp thư khác với kênh đang nối')
  await d.sys.update(schema.channel).set({ credential: sealChannelCredential(d.master, ch.id, { ...cred, sentFolder: me.sentFolder ?? cur.sentFolder }), status: 'connected', statusDetail: null }).where(eq(schema.channel.id, ch.id))
  // Kết nối đang giữ (mật khẩu cũ) nhả ngay rồi mở lại bằng credential mới; không có refreshLive thì sync.
  if (d.refreshLive) void d.refreshLive('email', ch.id).catch(() => {})
  else void d.syncLive?.('email').catch(() => {})
}

/** Runtime dọn thư mục phiên khách; runtime không chạy thì DB vẫn đã xoá, ghi id để dọn tay (thư mục còn lại không ai đọc tới). */
async function purgeGuestSessions(d: Deps, refs: GuestThreadRef[]) {
  if (!refs.length) return
  try { await d.runtime.purge(refs) } catch {
    console.error(`[channels] chưa dọn được phiên khách ở runtime: ${refs.map((r) => `${r.botId}!${r.threadId}`).join(', ')}`)
  }
}

/** Xoá kênh: gỡ webhook (lỗi thì vẫn xoá: token có thể đã bị thu hồi), xoá thread hệ thống của các hội thoại (run, tin theo), xoá dòng (hội thoại, tin xoá theo), dọn phiên khách. */
export async function removeChannel(d: Deps, channelId: string): Promise<void> {
  const ch = await loadChannel(d.sys, channelId)
  if (!ch) return
  // Messenger/Instagram: đọc Page trước khi xoá dòng (credential mất theo dòng).
  let meta: { pageId: string; pageToken: string } | null = null
  if (ch.kind === 'messenger' || ch.kind === 'instagram') {
    try { const c0 = openChannelCredential(d.master, ch); if (c0.kind === 'messenger' || c0.kind === 'instagram') meta = { pageId: c0.pageId, pageToken: c0.pageToken } } catch { console.error(`[channels] không mở được credential: kênh ${ch.id}`) }
  }
  try { await d.adapters.forChannel(ch).stop() } catch { console.error(`[channels] gỡ webhook lỗi: kênh ${ch.id}`) }
  const cleared: string[] = []
  // Tranh khoá với ingest/lượt phòng (40P01/40001): chạy lại cả giao dịch một lần.
  const refs = await retryConflict(() => d.sys.transaction(async (tx) => {
    cleared.length = 0
    // Tệp khách gửi và ảnh đại diện khách (thư mục guest-uploads) của kênh: xoá cùng kênh, không giữ dữ liệu khách vô thời hạn.
    const f = schema.file, msg = schema.channelMessage, k = schema.channelContact
    const guestFiles = [
      ...(await tx.select({ id: f.id }).from(f).innerJoin(msg, eq(msg.fileId, f.id)).where(and(eq(msg.channelId, ch.id), eq(msg.direction, 'in'), eq(f.folder, 'guest-uploads')))),
      ...(await tx.select({ id: f.id }).from(f).innerJoin(k, eq(k.avatarFileId, f.id)).where(and(eq(k.channelId, ch.id), eq(f.folder, 'guest-uploads')))),
    ].map((r) => r.id)
    // GĐ 6E3: kênh xoá → hội thoại rời phòng (bot chính xoá → bot còn lại làm bot chính; hết bot → phòng xoá).
    const inRooms = await tx.select({ id: schema.channelThread.id }).from(schema.channelThread).where(and(eq(schema.channelThread.channelId, ch.id), isNotNull(schema.channelThread.roomId)))
    for (const t of inRooms) { const x = await exitRoom(tx, t.id); if (x?.ownerCleared) cleared.push(x.roomId) }
    const r = await deleteGuestThreads(tx, { channelId: ch.id })
    await tx.delete(schema.channel).where(eq(schema.channel.id, ch.id))
    if (guestFiles.length) await tx.delete(f).where(and(inArray(f.id, guestFiles), eq(f.folder, 'guest-uploads')))
    return r
  }))
  await purgeGuestSessions(d, refs)
  for (const id of cleared) await roomOwnerCleared(d, id)
  // Messenger/Instagram: gỡ đăng ký nhận tin của Page khi không còn kênh nào (Messenger hay Instagram, ở bất kỳ công ty nào) dùng Page đó.
  // Credential không mở được: coi như còn dùng (không gỡ nhầm của kênh khác).
  if (meta && d.meta) {
    const m = meta
    const rest = await d.sys.select().from(schema.channel).where(inArray(schema.channel.kind, ['messenger', 'instagram']))
    const still = rest.some((r) => { try { const c = openChannelCredential(d.master, r); return 'pageId' in c && c.pageId === m.pageId } catch { return true } })
    if (!still) await metaGraph(d.meta).unsubscribe(m.pageId, m.pageToken).catch(() => console.error(`[channels] gỡ đăng ký Page lỗi: kênh ${ch.id}`))
  }
}

/**
 * Từ chối nhóm: bot rời nhóm, xoá thread hệ thống và hội thoại, dọn phiên khách.
 * Zalo cá nhân còn nối (hoặc đang nối lại vì mạng) mà rời nhóm lỗi (tiến trình này không giữ kênh, mạng…): báo lỗi tạm, giữ hội thoại
 * (xoá thì tài khoản vẫn ở nhóm, tin sau lại tạo nhóm chờ duyệt). Telegram, hay Zalo đã đăng xuất/phiên hỏng: vẫn xoá.
 */
export async function leaveThread(d: Deps, threadId: string): Promise<void> {
  const [th] = await d.sys.select().from(schema.channelThread).where(eq(schema.channelThread.id, threadId))
  if (!th) return
  const ch = await loadChannel(d.sys, th.channelId)
  if (ch && th.kind === 'group') {
    try { await d.adapters.forChannel(ch).leave({ kind: 'group', externalId: th.externalId }) } catch {
      console.error(`[channels] rời nhóm lỗi: kênh ${ch.id}`)
      const live = ch.status === 'connected' || (ch.status === 'disconnected' && ch.statusDetail === 'network')
      if (ch.kind === 'zalo_personal' && live) throw new InternalError('TRY_LATER', 'Chưa rời được nhóm, thử lại sau')
    }
  }
  let cleared: string | null = null
  const refs = await retryConflict(() => d.sys.transaction(async (tx) => {
    cleared = null
    if (th.roomId) { const x = await exitRoom(tx, th.id); cleared = x?.ownerCleared ? x.roomId : null }
    const r = await deleteGuestThreads(tx, { channelThreadId: th.id })
    await tx.delete(schema.channelThread).where(eq(schema.channelThread.id, th.id))
    return r
  }))
  await purgeGuestSessions(d, refs)
  if (cleared) await roomOwnerCleared(d, cleared)
}

/** NC8a: khoá công khai của widget, 32 ký tự base64url. */
const newWidgetKey = () => randomBytes(24).toString('base64url')
function cleanOrigins(origins: string[]): string[] {
  const out = [...new Set(origins.map((o) => o.trim().toLowerCase()).filter(Boolean))]
  const bad = out.find((o) => !originPatternOk(o))
  if (bad) throw new InternalError('BAD_ORIGIN', `Địa chỉ website chưa đúng: ${bad}`)
  if (out.length > 20) throw new InternalError('BAD_ORIGIN', 'Tối đa 20 địa chỉ website.')
  return out
}

/** Nối kênh widget. API đã kiểm quyền; ở đây kiểm lại bot cùng space, không lưu trữ/xoá, không phải CLI (như mọi kênh khác). */
export async function connectWidget(d: Deps, p: { orgId: string; spaceId: string; ownerId: string; botId: string; name: string; origins: string[] }): Promise<{ channelId: string; publicKey: string }> {
  const origins = cleanOrigins(p.origins)
  const name = p.name.trim()
  if (!name || name.length > 80) throw new InternalError('BAD_REQUEST', 'Tên kênh cần từ 1 đến 80 ký tự.')
  const [b] = await d.sys.select({ spaceId: schema.bot.spaceId, engine: schema.bot.engine, archivedAt: schema.bot.archivedAt, deletedAt: schema.bot.deletedAt }).from(schema.bot).where(and(eq(schema.bot.id, p.botId), eq(schema.bot.orgId, p.orgId)))
  if (!b || b.spaceId !== p.spaceId || b.archivedAt || b.deletedAt) throw new InternalError('BAD_REQUEST', 'Bot không dùng được cho kênh này.')
  if (b.engine === 'agent') throw new InternalError('BAD_REQUEST', 'Bot chạy bằng CLI không trả lời khách được')
  const id = randomUUID(), publicKey = newWidgetKey()
  await d.sys.insert(schema.channel).values({
    id, orgId: p.orgId, spaceId: p.spaceId, ownerId: p.ownerId, kind: 'web_widget', name, defaultBotId: p.botId, autoReplyStrangers: true,
    batchSec: WIDGET_BATCH_SEC, publicKey, allowedOrigins: origins, widget: defaultWidgetConfig(name),
    credential: sealChannelCredential(d.master, id, { kind: 'web_widget', signSecret: randomBytes(32).toString('base64url') }), status: 'connected',
  })
  return { channelId: id, publicKey }
}

/** Chỉ người nối kênh (owner_id) sửa được kênh widget. */
async function ownWidget(d: Deps, channelId: string, actorId: string) {
  const ch = await loadChannel(d.sys, channelId)
  if (!ch || ch.kind !== 'web_widget') throw new InternalError('NOT_FOUND', 'Không tìm thấy kênh.')
  if (ch.ownerId !== actorId) throw new InternalError('FORBIDDEN', 'Bạn không có quyền sửa kênh này.')
  return ch
}

export async function updateWidget(d: Deps, p: { channelId: string; actorId: string; widget?: WidgetConfig; origins?: string[] }): Promise<void> {
  await ownWidget(d, p.channelId, p.actorId)
  const set: Partial<typeof schema.channel.$inferInsert> = {}
  if (p.widget) {
    const r = WidgetConfigZ.safeParse(p.widget)
    if (!r.success) throw new InternalError('BAD_REQUEST', 'Cấu hình khung chat chưa hợp lệ.')
    set.widget = r.data
  }
  if (p.origins) set.allowedOrigins = cleanOrigins(p.origins)
  if (Object.keys(set).length) await d.sys.update(schema.channel).set(set).where(eq(schema.channel.id, p.channelId))
}

/** Đổi khoá công khai: khoá cũ hết hiệu lực ngay (mã nhúng cũ ngừng chạy). */
export async function rotateWidgetKey(d: Deps, p: { channelId: string; actorId: string }): Promise<{ publicKey: string }> {
  await ownWidget(d, p.channelId, p.actorId)
  const publicKey = newWidgetKey()
  await d.sys.update(schema.channel).set({ publicKey }).where(eq(schema.channel.id, p.channelId))
  return { publicKey }
}
