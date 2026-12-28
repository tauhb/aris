// GĐ 6D: cài đặt kênh và người trực. Token chỉ đi qua (tới apps/channels), không lưu, không trả về, không ghi log.
import { ORPCError } from '@orpc/server'
import { and, eq, inArray, isNull, sql } from 'drizzle-orm'
import type { WidgetConfig } from '@aris/contracts/widget'
import { isMemberKind, type ChannelDetailT, type ChannelRowT, type ConnectAppT, type ConnectEmailT, type ReconnectEmailT } from '@aris/contracts/channels'
import { isAdminRole, openChannelCredential, recordAudit, schema, withTenant, type AuditInput, type ChannelRow, type Tenant, type Tx } from '@aris/db'
import type { AppDeps } from '../app.ts'
import { needModule } from '../modules.ts'
import { ChannelsError } from './client.ts'

export type ChCtx = { deps: AppDeps; tenant: Tenant; user: { id: string }; orgId: string; role: 'owner' | 'admin' | 'member' }

/** NC4: cổng API của công tắc Chăm sóc khách. Mọi RPC channels.* (trừ summary) gọi ở đầu handler; công ty tắt thì FORBIDDEN 'FEATURE_OFF'. */
export async function needFeature(ctx: Pick<ChCtx, 'deps' | 'orgId'>): Promise<void> {
  await needModule(ctx, 'customer_care')
}
type BotRef = { id: string; name: string; mascot: string }

export const AGENT_REFUSED = 'Bot chạy bằng CLI không trả lời khách được'
export const OWNER_ONLY = 'Chỉ người nối kênh sửa được'
export const NOT_ZALO = 'Kênh này không phải Zalo cá nhân'
export const BOT_UNUSABLE = 'Bot không dùng được'
export const ZALO_RECONNECT = 'Kênh Zalo cá nhân nối lại bằng cách quét mã'
export const MEMBER_KIND_ONLY = 'Chỉ Slack, Lark, Telegram và Zalo có chế độ Thành viên.'
export const MEMBER_ADMIN_ONLY = 'Chỉ quản trị công ty mới bật được chế độ Thành viên'
const NO_CHANNEL = 'Không có kênh này'
const ERR: Record<string, string> = { BAD_TOKEN: 'Token không đúng', DUPLICATE: 'Kênh này đã được nối', WEBHOOK: 'Telegram không nhận địa chỉ webhook', UPSTREAM: 'Chưa gọi được Telegram, thử lại sau', OTHER_BOT: 'Token này của bot khác', BUSY: 'Đang có nhiều lượt quét mã, thử lại sau' }
/** Lỗi khi nối Zalo Bot/Slack/Lark (GĐ 6E1); APP_REJECTED mang nguyên câu tiếng Việt của apps/channels. */
const APP_ERR: Record<string, string> = { ...ERR, DUPLICATE: 'Kênh này đã được nối ở aris', OTHER_BOT: 'Token này của bot hoặc app khác', UPSTREAM: 'Chưa gọi được nền tảng, thử lại sau' }
export function fromChannelsError(e: unknown, errs: Record<string, string> = ERR): never {
  if (e instanceof ChannelsError) {
    // FORBIDDEN từ apps/channels là sai khoá nội bộ (lỗi cấu hình), không phải lỗi của người dùng.
    if (e.code === 'FORBIDDEN') throw new ORPCError('SERVICE_UNAVAILABLE', { message: 'Máy chủ kênh chưa cấu hình đúng, báo quản trị' })
    if (e.code === 'NOT_FOUND') throw new ORPCError('NOT_FOUND', { message: e.message || NO_CHANNEL })
    const bad = e.code === 'UNAVAILABLE' || e.code === 'INTERNAL' ? 'SERVICE_UNAVAILABLE' : 'BAD_REQUEST'
    // Kênh email: field cho web viền đúng khối (imap | smtp | password | null).
    throw new ORPCError(bad, { message: e.code === 'APP_REJECTED' ? e.message : errs[e.code] ?? e.message, ...(e.field !== undefined ? { data: { field: e.field } } : {}) })
  }
  throw e
}

