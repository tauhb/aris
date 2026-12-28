import { and, eq, gte, inArray, isNotNull, isNull, sql } from 'drizzle-orm'
import type { Db } from './client.ts'
import { open, openJson, seal, sealJson, unwrapSpaceKey } from './crypto.ts'
import { DEFAULT_TIMEZONE, validTimezone } from './schedule.ts'
import { bot, channel, channelHandoff, channelMember, channelThread, channelUsage, spaceKey, thread, userProfile } from './schema/app.ts'
import type { ThreadRow } from './threads.ts'
import type { Tx } from './tenant.ts'

type Q = Db | Tx
export type ChannelRow = typeof channel.$inferSelect
export type ChannelThreadRow = typeof channelThread.$inferSelect
export type ChannelHandoffRow = typeof channelHandoff.$inferSelect
/** Phiên Zalo cá nhân (zca-js): uid tài khoản, cookie đã tuần tự hoá (tough-cookie), imei, userAgent. Zalo gắn phiên với userAgent lúc quét mã. */
export interface ZaloSessionCred { uid: string; cookie: unknown[]; imei: string; userAgent: string }
export type MailHost = { host: string; port: number; secure: 'tls' | 'starttls' }
export type LarkDomain = 'lark' | 'feishu'
export type ChannelCredential =
  | { kind: 'telegram'; token: string; webhookSecret: string }
  | ({ kind: 'zalo_personal' } & ZaloSessionCred)
  /** Zalo Bot Platform: token từ Zalo Bot Manager; secret webhook do aris sinh. */
  | { kind: 'zalo_bot'; token: string; webhookSecret: string }
  /** Slack Socket Mode: bot token (xoxb-) gửi tin, app token (xapp-, connections:write) mở socket. */
  | { kind: 'slack'; botToken: string; appToken: string }
  | { kind: 'lark'; appId: string; appSecret: string; domain: LarkDomain }
  /** GĐ 6E2: token Page dài hạn (lấy từ token người dài hạn qua /me/accounts). */
  | { kind: 'messenger'; pageId: string; pageToken: string }
  /** Instagram doanh nghiệp gắn Page: gửi bằng token của Page. */
  | { kind: 'instagram'; pageId: string; igUserId: string; pageToken: string }
  /** Zalo OA: mã truy cập (~25 giờ) và mã làm mới dùng một lần; accessExpiresAt ISO. */
  | { kind: 'zalo_oa'; oaId: string; accessToken: string; refreshToken: string; accessExpiresAt: string }
  /** NC8a: khoá ký phiên khách của widget (HMAC); khoá công khai nằm ở cột public_key. */
  | { kind: 'web_widget'; signSecret: string }
  /** NC4 Email: hộp thư IMAP/SMTP. password là mật khẩu ứng dụng; sentFolder null = chưa dò thư mục Đã gửi. */
  | { kind: 'email'; address: string; username: string; password: string; provider: 'google' | 'zoho' | 'other'; zohoRegion?: 'com' | 'eu' | 'in'; imap: MailHost; smtp: MailHost; sentFolder: string | null }

/** NC8a: tìm kênh widget theo khoá công khai; chỉ trả kênh kind 'web_widget'. */
export async function loadWidgetChannel(db: Q, publicKey: string): Promise<ChannelRow | null> {
  const [r] = await db.select().from(channel).where(and(eq(channel.publicKey, publicKey), eq(channel.kind, 'web_widget')))
  return r ?? null
}

export const CUSTOMER_FOLDER = 'guest-docs' as const
/** GĐ 6E2: ảnh/tệp khách gửi và ảnh đại diện khách. Không gửi ra kênh, không hiện trong tệp của bot. */
export const GUEST_FOLDER = 'guest-uploads' as const

const credAad = (id: string) => `channel:${id}`
export const sealChannelCredential = (master: Buffer, id: string, c: ChannelCredential) => sealJson(master, c, credAad(id))
export const openChannelCredential = (master: Buffer, row: { id: string; credential: string }) => openJson<ChannelCredential>(master, row.credential, credAad(row.id))

export async function channelSpaceKey(q: Q, master: Buffer, spaceId: string): Promise<Buffer> {
  const [k] = await q.select().from(spaceKey).where(eq(spaceKey.spaceId, spaceId))
  if (!k) throw new Error(`space ${spaceId} chưa có data key`)
  return unwrapSpaceKey(master, k.wrappedKey, spaceId)
}
const textAad = (id: string) => `channel_message:${id}`
export const sealChannelText = (key: Buffer, id: string, text: string) => seal(key, text, textAad(id))
export const openChannelText = (key: Buffer, id: string, sealed: string) => open(key, sealed, textAad(id))

