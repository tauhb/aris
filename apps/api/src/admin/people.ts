import { and, asc, count, eq, ilike, inArray, isNull, type SQL } from 'drizzle-orm'
import { appKeyOf, isAdminRole, schema } from '@aris/db'
import type { SkillSource } from '@aris/db'
import { skillMeta } from '../bot-caps.ts'
import { needAdmin, type AdminCtx } from './guard.ts'

type Q = AdminCtx['deps']['systemDb']
const namesOf = async (db: Q, ids: string[]) => new Map((ids.length ? await db.select({ id: schema.user.id, name: schema.user.name }).from(schema.user).where(inArray(schema.user.id, [...new Set(ids)])) : []).map((u) => [u.id, u.name]))
/** Ký tự đặc biệt của LIKE trong ô tìm được hiểu theo nghĩa đen. */
const likeText = (q: string) => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`

/** Đồ của nhân sự → Skill: skill cá nhân chưa lưu trữ của mọi người trong công ty (metadata, không có thân skill). */
export async function adminPeopleSkills(ctx: AdminCtx, input: { userId?: string; q?: string }) {
  needAdmin(ctx)
  const sys = ctx.deps.systemDb
  const sk = schema.skill
  const where: SQL[] = [eq(sk.orgId, ctx.orgId), eq(sk.ownerKind, 'user'), isNull(sk.archivedAt)]
  if (input.userId) where.push(eq(sk.ownerUserId, input.userId))
  if (input.q?.trim()) where.push(ilike(sk.name, likeText(input.q.trim())))
  const rows = await sys.select({ id: sk.id, name: sk.name, ownerId: sk.ownerUserId, ownerKind: sk.ownerKind, source: sk.source, mandatory: sk.mandatory, disabledAt: sk.disabledAt })
    .from(sk).where(and(...where)).orderBy(asc(sk.name))
  const ids = rows.map((r) => r.id)
  const meta = await skillMeta(sys, ids)
  const names = await namesOf(sys, rows.map((r) => r.ownerId))
  const req = schema.skillPromotionRequest
  const pending = new Set(ids.length ? (await sys.select({ id: req.skillId }).from(req).where(and(eq(req.orgId, ctx.orgId), eq(req.status, 'pending'), inArray(req.skillId, ids)))).map((r) => r.id) : [])
  const bots = ids.length
    ? await sys.select({ skillId: schema.skillBot.skillId, id: schema.bot.id, name: schema.bot.name, mascot: schema.bot.mascot }).from(schema.skillBot)
      .innerJoin(schema.bot, eq(schema.bot.id, schema.skillBot.botId)).where(and(inArray(schema.skillBot.skillId, ids), isNull(schema.bot.deletedAt))).orderBy(asc(schema.bot.name))
    : []
  return rows.map((r) => ({
    id: r.id, name: r.name, ownerId: r.ownerId, ownerName: names.get(r.ownerId) ?? '', ownerKind: r.ownerKind, source: r.source as SkillSource,
    scopeText: meta.get(r.id)?.scopeText ?? '', mandatory: r.mandatory, disabled: !!r.disabledAt, pending: pending.has(r.id),
    bots: bots.filter((b) => b.skillId === r.id).map((b) => ({ id: b.id, name: b.name, mascot: b.mascot })),
  }))
}

/** Đồ của nhân sự → Kết nối: metadata mọi kết nối trong công ty. Không chọn cột token nào. */
export async function adminPeopleConnections(ctx: AdminCtx, input: { userId?: string; appKey?: string }) {
  needAdmin(ctx)
  const sys = ctx.deps.systemDb
  const c = schema.connection, cr = schema.connector
  const where: SQL[] = [eq(c.orgId, ctx.orgId), isNull(cr.archivedAt)]
  if (input.userId) where.push(eq(c.userId, input.userId))
  const rows = await sys.select({
    id: c.id, ownerId: c.userId, ownerName: schema.user.name, account: c.accountLabel, status: c.status, disabledAt: c.disabledAt, shared: c.shared,
    connectorId: cr.id, kind: cr.kind, label: cr.label, composioApp: cr.composioApp,
  }).from(c).innerJoin(cr, eq(cr.id, c.connectorId)).innerJoin(schema.user, eq(schema.user.id, c.userId))
    .where(and(...where)).orderBy(asc(cr.label), asc(c.createdAt))
  const policies = new Map((await sys.select().from(schema.orgAppPolicy).where(eq(schema.orgAppPolicy.orgId, ctx.orgId))).map((p) => [p.appKey, p]))
  const roles = new Map((await sys.select({ userId: schema.member.userId, role: schema.member.role }).from(schema.member).where(eq(schema.member.organizationId, ctx.orgId))).map((m) => [m.userId, m.role]))
  return rows.flatMap((r) => {
    const appKey = appKeyOf({ id: r.connectorId, kind: r.kind, composioApp: r.composioApp })
    if (input.appKey && input.appKey !== appKey) return []
    const p = policies.get(appKey)
    // Lý do công ty không cho kết nối này (vẫn còn chạy hay đã tắt): chặn áp mọi người; cấm tự kết nối chỉ áp nhân sự, không áp kết nối dùng chung.
    const note = p?.blocked ? `Công ty đã chặn ${r.label}`
      : p?.noMemberConnect && !r.shared && !isAdminRole((roles.get(r.ownerId) ?? 'member') as 'owner' | 'admin' | 'member') ? `Công ty đã cấm tự kết nối ${r.label}` : null
    return [{ id: r.id, ownerId: r.ownerId, ownerName: r.ownerName, kind: r.kind, label: r.label, appKey, account: r.account, status: r.status, disabled: !!r.disabledAt, shared: r.shared, note }]
  })
}

/** Đồ của nhân sự → Bot: bot chưa xoá của công ty, số skill được gán và số kết nối được gán. */
export async function adminPeopleBots(ctx: AdminCtx, input: { userId?: string; spaceId?: string }) {
  needAdmin(ctx)
  const sys = ctx.deps.systemDb
  const b = schema.bot
  const where: SQL[] = [eq(b.orgId, ctx.orgId), isNull(b.deletedAt)]
  if (input.userId) where.push(eq(b.ownerId, input.userId))
  if (input.spaceId) where.push(eq(b.spaceId, input.spaceId))
  const rows = await sys.select({ id: b.id, name: b.name, mascot: b.mascot, spaceId: b.spaceId, spaceName: schema.space.name, ownerId: b.ownerId })
    .from(b).innerJoin(schema.space, eq(schema.space.id, b.spaceId)).where(and(...where)).orderBy(asc(b.name))
  const ids = rows.map((r) => r.id)
  const sk = ids.length ? await sys.select({ id: schema.skillBot.botId, n: count() }).from(schema.skillBot).innerJoin(schema.skill, eq(schema.skill.id, schema.skillBot.skillId))
    .where(and(inArray(schema.skillBot.botId, ids), isNull(schema.skill.archivedAt))).groupBy(schema.skillBot.botId) : []
  const cn = ids.length ? await sys.select({ id: schema.botConnection.botId, n: count() }).from(schema.botConnection).where(inArray(schema.botConnection.botId, ids)).groupBy(schema.botConnection.botId) : []
  const names = await namesOf(sys, rows.map((r) => r.ownerId))
  return rows.map((r) => ({
    ...r, ownerName: names.get(r.ownerId) ?? '', skills: sk.find((x) => x.id === r.id)?.n ?? 0, connections: cn.find((x) => x.id === r.id)?.n ?? 0,
  }))
}
