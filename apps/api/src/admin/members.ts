import { ORPCError } from '@orpc/server'
import { and, asc, count, eq, inArray, isNull } from 'drizzle-orm'
import { schema, type Tx } from '@aris/db'
import { adminWrite, isUniqueViolation, needAdmin, refreshOrg, type AdminCtx } from './guard.ts'

const OWNER_FIXED = 'Không đổi được vai trò của chủ sở hữu.'
const DEPT_TAKEN = 'Đã có phòng ban tên này'
const DEPT_MISSING = 'Không tìm thấy phòng ban'
/** Thứ tự tên tiếng Việt (collation DB không xếp đúng chữ có dấu). */
export const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, 'vi')
const log = (what: string) => (e: unknown) => console.error(`[quản trị] ${what}:`, (e as Error).message)

/** Hàng member của người trong công ty của người phiên; người ngoài công ty: NOT_FOUND. */
async function memberOf(tx: Tx, ctx: AdminCtx, userId: string) {
  const [m] = await tx.select().from(schema.member).where(and(eq(schema.member.organizationId, ctx.orgId), eq(schema.member.userId, userId))).for('update')
  if (!m) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy thành viên' })
  return m
}

function deptError(e: unknown): never {
  if (isUniqueViolation(e)) throw new ORPCError('CONFLICT', { message: DEPT_TAKEN })
  throw e
}

export async function adminMembersList(ctx: AdminCtx) {
  needAdmin(ctx)
  const sys = ctx.deps.systemDb
  const rows = await sys.select({ userId: schema.member.userId, role: schema.member.role, joinedAt: schema.member.createdAt, name: schema.user.name, email: schema.user.email })
    .from(schema.member).innerJoin(schema.user, eq(schema.user.id, schema.member.userId))
    .where(eq(schema.member.organizationId, ctx.orgId)).orderBy(asc(schema.member.createdAt))
  const depts = await sys.select({ userId: schema.memberDepartment.userId, id: schema.memberDepartment.departmentId }).from(schema.memberDepartment).where(eq(schema.memberDepartment.orgId, ctx.orgId))
  const bots = await sys.select({ ownerId: schema.bot.ownerId, n: count() }).from(schema.bot)
    .where(and(eq(schema.bot.orgId, ctx.orgId), isNull(schema.bot.deletedAt))).groupBy(schema.bot.ownerId)
  return rows.map((r) => ({
    userId: r.userId, name: r.name, email: r.email, role: r.role as AdminCtx['role'], joinedAt: r.joinedAt,
    departmentIds: depts.filter((d) => d.userId === r.userId).map((d) => d.id).sort(),
    bots: bots.find((b) => b.ownerId === r.userId)?.n ?? 0,
  }))
}

export async function adminSetRole(ctx: AdminCtx, input: { userId: string; role: 'admin' | 'member' }) {
  await adminWrite(ctx, (from: string) => ({ action: 'member.role', targetKind: 'user', targetId: input.userId, detail: { from, to: input.role } }), async (tx) => {
    const m = await memberOf(tx, ctx, input.userId)
    if (m.role === 'owner') throw new ORPCError('FORBIDDEN', { message: OWNER_FIXED })
    await tx.update(schema.member).set({ role: input.role }).where(eq(schema.member.id, m.id))
    return m.role
  })
  // Quản trị không bị chính sách "Không cho nhân sự tự kết nối": làm mới kết nối của người này.
  await ctx.deps.runtime.connectorsChanged({ orgId: ctx.orgId, userId: input.userId }).catch(log('làm mới kết nối'))
  return { ok: true as const }
}