/** Người nối đứng đầu, rồi người trực. */
export async function channelStaffIds(q: Q, channelId: string): Promise<string[]> {
  const [c] = await q.select({ ownerId: channel.ownerId }).from(channel).where(eq(channel.id, channelId))
  if (!c) return []
  const ms = await q.select({ userId: channelMember.userId }).from(channelMember).where(eq(channelMember.channelId, channelId))
  return [c.ownerId, ...ms.map((m) => m.userId).filter((u) => u !== c.ownerId)]
}

export const hourStart = (now: Date) => new Date(Math.floor(now.getTime() / 3_600_000) * 3_600_000)

function wallParts(now: Date, timeZone: string) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
    .formatToParts(now).map((x) => [x.type, x.value])) as Record<string, string>
  return { y: Number(p.year), m: Number(p.month), d: Number(p.day), h: Number(p.hour), mi: Number(p.minute), s: Number(p.second) }
}
/** Độ lệch (ms) của múi giờ so với UTC tại một thời điểm. */
function offsetAt(at: Date, timeZone: string): number {
  const w = wallParts(at, timeZone)
  return Date.UTC(w.y, w.m - 1, w.d, w.h, w.mi, w.s) - Math.floor(at.getTime() / 1000) * 1000
}
/** 0 giờ hôm nay theo múi giờ cho trước; độ lệch tính lại tại chính mốc 0 giờ (đúng ngày đổi giờ). Ghi chú: giới hạn theo ngày cộng các ô giờ UTC (channel_usage.hour), nên múi giờ lệch phút (vd +05:30) tính xấp xỉ theo ô giờ chứa mốc. */
export function dayStart(now: Date, timeZone: string): Date {
  const w = wallParts(now, timeZone)
  const midnightWall = Date.UTC(w.y, w.m - 1, w.d)
  let guess = new Date(midnightWall - offsetAt(now, timeZone))
  guess = new Date(midnightWall - offsetAt(guess, timeZone))
  return guess
}
export function localDay(now: Date, timeZone: string): string {
  const w = wallParts(now, timeZone)
  return `${w.y}-${String(w.m).padStart(2, '0')}-${String(w.d).padStart(2, '0')}`
}
export async function ownerTimezone(q: Q, userId: string): Promise<string> {
  const [p] = await q.select({ tz: userProfile.timezone }).from(userProfile).where(eq(userProfile.userId, userId))
  return p?.tz && validTimezone(p.tz) ? p.tz : DEFAULT_TIMEZONE
}

export async function addChannelUsage(q: Q, p: { orgId: string; channelId: string; threadId: string; contactId: string | null; messages: number; tokens: number; at: Date }): Promise<void> {
  await q.insert(channelUsage).values({ orgId: p.orgId, channelId: p.channelId, threadId: p.threadId, contactId: p.contactId ?? '', hour: hourStart(p.at), messages: p.messages, tokens: p.tokens })
    .onConflictDoUpdate({
      target: [channelUsage.threadId, channelUsage.contactId, channelUsage.hour],
      set: { messages: sql`${channelUsage.messages} + ${p.messages}`, tokens: sql`${channelUsage.tokens} + ${p.tokens}` },
    })
}

/** Riêng: đếm theo khách (mọi hội thoại của khách đó). Nhóm: theo hội thoại. Phòng (GĐ 6E3): cộng mọi hội thoại của phòng. */
export async function channelUsageOf(q: Q, scope: { threadId: string } | { contactId: string } | { threadIds: string[] }, since: Date): Promise<{ messages: number; tokens: number }> {
  const by = 'threadIds' in scope ? and(inArray(channelUsage.threadId, scope.threadIds.length ? scope.threadIds : ['']), eq(channelUsage.contactId, ''))
    : 'threadId' in scope ? and(eq(channelUsage.threadId, scope.threadId), eq(channelUsage.contactId, '')) : eq(channelUsage.contactId, scope.contactId)
  const [r] = await q.select({ messages: sql<number>`coalesce(sum(${channelUsage.messages}), 0)::int`, tokens: sql<number>`coalesce(sum(${channelUsage.tokens}), 0)::int` })
    .from(channelUsage).where(and(by, gte(channelUsage.hour, since)))
  return { messages: r?.messages ?? 0, tokens: r?.tokens ?? 0 }
}

