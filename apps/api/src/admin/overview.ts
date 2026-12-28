import { and, asc, count, desc, eq, inArray, isNull, ne } from 'drizzle-orm'
import { appKeyOf, notificationPolicyOf, schema } from '@aris/db'
import { needAdmin, type AdminCtx } from './guard.ts'
import { auditItems } from './audit.ts'
import { installTodo } from './plugins-api.ts'
import { byName } from './members.ts'
import { KB_BACKGROUND_NAME, KB_BACKGROUND_USER, monthNow, usageByPerson } from './usage.ts'

/** Tổng quan quản trị: số đếm, việc cần xử lý, nhật ký gần đây, chi phí tháng theo người, phòng ban. Không đọc token. */
export async function adminOverview(ctx: AdminCtx) {
  needAdmin(ctx)
  const sys = ctx.deps.systemDb
  const org = ctx.orgId
  // Cùng công thức và cùng khoảng (tháng hiện tại theo múi giờ công ty, như Ngân sách và trần) với Usage theo người.
  const { timezone: tz } = await notificationPolicyOf(sys, org)
  const usage = await usageByPerson(sys, org, monthNow(tz), tz)
  const perPerson = new Map<string, { tokens: number; costUsd: number }>()
  for (const r of usage) { const c = perPerson.get(r.userId) ?? { tokens: 0, costUsd: 0 }; perPerson.set(r.userId, { tokens: c.tokens + r.tokens, costUsd: c.costUsd + r.costUsd }) }
  const month = { tokens: usage.reduce((n, r) => n + r.tokens, 0), turns: usage.reduce((n, r) => n + r.turns, 0), costUsd: usage.reduce((n, r) => n + r.costUsd, 0) }
  const top = [...perPerson].map(([userId, v]) => ({ userId, ...v })).sort((a, b) => b.tokens - a.tokens).slice(0, 5)
  const people = top.length ? await sys.select({ id: schema.user.id, name: schema.user.name }).from(schema.user).where(inArray(schema.user.id, top.map((t) => t.userId))) : []

  const members = await sys.select({ userId: schema.member.userId, role: schema.member.role }).from(schema.member).where(eq(schema.member.organizationId, org))
  const liveBots = await sys.select({ id: schema.bot.id, ownerId: schema.bot.ownerId }).from(schema.bot).where(and(eq(schema.bot.orgId, org), isNull(schema.bot.deletedAt), isNull(schema.bot.archivedAt)))
  const [orgSkills] = await sys.select({ n: count() }).from(schema.skill).where(and(eq(schema.skill.orgId, org), eq(schema.skill.ownerKind, 'org'), isNull(schema.skill.archivedAt)))
  const c = schema.connection
  const shared = await sys.select({ status: c.status }).from(c).where(and(eq(c.orgId, org), eq(c.shared, true), ne(c.status, 'revoked')))
  const req = schema.skillPromotionRequest
  const [pending] = await sys.select({ n: count() }).from(req).innerJoin(schema.skill, eq(schema.skill.id, req.skillId))
    .where(and(eq(req.orgId, org), eq(req.status, 'pending'), eq(schema.skill.ownerKind, 'user'), isNull(schema.skill.archivedAt)))

  // App cấm nhân sự tự kết nối mà nhân sự (không phải quản trị) vẫn còn kết nối cá nhân đang chạy.
  const noSelf = new Set((await sys.select({ k: schema.orgAppPolicy.appKey }).from(schema.orgAppPolicy).where(and(eq(schema.orgAppPolicy.orgId, org), eq(schema.orgAppPolicy.noMemberConnect, true)))).map((r) => r.k))
  const plain = new Set(members.filter((m) => m.role === 'member').map((m) => m.userId))
  const blocked = new Map<string, { appKey: string; label: string; count: number }>()
  if (noSelf.size && plain.size) {
    const live = await sys.select({ userId: c.userId, id: schema.connector.id, kind: schema.connector.kind, composioApp: schema.connector.composioApp, label: schema.connector.label })
      .from(c).innerJoin(schema.connector, eq(schema.connector.id, c.connectorId))
      .where(and(eq(c.orgId, org), eq(c.shared, false), isNull(c.disabledAt), ne(c.status, 'revoked'), isNull(schema.connector.archivedAt)))
      .orderBy(asc(schema.connector.createdAt))
    for (const k of live) {
      const appKey = appKeyOf(k)
      if (!noSelf.has(appKey) || !plain.has(k.userId)) continue
      const b = blocked.get(appKey) ?? { appKey, label: k.label, count: 0 }
      b.count++
      blocked.set(appKey, b)
    }
  }

  const recentRows = await sys.select().from(schema.auditEvent).where(eq(schema.auditEvent.orgId, org)).orderBy(desc(schema.auditEvent.createdAt), desc(schema.auditEvent.id)).limit(5)
  const depts = await sys.select({ id: schema.department.id, name: schema.department.name }).from(schema.department).where(eq(schema.department.orgId, org)).orderBy(asc(schema.department.name))
  const md = await sys.select({ userId: schema.memberDepartment.userId, id: schema.memberDepartment.departmentId }).from(schema.memberDepartment).where(eq(schema.memberDepartment.orgId, org))
  const inOrg = new Set(members.map((m) => m.userId))
  const inst = await installTodo(ctx)

  return {
    month,
    members: members.length, bots: liveBots.length, orgSkills: orgSkills?.n ?? 0, sharedConnections: shared.length,
    todo: { pendingSkills: pending?.n ?? 0, blockedStillConnected: [...blocked.values()], sharedNeedsReauth: shared.filter((s) => s.status === 'needs_reauth').length, pendingInstalls: inst.pendingInstalls, personalInstalls: inst.personalInstalls },
    recent: await auditItems(sys, org, recentRows),
    byPerson: top.map((t) => ({ userId: t.userId, name: t.userId === KB_BACKGROUND_USER ? KB_BACKGROUND_NAME : people.find((p) => p.id === t.userId)?.name ?? '', tokens: t.tokens, costUsd: t.costUsd })),
    departments: depts.sort(byName).map((d) => {
      const who = new Set(md.filter((x) => x.id === d.id && inOrg.has(x.userId)).map((x) => x.userId))
      return { id: d.id, name: d.name, members: who.size, bots: liveBots.filter((b) => who.has(b.ownerId)).length }
    }),
  }
}
