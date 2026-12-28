import { and, eq, inArray, isNull } from 'drizzle-orm'
import type { Db } from './client.ts'
import { open, seal } from './crypto.ts'
import { orgKeyFor } from './org-key.ts'
import { type ApiAuthType, connection, connector } from './schema/app.ts'
import type { Tx } from './tenant.ts'

/** AAD của khoá nguồn API (GĐ 5E): mã hoá bằng khoá công ty, gắn id kết nối. */
export const apiSecretAad = (connectionId: string) => `connection:${connectionId}:secret`

/** Khoá ngắn hơn mức này chỉ hiện chấm (bốn ký tự cuối của khoá ngắn lộ quá nhiều). */
const HINT_MIN = 12

/** Gợi ý để hiện thay khoá: bốn ký tự cuối khi khoá từ 12 ký tự; ngắn hơn chỉ hiện chấm. Basic (`user:pass`) tính trên mật khẩu. */
export function apiKeyHint(value: string, authType?: ApiAuthType): string {
  const secret = authType === 'basic' && value.includes(':') ? value.slice(value.indexOf(':') + 1) : value
  return secret.length >= HINT_MIN ? `•••• ${secret.slice(-4)}` : '••••'
}

export class ApiSourceNotFound extends Error {
  constructor() { super('Không tìm thấy nguồn API') }
}

/**
 * Lưu khoá của (nguồn, người); đã có thì đè khoá và đưa trạng thái về ok. Basic lưu `user:pass`.
 * Khoá mã hoá bằng khoá công ty (orgKeyFor) với AAD connection:<id>:secret; refresh_token luôn null; bản lưu thao tác bỏ (nguồn API đọc thao tác từ connector.spec).
 * Nguồn phải là nguồn API còn dùng của đúng công ty, và là nguồn công ty hoặc nguồn cá nhân của chính người nhập; không thì ApiSourceNotFound.
 */
export async function putApiKey(tx: Tx, master: Buffer, p: { orgId: string; connectorId: string; userId: string; value: string }): Promise<{ id: string; accountLabel: string }> {
  const [src] = await tx.select({ owner: connector.ownerUserId, spec: connector.spec }).from(connector)
    .where(and(eq(connector.id, p.connectorId), eq(connector.orgId, p.orgId), inArray(connector.kind, ['openapi', 'graphql']), isNull(connector.archivedAt)))
  if (!src || (src.owner && src.owner !== p.userId)) throw new ApiSourceNotFound()
  const accountLabel = apiKeyHint(p.value, src.spec?.auth?.type)
  const [ins] = await tx.insert(connection).values({ id: crypto.randomUUID(), orgId: p.orgId, connectorId: p.connectorId, userId: p.userId, accountLabel })
    .onConflictDoNothing({ target: [connection.connectorId, connection.userId] }).returning({ id: connection.id })
  let id = ins?.id
  if (!id) {
    const [cur] = await tx.select({ id: connection.id }).from(connection).where(and(eq(connection.connectorId, p.connectorId), eq(connection.userId, p.userId))).for('update')
    id = cur!.id
  }
  const key = await orgKeyFor(tx, master, p.orgId)
  await tx.update(connection).set({ accountLabel, accessToken: seal(key, p.value, apiSecretAad(id)), refreshToken: null, expiresAt: null, status: 'ok', toolsCache: null, toolsFetchedAt: null })
    .where(eq(connection.id, id))
  return { id, accountLabel }
}

/** Mở khoá của kết nối nguồn API; chỉ runtime gọi lúc dùng. Không có kết nối hay không giữ khoá: null. */
export async function apiSecretOf(db: Db | Tx, master: Buffer, connectionId: string): Promise<string | null> {
  const [r] = await db.select({ orgId: connection.orgId, sealed: connection.accessToken }).from(connection).where(and(eq(connection.id, connectionId), isNull(connection.disabledAt)))
  if (!r?.sealed) return null
  const key = await orgKeyFor(db, master, r.orgId)
  return open(key, r.sealed, apiSecretAad(connectionId))
}
