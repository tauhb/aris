// packages/db/src/notifications.ts
import { and, desc, eq, inArray, notInArray, isNotNull, isNull, like, lt, sql } from 'drizzle-orm'
import { NOTIFICATION_CHANNELS, NOTIFY_LIMITS, notificationType, type NotificationAction, type NotificationChannel, type NotificationType } from '@aris/contracts'
import type { Db } from './client.ts'
import { DEFAULT_TIMEZONE } from './schedule.ts'
import { notification, notificationDelivery, notificationPref, orgPolicy } from './schema/app.ts'
import type { Tx } from './tenant.ts'

export interface NotifyInput {
  orgId: string; userIds: string[]; type: string
  title: string; body: string; link?: string; actions?: NotificationAction[]; data?: Record<string, unknown>
  dedupeKey: string; now?: Date
}
export interface PrefRow { type: string; channel: string; enabled: boolean }
export type NotificationRow = typeof notification.$inferSelect

export const NOTIFY_EVENT = (userId: string) => `user:${userId}`

/** Bắt buộc trong app → luôn bật; còn lại: dòng của người > mặc định công ty > mặc định của loại. */
export function resolveChannels(type: NotificationType, mine: PrefRow[], org: PrefRow[]): NotificationChannel[] {
  const all: NotificationChannel[] = [...NOTIFICATION_CHANNELS]
  return all.filter((ch) => {
    if (ch === 'in_app' && type.mandatoryInApp) return true
    const pick = (rows: PrefRow[]) => rows.find((r) => r.type === type.code && r.channel === ch)?.enabled
    return pick(mine) ?? pick(org) ?? type.defaultChannels.includes(ch)
  })
}

function offsetMs(d: Date, tz: string): number {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    .formatToParts(d).map((x) => [x.type, x.value]))
  return Date.UTC(+p.year!, +p.month! - 1, +p.day!, +p.hour!, +p.minute!, +p.second!) - d.getTime()
}

/** Lần kế tiếp đồng hồ ở `tz` chỉ `hour`:00 (sau `now`). */
export function nextDigestAt(now: Date, tz: string, hour: number): Date {
  for (let add = 0; add < 3; add++) {
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(now.getTime() + add * 86_400_000))
    const guess = new Date(`${day}T${String(hour).padStart(2, '0')}:00:00Z`)
    const at = new Date(guess.getTime() - offsetMs(guess, tz))
    if (at > now) return at
  }
  throw new Error('nextDigestAt: không tính được')
}

export async function notificationPolicyOf(db: Db | Tx, orgId: string): Promise<{ timezone: string; digestHour: number }> {
  const [p] = await db.select({ timezone: orgPolicy.timezone, digestHour: orgPolicy.digestHour }).from(orgPolicy).where(eq(orgPolicy.orgId, orgId))
  return { timezone: p?.timezone ?? DEFAULT_TIMEZONE, digestHour: p?.digestHour ?? 8 }
}

export async function prefsOf(db: Db | Tx, orgId: string, userId: string | null): Promise<PrefRow[]> {
  return db.select({ type: notificationPref.type, channel: notificationPref.channel, enabled: notificationPref.enabled }).from(notificationPref)
    .where(and(eq(notificationPref.orgId, orgId), userId === null ? isNull(notificationPref.userId) : eq(notificationPref.userId, userId)))
}

const cut = (s: string, n: number) => Array.from(s).slice(0, n).join('')

async function notifyTx(tx: Db | Tx, p: NotifyInput): Promise<{ created: string[] }> {
  const type = notificationType(p.type)
  if (!type) throw new Error(`Loại thông báo không có: ${p.type}`)
  const now = p.now ?? new Date()
  const policy = await notificationPolicyOf(tx, p.orgId)
  const orgPrefs = await prefsOf(tx, p.orgId, null)
  const created: string[] = []
  for (const userId of [...new Set(p.userIds)]) {
    const fields = {
      type: type.code, severity: type.severity,
      title: cut(p.title, NOTIFY_LIMITS.title), body: cut(p.body, NOTIFY_LIMITS.body), link: p.link ?? null,
      actions: (p.actions ?? []).slice(0, NOTIFY_LIMITS.actions), data: p.data ?? {}, createdAt: now,
    }
    // Cùng khoá: dòng chưa resolve thì bỏ qua (không trả id); dòng đã resolve thì mở lại (chưa đọc, nội dung mới).
    const [row] = await tx.insert(notification).values({ orgId: p.orgId, userId, dedupeKey: p.dedupeKey, ...fields })
      .onConflictDoUpdate({
        target: [notification.orgId, notification.userId, notification.dedupeKey],
        set: { ...fields, resolvedAt: null, readAt: null },
        setWhere: isNotNull(notification.resolvedAt),
      }).returning({ id: notification.id })
    if (!row) continue
    created.push(row.id)
    const channels = resolveChannels(type, await prefsOf(tx, p.orgId, userId), orgPrefs)
    // Dòng mới thì chưa có dòng gửi nào; dòng mở lại thì bỏ kênh nay đã tắt, đặt lại các dòng còn lại về chờ gửi.
    await tx.delete(notificationDelivery).where(and(eq(notificationDelivery.notificationId, row.id),
      channels.length ? notInArray(notificationDelivery.channel, channels) : undefined))
    if (channels.length) {
      await tx.insert(notificationDelivery).values(channels.map((channel) => {
        const digest = channel === 'email' && type.severity !== 'critical' && !type.delaySec
        return { orgId: p.orgId, notificationId: row.id, channel, digest, nextAt: digest ? nextDigestAt(now, policy.timezone, policy.digestHour) : new Date(now.getTime() + (type.delaySec?.[channel] ?? 0) * 1000) }
      })).onConflictDoUpdate({
        target: [notificationDelivery.notificationId, notificationDelivery.channel],
        set: { state: 'pending', attempts: 0, error: null, sentAt: null, digest: sql`excluded.digest`, nextAt: sql`excluded.next_at` },
      })
    }
    await tx.execute(sql`select pg_notify('aris_events', ${NOTIFY_EVENT(userId)})`)
  }
  return { created }
}