/** Cột đọc được qua aris_app (không có credential). */
export const channelCols = {
  id: schema.channel.id, orgId: schema.channel.orgId, spaceId: schema.channel.spaceId, ownerId: schema.channel.ownerId, kind: schema.channel.kind, name: schema.channel.name,
  defaultBotId: schema.channel.defaultBotId, autoReplyStrangers: schema.channel.autoReplyStrangers, docsOnly: schema.channel.docsOnly, approveBeforeSend: schema.channel.approveBeforeSend,
  handoffPhrases: schema.channel.handoffPhrases, limitPerHour: schema.channel.limitPerHour, limitPerDay: schema.channel.limitPerDay, tokenCapDay: schema.channel.tokenCapDay,
  externalRef: schema.channel.externalRef, externalLabel: schema.channel.externalLabel, audience: schema.channel.audience, status: schema.channel.status, statusDetail: schema.channel.statusDetail, createdAt: schema.channel.createdAt,
  refreshExpiresAt: schema.channel.refreshExpiresAt,
  hoursFrom: schema.channel.hoursFrom, hoursTo: schema.channel.hoursTo, afterHours: schema.channel.afterHours, afterHoursText: schema.channel.afterHoursText,
  remindMin: schema.channel.remindMin, yieldMin: schema.channel.yieldMin, batchSec: schema.channel.batchSec, voiceListen: schema.channel.voiceListen,
  publicKey: schema.channel.publicKey, allowedOrigins: schema.channel.allowedOrigins, widget: schema.channel.widget,
  signature: schema.channel.signature, mailAliases: schema.channel.mailAliases,
}
export type ChannelView = Omit<ChannelRow, 'credential' | 'refreshNoticedAt' | 'grantedScopes'>

/** Kênh mình nối hoặc trực (aris_channel_ids); không thì NOT_FOUND (quản trị công ty và thành viên space không trực cũng vậy). */
export async function staffChannel(tx: Tx, ctx: ChCtx, channelId: string): Promise<ChannelView & { role: 'owner' | 'staff' }> {
  const [c] = await tx.select(channelCols).from(schema.channel).where(and(eq(schema.channel.id, channelId), sql`${schema.channel.id} in (select aris_channel_ids())`))
  if (!c) throw new ORPCError('NOT_FOUND', { message: NO_CHANNEL })
  return { ...c, role: c.ownerId === ctx.user.id ? 'owner' : 'staff' }
}
/** Kênh mà người gọi là người nối (sửa, nối lại, xoá). */
export async function ownerChannel(tx: Tx, ctx: ChCtx, id: string) {
  const c = await staffChannel(tx, ctx, id)
  if (c.role !== 'owner') throw new ORPCError('FORBIDDEN', { message: OWNER_ONLY })
  return c
}

export const HOURS_PAIR = 'Giờ làm việc cần đủ giờ mở và giờ đóng, hoặc để trống cả hai'
export const BOT_OWNER_ONLY = 'Chỉ chủ bot hoặc quản trị mới đặt bot này trả lời khách'
/** Bot trả lời khách được: trong space của kênh, chưa lưu trữ/xoá, không phải CLI; người đặt phải là chủ bot hoặc quản trị (bot nói thay chủ bot với người lạ). */
export async function usableBot(tx: Tx, ctx: Pick<ChCtx, 'user' | 'role'>, botId: string, spaceId: string): Promise<BotRef> {
  const [b] = await tx.select({ id: schema.bot.id, name: schema.bot.name, mascot: schema.bot.mascot, engine: schema.bot.engine, spaceId: schema.bot.spaceId, ownerId: schema.bot.ownerId })
    .from(schema.bot).where(and(eq(schema.bot.id, botId), isNull(schema.bot.archivedAt), isNull(schema.bot.deletedAt)))
  if (!b || b.spaceId !== spaceId) throw new ORPCError('BAD_REQUEST', { message: 'Bot không ở space của kênh' })
  if (b.engine === 'agent') throw new ORPCError('BAD_REQUEST', { message: AGENT_REFUSED })
  if (b.ownerId !== ctx.user.id && !isAdminRole(ctx.role)) throw new ORPCError('FORBIDDEN', { message: BOT_OWNER_ONLY })
  return { id: b.id, name: b.name, mascot: b.mascot }
}

async function botsOf(tx: Tx, ids: Array<string | null>): Promise<Map<string, BotRef>> {
  const list = [...new Set(ids.filter((x): x is string => !!x))]
  if (!list.length) return new Map()
  const rows = await tx.select({ id: schema.bot.id, name: schema.bot.name, mascot: schema.bot.mascot }).from(schema.bot).where(inArray(schema.bot.id, list))
  return new Map(rows.map((b) => [b.id, b]))
}
/** Tên người: đọc bằng systemDb sau khi đã kiểm quyền bằng RLS. */
export async function namesOf(ctx: ChCtx, ids: string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map()
  const rows = await ctx.deps.systemDb.select({ id: schema.user.id, name: schema.user.name }).from(schema.user).where(inArray(schema.user.id, [...new Set(ids)]))
  return new Map(rows.map((u) => [u.id, u.name]))
}

