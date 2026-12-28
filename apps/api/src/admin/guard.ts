import { ORPCError } from '@orpc/server'
import { and, eq, inArray } from 'drizzle-orm'
import { DEFAULT_TIMEZONE, isAdminRole, recordAudit, schema, validTimezone, type AuditInput, type OrgScope, type Tenant, type Tx } from '@aris/db'
import type { AppDeps } from '../app.ts'

/** Ngữ cảnh RPC đã qua authed: orgId và role lấy từ hàng member của người phiên, không bao giờ từ đầu vào. */
export type AdminCtx = { deps: AppDeps; tenant: Tenant; user: { id: string }; orgId: string; role: 'owner' | 'admin' | 'member' }
type AuditBody = Omit<AuditInput, 'orgId' | 'actorUserId'>
export type AuditOf<T> = AuditBody | ((r: T) => AuditBody)
export const ADMIN_ONLY = 'Chỉ chủ sở hữu và quản trị mới vào trang quản trị.'

export function needAdmin(ctx: { role: AdminCtx['role'] }): void {
  if (!isAdminRole(ctx.role)) throw new ORPCError('FORBIDDEN', { message: ADMIN_ONLY })
}

/**
 * Thao tác ghi của quản trị: fn và dòng nhật ký trong cùng một giao dịch systemDb.
 * Đọc lại vai trò của người phiên trong giao dịch (khoá hàng member): vừa bị hạ quyền thì không ghi được nữa.
 */
export async function adminWrite<T>(ctx: AdminCtx, audit: AuditOf<T>, fn: (tx: Tx) => Promise<T>): Promise<T> {
  needAdmin(ctx)
  return ctx.deps.systemDb.transaction(async (tx) => {
    const [m] = await tx.select({ role: schema.member.role }).from(schema.member)
      .where(and(eq(schema.member.organizationId, ctx.orgId), eq(schema.member.userId, ctx.user.id))).for('share')
    if (!m || !isAdminRole(m.role as AdminCtx['role'])) throw new ORPCError('FORBIDDEN', { message: ADMIN_ONLY })
    const r = await fn(tx)
    await recordAudit(tx, { orgId: ctx.orgId, actorUserId: ctx.user.id, ...(typeof audit === 'function' ? audit(r) : audit) })
    return r
  })
}

/** Báo runtime làm mới skill mọi space và kết nối mọi bot của công ty (đổi phạm vi, phòng ban, chính sách…). Lỗi chỉ ghi log. */
export async function refreshOrg(ctx: AdminCtx): Promise<void> {
  const log = (e: unknown) => console.error('[quản trị] không báo được runtime:', (e as Error).message)
  const spaces = await ctx.deps.systemDb.select({ id: schema.space.id }).from(schema.space).where(eq(schema.space.orgId, ctx.orgId))
  for (const s of spaces) await ctx.deps.runtime.skillsChanged(s.id).catch(log)
  await ctx.deps.runtime.connectorsChanged({ orgId: ctx.orgId }).catch(log)
}

/** Lỗi trùng khoá duy nhất của Postgres (drizzle có thể bọc trong cause). */
export function isUniqueViolation(e: unknown): boolean {
  for (let c: unknown = e; c && typeof c === 'object'; c = (c as { cause?: unknown }).cause) if ((c as { code?: unknown }).code === '23505') return true
  return false
}

/** Mã lỗi để ghi log, không ghi thông điệp (có thể chứa dữ liệu). */
export const errCode = (e: unknown) => (e as { code?: string; cause?: { code?: string } }).cause?.code ?? (e as { code?: string }).code ?? (e as Error)?.name ?? 'unknown'

/** Phạm vi đã bỏ trùng, xếp thứ tự. */
export const tidy = (s: OrgScope): OrgScope => ({ all: s.all, spaceIds: [...new Set(s.spaceIds)].sort(), departmentIds: [...new Set(s.departmentIds)].sort() })
/** Không tích gì (không Toàn công ty, không phòng ban, không space) thì mặc định Toàn công ty. */
export const scopeOrAll = (s: OrgScope): OrgScope => {
  const t = tidy(s)
  return !t.all && !t.spaceIds.length && !t.departmentIds.length ? { all: true, spaceIds: [], departmentIds: [] } : t
}
export const isEmptyScope = (s: OrgScope) => !s.all && !s.spaceIds.length && !s.departmentIds.length

/** Space và phòng ban trong phạm vi phải thuộc công ty của người phiên. */
export async function assertScope(tx: Tx, orgId: string, s: OrgScope): Promise<void> {
  const okS = s.spaceIds.length ? (await tx.select({ id: schema.space.id }).from(schema.space).where(and(eq(schema.space.orgId, orgId), inArray(schema.space.id, s.spaceIds)))).length : 0
  const okD = s.departmentIds.length ? (await tx.select({ id: schema.department.id }).from(schema.department).where(and(eq(schema.department.orgId, orgId), inArray(schema.department.id, s.departmentIds)))).length : 0
  if (okS !== s.spaceIds.length || okD !== s.departmentIds.length) throw new ORPCError('BAD_REQUEST', { message: 'Phòng ban hay space không thuộc công ty' })
}

/** Múi giờ của người xem (Cài đặt), không hợp lệ hay chưa đặt thì mặc định. */
export async function viewerTimezone(ctx: AdminCtx): Promise<string> {
  const [p] = await ctx.deps.systemDb.select({ tz: schema.userProfile.timezone }).from(schema.userProfile).where(eq(schema.userProfile.userId, ctx.user.id))
  return p?.tz && validTimezone(p.tz) ? p.tz : DEFAULT_TIMEZONE
}
