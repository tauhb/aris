import { and, eq, sql } from 'drizzle-orm'
import { open, seal } from './crypto.ts'
import { botConnection, connection } from './schema/app.ts'
import type { Tx } from './tenant.ts'

/** Scope OAuth cho hai nguồn Google dựng sẵn (theo plan GĐ 5A, Task 4). */
export const GOOGLE_SCOPES = {
  google_gmail: ['https://www.googleapis.com/auth/gmail.readonly', 'https://www.googleapis.com/auth/gmail.send', 'https://www.googleapis.com/auth/gmail.modify'],
  google_calendar: ['https://www.googleapis.com/auth/calendar'],
  google_drive: ['https://www.googleapis.com/auth/drive.readonly'],
} as const
/** Loại kết nối chỉ Kho kiến thức dùng: không bao giờ vào năng lực bot (không gán, không dự phòng, không liệt kê). */
export const KB_ONLY_KINDS: ReadonlySet<string> = new Set(['google_drive'])
/** Thêm vào mọi lần xin quyền Google để đọc email tài khoản ở userinfo (nhãn kết nối). */
export const GOOGLE_IDENTITY_SCOPES = ['openid', 'email'] as const
/** Điểm cuối OAuth của Google; api cho đổi bằng biến môi trường để test trỏ máy chủ giả. */
export const GOOGLE_OAUTH = {
  authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
  tokenUrl: 'https://oauth2.googleapis.com/token',
  userinfoUrl: 'https://openidconnect.googleapis.com/v1/userinfo',
  revokeUrl: 'https://oauth2.googleapis.com/revoke',
} as const
export type GoogleKind = keyof typeof GOOGLE_SCOPES
/** Nguồn Google có máy chủ MCP (Drive đọc qua API REST, không qua MCP). */
export type GoogleMcpKind = 'google_gmail' | 'google_calendar'

/** Điểm cuối MCP của Google cho hai nguồn dựng sẵn; giá trị được xác minh ở bước kiểm thật. */
export const GOOGLE_MCP_URLS: Record<GoogleMcpKind, string> = {
  google_gmail: 'https://gmailmcp.googleapis.com/mcp/v1',
  google_calendar: 'https://calendarmcp.googleapis.com/mcp/v1',
}

const accessAad = (id: string) => `connection:${id}:access`
const refreshAad = (id: string) => `connection:${id}:refresh`

export interface PutConnectionInput {
  orgId: string; connectorId: string; userId: string; accountLabel: string
  access: string | null; refresh: string | null; expiresAt: Date | null; scopes: string[]
}

/** Lưu kết nối của (nguồn, người); đã có thì ghi đè token và đưa trạng thái về ok. Token mã hoá bằng khoá chính, AAD theo id. */
export async function putConnection(tx: Tx, master: Buffer, p: PutConnectionInput): Promise<{ id: string }> {
  // Khoá theo (nguồn, người) để hai lần nối cùng lúc không đua nhau; id sinh trước để AAD có sẵn khi mã hoá.
  const id = crypto.randomUUID()
  const [ins] = await tx.insert(connection).values({ id, orgId: p.orgId, connectorId: p.connectorId, userId: p.userId, accountLabel: p.accountLabel, scopes: p.scopes, expiresAt: p.expiresAt })
    .onConflictDoNothing({ target: [connection.connectorId, connection.userId] }).returning({ id: connection.id })
  let rowId = ins?.id
  if (!rowId) {
    const [cur] = await tx.select({ id: connection.id }).from(connection).where(and(eq(connection.connectorId, p.connectorId), eq(connection.userId, p.userId))).for('update')
    rowId = cur!.id
  }
  await tx.update(connection).set({
    accountLabel: p.accountLabel, scopes: p.scopes, expiresAt: p.expiresAt, status: 'ok',
    accessToken: p.access === null ? null : seal(master, p.access, accessAad(rowId)),
    // Nối lại mà nhà cung cấp không gửi refresh token mới (thường gặp khi đồng ý lại): giữ refresh token cũ.
    // Kết nối không giữ token (access null, Composio) thì xoá cả hai.
    ...(p.refresh !== null ? { refreshToken: seal(master, p.refresh, refreshAad(rowId)) } : p.access === null ? { refreshToken: null } : {}),
  }).where(eq(connection.id, rowId))
  return { id: rowId }
}

