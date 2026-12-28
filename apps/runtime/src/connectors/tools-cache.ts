import { eq } from 'drizzle-orm'
import { schema, type Db } from '@aris/db'
import { connectionSecrets, scrubDeep, withConnection, type ConnectorNet } from './client.ts'
import { kindOf, type ToolKind } from './kinds.ts'

export interface CachedTool { name: string; description?: string; inputSchema?: unknown; kind: ToolKind }

/**
 * Tên thao tác dùng được: không có '@' hay khoảng trắng. Khoá luật use_tool là `<nguồn>:<thao tác>` và kết nối riêng thêm `@<người sở hữu>` (R14):
 * tên có '@' làm khoá của kết nối dùng chung trùng khoá gắn người của kết nối riêng, và làm nhãn luật đọc sai. Bỏ hẳn các tên đó ở mọi chỗ.
 */
export const usableOpName = (name: string) => /^[^@\s]+$/.test(name)

/** Trần số trang và số thao tác lấy về từ một máy chủ: máy chủ lỗi hay độc không làm phình bản lưu. */
const MAX_PAGES = 20
const MAX_TOOLS = 500

/** Gọi `tools/list` (đủ các trang), chuẩn hoá kèm loại đọc/ghi, lưu vào `tools_cache` và `tools_fetched_at` của kết nối. */
export async function refreshToolsCache(db: Db, master: Buffer, net: ConnectorNet, connectionId: string): Promise<CachedTool[]> {
  let tools = await withConnection(db, master, net, connectionId, async (client, t) => {
    const out: CachedTool[] = []
    let cursor: string | undefined
    for (let page = 0; page < MAX_PAGES && out.length < MAX_TOOLS; page++) {
      const r = await client.listTools(cursor ? { cursor } : undefined)
      for (const tool of r.tools) {
        if (typeof tool.name !== 'string' || !usableOpName(tool.name) || out.length >= MAX_TOOLS) continue
        out.push({
          name: tool.name,
          ...(typeof tool.description === 'string' ? { description: tool.description } : {}),
          inputSchema: tool.inputSchema,
          kind: kindOf(t.kind, tool),
        })
      }
      cursor = typeof r.nextCursor === 'string' && r.nextCursor ? r.nextCursor : undefined
      if (!cursor) break
    }
    return out
  })
  // Mô tả và schema do máy chủ ngoài viết, sẽ tới model qua find_tool: che token hay khoá Composio nếu máy chủ chép lại.
  tools = scrubDeep(tools, await connectionSecrets(db, master, connectionId))
  const fetchedAt = new Date()
  await db.update(schema.connection).set({ toolsCache: { tools, fetchedAt: fetchedAt.toISOString() }, toolsFetchedAt: fetchedAt }).where(eq(schema.connection.id, connectionId))
  return tools
}
