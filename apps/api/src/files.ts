import { ReadableStream } from 'node:stream/web'
import { and, eq, isNotNull } from 'drizzle-orm'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { canRestoreFile, canTrashFile, CHAT_FILE_BYTES, FileInputError, GUEST_FOLDER, liveFile, MAX_FILE_BYTES, openFile, putFile, saveFile, schema, withTenant, type Tenant, type TxRunner, type Tx } from '@aris/db'
import type { AppDeps } from './app.ts'

const OFFICE = 'application/vnd.openxmlformats-officedocument'
/** Tệp "Cho khách" khách nhận được: chỉ các loại này, khớp cả đuôi lẫn mime. */
const CUSTOMER_TYPES: Record<string, string[]> = {
  pdf: ['application/pdf'], png: ['image/png'], jpg: ['image/jpeg'], jpeg: ['image/jpeg'], webp: ['image/webp'], gif: ['image/gif'],
  docx: [`${OFFICE}.wordprocessingml.document`], xlsx: [`${OFFICE}.spreadsheetml.sheet`], pptx: [`${OFFICE}.presentationml.presentation`],
  txt: ['text/plain'], csv: ['text/csv', 'application/csv'], mp3: ['audio/mpeg', 'audio/mp3'], m4a: ['audio/mp4', 'audio/x-m4a', 'audio/m4a'], ogg: ['audio/ogg'],
}
/** Kiểu tệp không kèm tham số (`text/plain; charset=utf-8` → `text/plain`). */
const baseType = (mime: string) => mime.split(';')[0]!.trim().toLowerCase()
export function customerFileAllowed(name: string, mime: string): boolean {
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase()
  return !!ext && !!CUSTOMER_TYPES[ext]?.includes(baseType(mime))
}
// Postgres không nhận ký tự NUL trong chữ.
const BAD_NAME = 'Tên tệp không hợp lệ'

/**
 * Tệp khách gửi: người xem phải thấy (RLS) một tin hay hồ sơ khách dùng tệp này, tức là người nối hoặc người trực của kênh đó.
 * Ràng buộc: chỉ tin khách gửi vào và ảnh đại diện khách được trỏ tới tệp guest-uploads (gửi ra chỉ nhận guest-docs). Nếu sau này cho
 * chuyển tiếp ảnh khách sang kênh khác thì luật này nới ngầm: phải gắn tệp với kênh của chính nó trước.
 */
async function guestFileVisible(tx: Tx, id: string): Promise<boolean> {
  const [m] = await tx.select({ id: schema.channelMessage.id }).from(schema.channelMessage).where(eq(schema.channelMessage.fileId, id)).limit(1)
  if (m) return true
  const [k] = await tx.select({ id: schema.channelContact.id }).from(schema.channelContact).where(eq(schema.channelContact.avatarFileId, id)).limit(1)
  return !!k
}

