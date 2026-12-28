// NC6: tải tệp nguồn lên Kho, thay tệp, tải tệp gốc về.
import { addFileSource, isAdminRole, KbError, MAX_FILE_BYTES, readSourceOriginal, recordAudit, replaceFileSource, schema, withTenant, type Tenant, type Tx } from '@aris/db'
import { and, eq, isNull } from 'drizzle-orm'
import { Hono, type Context, type MiddlewareHandler } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import type { AppDeps } from './app.ts'

/** Đuôi tệp và MIME đi kèm được nhận; trình duyệt hay gửi octet-stream cho tệp Office và Markdown. */
const KB_TYPES: Array<[RegExp, RegExp]> = [
  [/\.pdf$/i, /^application\/pdf$/i], [/\.docx$/i, /wordprocessingml|octet-stream/i], [/\.xlsx$/i, /spreadsheetml|octet-stream/i], [/\.pptx$/i, /presentationml|octet-stream/i],
  [/\.csv$/i, /^text\/csv|^application\/csv|^application\/vnd\.ms-excel|octet-stream/i], [/\.txt$/i, /^text\/plain/i], [/\.md$/i, /^text\/(markdown|plain|x-markdown)|octet-stream/i],
]
export const kbFileAllowed = (name: string, mime: string) => KB_TYPES.some(([n, m]) => n.test(name) && m.test(mime || 'application/octet-stream'))
const BAD_TYPE = 'Chỉ nhận PDF, Word, Excel, PowerPoint, CSV, TXT, MD'
const TOO_BIG = 'Tệp vượt 10 MB'
type Who = Tenant & { role: 'owner' | 'admin' | 'member' }