/**
 * Ghi thông báo; tự mở một giao dịch riêng.
 * Phải chạy bằng db hệ thống/chủ (sys), KHÔNG qua withTenant(appDb): RLS của người dùng không cho ghi thông báo của người khác.
 * Khử trùng theo (org, người, dedupeKey): khoá đang mở thì bỏ qua (không có trong `created`);
 * khoá đã resolve (vd trần đã nâng rồi lại vượt) thì MỞ LẠI: chưa đọc, nội dung mới, các dòng gửi về chờ gửi, và có trong `created`.
 */
export function notify(db: Db, p: NotifyInput): Promise<{ created: string[] }> {
  return db.transaction((tx) => notifyTx(tx, p))
}

/**
 * Ghi thông báo trong giao dịch của nơi phát (nhận Tx): rollback thì thông báo cũng không còn.
 * Tx phải thuộc db hệ thống/chủ (sys.transaction), không phải withTenant(appDb). Khử trùng và mở lại như notify().
 */
export function notifyIn(tx: Tx, p: NotifyInput): Promise<{ created: string[] }> {
  return notifyTx(tx, p)
}

export function listNotifications(tx: Tx, userId: string, o: { before?: Date; limit?: number } = {}): Promise<NotificationRow[]> {
  return tx.select().from(notification)
    .where(and(eq(notification.userId, userId), o.before ? lt(notification.createdAt, o.before) : undefined))
    .orderBy(desc(notification.createdAt), desc(notification.id)).limit(Math.min(o.limit ?? NOTIFY_LIMITS.page, 100))
}

export async function unreadCount(tx: Tx, userId: string): Promise<number> {
  const [r] = await tx.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(notification).where(and(eq(notification.userId, userId), isNull(notification.readAt)))
  return r?.n ?? 0
}

export function openCritical(tx: Tx, userId: string): Promise<NotificationRow[]> {
  return tx.select().from(notification).where(and(eq(notification.userId, userId), eq(notification.severity, 'critical'), isNull(notification.resolvedAt)))
    .orderBy(desc(notification.createdAt))
}

export async function markRead(tx: Tx, userId: string, ids: string[] | 'all', now = new Date()): Promise<void> {
  if (ids !== 'all' && !ids.length) return
  await tx.update(notification).set({ readAt: now })
    .where(and(eq(notification.userId, userId), isNull(notification.readAt), ids === 'all' ? undefined : inArray(notification.id, ids)))
}

/**
 * Nơi phát gọi khi việc đã xử lý (vd trần đã nâng): dải cảnh báo tắt, dòng mờ đi. Trả số dòng vừa resolve.
 * Chạy bằng db hệ thống/chủ (không withTenant(appDb)). Sau khi resolve, notify() cùng khoá sẽ mở lại dòng này.
 */
export async function resolveNotifications(db: Db | Tx, p: { orgId: string; dedupeKeyPrefix: string; now?: Date }): Promise<number> {
  const rows = await db.update(notification).set({ resolvedAt: p.now ?? new Date() })
    .where(and(eq(notification.orgId, p.orgId), isNull(notification.resolvedAt), like(notification.dedupeKey, `${p.dedupeKeyPrefix.replace(/[\\%_]/g, '\\$&')}%`)))
    .returning({ userId: notification.userId })
  for (const u of new Set(rows.map((r) => r.userId))) await db.execute(sql`select pg_notify('aris_events', ${NOTIFY_EVENT(u)})`)
  return rows.length
}

/**
 * Như resolveNotifications nhưng khớp ĐÚNG một khoá (không theo tiền tố): `x` và `xy` là hai khoá khác nhau.
 * Chạy bằng db hệ thống/chủ. Trả số dòng vừa resolve.
 */
export async function resolveNotificationExact(db: Db | Tx, p: { orgId: string; dedupeKey: string; now?: Date }): Promise<number> {
  const rows = await db.update(notification).set({ resolvedAt: p.now ?? new Date() })
    .where(and(eq(notification.orgId, p.orgId), eq(notification.dedupeKey, p.dedupeKey), isNull(notification.resolvedAt)))
    .returning({ userId: notification.userId })
  for (const u of new Set(rows.map((r) => r.userId))) await db.execute(sql`select pg_notify('aris_events', ${NOTIFY_EVENT(u)})`)
  return rows.length
}

/** Xoá thông báo đã đọc cũ hơn 90 ngày. */
export async function cleanupNotifications(db: Db | Tx, now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - 90 * 86_400_000)
  const rows = await db.delete(notification).where(and(isNotNull(notification.readAt), lt(notification.createdAt, cutoff))).returning({ id: notification.id })
  return rows.length
}