export async function adminSetDepartments(ctx: AdminCtx, input: { userId: string; departmentIds: string[] }) {
  const ids = [...new Set(input.departmentIds)].sort()
  await adminWrite(ctx, { action: 'member.departments', targetKind: 'user', targetId: input.userId, detail: { departmentIds: ids } }, async (tx) => {
    await memberOf(tx, ctx, input.userId)
    const ok = ids.length ? await tx.select({ id: schema.department.id }).from(schema.department).where(and(eq(schema.department.orgId, ctx.orgId), inArray(schema.department.id, ids))) : []
    if (ok.length !== ids.length) throw new ORPCError('BAD_REQUEST', { message: 'Phòng ban không thuộc công ty' })
    await tx.delete(schema.memberDepartment).where(and(eq(schema.memberDepartment.orgId, ctx.orgId), eq(schema.memberDepartment.userId, input.userId)))
    if (ids.length) await tx.insert(schema.memberDepartment).values(ids.map((departmentId) => ({ orgId: ctx.orgId, userId: input.userId, departmentId })))
  })
  await refreshOrg(ctx)
  return { ok: true as const }
}

export async function adminDepartmentsList(ctx: AdminCtx) {
  needAdmin(ctx)
  const sys = ctx.deps.systemDb
  const rows = await sys.select({ id: schema.department.id, name: schema.department.name }).from(schema.department).where(eq(schema.department.orgId, ctx.orgId)).orderBy(asc(schema.department.name))
  const n = await sys.select({ id: schema.memberDepartment.departmentId, n: count() }).from(schema.memberDepartment).where(eq(schema.memberDepartment.orgId, ctx.orgId)).groupBy(schema.memberDepartment.departmentId)
  return rows.sort(byName).map((r) => ({ ...r, members: n.find((x) => x.id === r.id)?.n ?? 0 }))
}

/** Space không phải Cá nhân của công ty, đọc qua systemDb (RLS chỉ cho thấy space của người gọi); chỉ id và tên. */
export async function adminSpacesList(ctx: AdminCtx) {
  needAdmin(ctx)
  const rows = await ctx.deps.systemDb.select({ id: schema.space.id, name: schema.space.name }).from(schema.space)
    .where(and(eq(schema.space.orgId, ctx.orgId), eq(schema.space.isPersonal, false)))
  return rows.sort(byName)
}

export async function adminDepartmentCreate(ctx: AdminCtx, input: { name: string }) {
  try {
    const id = await adminWrite(ctx, (id: string) => ({ action: 'department.create', targetKind: 'department', targetId: id, detail: { name: input.name } }), async (tx) => {
      const [d] = await tx.insert(schema.department).values({ orgId: ctx.orgId, name: input.name }).returning({ id: schema.department.id })
      return d!.id
    })
    return { id }
  } catch (e) { deptError(e) }
}

export async function adminDepartmentRename(ctx: AdminCtx, input: { id: string; name: string }) {
  try {
    await adminWrite(ctx, (from: string) => ({ action: 'department.rename', targetKind: 'department', targetId: input.id, detail: { from, to: input.name } }), async (tx) => {
      const [d] = await tx.select().from(schema.department).where(and(eq(schema.department.id, input.id), eq(schema.department.orgId, ctx.orgId))).for('update')
      if (!d) throw new ORPCError('NOT_FOUND', { message: DEPT_MISSING })
      await tx.update(schema.department).set({ name: input.name }).where(eq(schema.department.id, d.id))
      return d.name
    })
  } catch (e) { deptError(e) }
  return { ok: true as const }
}

/** Xoá phòng ban: gán người, phạm vi skill và kết nối dùng chung theo phòng ban này xoá theo khoá ngoại. */
export async function adminDepartmentRemove(ctx: AdminCtx, input: { id: string }) {
  await adminWrite(ctx, (name: string) => ({ action: 'department.remove', targetKind: 'department', targetId: input.id, detail: { name } }), async (tx) => {
    const [d] = await tx.delete(schema.department).where(and(eq(schema.department.id, input.id), eq(schema.department.orgId, ctx.orgId))).returning({ name: schema.department.name })
    if (!d) throw new ORPCError('NOT_FOUND', { message: DEPT_MISSING })
    return d.name
  })
  await refreshOrg(ctx)
  return { ok: true as const }
}