const toRow = (c: ChannelView, bots: Map<string, BotRef>, role: 'owner' | 'staff', mail?: ChannelRowT['mail']): ChannelRowT => ({
  id: c.id, spaceId: c.spaceId, kind: c.kind as ChannelRowT['kind'], name: c.name, externalRef: c.externalRef, externalLabel: c.externalLabel, audience: c.audience as ChannelRowT['audience'], status: c.status as ChannelRowT['status'], statusDetail: c.statusDetail,
  defaultBot: c.defaultBotId ? bots.get(c.defaultBotId) ?? null : null, role,
  ...(c.kind === 'web_widget' ? { publicKey: c.publicKey, allowedOrigins: c.allowedOrigins ?? [], widget: c.widget as ChannelRowT['widget'] } : {}),
  ...(mail ? { mail } : {}),
})

/**
 * NC4 Email: khối `mail` của kênh email. Địa chỉ là external_ref; máy chủ IMAP và thư mục Đã gửi nằm trong credential (aris_app không đọc được),
 * nên giải mã bằng systemDb sau khi RLS đã cho thấy kênh, chỉ lấy host và tên thư mục (không bao giờ tên đăng nhập hay mật khẩu).
 */
async function mailInfos(ctx: ChCtx, rows: ChannelView[]): Promise<Map<string, NonNullable<ChannelRowT['mail']>>> {
  const mails = rows.filter((r) => r.kind === 'email')
  const out = new Map<string, NonNullable<ChannelRowT['mail']>>()
  if (!mails.length) return out
  const creds = await ctx.deps.systemDb.select({ id: schema.channel.id, credential: schema.channel.credential }).from(schema.channel).where(and(inArray(schema.channel.id, mails.map((r) => r.id)), eq(schema.channel.orgId, ctx.orgId)))
  for (const r of mails) {
    const row = creds.find((x) => x.id === r.id)
    const c = row ? openChannelCredential(ctx.deps.env.masterKey, row) : null
    if (c?.kind !== 'email') continue
    out.set(r.id, { address: r.externalRef ?? c.address, imapHost: c.imap.host, sentFolder: c.sentFolder, signature: r.signature ?? null, aliases: r.mailAliases ?? [] })
  }
  return out
}

export async function channelsList(ctx: ChCtx) {
  await needFeature(ctx)
  return withTenant(ctx.deps.appDb, ctx.tenant, async (tx) => {
    const rows = await tx.select(channelCols).from(schema.channel).where(sql`${schema.channel.id} in (select aris_channel_ids())`).orderBy(schema.channel.createdAt)
    const bots = await botsOf(tx, rows.map((r) => r.defaultBotId))
    const mails = await mailInfos(ctx, rows)
    return {
      mine: rows.filter((r) => r.ownerId === ctx.user.id).map((r) => toRow(r, bots, 'owner', mails.get(r.id))),
      staffed: rows.filter((r) => r.ownerId !== ctx.user.id).map((r) => toRow(r, bots, 'staff', mails.get(r.id))),
    }
  })
}

export async function channelsGet(ctx: ChCtx, input: { channelId: string }): Promise<ChannelDetailT> {
  await needFeature(ctx)
  return withTenant(ctx.deps.appDb, ctx.tenant, (tx) => detailOf(tx, ctx, input.channelId))
}

async function detailOf(tx: Tx, ctx: ChCtx, channelId: string): Promise<ChannelDetailT> {
  const c = await staffChannel(tx, ctx, channelId)
  const staff = await tx.select({ userId: schema.channelMember.userId }).from(schema.channelMember).where(eq(schema.channelMember.channelId, c.id))
  const names = await namesOf(ctx, [c.ownerId, ...staff.map((s) => s.userId)])
  const spaceBots = await tx.select({ id: schema.bot.id, name: schema.bot.name, mascot: schema.bot.mascot }).from(schema.bot)
    .where(and(eq(schema.bot.spaceId, c.spaceId), isNull(schema.bot.archivedAt), isNull(schema.bot.deletedAt), sql`${schema.bot.engine} <> 'agent'`)).orderBy(schema.bot.name)
  const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(schema.channelContact).where(and(eq(schema.channelContact.channelId, c.id), eq(schema.channelContact.state, 'blocked'))) as [{ n: number }]
  const bots = await botsOf(tx, [c.defaultBotId])
  // Nhận cảm xúc làm đánh giá cần quyền reactions:read của Slack; scope chưa biết (kênh nối trước khi lưu scope) thì không báo gì.
  let ratingsReady: boolean | null = null
  if (c.kind === 'slack') {
    const [g] = await tx.select({ s: schema.channel.grantedScopes }).from(schema.channel).where(eq(schema.channel.id, c.id))
    ratingsReady = g?.s ? g.s.includes('reactions:read') : null
  }
  const mail = (await mailInfos(ctx, [c])).get(c.id)
  return {
    ...toRow(c, bots, c.role, mail),
    autoReplyStrangers: c.autoReplyStrangers, docsOnly: c.docsOnly, approveBeforeSend: c.approveBeforeSend, handoffPhrases: c.handoffPhrases,
    limitPerHour: c.limitPerHour, limitPerDay: c.limitPerDay, tokenCapDay: c.tokenCapDay,
    hoursFrom: c.hoursFrom, hoursTo: c.hoursTo, afterHours: c.afterHours as 'reply' | 'rest', afterHoursText: c.afterHoursText,
    remindMin: c.remindMin, yieldMin: c.yieldMin, batchSec: c.batchSec, voiceListen: c.voiceListen, voiceAvailable: Boolean(ctx.deps.env.whisperUrl), channelsPublicUrl: ctx.deps.env.channelsPublicUrl ?? null,
    owner: { id: c.ownerId, name: names.get(c.ownerId) ?? '' }, staff: staff.map((s) => ({ id: s.userId, name: names.get(s.userId) ?? '' })),
    blockedCount: n, bots: spaceBots, canEdit: c.role === 'owner', links: await linksOf(tx, ctx, c.id),
    refreshExpiresAt: c.kind === 'zalo_oa' ? c.refreshExpiresAt : null,
    ratingsReady,
  }
}