export function kbRoutes(deps: AppDeps): Hono {
  const app = new Hono()
  async function who(headers: Headers): Promise<Who | null> {
    const s = await deps.auth.api.getSession({ headers })
    if (!s) return null
    const [m] = await deps.systemDb.select().from(schema.member).where(eq(schema.member.userId, s.user.id))
    return m ? { userId: s.user.id, orgId: m.organizationId, role: m.role as Who['role'] } : null
  }

  /**
   * Ghi vào bộ: bộ space qua RLS; bộ công ty chỉ owner/admin, ghi bằng systemDb trong giao dịch đọc lại vai trò
   * (vừa bị hạ quyền thì không ghi được) và ghi nhật ký org.kb_source như adminWrite.
   */
  /** Bộ công ty (chưa lưu trữ) của chính công ty (systemDb), chỉ cho owner/admin: quản trị ngoài phạm vi bộ vẫn thêm, thay, tải tệp được. Bộ space luôn qua RLS. */
  async function adminOrgCollection(t: Who, collectionId: string) {
    if (!isAdminRole(t.role)) return null
    const [c] = await deps.systemDb.select().from(schema.kbCollection)
      .where(and(eq(schema.kbCollection.id, collectionId), eq(schema.kbCollection.orgId, t.orgId), eq(schema.kbCollection.scope, 'org'), isNull(schema.kbCollection.archivedAt)))
    return c ?? null
  }
  /** Bộ của nguồn: RLS, hay bộ công ty của công ty với quản trị. */
  async function sourceCollectionId(t: Who, sourceId: string): Promise<{ c: string; org: boolean } | null> {
    if (isAdminRole(t.role)) {
      const [r] = await deps.systemDb.select({ c: schema.kbSource.collectionId }).from(schema.kbSource).where(and(eq(schema.kbSource.id, sourceId), eq(schema.kbSource.orgId, t.orgId)))
      if (r && await adminOrgCollection(t, r.c)) return { c: r.c, org: true }
    }
    const s = await withTenant(deps.appDb, t, async (tx) => (await tx.select({ c: schema.kbSource.collectionId }).from(schema.kbSource).where(eq(schema.kbSource.id, sourceId)))[0])
    return s ? { c: s.c, org: false } : null
  }

  async function inCollection<T>(t: Who, collectionId: string, fn: (tx: Tx) => Promise<T>): Promise<T | 'missing' | 'forbidden'> {
    const c = (await adminOrgCollection(t, collectionId)) ?? await withTenant(deps.appDb, t, async (tx) => (await tx.select().from(schema.kbCollection).where(eq(schema.kbCollection.id, collectionId)))[0])
    if (!c || c.archivedAt) return 'missing'
    if (c.scope === 'space') return withTenant(deps.appDb, t, fn)
    if (!isAdminRole(t.role)) return 'forbidden'
    return deps.systemDb.transaction(async (tx) => {
      const [m] = await tx.select({ role: schema.member.role }).from(schema.member)
        .where(and(eq(schema.member.organizationId, t.orgId), eq(schema.member.userId, t.userId))).for('share')
      if (!m || !isAdminRole(m.role as Who['role'])) return 'forbidden' as const
      const r = await fn(tx)
      await recordAudit(tx, { orgId: t.orgId, actorUserId: t.userId, action: 'org.kb_source', targetKind: 'kb_collection', targetId: c.id, detail: {} })
      return r
    })
  }
  const reply = (c: Context, r: unknown, ok: 200 | 201) =>
    r === 'missing' ? c.json({ message: 'Không tìm thấy bộ tài liệu' }, 404)
      : r === 'forbidden' ? c.json({ message: 'Bộ tài liệu của công ty chỉ quản trị sửa được.' }, 403)
        : c.json(r as object, ok)
  const kbFail = (c: Context, e: unknown) => {
    if (!(e instanceof KbError)) throw e
    return c.json({ message: e.message }, e.code === 'NOT_FOUND' ? 404 : e.code === 'CONFLICT' ? 409 : e.code === 'FORBIDDEN' ? 403 : 400)
  }
  /** Tệp từ form, đã kiểm cỡ và loại; lỗi thì trả Response. */
  async function fileOf(c: Context, form: FormData): Promise<File | Response> {
    const f = form.get('file')
    if (!(f instanceof File)) return c.json({ message: 'Thiếu tệp' }, 400)
    if (f.size > MAX_FILE_BYTES) return c.json({ message: TOO_BIG }, 413)
    if (!kbFileAllowed(f.name, f.type)) return c.json({ message: BAD_TYPE }, 415)
    return f
  }

  /** Giới hạn thân trước khi đọc form (không đệm cả thân quá cỡ), và chỉ nhận POST từ chính aris: trang lạ không dụ trình duyệt gửi tệp hộ. */
  const sameSite: MiddlewareHandler = async (c, next) => {
    const site = c.req.header('sec-fetch-site')
    if (site !== undefined && site !== 'same-origin' && site !== 'none') return c.json({ message: 'Yêu cầu không đến từ Aris' }, 403)
    await next()
  }
  const sizeCap = bodyLimit({ maxSize: MAX_FILE_BYTES + 64 * 1024, onError: (c) => c.json({ message: TOO_BIG }, 413) })

  app.post('/upload', sameSite, sizeCap, async (c) => {
    const t = await who(c.req.raw.headers)
    if (!t) return c.json({ message: 'Chưa đăng nhập' }, 401)
    const form = await c.req.formData()
    const f = await fileOf(c, form)
    if (f instanceof Response) return f
    const collectionId = String(form.get('collectionId') ?? '')
    const data = Buffer.from(await f.arrayBuffer())
    try {
      const r = await inCollection(t, collectionId, (tx) => addFileSource(tx, deps.env.masterKey, { collectionId, title: f.name, mime: f.type, data, addedBy: t.userId }))
      return reply(c, r, 201)
    } catch (e) { return kbFail(c, e) }
  })

  app.post('/replace', sameSite, sizeCap, async (c) => {
    const t = await who(c.req.raw.headers)
    if (!t) return c.json({ message: 'Chưa đăng nhập' }, 401)
    const form = await c.req.formData()
    const f = await fileOf(c, form)
    if (f instanceof Response) return f
    const sourceId = String(form.get('sourceId') ?? '')
    const s = await sourceCollectionId(t, sourceId)
    if (!s) return c.json({ message: 'Không tìm thấy nguồn' }, 404)
    const data = Buffer.from(await f.arrayBuffer())
    try {
      const r = await inCollection(t, s.c, async (tx) => { await replaceFileSource(tx, deps.env.masterKey, { id: sourceId, mime: f.type, data, title: f.name }); return { ok: true } })
      return reply(c, r, 200)
    } catch (e) { return kbFail(c, e) }
  })

  app.get('/sources/:id/file', async (c) => {
    const t = await who(c.req.raw.headers)
    if (!t) return c.json({ message: 'Chưa đăng nhập' }, 401)
    let f: Awaited<ReturnType<typeof readSourceOriginal>>
    const id = c.req.param('id')
    try {
      const s = await sourceCollectionId(t, id)
      f = !s ? null : s.org ? await deps.systemDb.transaction((tx) => readSourceOriginal(tx, deps.env.masterKey, id)) : await withTenant(deps.appDb, t, (tx) => readSourceOriginal(tx, deps.env.masterKey, id))
    } catch (e) { return kbFail(c, e) }
    if (!f) return c.json({ message: 'Không tìm thấy tệp' }, 404)
    // Luôn tải về (không mở trên origin của app), cấm đoán loại, sandbox nếu trình duyệt vẫn hiển thị.
    return new Response(new Uint8Array(f.data), {
      headers: {
        'content-type': f.mime, 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(f.title)}`, 'x-content-type-options': 'nosniff',
        'content-security-policy': "sandbox; default-src 'none'; frame-ancestors 'none'", 'cross-origin-resource-policy': 'same-origin', 'cache-control': 'private, no-store',
      },
    })
  })
  return app
}