export function fileRoutes(deps: AppDeps): Hono {
  const app = new Hono()
  async function tenantOf(headers: Headers): Promise<Tenant | null> {
    const s = await deps.auth.api.getSession({ headers })
    if (!s) return null
    const [m] = await deps.systemDb.select().from(schema.member).where(eq(schema.member.userId, s.user.id))
    return m ? { userId: s.user.id, orgId: m.organizationId } : null
  }

  /** Khách đọc được tệp trong "Cho khách": chỉ chủ bot hoặc quản trị công ty thêm và xoá. */
  async function canEditCustomerFiles(t: Tenant, botOwnerId: string): Promise<boolean> {
    if (botOwnerId === t.userId) return true
    const [m] = await deps.systemDb.select({ role: schema.member.role }).from(schema.member).where(and(eq(schema.member.userId, t.userId), eq(schema.member.organizationId, t.orgId)))
    return m?.role === 'owner' || m?.role === 'admin'
  }

  const runAs = (t: Tenant): TxRunner => (fn) => withTenant(deps.appDb, t, fn)

  /**
   * Tệp trong chat, tới 50 MB: thân là byte thô, tên và cỡ ở header (không lọt vào URL hay nhật ký).
   * Kiểm phiên, cỡ và quyền bot trước khi đọc thân; thân đi thẳng vào saveFile theo mảnh.
   */
  app.post('/upload', async (c) => {
    const t = await tenantOf(c.req.raw.headers)
    if (!t) return c.json({ message: 'Chưa đăng nhập' }, 401)
    const declared = c.req.header('x-file-size') ?? ''
    if (!/^\d+$/.test(declared)) return c.json({ message: 'Thiếu cỡ tệp' }, 411)
    const size = Number(declared)
    if (size > CHAT_FILE_BYTES) return c.json({ message: 'Tệp vượt 50 MB' }, 413)
    let name = ''
    try { name = decodeURIComponent(c.req.header('x-file-name') ?? '') } catch { /* tên hỏng: báo như thiếu */ }
    if (!name) return c.json({ message: 'Thiếu tên tệp' }, 400)
    if (name.includes('\0')) return c.json({ message: BAD_NAME }, 400)
    const botId = c.req.header('x-bot-id') ?? ''
    const found = await runAs(t)((tx) => tx.select({ id: schema.bot.id }).from(schema.bot).where(eq(schema.bot.id, botId)))
    if (!found.length) return c.json({ message: 'Không tìm thấy bot' }, 404)
    const body = (c.req.raw.body ?? []) as unknown as AsyncIterable<Uint8Array>
    try {
      return c.json(await saveFile(runAs(t), deps.env.masterKey, { botId, name, mime: c.req.header('content-type') ?? '', size, createdBy: t.userId, maxBytes: CHAT_FILE_BYTES, unsent: true }, body), 201)
    } catch (e) {
      if (e instanceof FileInputError) return c.json({ message: 'Tệp tải lên không đủ hoặc thừa so với cỡ đã khai' }, 400)
      // Người gửi bấm huỷ hoặc rớt mạng: dòng dở đã xoá, không có ai để trả lời.
      if (c.req.raw.signal.aborted) return c.json({ message: 'Đã huỷ tải lên' }, 400)
      throw e
    }
  })

  // Đường multipart cũ ("Cho khách", tab web mở từ trước): vẫn 10 MB, chặn thân quá cỡ trước khi đọc form.
  app.post('/', bodyLimit({ maxSize: MAX_FILE_BYTES + 1024 * 1024, onError: (c) => c.json({ message: 'Tệp vượt 10 MB' }, 413) }), async (c) => {
    const t = await tenantOf(c.req.raw.headers)
    if (!t) return c.json({ message: 'Chưa đăng nhập' }, 401)
    const form = await c.req.formData()
    const f = form.get('file'); const botId = String(form.get('botId') ?? '')
    if (!(f instanceof File)) return c.json({ message: 'Thiếu tệp' }, 400)
    if (f.name.includes('\0')) return c.json({ message: BAD_NAME }, 400)
    if (f.size > MAX_FILE_BYTES) return c.json({ message: 'Tệp vượt 10 MB' }, 413)
    const folder = form.get('folder') === 'guest-docs' ? 'guest-docs' as const : undefined
    if (folder && !customerFileAllowed(f.name, f.type)) return c.json({ message: 'Chỉ nhận PDF, ảnh, Word, Excel, PowerPoint, txt, csv, mp3, m4a, ogg' }, 415)
    const meta = await withTenant(deps.appDb, t, async (tx) => {
      const [b] = await tx.select({ id: schema.bot.id, ownerId: schema.bot.ownerId }).from(schema.bot).where(eq(schema.bot.id, botId))
      if (!b) return null
      if (folder && !(await canEditCustomerFiles(t, b.ownerId))) return 'forbidden' as const
      return putFile(tx, deps.env.masterKey, { botId: b.id, name: f.name, mime: f.type, data: Buffer.from(await f.arrayBuffer()), createdBy: t.userId, folder })
    })
    if (meta === 'forbidden') return c.json({ message: 'Chỉ chủ bot thêm được tài liệu cho khách' }, 403)
    return meta ? c.json(meta, 201) : c.json({ message: 'Không tìm thấy bot' }, 404)
  })

  /** Chuyển vào thùng rác (giữ 30 ngày). */
  app.delete('/:id', async (c) => {
    const t = await tenantOf(c.req.raw.headers)
    if (!t) return c.json({ message: 'Chưa đăng nhập' }, 401)
    const r = await withTenant(deps.appDb, t, async (tx) => {
      const [f] = await tx.select({ id: schema.file.id, folder: schema.file.folder, createdBy: schema.file.createdBy, ownerId: schema.bot.ownerId }).from(schema.file)
        .innerJoin(schema.bot, eq(schema.bot.id, schema.file.botId)).where(and(eq(schema.file.id, c.req.param('id')), liveFile))
      // Tệp khách gửi, tệp ô bảng, trang App: như không có.
      if (!f || (f.folder !== null && f.folder !== 'guest-docs')) return 'not_found' as const
      if (!canTrashFile(f, t.userId, await canEditCustomerFiles(t, f.ownerId))) return f.folder ? 'forbidden_doc' as const : 'forbidden' as const
      // Tin đang chờ gửi còn dùng tệp này thì chưa xoá được.
      const [q] = await deps.systemDb.select({ id: schema.channelOutbox.id }).from(schema.channelOutbox).innerJoin(schema.channelMessage, eq(schema.channelMessage.id, schema.channelOutbox.messageId))
        .where(and(eq(schema.channelMessage.fileId, f.id), eq(schema.channelOutbox.state, 'queued'))).limit(1)
      if (q) return 'queued' as const
      await tx.update(schema.file).set({ deletedAt: new Date(), deletedBy: t.userId }).where(eq(schema.file.id, f.id))
      return 'ok' as const
    })
    if (r === 'ok') return c.json({ ok: true })
    if (r === 'queued') return c.json({ message: 'Tệp đang nằm trong tin chờ gửi, thử lại sau' }, 409)
    if (r === 'forbidden_doc') return c.json({ message: 'Chỉ chủ bot xoá được tài liệu cho khách' }, 403)
    return r === 'forbidden' ? c.json({ message: 'Chỉ người gửi, chủ bot hoặc quản trị xoá được tệp này' }, 403) : c.json({ message: 'Không tìm thấy tệp' }, 404)
  })

  /** Bỏ chip trước khi gửi: xoá hẳn, không vào thùng rác. Chỉ tệp của chính người đó và chưa gắn vào tin nào. */
  app.delete('/:id/unsent', async (c) => {
    const t = await tenantOf(c.req.raw.headers)
    if (!t) return c.json({ message: 'Chưa đăng nhập' }, 401)
    const gone = await runAs(t)((tx) => tx.delete(schema.file)
      .where(and(eq(schema.file.id, c.req.param('id')), eq(schema.file.unsent, true), eq(schema.file.createdBy, t.userId))).returning({ id: schema.file.id }))
    return gone.length ? c.json({ ok: true }) : c.json({ message: 'Không tìm thấy tệp' }, 404)
  })

  app.post('/:id/restore', async (c) => {
    const t = await tenantOf(c.req.raw.headers)
    if (!t) return c.json({ message: 'Chưa đăng nhập' }, 401)
    const ok = await withTenant(deps.appDb, t, async (tx) => {
      const [f] = await tx.select({ id: schema.file.id, folder: schema.file.folder, createdBy: schema.file.createdBy, deletedBy: schema.file.deletedBy, ownerId: schema.bot.ownerId }).from(schema.file)
        .innerJoin(schema.bot, eq(schema.bot.id, schema.file.botId)).where(and(eq(schema.file.id, c.req.param('id')), isNotNull(schema.file.deletedAt), eq(schema.file.ready, true)))
      // Không đủ quyền cũng trả như không có: không lộ tệp người khác đã xoá.
      if (!f || !canRestoreFile(f, t.userId, await canEditCustomerFiles(t, f.ownerId))) return false
      // Lượt dọn có thể vừa xoá hẳn: không còn dòng nào để khôi phục.
      const back = await tx.update(schema.file).set({ deletedAt: null, deletedBy: null }).where(and(eq(schema.file.id, f.id), isNotNull(schema.file.deletedAt))).returning({ id: schema.file.id })
      return back.length > 0
    })
    return ok ? c.json({ ok: true }) : c.json({ message: 'Không tìm thấy tệp' }, 404)
  })

  app.get('/:id', async (c) => {
    const t = await tenantOf(c.req.raw.headers)
    if (!t) return c.json({ message: 'Chưa đăng nhập' }, 401)
    const id = c.req.param('id')
    // GĐ 6E2: tệp khách gửi (thư mục guest-uploads) RLS bảng file cho cả space đọc; chỉ người nối/người trực của kênh có tệp đó
    // (tin của khách hoặc ảnh đại diện khách, RLS channel_message/channel_contact) mới xem được. Người khác: như không có tệp.
    const hidden = await runAs(t)(async (tx) => {
      const [meta] = await tx.select({ folder: schema.file.folder }).from(schema.file).where(eq(schema.file.id, id))
      return meta?.folder === GUEST_FOLDER && !(await guestFileVisible(tx, id))
    })
    const opened = hidden ? null : await openFile(runAs(t), deps.env.masterKey, id)
    if (!opened) return c.json({ message: 'Không tìm thấy tệp' }, 404)
    const f = opened.meta
    // Ảnh hiện ngay; PDF chỉ mở trong trình xem của trình duyệt khi xin ?view=1 (nút "Mở PDF"), còn lại tải về. nosniff giữ đúng kiểu.
    // Tệp mở trên origin của app: CSP sandbox (không script, không origin), không cho trang khác nhúng khung, chỉ cùng origin tải.
    // Đã thử Chrome: trình xem PDF vẫn hiện trang khi có sandbox (mở trực tiếp ở tab mới).
    // Âm thanh (GĐ 6B) phát ngay trong thẻ tệp khi xin ?view=1.
    const type = baseType(f.mime)
    const inline = (type.startsWith('image/') && type !== 'image/svg+xml') || ((type === 'application/pdf' || /^audio\/[a-z0-9.+-]+$/.test(type)) && c.req.query('view') === '1')
    const headers: Record<string, string> = {
      'content-type': f.mime, 'content-length': String(f.size), 'x-content-type-options': 'nosniff',
      'content-security-policy': "sandbox; default-src 'none'; frame-ancestors 'none'", 'cross-origin-resource-policy': 'same-origin',
      'accept-ranges': 'bytes', 'cache-control': 'private, no-cache',
      'content-disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.name)}`,
    }
    // Trả theo Range cho mọi loại (Safari cần 206 mới phát được <audio>). Một khoảng duy nhất; khoảng sai thì 416.
    const r = rangeOf(c.req.header('range'), f.size)
    if (r === 'bad') return new Response(null, { status: 416, headers: { 'content-range': `bytes */${f.size}` } })
    // Đọc và giải mã từng mảnh khi người nhận kéo tới, không giữ cả tệp.
    const body = ReadableStream.from(r ? opened.read(r.start, r.end) : opened.read()) as unknown as BodyInit
    if (r) return new Response(body, { status: 206, headers: { ...headers, 'content-length': String(r.end - r.start + 1), 'content-range': `bytes ${r.start}-${r.end}/${f.size}` } })
    return new Response(body, { headers })
  })
  return app
}

/** `Range: bytes=a-b` (một khoảng, kể cả `a-` và `-n`). Không có tiêu đề: null; sai hay ngoài cỡ: 'bad'. */
export function rangeOf(h: string | undefined, size: number): { start: number; end: number } | null | 'bad' {
  if (!h) return null
  const m = /^bytes=(\d*)-(\d*)$/.exec(h.trim())
  if (!m || (!m[1] && !m[2])) return 'bad'
  let start: number, end: number
  if (!m[1]) { const n = Number(m[2]); if (!n) return 'bad'; start = Math.max(0, size - n); end = size - 1 }
  else { start = Number(m[1]); end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1 }
  if (start >= size || start > end) return 'bad'
  return { start, end }
}
