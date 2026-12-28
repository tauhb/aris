// apps/api/src/notifications/routes.ts
import { ORPCError } from '@orpc/server'
import { and, eq, gte, isNull, sql } from 'drizzle-orm'
import { NOTIFICATION_CHANNELS, NOTIFICATION_TYPES, notificationType, type NotificationChannel } from '@aris/contracts'
import { listNotifications, markRead, notificationPolicyOf, NOTIFY_EVENT, openCritical, prefsOf, resolveChannels, schema, unreadCount, withTenant, type NotificationRow, type Tenant } from '@aris/db'
import type { AppDeps } from '../app.ts'
import { adminWrite, needAdmin, type AdminCtx } from '../admin/guard.ts'

type Ctx = { deps: AppDeps; tenant: Tenant; user: { id: string }; orgId: string }
const LOCKED_MSG = 'Luôn bật trong app: loại này không tắt được.'

const item = (n: NotificationRow) => ({
  id: n.id, type: n.type, severity: n.severity as 'info' | 'warning' | 'critical', title: n.title, body: n.body, link: n.link,
  actions: n.actions, createdAt: n.createdAt.toISOString(), read: n.readAt !== null, resolved: n.resolvedAt !== null,
})

export const notificationsList = (c: Ctx, i: { before?: string; limit?: number }) =>
  withTenant(c.deps.appDb, c.tenant, async (tx) => ({ items: (await listNotifications(tx, c.user.id, { before: i.before ? new Date(i.before) : undefined, limit: i.limit })).map(item) }))

export const notificationsUnread = (c: Ctx) =>
  withTenant(c.deps.appDb, c.tenant, async (tx) => ({ count: await unreadCount(tx, c.user.id), critical: (await openCritical(tx, c.user.id)).map(item) }))

export async function notificationsMarkRead(c: Ctx, i: { ids?: string[]; all?: boolean }) {
  await withTenant(c.deps.appDb, c.tenant, (tx) => markRead(tx, c.user.id, i.all ? 'all' : (i.ids ?? [])))
  return { ok: true as const }
}

const WATCH_MS = 25_000

/** Chờ tối đa 25 giây. changed = có thông báo (hay đổi trạng thái) đến trước hạn và yêu cầu chưa bị huỷ; không truy vấn thêm. */
export async function notificationsWatch(c: Ctx, signal?: AbortSignal) {
  const started = Date.now()
  await c.deps.events.waitFor(NOTIFY_EVENT(c.user.id), WATCH_MS, signal)
  // waitFor cũng resolve khi hết giờ hoặc khi huỷ: chỉ tính là đổi nếu về sớm và chưa huỷ.
  return { changed: !signal?.aborted && Date.now() - started < WATCH_MS - 500 }
}

/** Kênh đẩy chỉ hiện khi máy chủ có khoá VAPID. */
const channelsOf = (deps: AppDeps): NotificationChannel[] => NOTIFICATION_CHANNELS.filter((c) => c !== 'push' || !!deps.env.vapid)

function cellsOf(channels: NotificationChannel[], mine: Array<{ type: string; channel: string; enabled: boolean }>, org: Array<{ type: string; channel: string; enabled: boolean }>) {
  return NOTIFICATION_TYPES.flatMap((t) => {
    const on = resolveChannels(t, mine, org), orgOn = resolveChannels(t, [], org)
    return channels.map((channel) => ({ type: t.code, channel, enabled: on.includes(channel), locked: channel === 'in_app' && t.mandatoryInApp, changed: on.includes(channel) !== orgOn.includes(channel) }))
  })
}

export const notificationsPrefs = (c: Ctx) => withTenant(c.deps.appDb, c.tenant, async (tx) => ({
  types: NOTIFICATION_TYPES.map(({ code, label, group, severity, mandatoryInApp }) => ({ code, label, group, severity, mandatoryInApp })),
  channels: channelsOf(c.deps),
  cells: cellsOf(channelsOf(c.deps), await prefsOf(tx, c.orgId, c.user.id), await prefsOf(tx, c.orgId, null)),
}))

function checkPref(i: { type: string; channel: string }) {
  const t = notificationType(i.type)
  if (!t) throw new ORPCError('BAD_REQUEST', { message: 'Loại thông báo không có.' })
  if (i.channel === 'in_app' && t.mandatoryInApp) throw new ORPCError('BAD_REQUEST', { message: LOCKED_MSG })
}

export async function notificationsSetPref(c: Ctx, i: { type: string; channel: NotificationChannel; enabled: boolean }) {
  checkPref(i)
  const p = schema.notificationPref
  await withTenant(c.deps.appDb, c.tenant, async (tx) => {
    await tx.delete(p).where(and(eq(p.orgId, c.orgId), eq(p.userId, c.user.id), eq(p.type, i.type), eq(p.channel, i.channel)))
    await tx.insert(p).values({ orgId: c.orgId, userId: c.user.id, type: i.type, channel: i.channel, enabled: i.enabled })
  })
  return { ok: true as const }
}

export async function notificationsResetPrefs(c: Ctx) {
  const p = schema.notificationPref
  await withTenant(c.deps.appDb, c.tenant, (tx) => tx.delete(p).where(and(eq(p.orgId, c.orgId), eq(p.userId, c.user.id))))
  return { ok: true as const }
}

export async function adminNotificationsPrefs(ctx: AdminCtx) {
  needAdmin(ctx)
  const sys = ctx.deps.systemDb
  const org = await prefsOf(sys, ctx.orgId, null)
  const policy = await notificationPolicyOf(sys, ctx.orgId)
  const d = schema.notificationDelivery
  const [f] = await sys.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(d)
    .where(and(eq(d.orgId, ctx.orgId), eq(d.channel, 'email'), eq(d.state, 'failed'), gte(d.nextAt, new Date(Date.now() - 7 * 86_400_000))))
  return {
    cells: cellsOf(channelsOf(ctx.deps), [], org).map(({ changed: _c, ...x }) => x),
    timezone: policy.timezone, digestHour: policy.digestHour,
    emailConfigured: !!ctx.deps.env.smtpUrl, emailFailed7d: f?.n ?? 0,
  }
}

export async function adminNotificationsSetPref(ctx: AdminCtx, i: { type: string; channel: NotificationChannel; enabled: boolean }) {
  checkPref(i)
  const p = schema.notificationPref
  await adminWrite(ctx, { action: 'notification_pref.set', targetKind: 'org', targetId: ctx.orgId, detail: { type: i.type, channel: i.channel, enabled: i.enabled } }, async (tx) => {
    await tx.delete(p).where(and(eq(p.orgId, ctx.orgId), isNull(p.userId), eq(p.type, i.type), eq(p.channel, i.channel)))
    await tx.insert(p).values({ orgId: ctx.orgId, userId: null, type: i.type, channel: i.channel, enabled: i.enabled })
  })
  return { ok: true as const }
}

export async function adminNotificationsSetDigestHour(ctx: AdminCtx, i: { hour: number }) {
  await adminWrite(ctx, { action: 'notification_digest_hour.set', targetKind: 'org', targetId: ctx.orgId, detail: { hour: i.hour } }, async (tx) => {
    await tx.insert(schema.orgPolicy).values({ orgId: ctx.orgId, digestHour: i.hour }).onConflictDoUpdate({ target: schema.orgPolicy.orgId, set: { digestHour: i.hour } })
  })
  return { ok: true as const }
}
