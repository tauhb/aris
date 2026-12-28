import { and, eq } from 'drizzle-orm'
import { appKeyOf, appPolicyOf, isAdminRole, schema, type Db } from '@aris/db'

export const POLICY_MSG = {
  blocked: 'Công ty đã chặn ứng dụng này.',
  noMemberConnect: (label: string) => `Công ty không cho tự kết nối ${label}. Nhờ quản trị dùng kết nối của công ty.`,
} as const

type GateConnector = { id: string; kind: typeof schema.connector.$inferSelect['kind']; composioApp: string | null; label: string }

/**
 * Được tự nối nguồn này không (Nối, nối lại, Composio): null là được; còn lại là câu báo.
 * blocked: không ai nối. no_member_connect: thành viên chỉ nối lại kết nối đang có (chưa bị thu hồi, chưa bị tắt); chủ sở hữu và quản trị luôn nối được.
 * connector.id rỗng: app Composio chưa có nguồn (chưa ai nối), nên người gọi chưa có kết nối cũ.
 */
export async function connectGate(db: Db, p: { orgId: string; userId: string; connector: GateConnector }): Promise<string | null> {
  const pol = await appPolicyOf(db, p.orgId, appKeyOf(p.connector))
  if (!pol) return null
  if (pol.blocked) return POLICY_MSG.blocked
  if (!pol.noMemberConnect) return null
  const [m] = await db.select({ role: schema.member.role }).from(schema.member).where(and(eq(schema.member.organizationId, p.orgId), eq(schema.member.userId, p.userId)))
  if (m && isAdminRole(m.role as 'owner' | 'admin' | 'member')) return null
  const [own] = p.connector.id
    ? await db.select({ status: schema.connection.status, disabledAt: schema.connection.disabledAt }).from(schema.connection)
      .where(and(eq(schema.connection.connectorId, p.connector.id), eq(schema.connection.userId, p.userId)))
    : []
  return own && own.status !== 'revoked' && !own.disabledAt ? null : POLICY_MSG.noMemberConnect(p.connector.label)
}

/** Trạng thái khoá của một nguồn người xem chưa nối (danh sách Nối): theo chính sách app và vai trò. */
export function lockedOf(pol: { blocked: boolean; noMemberConnect: boolean } | undefined, admin: boolean): 'blocked' | 'no_member_connect' | null {
  if (pol?.blocked) return 'blocked'
  if (pol?.noMemberConnect && !admin) return 'no_member_connect'
  return null
}
