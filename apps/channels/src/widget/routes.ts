import { ReadableStream } from 'node:stream/web'
import { and, eq, gte, inArray, isNotNull, or, sql } from 'drizzle-orm'
import { Hono, type Context, type Next } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { WIDGET_LIMITS, WidgetFeedbackBodyZ, WidgetSendBodyZ, WidgetSessionBodyZ, defaultWidgetConfig, originAllowed, type ContactInfo } from '@aris/contracts/widget'
import { loadWidgetChannel, putFile, RatingError, openFile, schema, setRating, type ChannelRow } from '@aris/db'
import type { Deps } from '../deps.ts'
import { ingest } from '../ingest.ts'
import { ensureThread, insertMessage, upsertContact } from '../store.ts'
import { sniffMime, widgetSignSecret } from './files.ts'
import { listWidgetMessages, visibleToVisitor } from './history.ts'
import { clientIp } from './ip.ts'
import { slidingWindow, StreamSlots } from './rate-limit.ts'
import { staticRoutes } from './static.ts'
import { verifyToken } from './sign.ts'
import { issueTicket, parseCursor, redeemTicket, streamWidget, TicketBook, widgetSse } from './stream.ts'
import { pageOf, visitorHash, visitorName, visitorTokenOk } from './visitor.ts'