/** Tài khoản Slack/Lark đã gắn: RLS cho người nối thấy cả kênh, người khác chỉ dòng của mình. */
async function linksOf(tx: Tx, ctx: ChCtx, channelId: string): Promise<ChannelDetailT['links']> {
  const L = schema.channelMemberLink
  const rows = await tx.select({ externalUserId: L.externalUserId, userId: L.userId, email: L.email, linkedAt: L.linkedAt }).from(L).where(eq(L.channelId, channelId)).orderBy(L.linkedAt, L.externalUserId)
  const names = await namesOf(ctx, rows.map((r) => r.userId))
  return rows.map((r) => ({ ...r, name: names.get(r.userId) ?? '' }))
}

/** Chỉ người nối xem cả danh sách Đã gắn. */
export async function channelsMemberLinks(ctx: ChCtx, input: { channelId: string }) {
  await needFeature(ctx)
  return withTenant(ctx.deps.appDb, ctx.tenant, async (tx) => linksOf(tx, ctx, (await ownerChannel(tx, ctx, input.channelId)).id))
}

/** Chỉ người nối gỡ gắn (RLS channel_member_link_delete cũng chỉ cho người nối). */
export async function channelsUnlinkMember(ctx: ChCtx, input: { channelId: string; externalUserId: string }) {
  await needFeature(ctx)
  await withTenant(ctx.deps.appDb, ctx.tenant, async (tx) => {
    const c = await ownerChannel(tx, ctx, input.channelId)
    const L = schema.channelMemberLink
    const gone = await tx.delete(L).where(and(eq(L.channelId, c.id), eq(L.externalUserId, input.externalUserId))).returning({ id: L.externalUserId })
    if (!gone.length) throw new ORPCError('NOT_FOUND', { message: 'Không có tài khoản đã gắn này' })
  })
  return { ok: true as const }
}

/**
 * Nối Zalo Bot, Slack, Lark. Mới (botId): như Telegram, cần quyền đặt bot trả lời. Nối lại (channelId): chỉ người nối, cùng loại kênh.
 * Token chỉ đi qua tới apps/channels: không lưu, không trả về, không ghi log.
 */
export async function channelsConnect(ctx: ChCtx, input: ConnectAppT) {
  await needFeature(ctx)
  const { botId, channelId, ...cred } = input
  const target = await withTenant(ctx.deps.appDb, ctx.tenant, async (tx) => {
    if (channelId) {
      const c = await ownerChannel(tx, ctx, channelId)
      if (c.kind !== input.kind) throw new ORPCError('BAD_REQUEST', { message: 'Token không cùng loại với kênh này' })
      return { channelId: c.id }
    }
    const [b] = await tx.select({ id: schema.bot.id, spaceId: schema.bot.spaceId }).from(schema.bot).where(eq(schema.bot.id, botId!))
    if (!b) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy bot' })
    await usableBot(tx, ctx, b.id, b.spaceId)
    return { orgId: ctx.orgId, spaceId: b.spaceId, botId: b.id }
  })
  try { return await ctx.deps.channels.connectApp({ ...cred, ownerId: ctx.user.id, ...target }) } catch (e) { fromChannelsError(e, APP_ERR) }
}

/** Lỗi khi nối email: câu của apps/channels đi nguyên (APP_REJECTED); DUPLICATE đi nguyên câu của apps/channels (câu trung tính hay "đã nối ở công ty bạn"); OTHER_BOT có câu riêng. */
const EMAIL_ERR: Record<string, string> = { ...APP_ERR, OTHER_BOT: 'Đây là hộp thư khác với kênh đang nối' }
const NOT_EMAIL = 'Kênh này không phải email'
const MAIL_ONLY = 'Chỉ kênh email có chữ ký và bí danh'

