import { and, eq } from 'drizzle-orm'
import type { ApiKeyLevel } from '@aris/contracts/public-api'
import { apiKeyUsable, findApiKey, schema, touchApiKey } from '@aris/db'
import type { AppDeps } from '../app.ts'

export type ApiPrincipal = { userId: string; name: string; email: string; orgId: string; role: 'owner' | 'admin' | 'member'; spaceId: string; level: ApiKeyLevel; apiKeyId: string; prefix: string }

/** Khoá → người. Mọi lý do hỏng trả null (một câu 401 chung). Kiểm thành viên org và space ở mọi lần gọi, không lưu đệm. */
export async function resolveKey(deps: AppDeps, key: string | undefined, now = new Date()): Promise<ApiPrincipal | null> {
  if (!key) return null
  const row = await findApiKey(deps.systemDb, key)
  if (!row || !apiKeyUsable(row, now)) return null
  const sys = deps.systemDb
  const [om] = await sys.select({ role: schema.member.role }).from(schema.member).where(and(eq(schema.member.organizationId, row.orgId), eq(schema.member.userId, row.userId)))
  const [sm] = await sys.select({ u: schema.spaceMember.userId }).from(schema.spaceMember).where(and(eq(schema.spaceMember.spaceId, row.spaceId), eq(schema.spaceMember.userId, row.userId)))
  const [u] = await sys.select({ name: schema.user.name, email: schema.user.email }).from(schema.user).where(eq(schema.user.id, row.userId))
  if (!om || !sm || !u) return null
  await touchApiKey(sys, row, now)
  return { userId: row.userId, name: u.name, email: u.email, orgId: row.orgId, role: om.role as ApiPrincipal['role'], spaceId: row.spaceId, level: row.level as ApiKeyLevel, apiKeyId: row.id, prefix: row.prefix }
}