/** Câu tự đặt trong schema đều là tiếng Việt có dấu; câu mặc định của zod (tiếng Anh) không bao giờ tới người dùng. */
const VI = /[àáâãèéêìíòóôõùúýăđĩũơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/i
const bad = (c: Context, e: { issues: Array<{ message?: string }> }) => {
  const m = e.issues[0]?.message
  return c.json({ code: 'BAD_REQUEST', message: m && VI.test(m) ? m : 'Dữ liệu chưa đúng.' }, 400)
}

/** Đủ thông tin khách cần hỏi chưa (form bắt buộc). */
function contactComplete(w: NonNullable<ChannelRow['widget']>, info: ContactInfo | null | undefined): boolean {
  return w.contactFields.every((f) => !!info?.[f]?.trim())
}

/** API công khai của widget: `/w/:key/…`. Khoá sai, kênh ngắt: 404 như nhau. Mã khách (`x-aris-visitor`) chỉ lưu dạng băm. */
export function widgetRoutes(d: Deps) {
  const app = new Hono<{ Variables: { ch: ChannelRow; visitor: string } }>()
  const lim = {
    session: slidingWindow({ windowMs: 3_600_000, max: WIDGET_LIMITS.sessionPerHour }),
    messages: slidingWindow({ windowMs: 60_000, max: WIDGET_LIMITS.messagesPerMin }),
    files: slidingWindow({ windowMs: 3_600_000, max: WIDGET_LIMITS.filesPerHour }),
    tickets: slidingWindow({ windowMs: 3_600_000, max: WIDGET_LIMITS.ticketsPerHour }),
    feedback: slidingWindow({ windowMs: 60_000, max: WIDGET_LIMITS.feedbackPerMin }),
  }
  const tickets = new TicketBook()
  const streams = new StreamSlots(WIDGET_LIMITS.streamsPerContact, WIDGET_LIMITS.streamsPerIp)
  const origin = new URL(d.env.publicUrl).origin
  const tooMany = (c: Context, s: number) => c.json({ code: 'RATE_LIMITED', message: 'Bạn gửi nhanh quá, thử lại sau ít phút nhé.' }, 429, { 'retry-after': String(s) })
  /** Công tắc Chăm sóc khách của công ty tắt: mở phiên, tải tệp, gửi tin đều 503 cùng một câu (config vẫn trả `off`). */
  const featureOff = async (c: Context, ch: ChannelRow) => (await d.features.on(ch.orgId, 'customer_care')) ? null
    : c.json({ code: 'FEATURE_OFF', message: 'Hiện chưa nhận tin.' }, 503, { 'retry-after': '300' })
  const limit = (name: keyof typeof lim) => async (c: Context, next: Next) => { const r = lim[name](clientIp(c)); if (!r.ok) return tooMany(c, r.retryAfterSec); await next() }

  const small = bodyLimit({ maxSize: 64 * 1024, onError: (c) => c.json({ code: 'TOO_LARGE', message: 'Tin quá dài.' }, 413) })
  const big = bodyLimit({ maxSize: WIDGET_LIMITS.fileMaxBytes + 1024 * 1024, onError: (c) => c.json({ code: 'TOO_LARGE', message: 'Tệp tối đa 10 MB.' }, 413) })
  // Đường tải tệp lên có trần riêng (11 MB, gồm phần bao multipart); mọi đường khác 64 KB.
  app.use('*', (c, next) => (c.req.method === 'POST' && /\/files$/.test(c.req.path) ? big(c, next) : small(c, next)))
  // Tệp tĩnh của khung chat (loader, frame, frame.js, frame.css): trước middleware tra kênh và mã khách.
  app.route('/', staticRoutes(d))
  app.use('/:key/*', async (c, next) => {
    c.header('access-control-allow-origin', origin); c.header('vary', 'origin')
    c.header('x-content-type-options', 'nosniff'); c.header('cache-control', 'no-store')
    if (c.req.method === 'OPTIONS') { c.header('access-control-allow-headers', 'content-type, x-aris-visitor'); c.header('access-control-allow-methods', 'GET, POST'); return c.body(null, 204) }
    const ch = await loadWidgetChannel(d.sys, c.req.param('key')!)
    if (!ch || ch.status !== 'connected') return c.json({ code: 'NOT_FOUND', message: 'Không tìm thấy.' }, 404)
    c.set('ch', ch)
    // Loader chạy trên website của khách: chỉ `GET /config` mở CORS cho origin nằm trong danh sách cho phép.
    const from = c.req.header('origin')
    if (c.req.method === 'GET' && c.req.path.endsWith('/config') && from && originAllowed(from, ch.allowedOrigins)) c.header('access-control-allow-origin', from)
    // Không cần mã khách: config (loader đọc trước khi có khách), stream (tự kiểm vé, Task 6), GET files/:id (tự kiểm chữ ký, Task 5).
    const free = c.req.method === 'GET' && /\/(config|stream|files\/[^/]+)$/.test(c.req.path)
    if (!free) {
      const v = c.req.header('x-aris-visitor')
      if (!visitorTokenOk(v)) return c.json({ code: 'UNAUTHORIZED', message: 'Thiếu mã khách.' }, 401)
      c.set('visitor', visitorHash(v))
    }
    await next()
  })

  app.get('/:key/config', async (c) => {
    const ch = c.get('ch')
    const w = ch.widget ?? defaultWidgetConfig(ch.name)
    const on = await d.features.on(ch.orgId, 'customer_care')
    const [bot] = ch.defaultBotId ? await d.sys.select({ name: schema.bot.name }).from(schema.bot).where(eq(schema.bot.id, ch.defaultBotId)) : []
    return c.json({
      state: on ? 'on' : 'off', title: w.title, subtitle: w.subtitle ?? '', greeting: w.greeting ?? '', placeholder: w.placeholder ?? '',
      accent: w.accent, position: w.position, quickReplies: w.quickReplies, contactForm: w.contactForm, contactFields: w.contactFields,
      allowFiles: w.allowFiles, ratings: w.ratings !== false, bot: { name: bot?.name ?? ch.name, avatarUrl: null },
    })
  })

  app.post('/:key/session', limit('session'), async (c) => {
    const ch = c.get('ch'), hash = c.get('visitor')
    const off = await featureOff(c, ch); if (off) return off
    const p = WidgetSessionBodyZ.safeParse(await c.req.json().catch(() => ({})))
    if (!p.success) return bad(c, p.error)
    const { contact, page } = p.data
    const now = d.now()
    const k = schema.channelContact
    const r = await d.sys.transaction(async (tx) => {
      const ct = await upsertContact(tx, ch, { externalId: hash, name: contact?.name ?? visitorName(hash), provisional: !contact?.name }, now)
      const [row] = await tx.update(k).set({ contactInfo: sql`coalesce(${contact ? JSON.stringify(contact) : null}::jsonb, ${k.contactInfo})`, lastPage: pageOf(page) ?? sql`${k.lastPage}` })
        .where(eq(k.id, ct.id)).returning({ info: k.contactInfo })
      // Mở phiên không đẩy last_message_at: hội thoại chỉ vào hộp thư khi có tin đầu tiên.
      const th = await ensureThread(tx, ch, { kind: 'direct', externalId: hash }, ct.id)
      return { contactId: ct.id, info: row?.info ?? null, state: th.state }
    })
    const w = ch.widget ?? defaultWidgetConfig(ch.name)
    return c.json({ threadState: r.state, needsContact: w.contactForm === 'required' && !contactComplete(w, r.info), contactId: r.contactId })
  })

  app.post('/:key/files', limit('files'), async (c) => {
    const ch = c.get('ch'), hash = c.get('visitor')
    const off = await featureOff(c, ch); if (off) return off
    const w = ch.widget ?? defaultWidgetConfig(ch.name)
    if (!w.allowFiles) return c.json({ code: 'FORBIDDEN', message: 'Kênh này chưa nhận tệp.' }, 403)
    const botId = ch.defaultBotId
    if (!botId) return c.json({ code: 'UNAVAILABLE', message: 'Hiện chưa nhận tệp.' }, 503)
    const body = await c.req.parseBody().catch(() => null)
    const f = body?.file
    if (!(f instanceof File)) return c.json({ code: 'BAD_REQUEST', message: 'Chưa chọn tệp.' }, 400)
    if (f.size > WIDGET_LIMITS.fileMaxBytes) return c.json({ code: 'TOO_LARGE', message: 'Tệp tối đa 10 MB.' }, 413)
    const data = Buffer.from(await f.arrayBuffer())
    const mime = sniffMime(data, f.name)
    if (!mime) return c.json({ code: 'BAD_REQUEST', message: 'Chỉ nhận ảnh, PDF, Word, Excel, txt; tối đa 10 MB.' }, 400)
    const now = d.now(), M = schema.channelMessage
    const out = await d.sys.transaction(async (tx) => {
      const ct = await upsertContact(tx, ch, { externalId: hash, name: visitorName(hash), provisional: true }, now)
      const th = await ensureThread(tx, ch, { kind: 'direct', externalId: hash }, ct.id)
      const [n] = await tx.select({ n: sql<number>`count(*)::int` }).from(M)
        .where(and(eq(M.threadId, th.id), eq(M.sender, 'contact'), isNotNull(M.fileId), gte(M.createdAt, new Date(now.getTime() - 3_600_000))))
      if ((n?.n ?? 0) >= WIDGET_LIMITS.filesPerContactHour) return null
      const meta = await putFile(tx, d.master, { botId, name: f.name || 'tep', mime, data, createdBy: null, folder: 'guest-uploads' })
      // Tin nháp ghi nhận chủ tệp: ingest chỉ gắn tệp có nháp của đúng khách này (còn sau khi khởi động lại).
      await insertMessage(tx, d.master, { ch, threadId: th.id, direction: 'in', sender: 'contact', contactId: ct.id, fileId: meta.id, draft: true, at: now })
      return meta
    })
    if (!out) return tooMany(c, 600)
    return c.json({ fileId: out.id, name: out.name, size: out.size, mime: out.mime })
  })

  app.get('/:key/files/:id', async (c) => {
    const ch = c.get('ch'), id = c.req.param('id')
    const notFound = () => c.json({ code: 'NOT_FOUND', message: 'Không tìm thấy.' }, 404)
    const sig = c.req.query('sig'), exp = c.req.query('exp')
    if (!sig || !exp || !verifyToken(widgetSignSecret(d, ch), `${exp}.${sig}`, [ch.id, id], d.now().getTime())) return notFound()
    // Tệp phải gắn với một tin của kênh này: tin khách, hoặc tin ra đã gửi thật.
    const M = schema.channelMessage
    const [hit] = await d.sys.select({ id: M.id }).from(M).where(and(eq(M.channelId, ch.id), eq(M.fileId, id), or(eq(M.sender, 'contact'), visibleToVisitor()))).limit(1)
    if (!hit) return notFound()
    const file = await openFile((fn) => d.sys.transaction(fn), d.master, id)
    if (!file) return notFound()
    const f = file.meta
    return c.body(ReadableStream.from(file.read()) as unknown as Parameters<typeof c.body>[0], 200, {
      'content-type': f.mime, 'content-length': String(f.size),
      'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(f.name).replace(/[!'()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`)}`,
      'content-security-policy': "sandbox; default-src 'none'", 'x-content-type-options': 'nosniff',
    })
  })

  app.post('/:key/stream-ticket', limit('tickets'), async (c) => {
    const ch = c.get('ch'), hash = c.get('visitor'), now = d.now()
    // Khách chưa mở phiên vẫn nhận được vé: dựng liên hệ và hội thoại như lúc tải tệp. Đã có cả hai thì không ghi gì.
    // ensureThread không chạm last_message_at: nối lại SSE không làm hội thoại nhảy lên đầu hộp thư hay thành chưa đọc.
    const K = schema.channelContact, T = schema.channelThread
    const [has] = await d.sys.select({ id: K.id }).from(K).innerJoin(T, and(eq(T.channelId, K.channelId), eq(T.externalId, K.externalId)))
      .where(and(eq(K.channelId, ch.id), eq(K.externalId, hash)))
    const contactId = has?.id ?? await d.sys.transaction(async (tx) => {
      const ct = await upsertContact(tx, ch, { externalId: hash, name: visitorName(hash), provisional: true }, now)
      await ensureThread(tx, ch, { kind: 'direct', externalId: hash }, ct.id)
      return ct.id
    })
    return c.json({ ticket: issueTicket(widgetSignSecret(d, ch), ch.id, contactId, now.getTime()) })
  })

  // EventSource không gửi được header: không đòi mã khách, chỉ nhận vé một lần (60 giây) ký theo (kênh, liên hệ).
  app.get('/:key/stream', async (c) => {
    const ch = c.get('ch')
    const denied = () => c.json({ code: 'UNAUTHORIZED', message: 'Vé không hợp lệ hoặc đã hết hạn.' }, 401)
    const t = c.req.query('ticket')
    const contactId = t ? redeemTicket(widgetSignSecret(d, ch), ch.id, t, d.now().getTime(), tickets) : null
    if (!contactId) return denied()
    const K = schema.channelContact
    const [ct] = await d.sys.select({ hash: K.externalId }).from(K).where(and(eq(K.id, contactId), eq(K.channelId, ch.id)))
    if (!ct) return denied()
    const after = parseCursor(c.req.query('after') ?? c.req.header('last-event-id'))
    // Trần luồng mở cùng lúc: khách mở luồng thứ tư thì luồng cũ nhất đóng; IP đủ trần thì 429. Chỗ luôn được nhả khi luồng kết thúc.
    const kill = new AbortController()
    const release = streams.acquire(contactId, clientIp(c), () => kill.abort())
    if (!release) return tooMany(c, 60)
    return widgetSse(async function* (signal) {
      try {
        yield* streamWidget(d, ch, ct.hash, after, AbortSignal.any([signal, kill.signal]))
        // Bị luồng mới của cùng khách chen chỗ: báo `displaced` làm sự kiện cuối để khung dừng hẳn (không nối lại rồi chen ngược tab khác,
        // đốt vé của cả IP). Trình duyệt đã ngắt thì thôi.
        if (kill.signal.aborted && !signal.aborted) yield { id: '', event: { type: 'stream.closed', reason: 'displaced' } }
      } finally { release() }
    }, { 'access-control-allow-origin': origin, vary: 'origin', 'x-content-type-options': 'nosniff' })
  })

  app.get('/:key/messages', async (c) => c.json(await listWidgetMessages(d, c.get('ch'), c.get('visitor'), c.req.query('before'))))

  app.post('/:key/messages', limit('messages'), async (c) => {
    const ch = c.get('ch'), hash = c.get('visitor')
    const p = WidgetSendBodyZ.safeParse(await c.req.json().catch(() => null))
    if (!p.success) return bad(c, p.error)
    const off = await featureOff(c, ch); if (off) return off
    const { text, fileIds, clientNonce, page } = p.data
    // Chỉ nhận tệp chính khách này đã tải lên trên kênh này (tin nháp của khách trong hội thoại của họ).
    if (fileIds?.length) {
      const M = schema.channelMessage, T = schema.channelThread
      const own = await d.sys.select({ f: M.fileId }).from(M).innerJoin(T, eq(T.id, M.threadId))
        .where(and(eq(T.channelId, ch.id), eq(T.externalId, hash), eq(M.sender, 'contact'), inArray(M.fileId, fileIds)))
      const ok = new Set(own.map((r) => r.f))
      if (fileIds.some((x) => !ok.has(x))) return c.json({ code: 'BAD_REQUEST', message: 'Tệp đính kèm không hợp lệ, hãy tải lại.' }, 400)
    }
    const externalId = `${hash.slice(0, 16)}:${clientNonce}`
    await ingest(d, ch.id, { type: 'message', message: {
      thread: { kind: 'direct', externalId: hash }, from: { externalId: hash, name: visitorName(hash), provisional: true },
      externalId, text, mentionsBot: true, at: d.now(),
      ...(fileIds?.length ? { fileIds } : {}),
    } })
    if (pageOf(page)) await d.sys.update(schema.channelContact).set({ lastPage: pageOf(page) }).where(and(eq(schema.channelContact.channelId, ch.id), eq(schema.channelContact.externalId, hash)))
    // Trùng nonce vẫn trả 202 với id của tin đã lưu.
    const M = schema.channelMessage
    const [m] = await d.sys.select({ id: M.id }).from(M).where(and(eq(M.channelId, ch.id), eq(M.direction, 'in'), eq(M.externalId, externalId)))
    return c.json({ id: m?.id ?? '' }, 202)
  })

  // Khách chấm 👍/👎 (kèm góp ý khi 👎) một câu trả lời của bot trong chính hội thoại của mình. Điểm gắn với khách (`visitor:<băm>`), không gắn với dòng liên hệ.
  app.post('/:key/messages/:id/feedback', limit('feedback'), async (c) => {
    const ch = c.get('ch'), hash = c.get('visitor'), id = c.req.param('id')!
    const p = WidgetFeedbackBodyZ.safeParse(await c.req.json().catch(() => null))
    if (!p.success) return bad(c, p.error)
    const off = await featureOff(c, ch); if (off) return off
    if ((ch.widget ?? defaultWidgetConfig(ch.name)).ratings === false) return c.json({ code: 'FORBIDDEN', error: 'Widget này không nhận đánh giá', message: 'Widget này không nhận đánh giá' }, 403)
    const M = schema.channelMessage, T = schema.channelThread
    const [own] = await d.sys.select({ id: M.id }).from(M).innerJoin(T, eq(T.id, M.threadId))
      .where(and(eq(M.id, id), eq(M.channelId, ch.id), eq(T.channelId, ch.id), eq(T.externalId, hash), eq(M.sender, 'bot'), eq(M.direction, 'out'), eq(M.draft, false)))
    if (!own) return c.json({ code: 'NOT_FOUND', message: 'Không tìm thấy.' }, 404)
    // Góp ý chỉ có nghĩa với 👎.
    const { value, comment } = p.data
    try {
      const rating = await setRating(d.sys, d.master, { target: { channelMessageId: id }, rater: `visitor:${hash}`, value, ...(value === -1 && comment !== undefined ? { comment } : {}), surface: 'widget' })
      return c.json({ rating })
    } catch (e) {
      // Tin không đánh giá được (không tìm ra bot…): 404 như tin không có, không phải 500.
      if (e instanceof RatingError) return c.json({ code: 'NOT_FOUND', message: 'Không tìm thấy.' }, 404)
      throw e
    }
  })

  return app
}
