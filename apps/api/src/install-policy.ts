import { ORPCError } from '@orpc/server'
import { and, eq, inArray } from 'drizzle-orm'
import { SourceEgressError, type SourceNet } from '@aris/contracts/source-egress'
import { isAdminRole, orgPolicyOf, schema, type Db, type OrgScopeJson, type Tenant, type Tx } from '@aris/db'
import type { AppDeps } from './app.ts'

type Ctx = { deps: AppDeps; tenant: Tenant; user: { id: string }; orgId: string; role: 'owner' | 'admin' | 'member' }
export const MEMBER_INSTALL_OFF = 'Công ty chưa cho nhân sự tự cài plugin và thêm nguồn API.'

/** Nhân sự tự cài plugin và thêm nguồn API được không (spec §F); chủ sở hữu và quản trị luôn được. org_policy chỉ quản trị đọc qua RLS nên đọc bằng systemDb. */
export async function canInstall(ctx: Ctx): Promise<boolean> {
  return isAdminRole(ctx.role) || (await orgPolicyOf(ctx.deps.systemDb, ctx.orgId)).memberInstall
}
export async function assertMemberInstall(ctx: Ctx): Promise<void> {
  if (!(await canInstall(ctx))) throw new ORPCError('FORBIDDEN', { message: MEMBER_INSTALL_OFF })
}

/** Mạng của 5E cho một công ty: internal_allow đọc lại mỗi lần, địa chỉ aris từ biến môi trường. */
export async function sourceNetOf(deps: AppDeps, orgId: string): Promise<SourceNet> {
  return { allow: (await orgPolicyOf(deps.systemDb, orgId)).internalAllow, self: deps.env.sourceSelf, ...deps.env.sourceTesting }
}

/** Phạm vi đồ công ty có khớp người này không (null hay all: toàn công ty). */
export async function inScopeForUser(db: Db | Tx, p: { orgId: string; userId: string; scope: OrgScopeJson | null }): Promise<boolean> {
  if (!p.scope || p.scope.all) return true
  if (p.scope.spaceIds.length && (await db.select({ id: schema.spaceMember.spaceId }).from(schema.spaceMember)
    .where(and(eq(schema.spaceMember.orgId, p.orgId), eq(schema.spaceMember.userId, p.userId), inArray(schema.spaceMember.spaceId, p.scope.spaceIds)))).length) return true
  return p.scope.departmentIds.length > 0 && (await db.select({ id: schema.memberDepartment.departmentId }).from(schema.memberDepartment)
    .where(and(eq(schema.memberDepartment.orgId, p.orgId), eq(schema.memberDepartment.userId, p.userId), inArray(schema.memberDepartment.departmentId, p.scope.departmentIds)))).length > 0
}

/** Lỗi của bộ chặn địa chỉ thành lỗi RPC với câu tiếng Việt của nó (vd. "Địa chỉ nội bộ bị chặn"). */
export function egressFailed(e: unknown): never {
  if (e instanceof SourceEgressError) throw new ORPCError('BAD_REQUEST', { message: e.message })
  throw e
}
