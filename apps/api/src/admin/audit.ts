import { ORPCError } from '@orpc/server'
import { and, desc, eq, inArray, sql, type SQL } from 'drizzle-orm'
import { schema, type Db } from '@aris/db'
import { needAdmin, viewerTimezone, type AdminCtx } from './guard.ts'

type AuditRow = typeof schema.auditEvent.$inferSelect

/**
 * Dựng tên người làm và tên đối tượng hiện tại cho các dòng nhật ký. Chỉ metadata.
 * Đối tượng không còn: tên ghi trong detail (name, label) nếu có, không thì id gốc.
 */
export async function auditItems(db: Db, orgId: string, rows: AuditRow[]) {
  const ids = (kind: string) => [...new Set(rows.filter((r) => r.targetKind === kind).map((r) => r.targetId))]
  const pick = async <T extends { id: string; name: string }>(list: string[], q: (l: string[]) => Promise<T[]>) => new Map((list.length ? await q(list) : []).map((r) => [r.id, r.name]))
  const users = await pick([...new Set([...rows.map((r) => r.actorUserId), ...ids('user')])], (l) => db.select({ id: schema.user.id, name: schema.user.name }).from(schema.user).where(inArray(schema.user.id, l)))
  const depts = await pick(ids('department'), (l) => db.select({ id: schema.department.id, name: schema.department.name }).from(schema.department).where(and(eq(schema.department.orgId, orgId), inArray(schema.department.id, l))))
  const skills = await pick(ids('skill'), (l) => db.select({ id: schema.skill.id, name: schema.skill.name }).from(schema.skill).where(and(eq(schema.skill.orgId, orgId), inArray(schema.skill.id, l))))
  const conns = await pick(ids('connection'), (l) => db.select({ id: schema.connection.id, name: sql<string>`${schema.connector.label} || ' · ' || ${schema.connection.accountLabel}` }).from(schema.connection)
    .innerJoin(schema.connector, eq(schema.connector.id, schema.connection.connectorId)).where(and(eq(schema.connection.orgId, orgId), inArray(schema.connection.id, l))))
  const bots = await pick(ids('bot'), (l) => db.select({ id: schema.bot.id, name: schema.bot.name }).from(schema.bot).where(and(eq(schema.bot.orgId, orgId), inArray(schema.bot.id, l))))
  const orgs = await pick(ids('org'), (l) => db.select({ id: schema.organization.id, name: schema.organization.name }).from(schema.organization).where(and(eq(schema.organization.id, orgId), inArray(schema.organization.id, l))))
  const byKind: Record<string, Map<string, string>> = { user: users, department: depts, skill: skills, connection: conns, bot: bots, org: orgs }
  const str = (v: unknown) => (typeof v === 'string' && v ? v : null)
  // Vài thao tác ghi trên công ty nhưng đối tượng thật nằm trong detail: lấy trước, kẻo hiện tên công ty.
  const detailTarget = (r: AuditRow) => {
    if (r.action === 'budget.set') return r.detail?.scope === 'user_default' ? 'mỗi người (mức chung)' : null
    if (r.action === 'feature.set') return str(r.detail?.label)
    return r.action === 'price.set' || r.action === 'price.reset' ? str(r.detail?.name) : null
  }
  return rows.map((r) => {
    const targetName = detailTarget(r) ?? byKind[r.targetKind]?.get(r.targetId) ?? str(r.detail?.name) ?? str(r.detail?.label) ?? r.targetId
    return { id: r.id, at: r.createdAt, actorName: users.get(r.actorUserId) ?? '', action: r.action, targetKind: r.targetKind, targetName }
  })
}

const DAY = /^\d{4}-\d{2}-\d{2}$/
const badDate = () => new ORPCError('BAD_REQUEST', { message: 'Ngày không hợp lệ' })

/** Mốc thời gian lọc: ngày YYYY-MM-DD tính theo múi giờ người xem (đến hết ngày với `to`), hoặc thời điểm ISO. */
function bound(v: string, tz: string, end: boolean): SQL {
  if (DAY.test(v)) {
    if (Number.isNaN(Date.parse(`${v}T00:00:00Z`))) throw badDate()
    return end ? sql`((${v}::date + 1)::timestamp at time zone ${tz})` : sql`(${v}::date::timestamp at time zone ${tz})`
  }
  const d = new Date(v)
  if (Number.isNaN(d.getTime())) throw badDate()
  return sql`${d.toISOString()}::timestamptz`
}

/** Nhật ký quản trị: lọc người làm, thao tác, khoảng thời gian; mới nhất trước; phân trang bằng id dòng cuối (`before`). */
export async function adminAudit(ctx: AdminCtx, input: { actorId?: string; action?: string; from?: string; to?: string; before?: string; limit: number }) {
  needAdmin(ctx)
  const sys = ctx.deps.systemDb
  const a = schema.auditEvent
  const tz = await viewerTimezone(ctx)
  const where: SQL[] = [eq(a.orgId, ctx.orgId)]
  if (input.actorId) where.push(eq(a.actorUserId, input.actorId))
  if (input.action) where.push(eq(a.action, input.action))
  if (input.from) where.push(sql`${a.createdAt} >= ${bound(input.from, tz, false)}`)
  if (input.to) where.push(DAY.test(input.to) ? sql`${a.createdAt} < ${bound(input.to, tz, true)}` : sql`${a.createdAt} <= ${bound(input.to, tz, true)}`)
  if (input.before) {
    const [cur] = await sys.select({ at: a.createdAt }).from(a).where(and(eq(a.id, input.before), eq(a.orgId, ctx.orgId)))
    if (!cur) throw new ORPCError('BAD_REQUEST', { message: 'Mốc phân trang không hợp lệ' })
    // So cả (thời điểm, id) bằng giá trị trong DB (độ chính xác micro giây), không qua Date của JS.
    where.push(sql`(${a.createdAt}, ${a.id}) < (select created_at, id from audit_event where id = ${input.before})`)
  }
  const rows = await sys.select().from(a).where(and(...where)).orderBy(desc(a.createdAt), desc(a.id)).limit(input.limit + 1)
  const page = rows.slice(0, input.limit)
  return { items: await auditItems(sys, ctx.orgId, page), next: rows.length > input.limit ? page[page.length - 1]!.id : null }
}