/** Máy chủ IMAP/SMTP của kênh để ghi nhật ký (không có tên đăng nhập, mật khẩu). Kênh chưa đọc được: dùng giá trị người nhập (Google/Zoho do apps/channels chọn). */
async function auditMail(ctx: ChCtx, action: 'channels.connect' | 'channels.reconnect', channelId: string, typed?: { imap?: { host: string }; smtp?: { host: string } }) {
  let imapHost: string | null = typed?.imap?.host ?? null, smtpHost: string | null = typed?.smtp?.host ?? null
  const [row] = await ctx.deps.systemDb.select({ id: schema.channel.id, credential: schema.channel.credential }).from(schema.channel).where(and(eq(schema.channel.id, channelId), eq(schema.channel.orgId, ctx.orgId)))
  if (row) { const c = openChannelCredential(ctx.deps.env.masterKey, row); if (c.kind === 'email') { imapHost = c.imap.host; smtpHost = c.smtp.host } }
  await recordAudit(ctx.deps.systemDb as unknown as Tx, { orgId: ctx.orgId, actorUserId: ctx.user.id, action, targetKind: 'channel', targetId: channelId, detail: { kind: 'email', imapHost, smtpHost } })
}

/** NC4: nối hộp thư email. Như Telegram: cần quyền đặt bot trả lời khách. Mật khẩu chỉ đi qua tới apps/channels: không lưu, không trả về, không log, không vào nhật ký. */
export async function channelsConnectEmail(ctx: ChCtx, input: ConnectEmailT) {
  await needFeature(ctx)
  const { botId, ...rest } = input
  const bot = await withTenant(ctx.deps.appDb, ctx.tenant, async (tx) => {
    const [b] = await tx.select({ id: schema.bot.id, spaceId: schema.bot.spaceId }).from(schema.bot).where(eq(schema.bot.id, botId))
    if (!b) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy bot' })
    await usableBot(tx, ctx, b.id, b.spaceId)
    return b
  })
  let r: { channelId: string }
  try { r = await ctx.deps.channels.connectEmail({ ...rest, orgId: ctx.orgId, spaceId: bot.spaceId, ownerId: ctx.user.id, botId: bot.id }) } catch (e) {
    if (e instanceof ChannelsError && e.code === 'DUPLICATE') throw new ORPCError('BAD_REQUEST', { message: e.message })
    fromChannelsError(e, EMAIL_ERR)
  }
  await auditMail(ctx, 'channels.connect', r.channelId, rest)
  return r
}

/** NC4: nối lại hộp thư email (mật khẩu mới): chỉ người nối. */
export async function channelsReconnectEmail(ctx: ChCtx, input: ReconnectEmailT) {
  await needFeature(ctx)
  const c = await withTenant(ctx.deps.appDb, ctx.tenant, (tx) => ownerChannel(tx, ctx, input.channelId))
  if (c.kind !== 'email') throw new ORPCError('BAD_REQUEST', { message: NOT_EMAIL })
  try { await ctx.deps.channels.reconnectEmail(input) } catch (e) { fromChannelsError(e, EMAIL_ERR) }
  await auditMail(ctx, 'channels.reconnect', c.id)
  return { ok: true as const }
}

/** NC8a: nối kênh website chat widget. Như Telegram: cần quyền đặt bot trả lời khách (chủ bot hoặc quản trị). */
export async function channelsConnectWidget(ctx: ChCtx, input: { botId: string; name: string; origins: string[] }) {
  await needFeature(ctx)
  const bot = await withTenant(ctx.deps.appDb, ctx.tenant, async (tx) => {
    const [b] = await tx.select({ id: schema.bot.id, spaceId: schema.bot.spaceId }).from(schema.bot).where(eq(schema.bot.id, input.botId))
    if (!b) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy bot' })
    await usableBot(tx, ctx, b.id, b.spaceId)
    return b
  })
  try { return await ctx.deps.channels.widgetConnect({ orgId: ctx.orgId, spaceId: bot.spaceId, ownerId: ctx.user.id, botId: bot.id, name: input.name, origins: input.origins }) } catch (e) { fromChannelsError(e) }
}