/** Phiên khách trong runtime: thư mục phiên dsh đặt theo cặp (bot, thread hệ thống). */
export interface GuestThreadRef { botId: string; threadId: string }

/**
 * Xoá thread hệ thống (kind 'channel') của các hội thoại kênh, kèm run và tin (cascade). Gọi trước khi xoá kênh hay hội thoại:
 * aris_thread_id chỉ set null nên thiếu bước này thread mồ côi ở lại. Trả cặp (bot, thread) để runtime dọn thư mục phiên khách.
 */
export async function deleteGuestThreads(q: Q, of: { channelId: string } | { channelThreadId: string }): Promise<GuestThreadRef[]> {
  const ids = q.select({ id: channelThread.arisThreadId }).from(channelThread)
    .where(and(isNotNull(channelThread.arisThreadId), 'channelId' in of ? eq(channelThread.channelId, of.channelId) : eq(channelThread.id, of.channelThreadId)))
  const gone = await q.delete(thread).where(and(eq(thread.kind, 'channel'), inArray(thread.id, ids))).returning({ id: thread.id, botId: thread.botId })
  return gone.flatMap((t) => (t.botId ? [{ botId: t.botId, threadId: t.id }] : []))
}

/**
 * Thread hệ thống của lượt khách cho cặp (hội thoại kênh, bot). Đổi bot thì tạo thread mới (phiên mới) và xoá thread cũ (run, tin theo);
 * `replaced` là phiên cũ để runtime dọn thư mục.
 */
export async function ensureGuestThread(tx: Tx, p: { botId: string; channelThreadId: string }): Promise<{ thread: ThreadRow; replaced: GuestThreadRef | null }> {
  const [ct] = await tx.select().from(channelThread).where(eq(channelThread.id, p.channelThreadId)).for('update')
  if (!ct) throw new Error('không có hội thoại kênh')
  let old: ThreadRow | undefined
  if (ct.arisThreadId) {
    const [t] = await tx.select().from(thread).where(eq(thread.id, ct.arisThreadId))
    if (t && t.botId === p.botId) return { thread: t, replaced: null }
    old = t
  }
  const [b] = await tx.select({ orgId: bot.orgId, spaceId: bot.spaceId }).from(bot).where(eq(bot.id, p.botId))
  if (!b) throw new Error('không có bot')
  const [c] = await tx.select({ orgId: channel.orgId, spaceId: channel.spaceId }).from(channel).where(eq(channel.id, ct.channelId))
  if (!c || c.orgId !== b.orgId || c.spaceId !== b.spaceId) throw new Error('bot không thuộc space của kênh')
  const [t] = await tx.insert(thread).values({ orgId: b.orgId, spaceId: b.spaceId, botId: p.botId, kind: 'channel' }).returning()
  await tx.update(channelThread).set({ arisThreadId: t!.id }).where(eq(channelThread.id, ct.id))
  if (old?.kind === 'channel') await tx.delete(thread).where(eq(thread.id, old.id))
  return { thread: t!, replaced: old?.kind === 'channel' && old.botId ? { botId: old.botId, threadId: old.id } : null }
}

/** Hội thoại này và mọi hội thoại cùng phòng: người trực thao tác trên một dòng đại diện, thẻ chuyển người có thể nằm ở hội thoại của bot khác. */
const sameRoom = (threadId: string) => sql`${channelHandoff.threadId} in (select t.id from channel_thread t where t.id = ${threadId}
  or t.room_id = (select me.room_id from channel_thread me where me.id = ${threadId}))`

/** Người trực trả lời, tiếp quản hay chủ gõ từ app gốc: đánh dấu đã có người động tới (dừng nhắc). Áp cả phòng. */
export async function markHandoffAnswered(q: Q, threadId: string, staffId: string | null, at: Date): Promise<void> {
  await q.update(channelHandoff).set({ answeredAt: at, answeredBy: staffId }).where(and(sameRoom(threadId), isNull(channelHandoff.closedAt), isNull(channelHandoff.answeredAt)))
}

/** Trả cho bot, chặn khách, hết ca: đóng dòng mở. Áp cả phòng. */
export async function closeHandoff(q: Q, threadId: string, at: Date): Promise<void> {
  await q.update(channelHandoff).set({ closedAt: at }).where(and(sameRoom(threadId), isNull(channelHandoff.closedAt)))
}

