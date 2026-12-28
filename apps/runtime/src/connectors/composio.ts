/**
 * Bộ chuyển Composio phía runtime: đường dẫn MCP theo người, tên header khoá. Hình dạng là hiểu biết tốt nhất về API v3 của
 * Composio, xác minh ở bước kiểm thật. Gốc đổi được qua ConnectorNet.composio.baseUrl (test trỏ Composio giả).
 * Cấu hình app (`connector.oauth.composio`) do api ghi (apps/api/src/composio.ts).
 */
import { eq } from 'drizzle-orm'
import { open, schema, type Db } from '@aris/db'

export const COMPOSIO_BASE_URL = 'https://backend.composio.dev'
export const COMPOSIO_KEY_HEADER = 'x-api-key'

const str = (v: unknown) => (typeof v === 'string' ? v : '')
const obj = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {})

/** Id máy chủ MCP của app trong dự án Composio của công ty; thiếu (khoá vừa đổi, chưa nối lại) thì null. */
export const mcpServerIdOf = (oauth: Record<string, unknown> | null): string | null => str(obj(obj(oauth).composio).mcpServerId) || null

/** URL MCP của Composio cho một người: định danh là id nội bộ của người dùng aris. */
export const composioMcpUrl = (baseUrl: string | undefined, serverId: string, userId: string) =>
  `${(baseUrl ?? COMPOSIO_BASE_URL).replace(/\/+$/, '')}/v3/mcp/${encodeURIComponent(serverId)}?user_id=${encodeURIComponent(userId)}`

/** Khoá Composio đã lưu nhưng không mở được (khoá chính đổi, dữ liệu hỏng). Không mang lỗi gốc của bước giải mã. */
export class ComposioKeyUnreadable extends Error {
  constructor() { super('không đọc được khoá Composio của công ty'); this.name = 'ComposioKeyUnreadable' }
}

/** Khoá Composio của công ty, mở bằng khoá chính; chỉ giữ trong bộ nhớ lúc gọi. Mở không được thì ném ComposioKeyUnreadable. */
export async function composioKeyOf(db: Db, master: Buffer, orgId: string): Promise<string | null> {
  const [o] = await db.select({ key: schema.organization.composioKey }).from(schema.organization).where(eq(schema.organization.id, orgId))
  if (!o?.key) return null
  try { return open(master, o.key, `org:${orgId}:composio`) } catch { throw new ComposioKeyUnreadable() }
}