const NOT_WIDGET = 'Kênh này không phải khung chat website'
async function ownerWidget(ctx: ChCtx, channelId: string) {
  const c = await withTenant(ctx.deps.appDb, ctx.tenant, (tx) => ownerChannel(tx, ctx, channelId))
  if (c.kind !== 'web_widget') throw new ORPCError('BAD_REQUEST', { message: NOT_WIDGET })
  return c
}
export async function channelsUpdateWidget(ctx: ChCtx, input: { channelId: string; widget?: WidgetConfig; origins?: string[] }) {
  await needFeature(ctx)
  await ownerWidget(ctx, input.channelId)
  try { await ctx.deps.channels.widgetUpdate({ channelId: input.channelId, actorId: ctx.user.id, ...(input.widget ? { widget: input.widget } : {}), ...(input.origins ? { origins: input.origins } : {}) }) } catch (e) { fromChannelsError(e) }
  return { ok: true as const }
}
export async function channelsRotateWidgetKey(ctx: ChCtx, input: { channelId: string }) {
  await needFeature(ctx)
  await ownerWidget(ctx, input.channelId)
  try { return await ctx.deps.channels.widgetRotate({ channelId: input.channelId, actorId: ctx.user.id }) } catch (e) { fromChannelsError(e) }
}

export async function channelsConnectTelegram(ctx: ChCtx, input: { token: string; botId: string }) {
  await needFeature(ctx)
  const bot = await withTenant(ctx.deps.appDb, ctx.tenant, async (tx) => {
    const [b] = await tx.select({ id: schema.bot.id, spaceId: schema.bot.spaceId, ownerId: schema.bot.ownerId }).from(schema.bot).where(eq(schema.bot.id, input.botId))
    if (!b) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy bot' })
    // Bot trả lời người lạ thay chủ bot: cần quyền sửa bot (chủ bot hoặc quản trị).
    await usableBot(tx, ctx, b.id, b.spaceId)
    return b
  })
  try { return await ctx.deps.channels.connectTelegram({ orgId: ctx.orgId, spaceId: bot.spaceId, ownerId: ctx.user.id, botId: bot.id, token: input.token }) } catch (e) { fromChannelsError(e) }
}

/** Zalo cá nhân: kênh mới cần quyền đặt bot trả lời khách (như Telegram); Quét lại chỉ người nối. Phiên Zalo không đi qua API. */
export async function channelsZaloStart(ctx: ChCtx, input: { botId?: string; channelId?: string }) {
  await needFeature(ctx)
  const p = await withTenant(ctx.deps.appDb, ctx.tenant, async (tx) => {
    if (input.channelId) {
      const c = await ownerChannel(tx, ctx, input.channelId)
      if (c.kind !== 'zalo_personal') throw new ORPCError('BAD_REQUEST', { message: NOT_ZALO })
      return { ownerId: ctx.user.id, channelId: c.id }
    }
    const [b] = await tx.select({ id: schema.bot.id, spaceId: schema.bot.spaceId, archivedAt: schema.bot.archivedAt, deletedAt: schema.bot.deletedAt }).from(schema.bot).where(eq(schema.bot.id, input.botId!))
    if (!b) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy bot' })
    if (b.archivedAt || b.deletedAt) throw new ORPCError('BAD_REQUEST', { message: BOT_UNUSABLE })
    await usableBot(tx, ctx, b.id, b.spaceId)
    return { ownerId: ctx.user.id, orgId: ctx.orgId, spaceId: b.spaceId, botId: b.id }
  })
  try { return await ctx.deps.channels.zaloStart(p) } catch (e) { fromChannelsError(e) }
}
export async function channelsZaloStatus(ctx: ChCtx, input: { loginId: string }) {
  await needFeature(ctx)
  try { return await ctx.deps.channels.zaloStatus({ loginId: input.loginId, userId: ctx.user.id }) } catch (e) { fromChannelsError(e) }
}
export async function channelsZaloCancel(ctx: ChCtx, input: { loginId: string }) {
  await needFeature(ctx)
  try { await ctx.deps.channels.zaloCancel({ loginId: input.loginId, userId: ctx.user.id }) } catch (e) { fromChannelsError(e) }
  return { ok: true as const }
}

export async function channelsReconnect(ctx: ChCtx, input: { channelId: string; token?: string }) {
  await needFeature(ctx)
  const c = await withTenant(ctx.deps.appDb, ctx.tenant, (tx) => ownerChannel(tx, ctx, input.channelId))
  if (c.kind === 'zalo_personal') throw new ORPCError('BAD_REQUEST', { message: ZALO_RECONNECT })
  try { await ctx.deps.channels.reconnect(input) } catch (e) { fromChannelsError(e) }
  return { ok: true as const }
}