/** Mở token; chỉ runtime gọi lúc dùng. Kết nối Composio không giữ token nên báo lỗi rõ. */
export async function connectionTokens(tx: Tx, master: Buffer, id: string): Promise<{ access: string; refresh: string | null; expiresAt: Date | null }> {
  const [r] = await tx.select().from(connection).where(eq(connection.id, id))
  if (!r) throw new Error(`không tìm thấy kết nối ${id}`)
  if (r.accessToken === null) throw new Error(`kết nối ${id} không giữ token (kết nối Composio)`)
  return {
    access: open(master, r.accessToken, accessAad(id)),
    refresh: r.refreshToken === null ? null : open(master, r.refreshToken, refreshAad(id)),
    expiresAt: r.expiresAt,
  }
}

export interface ConnectionRow {
  id: string; connectorId: string; userId: string; accountLabel: string; scopes: string[]
  status: 'ok' | 'needs_reauth' | 'revoked'; expiresAt: Date | null; toolsFetchedAt: Date | null; createdAt: Date
}

/** Kết nối của một người, không kèm token. */
export async function listConnectionsOf(tx: Tx, userId: string): Promise<ConnectionRow[]> {
  return tx.select({
    id: connection.id, connectorId: connection.connectorId, userId: connection.userId, accountLabel: connection.accountLabel, scopes: connection.scopes,
    status: connection.status, expiresAt: connection.expiresAt, toolsFetchedAt: connection.toolsFetchedAt, createdAt: connection.createdAt,
  }).from(connection).where(eq(connection.userId, userId)).orderBy(connection.createdAt)
}

/** Gắn kết nối dùng chung cho bot với một nguồn; đã có thì thay. */
export async function setBotConnection(tx: Tx, p: { botId: string; connectorId: string; connectionId: string; setBy: string }): Promise<void> {
  await tx.insert(botConnection).values(p)
    .onConflictDoUpdate({ target: [botConnection.botId, botConnection.connectorId], set: { connectionId: p.connectionId, setBy: p.setBy, setAt: sql`now()` } })
}

export async function clearBotConnection(tx: Tx, p: { botId: string; connectorId: string }): Promise<void> {
  await tx.delete(botConnection).where(and(eq(botConnection.botId, p.botId), eq(botConnection.connectorId, p.connectorId)))
}

/** Chọn kết nối cho một thao tác: kết nối dùng chung của bot trước, rồi của người của lượt. Trả cả trạng thái: runtime báo nối lại khi không phải ok. */
export async function pickConnection(tx: Tx, p: { botId: string; connectorId: string; personId: string }): Promise<{ connectionId: string; shared: boolean; status: ConnectionRow['status'] } | null> {
  const [shared] = await tx.select({ id: connection.id, status: connection.status }).from(botConnection)
    .innerJoin(connection, eq(connection.id, botConnection.connectionId))
    .where(and(eq(botConnection.botId, p.botId), eq(botConnection.connectorId, p.connectorId)))
  if (shared) return { connectionId: shared.id, shared: true, status: shared.status }
  const [own] = await tx.select({ id: connection.id, status: connection.status }).from(connection)
    .where(and(eq(connection.connectorId, p.connectorId), eq(connection.userId, p.personId)))
  return own ? { connectionId: own.id, shared: false, status: own.status } : null
}

/** Lưu token vừa làm mới; nhà cung cấp không xoay refresh token (refresh null) thì giữ cái cũ. AAD theo id như putConnection. */
export async function storeRefreshedTokens(tx: Tx, master: Buffer, id: string, p: { access: string; refresh: string | null; expiresAt: Date | null }): Promise<void> {
  await tx.update(connection).set({
    accessToken: seal(master, p.access, accessAad(id)), expiresAt: p.expiresAt,
    ...(p.refresh !== null ? { refreshToken: seal(master, p.refresh, refreshAad(id)) } : {}),
  }).where(eq(connection.id, id))
}

/** Đổi trạng thái kết nối (runtime đặt needs_reauth khi làm mới lỗi hay máy chủ trả 401). */
export async function setConnectionStatus(tx: Tx, id: string, status: ConnectionRow['status']): Promise<void> {
  await tx.update(connection).set({ status }).where(eq(connection.id, id))
}
