import { eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { TABLE_LIMITS } from '@aris/contracts/tables'
import { getTable, putFile, schema, withTenant, type Tenant } from '@aris/db'
import type { AppDeps } from '../app.ts'

/** NC18: tải tệp lên một bảng (chưa gắn vào ô; web gọi tables.rows.update với mã tệp sau đó). */
export function tableUploadRoutes(deps: AppDeps): Hono {
  const app = new Hono()
  async function tenantOf(headers: Headers): Promise<Tenant | null> {
    const s = await deps.auth.api.getSession({ headers })
    if (!s) return null
    const [m] = await deps.systemDb.select().from(schema.member).where(eq(schema.member.userId, s.user.id))
    return m ? { userId: s.user.id, orgId: m.organizationId } : null
  }

  /** Chặn thân yêu cầu quá cỡ trước khi đọc form (tệp tối đa 10 MB cộng phần đầu multipart). */
  const sizeCap = bodyLimit({ maxSize: TABLE_LIMITS.fileBytes + 1024 * 1024, onError: (c) => c.json({ message: 'Tệp tối đa 10 MB.' }, 413) })
  app.post('/:tableId/files', sizeCap, async (c) => {
    const t = await tenantOf(c.req.raw.headers)
    if (!t) return c.json({ message: 'Chưa đăng nhập' }, 401)
    const tableId = c.req.param('tableId')
    const form = await c.req.formData().catch(() => null)
    const f = form?.get('file')
    // RLS lọc bảng theo space của người gọi: bảng ngoài space hay đã lưu trữ đều như không có.
    const meta = await withTenant(deps.appDb, t, async (tx) => {
      const tb = await getTable(tx, tableId, { includeArchived: false })
      if (!tb) return 'not_found' as const
      if (!(f instanceof File)) return 'missing' as const
      if (f.size > TABLE_LIMITS.fileBytes) return 'too_big' as const
      return putFile(tx, deps.env.masterKey, { botId: null, tableId, name: f.name, mime: f.type, data: Buffer.from(await f.arrayBuffer()), createdBy: t.userId, folder: 'table' })
    })
    if (meta === 'not_found') return c.json({ message: 'Không tìm thấy bảng' }, 404)
    if (meta === 'missing') return c.json({ message: 'Thiếu tệp' }, 400)
    if (meta === 'too_big') return c.json({ message: 'Tệp tối đa 10 MB.' }, 413)
    return c.json(meta, 201)
  })
  return app
}