export async function channelsUpdate(ctx: ChCtx, input: { channelId: string; patch: Record<string, unknown> & { defaultBotId?: string | null; audience?: 'guest' | 'member' } }) {
  await needFeature(ctx)
  let audit: { before: string; after: string } | null = null
  const out = await withTenant(ctx.deps.appDb, ctx.tenant, async (tx) => {
    const c = await ownerChannel(tx, ctx, input.channelId)
    if (input.patch.defaultBotId !== undefined && input.patch.defaultBotId !== null) await usableBot(tx, ctx, input.patch.defaultBotId, c.spaceId)
    if (input.patch.audience !== undefined && input.patch.audience !== c.audience) {
      if (!isMemberKind(c.kind)) throw new ORPCError('BAD_REQUEST', { message: MEMBER_KIND_ONLY })
      // Bật Thành viên: lượt chạy bằng quyền thành viên công ty, nên chỉ quản trị công ty bật; về Khách thì người nối làm được.
      if (input.patch.audience === 'member' && !isAdminRole(ctx.role)) throw new ORPCError('FORBIDDEN', { message: MEMBER_ADMIN_ONLY })
      audit = { before: c.audience, after: input.patch.audience }
    }
    // Giờ làm việc: cả hai có hoặc cả hai null (cả ngày); gộp với giá trị hiện có khi chỉ gửi một vế.
    const p = input.patch as { hoursFrom?: string | null; hoursTo?: string | null; afterHoursText?: string | null }
    if (p.hoursFrom !== undefined || p.hoursTo !== undefined) {
      const from = p.hoursFrom !== undefined ? p.hoursFrom : c.hoursFrom, to = p.hoursTo !== undefined ? p.hoursTo : c.hoursTo
      if ((from === null) !== (to === null)) throw new ORPCError('BAD_REQUEST', { message: HOURS_PAIR })
    }
    if (p.afterHoursText !== undefined && p.afterHoursText !== null && !p.afterHoursText.trim()) p.afterHoursText = null
    // NC4 Email: chữ ký (rỗng thành null) và bí danh (bỏ trùng) chỉ của kênh email; độ dài và địa chỉ hợp lệ đã kiểm ở hợp đồng.
    const mp = input.patch as { signature?: string | null; mailAliases?: string[] }
    if (mp.signature !== undefined || mp.mailAliases !== undefined) {
      if (c.kind !== 'email') throw new ORPCError('BAD_REQUEST', { message: MAIL_ONLY })
      if (mp.signature !== undefined) mp.signature = mp.signature?.trim() || null
      if (mp.mailAliases) mp.mailAliases = [...new Set(mp.mailAliases)]
    }
    const { defaultBotId, ...rest } = input.patch
    await tx.update(schema.channel).set({ ...rest, ...(defaultBotId !== undefined ? { defaultBotId } : {}) }).where(eq(schema.channel.id, input.channelId))
    return detailOf(tx, ctx, c.id)
  })
  // Nhật ký quản trị khi đổi Người nhắn là (audit_event chỉ systemDb ghi). Kiểu AuditAction ở packages/db chưa có 'channel.audience': ép kiểu, xem báo cáo Task 7.
  if (audit) await recordAudit(ctx.deps.systemDb as unknown as Tx, { orgId: ctx.orgId, actorUserId: ctx.user.id, action: 'channel.audience' as AuditInput['action'], targetKind: 'channel' as AuditInput['targetKind'], targetId: input.channelId, detail: audit })
  return out
}

export async function channelsStaffCandidates(ctx: ChCtx, input: { channelId: string }) {
  await needFeature(ctx)
  return withTenant(ctx.deps.appDb, ctx.tenant, async (tx) => {
    const c = await ownerChannel(tx, ctx, input.channelId)
    const members = await tx.select({ userId: schema.spaceMember.userId }).from(schema.spaceMember).where(eq(schema.spaceMember.spaceId, c.spaceId))
    const staff = new Set((await tx.select({ userId: schema.channelMember.userId }).from(schema.channelMember).where(eq(schema.channelMember.channelId, c.id))).map((s) => s.userId))
    const ids = members.map((m) => m.userId).filter((u) => u !== c.ownerId && !staff.has(u))
    const names = await namesOf(ctx, ids)
    return ids.map((id) => ({ id, name: names.get(id) ?? '' })).sort((a, b) => a.name.localeCompare(b.name, 'vi'))
  })
}

export async function channelsAddStaff(ctx: ChCtx, input: { channelId: string; userId: string }) {
  await needFeature(ctx)
  await withTenant(ctx.deps.appDb, ctx.tenant, async (tx) => {
    const c = await ownerChannel(tx, ctx, input.channelId)
    const [m] = await tx.select({ userId: schema.spaceMember.userId }).from(schema.spaceMember).where(and(eq(schema.spaceMember.spaceId, c.spaceId), eq(schema.spaceMember.userId, input.userId)))
    if (!m) throw new ORPCError('BAD_REQUEST', { message: 'Người này chưa ở space của kênh' })
    await tx.insert(schema.channelMember).values({ channelId: c.id, userId: input.userId, orgId: ctx.orgId, addedBy: ctx.user.id }).onConflictDoNothing()
  })
  return { ok: true as const }
}

