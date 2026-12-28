import { and, eq, inArray, isNull } from 'drizzle-orm'
import { Hono } from 'hono'
import { schema, type Db } from '@aris/db'
import type { ConnectorNet } from './client.ts'
import type { ConnectRequests } from './connect-requests.ts'
import { refreshToolsCache } from './tools-cache.ts'

interface Deps {
  db: Db; master: Buffer; net(): ConnectorNet; requests: Pick<ConnectRequests, 'connected' | 'decline'>
  /** Dòng kết nối trong persona của các phiên đang mở của bot đổi theo. */
  botUpdated(botId: string): Promise<void>
}

/** Nạp bản lưu thao tác; lỗi chỉ ghi mã (thông điệp có thể mang chữ của máy chủ), không chặn việc khác. */
async function refresh(d: Deps, connectionId: string) {
  // Nguồn API: thao tác nằm trong connector.spec, không có bản lưu tools/list để nạp.
  const [k] = await d.db.select({ kind: schema.connector.kind }).from(schema.connection).innerJoin(schema.connector, eq(schema.connector.id, schema.connection.connectorId)).where(eq(schema.connection.id, connectionId))
  if (k?.kind === 'openapi' || k?.kind === 'graphql') return
  await refreshToolsCache(d.db, d.master, d.net(), connectionId).catch((e) => {
    console.error(`[kết nối] không nạp được danh sách thao tác của kết nối ${connectionId}: ${String((e as { code?: unknown })?.code ?? 'MCP_ERROR')}`)
  })
}

/** Bot mà người đó dùng (chủ bot, có thread riêng với bot) và bot gắn kết nối này làm kết nối dùng chung, trong tổ chức của kết nối. */
async function botsOf(db: Db, p: { orgId: string; userId: string; connectionId: string }): Promise<string[]> {
  const b = schema.bot
  const owned = await db.select({ id: b.id }).from(b).where(and(eq(b.orgId, p.orgId), eq(b.ownerId, p.userId), isNull(b.archivedAt)))
  const talked = await db.selectDistinct({ id: schema.thread.botId }).from(schema.thread)
    .where(and(eq(schema.thread.orgId, p.orgId), eq(schema.thread.kind, 'bot'), eq(schema.thread.userId, p.userId)))
  const shared = await db.select({ id: schema.botConnection.botId }).from(schema.botConnection).where(eq(schema.botConnection.connectionId, p.connectionId))
  return [...new Set([...owned, ...talked, ...shared].map((r) => r.id).filter((x): x is string => !!x))]
}

/** Route nội bộ API gọi sau OAuth (sau lớp xác thực nội bộ). Không log thân yêu cầu, không log token. */
export function connectorRoutes(d: Deps): Hono {
  const app = new Hono()
  const idOf = async (c: { req: { json(): Promise<unknown> } }) => {
    const b = (await c.req.json().catch(() => null)) as { connectionId?: unknown } | null
    return typeof b?.connectionId === 'string' && b.connectionId ? b.connectionId : null
  }
  /** Vừa nối hay nối lại: nạp bản lưu thao tác, giải thẻ Nối đang chờ của người đó cho nguồn đó, làm mới dòng kết nối trong persona. */
  app.post('/connected', async (c) => {
    const id = await idOf(c)
    if (!id) return c.json({ code: 'BAD_PARAMS', message: 'thiếu connectionId' }, 400)
    const [conn] = await d.db.select({ orgId: schema.connection.orgId, userId: schema.connection.userId, connectorId: schema.connection.connectorId }).from(schema.connection).where(eq(schema.connection.id, id))
    if (!conn) return c.json({ code: 'NOT_FOUND', message: 'không có kết nối' }, 404)
    await refresh(d, id)
    const resumed = d.requests.connected(conn.userId, conn.connectorId, id)
    for (const botId of await botsOf(d.db, { orgId: conn.orgId, userId: conn.userId, connectionId: id })) {
      await d.botUpdated(botId).catch((e) => console.error(`[kết nối] không làm mới persona của bot ${botId}:`, (e as Error).message))
    }
    return c.json({ ok: true, resumed })
  })
  /** Người của thẻ "Nối …" bấm Không nối. */
  app.post('/decline', async (c) => {
    const b = (await c.req.json().catch(() => null)) as { cardId?: unknown; userId?: unknown } | null
    if (typeof b?.cardId !== 'string' || typeof b.userId !== 'string' || !b.cardId || !b.userId) return c.json({ code: 'BAD_PARAMS', message: 'thiếu cardId hay userId' }, 400)
    const r = d.requests.decline(b.cardId, b.userId)
    if (r === 'not_found') return c.json({ code: 'NOT_FOUND', message: 'thẻ không còn chờ' }, 404)
    if (r === 'forbidden') return c.json({ code: 'FORBIDDEN', message: 'Chỉ người được hỏi mới trả lời thẻ này.' }, 403)
    return c.json({ ok: true })
  })
  /**
   * Kết nối hay nguồn vừa bị gỡ (API đã xoá): làm mới dòng kết nối trong persona của các bot liên quan. Không có token trong thân.
   * `userId`: người ngắt kết nối của mình (bot họ dùng); thiếu thì cả tổ chức (gỡ nguồn của công ty). `botIds`: bot đã gắn kết nối hay nguồn đó làm dùng chung.
   * `only`: chỉ các bot trong `botIds` (gắn hay bỏ kết nối dùng chung của một bot).
   */
  app.post('/changed', async (c) => {
    const b = (await c.req.json().catch(() => null)) as { orgId?: unknown; userId?: unknown; botIds?: unknown; only?: unknown } | null
    if (typeof b?.orgId !== 'string' || !b.orgId || (b.userId !== undefined && typeof b.userId !== 'string')) return c.json({ code: 'BAD_PARAMS', message: 'thiếu orgId' }, 400)
    const extra = Array.isArray(b.botIds) ? b.botIds.filter((x): x is string => typeof x === 'string' && !!x) : []
    const orgId = b.orgId
    // only: đổi kết nối dùng chung của một bot, chỉ làm mới đúng các bot gửi kèm.
    const base = b.only === true ? []
      : typeof b.userId === 'string' && b.userId
      ? await botsOf(d.db, { orgId, userId: b.userId, connectionId: '' })
      : (await d.db.select({ id: schema.bot.id }).from(schema.bot).where(and(eq(schema.bot.orgId, orgId), isNull(schema.bot.archivedAt)))).map((r) => r.id)
    // Bot gửi kèm phải thuộc tổ chức.
    const sent = extra.length ? (await d.db.select({ id: schema.bot.id }).from(schema.bot).where(and(eq(schema.bot.orgId, orgId), inArray(schema.bot.id, extra)))).map((r) => r.id) : []
    const bots = [...new Set([...base, ...sent])]
    for (const botId of bots) await d.botUpdated(botId).catch((e) => console.error(`[kết nối] không làm mới persona của bot ${botId}:`, (e as Error).message))
    return c.json({ ok: true, bots: bots.length })
  })
  /** Làm mới bản lưu thao tác. */
  app.post('/refresh', async (c) => {
    const id = await idOf(c)
    if (!id) return c.json({ code: 'BAD_PARAMS', message: 'thiếu connectionId' }, 400)
    const [conn] = await d.db.select({ id: schema.connection.id }).from(schema.connection).where(eq(schema.connection.id, id))
    if (!conn) return c.json({ code: 'NOT_FOUND', message: 'không có kết nối' }, 404)
    await refresh(d, id)
    return c.json({ ok: true })
  })
  return app
}