export async function channelsRemoveStaff(ctx: ChCtx, input: { channelId: string; userId: string }) {
  await needFeature(ctx)
  await withTenant(ctx.deps.appDb, ctx.tenant, async (tx) => {
    const c = await ownerChannel(tx, ctx, input.channelId)
    await tx.delete(schema.channelMember).where(and(eq(schema.channelMember.channelId, c.id), eq(schema.channelMember.userId, input.userId)))
    // Hội thoại đang giao cho người bị bớt thì bỏ người phụ trách.
    await tx.update(schema.channelThread).set({ assigneeId: null }).where(and(eq(schema.channelThread.channelId, c.id), eq(schema.channelThread.assigneeId, input.userId)))
  })
  return { ok: true as const }
}

export async function channelsBlocked(ctx: ChCtx, input: { channelId: string }) {
  await needFeature(ctx)
  return withTenant(ctx.deps.appDb, ctx.tenant, async (tx) => {
    const c = await staffChannel(tx, ctx, input.channelId)
    const rows = await tx.select({ contactId: schema.channelContact.id, name: schema.channelContact.displayName }).from(schema.channelContact)
      .where(and(eq(schema.channelContact.channelId, c.id), eq(schema.channelContact.state, 'blocked'))).orderBy(schema.channelContact.displayName)
    return rows
  })
}

export async function channelsUnblock(ctx: ChCtx, input: { contactId: string }) {
  await needFeature(ctx)
  await withTenant(ctx.deps.appDb, ctx.tenant, async (tx) => {
    const [k] = await tx.select({ channelId: schema.channelContact.channelId }).from(schema.channelContact).where(and(eq(schema.channelContact.id, input.contactId), eq(schema.channelContact.state, 'blocked')))
    if (!k) throw new ORPCError('NOT_FOUND', { message: 'Không có khách này' })
    const c = await ownerChannel(tx, ctx, k.channelId)
    await tx.update(schema.channelContact).set({ state: 'allowed' }).where(and(eq(schema.channelContact.id, input.contactId), eq(schema.channelContact.channelId, c.id)))
  })
  return { ok: true as const }
}

export async function channelsRemove(ctx: ChCtx, input: { channelId: string }) {
  await needFeature(ctx)
  await withTenant(ctx.deps.appDb, ctx.tenant, (tx) => ownerChannel(tx, ctx, input.channelId))
  try { await ctx.deps.channels.remove(input) } catch (e) { fromChannelsError(e) }
  return { ok: true as const }
}

/** Menu "Nối kênh": apps/channels không chạy thì coi như chưa cấu hình (mục xám), không báo lỗi. */
export async function channelsProviders(ctx: ChCtx) {
  await needFeature(ctx)
  try { return await ctx.deps.channels.oauthProviders() } catch { return { meta: false, zalo: false } }
}
/** Lượt đăng nhập gắn người ở apps/channels: userId luôn là người đang gọi. Lỗi mang câu tiếng Việt của apps/channels. */
export async function channelsOAuthPages(ctx: ChCtx, input: { oauthId: string }) {
  await needFeature(ctx)
  try { return await ctx.deps.channels.oauthPages({ oauthId: input.oauthId, userId: ctx.user.id }) } catch (e) { fromChannelsError(e, {}) }
}
export async function channelsOAuthConnect(ctx: ChCtx, input: { oauthId: string; pages: string[]; instagram: string[] }) {
  await needFeature(ctx)
  // Kiểm lại quyền lúc nối (lượt đăng nhập sống 10 phút: người gọi có thể đã mất quyền, bot đã lưu trữ). Chỉ đọc đích của lượt
  // (bot/kênh/space), không đọc state, mã hay danh sách Page. Không có lượt của người này: để apps/channels trả câu lỗi của nó.
  const [o] = await ctx.deps.systemDb.select({ botId: schema.channelOAuth.botId, spaceId: schema.channelOAuth.spaceId, channelId: schema.channelOAuth.channelId })
    .from(schema.channelOAuth).where(and(eq(schema.channelOAuth.id, input.oauthId), eq(schema.channelOAuth.userId, ctx.user.id), eq(schema.channelOAuth.orgId, ctx.orgId)))
  if (o) {
    await withTenant(ctx.deps.appDb, ctx.tenant, async (tx) => {
      if (o.channelId) { await ownerChannel(tx, ctx, o.channelId); return }
      const [b] = await tx.select({ id: schema.bot.id }).from(schema.bot).where(eq(schema.bot.id, o.botId ?? ''))
      if (!b) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy bot' })
      await usableBot(tx, ctx, b.id, o.spaceId)
    })
  }
  try { return await ctx.deps.channels.oauthConnect({ oauthId: input.oauthId, userId: ctx.user.id, pages: input.pages, instagram: input.instagram }) } catch (e) { fromChannelsError(e, {}) }
}
