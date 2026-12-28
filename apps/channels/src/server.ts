import { ReadableStream } from 'node:stream/web'
import { createHash, timingSafeEqual } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { openChannelCredential, type ChannelCredential, type MailHost } from '@aris/db'
import { parseTelegramReactions, parseTelegramUpdate } from './adapters/telegram.ts'
import { parseZaloBotUpdate } from './adapters/zalo-bot.ts'
import { metaSignatureOk, parseMetaWebhook } from './adapters/meta.ts'
import { parseZaloOaWebhook, ZALO_EVENT_MAX_AGE_MS, zaloEventMs, zaloOaSignatureOk, zaloOaWebhookKey } from './adapters/zalo-oa.ts'
import type { Deps } from './deps.ts'
import { peekFileLink, safeMime, serveFileLink } from './files.ts'
import { enrichAudioLater, enrichInbound } from './guest-media.ts'
import { ingest } from './ingest.ts'
import { roomListenOn, roomOwnerCleared } from './member/room.ts'
import { connectApp, connectEmail, connectTelegram, connectWidget, reconnectEmail, InternalError, leaveThread, rotateWidgetKey, updateWidget, reconnectApp, reconnectChannel, removeChannel } from './internal.ts'
import type { OutboxWorker } from './outbox.ts'
import { oauthCallback, oauthConnect, oauthPages, oauthProviders, oauthStart } from './oauth/flow.ts'
import { channelByRef, loadChannel } from './store.ts'
import { widgetRoutes } from './widget/routes.ts'
import type { ZaloLogins } from './zalo/login.ts'

const h = (s: string) => createHash('sha256').update(s).digest()
const safeEqual = (a: string, b: string) => timingSafeEqual(h(a), h(b))
/** Chỉ tên lỗi và mã (vd mã Postgres), không thông điệp: thông điệp có thể chứa dữ liệu. */
const errTag = (e: unknown) => { const x = e as { name?: string; code?: unknown }; return `${x?.name ?? 'Error'}${typeof x?.code === 'string' ? ` ${x.code}` : ''}` }

/** DB còn trả lời không (phân biệt lỗi hạ tầng chung với lỗi riêng một tin). */
async function dbAlive(d: Deps): Promise<boolean> {
  try { await d.sys.execute(sql`select 1`); return true } catch { return false }
}

/** Tên tệp cho header: bỏ ký tự điều khiển; `filename` ASCII dự phòng (ký tự ngoài ASCII, `"` và `\\` thành `_`) + `filename*` UTF-8. */
export function contentDisposition(name: string): string {
  const clean = name.normalize('NFC').replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim() || 'tep'
  const ascii = clean.replace(/[^\x20-\x7e]|["\\]/g, '_')
  return `inline; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(clean)}`
}

/** Listener công khai (Telegram, Zalo Bot gọi tới): chỉ `/health`, `/hook/*` và link tệp tạm `/f/:token`. */
export function publicApp(d: Deps): Hono {
  const app = new Hono()
  app.onError((e, c) => {
    console.error(`[channels] webhook lỗi: kênh ${c.req.param('channelId') ?? '-'} (${errTag(e)})`)
    return c.body(null, 500)
  })
  app.get('/health', (c) => c.json({ ok: true }))
  app.route('/w', widgetRoutes(d))
  app.post('/hook/telegram/:channelId', bodyLimit({ maxSize: 1024 * 1024, onError: (c) => c.body(null, 413) }), async (c) => {
    const ch = await loadChannel(d.sys, c.req.param('channelId'))
    // Kênh không có, sai loại hay sai secret: cùng một trả lời 401, không ghi gì.
    if (!ch || ch.kind !== 'telegram') return c.body(null, 401)
    let cred: ChannelCredential
    try { cred = openChannelCredential(d.master, ch) } catch {
      console.error(`[channels] không mở được credential: kênh ${ch.id}`)
      return c.body(null, 401)
    }
    if (cred.kind !== 'telegram' || !safeEqual(c.req.header('x-telegram-bot-api-secret-token') ?? '', cred.webhookSecret)) return c.body(null, 401)
    if (!(await d.features.on(ch.orgId, 'customer_care'))) return c.body(null, 503, { 'Retry-After': '300' })
    const body = await c.req.json().catch(() => null)
    if ((body as { message_reaction?: unknown } | null)?.message_reaction) {
      for (const rv of parseTelegramReactions(body)) await ingest(d, ch.id, rv)
      return c.json({ ok: true })
    }
    const ev = parseTelegramUpdate(body, ch.externalRef ?? '')
    // Lỗi khi ghi: onError trả 500 để Telegram gửi lại; tin đã ghi thì lần sau bị bỏ vì trùng mã.
    if (ev) enrichAudioLater(d, ch.id, ev, await ingest(d, ch.id, ev))
    return c.json({ ok: true })
  })
  app.post('/hook/zalo-bot/:channelId', bodyLimit({ maxSize: 1024 * 1024, onError: (c) => c.body(null, 413) }), async (c) => {
    const ch = await loadChannel(d.sys, c.req.param('channelId'))
    // Kênh không có, sai loại hay sai/thiếu secret: cùng một trả lời 401, không ghi gì.
    if (!ch || ch.kind !== 'zalo_bot') return c.body(null, 401)
    let cred: ChannelCredential
    try { cred = openChannelCredential(d.master, ch) } catch {
      console.error(`[channels] không mở được credential: kênh ${ch.id}`)
      return c.body(null, 401)
    }
    if (cred.kind !== 'zalo_bot' || !safeEqual(c.req.header('x-bot-api-secret-token') ?? '', cred.webhookSecret)) return c.body(null, 401)
    if (!(await d.features.on(ch.orgId, 'customer_care'))) return c.body(null, 503, { 'Retry-After': '300' })
    const ev = parseZaloBotUpdate(await c.req.json().catch(() => null), { id: ch.externalRef ?? '', name: ch.name })
    if (ev) enrichAudioLater(d, ch.id, ev, await ingest(d, ch.id, ev))
    return c.json({ ok: true })
  })
  // GĐ 6E2: Meta xác minh địa chỉ webhook (cấu hình một lần ở app). Chưa cấu hình app: 404.
  app.get('/hook/meta', (c) => {
    const m = d.meta
    if (!m) return c.body(null, 404)
    if (c.req.query('hub.mode') === 'subscribe' && safeEqual(c.req.query('hub.verify_token') ?? '', m.verifyToken)) return c.text(c.req.query('hub.challenge') ?? '', 200)
    return c.body(null, 403)
  })
  // Sai chữ ký: 401, không ghi gì. Đúng: ghi từng tin (ingest), trả 200; hồ sơ khách và tải tệp chạy sau khi trả lời.
  // Page/Instagram chưa nối ở aris: bỏ, vẫn 200 (Meta không gửi lại mãi). Không log chữ ký, thân hay tên khách.
  app.post('/hook/meta', bodyLimit({ maxSize: 1024 * 1024, onError: (c) => c.body(null, 413) }), async (c) => {
    const m = d.meta
    if (!m) return c.body(null, 404)
    const raw = await c.req.text()
    if (!metaSignatureOk(raw, c.req.header('x-hub-signature-256') ?? '', m.appSecret)) return c.body(null, 401)
    let body: unknown
    try { body = JSON.parse(raw) } catch { return c.body(null, 400) }
    const later: Array<() => Promise<void>> = []
    let seen = 0, off = 0
    // Từng sự kiện độc lập: lỗi một tin (dữ liệu lạ) chỉ bỏ tin đó, không làm cả lô 500 (Meta gửi lại mãi rồi tắt webhook).
    // Lỗi hạ tầng chung (DB không trả lời): 500 để Meta gửi lại; tin đã ghi thì lần sau bị bỏ vì trùng mid.
    for (const x of parseMetaWebhook(body, m.appId)) {
      try {
        const ch = await channelByRef(d.sys, x.kind, x.ref)
        if (!ch) continue
        seen++
        // Công ty tắt Chăm sóc khách: bỏ sự kiện của kênh này (xử lý tiếp kênh bật); mọi kênh đều tắt thì 503 ở dưới.
        if (!(await d.features.on(ch.orgId, 'customer_care'))) { off++; console.warn(`[channels] bỏ tin Meta: Chăm sóc khách đang tắt (kênh ${ch.id})`); continue }
        if ((await ingest(d, ch.id, x.ev)) !== 'duplicate') later.push(() => enrichInbound(d, ch.id, x.ev))
      } catch (e) {
        if (!await dbAlive(d)) throw e
        console.error(`[channels] bỏ một tin Meta lỗi: ${x.kind} (${errTag(e)})`)
      }
    }
    if (seen > 0 && off === seen) return c.body(null, 503, { 'Retry-After': '300' })
    setImmediate(() => { void (async () => { for (const f of later) await f().catch(() => console.error('[channels] lấy hồ sơ/tệp khách Meta lỗi')) })() })
    return c.json({ ok: true })
  })
  // GĐ 6E2: một địa chỉ cho mọi OA của app. Sai chữ ký: 401 không ghi. Lệch giờ quá 15 phút: bỏ (vẫn 200). OA chưa nối: bỏ.
  // Không log chữ ký, thân hay tên khách.
  app.post('/hook/zalo-oa', bodyLimit({ maxSize: 1024 * 1024, onError: (c) => c.body(null, 413) }), async (c) => {
    const z = d.zaloOa
    if (!z) return c.body(null, 404)
    const raw = await c.req.text()
    let body: { timestamp?: unknown } | null
    try { body = JSON.parse(raw) as { timestamp?: unknown } | null } catch { return c.body(null, 401) }
    const ts = String(body?.timestamp ?? '')
    if (!zaloOaSignatureOk(raw, c.req.header('x-zevent-signature') ?? '', { appId: z.appId, secret: zaloOaWebhookKey(z), timestamp: ts })) return c.body(null, 401)
    // timestamp giây (10 chữ số) hay mili giây (13); dạng khác hay lệch quá 15 phút: bỏ (vẫn 200).
    const at = zaloEventMs(ts)
    if (at === null || Math.abs(d.now().getTime() - at) > ZALO_EVENT_MAX_AGE_MS) return c.json({ ok: true })
    const x = parseZaloOaWebhook(body)
    const ch = x ? await channelByRef(d.sys, 'zalo_oa', x.oaId) : null
    if (ch && !(await d.features.on(ch.orgId, 'customer_care'))) { console.warn(`[channels] bỏ tin Zalo OA: Chăm sóc khách đang tắt (kênh ${ch.id})`); return c.body(null, 503, { 'Retry-After': '300' }) }
    if (x && ch && (await ingest(d, ch.id, x.ev)) !== 'duplicate') setImmediate(() => { void enrichInbound(d, ch.id, x.ev).catch(() => console.error('[channels] lấy hồ sơ/tệp khách Zalo OA lỗi')) })
    return c.json({ ok: true })
  })
  // Link tệp tạm cho Zalo Bot. Mọi trường hợp không phục vụ: 404 trống như nhau. Không log token.
  // CSP sandbox: tệp (vd SVG, HTML) mở thẳng trên miền này không chạy được script.
  // HEAD: Hono luôn chuyển HEAD sang route GET (bỏ thân), nên rẽ nhánh ở đây: HEAD chỉ đọc, không tốn lượt tải.
  app.get('/f/:token', async (c) => {
    const headersOf = (f: { name: string; mime: string; size: number }) => ({
      'content-type': safeMime(f.mime), 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox",
      'content-disposition': contentDisposition(f.name), 'content-length': String(f.size),
    })
    if (c.req.method === 'HEAD') {
      const f = await peekFileLink(d, c.req.param('token'))
      return f ? c.body(null, 200, headersOf(f)) : c.body(null, 404)
    }
    const f = await serveFileLink(d, c.req.param('token'))
    // Đọc và giải mã từng mảnh khi người nhận kéo tới.
    return f ? new Response(ReadableStream.from(f.body) as unknown as BodyInit, { headers: headersOf(f) }) : c.body(null, 404)
  })
  return app
}

type Body = Record<string, unknown>
const str = (b: Body, k: string): string => {
  const v = b[k]
  if (typeof v !== 'string' || !v || v.length > 512) throw new InternalError('BAD_REQUEST', `thiếu ${k}`)
  return v
}
const optStr = (b: Body, k: string): string | undefined => (b[k] === undefined || b[k] === null ? undefined : str(b, k))

/** Listener nội bộ (chỉ 127.0.0.1, API gọi): mọi route cần header `x-aris-internal`. */
export function internalApp(d: Deps, o: { internalSecret: string; outbox?: Pick<OutboxWorker, 'tick'>; zalo?: ZaloLogins }): Hono {
  if (!o.internalSecret) throw new Error('thiếu secret nội bộ')
  const app = new Hono()
  app.onError((e, c) => {
    console.error(`[channels] route nội bộ lỗi: ${errTag(e)}`)
    return c.body(null, 500)
  })
  app.get('/health', (c) => c.json({ ok: true }))
  app.use('/internal/*', async (c, next) => (safeEqual(c.req.header('x-aris-internal') ?? '', o.internalSecret) ? next() : c.json({ code: 'FORBIDDEN' }, 403)))
  // Không log thân request nội bộ (có token).
  const wrap = (fn: (b: Body, c: Context) => Promise<unknown>) => async (c: Context) => {
    try {
      const b = await c.req.json().catch(() => null) as unknown
      if (!b || typeof b !== 'object' || Array.isArray(b)) throw new InternalError('BAD_REQUEST', 'thân không phải JSON')
      return c.json((await fn(b as Body, c)) ?? { ok: true })
    } catch (e) {
      if (e instanceof InternalError) return c.json({ code: e.code, message: e.message, ...(e.field !== undefined ? { field: e.field } : {}) }, e.code === 'FORBIDDEN' ? 403 : 400)
      console.error(`[channels] route nội bộ lỗi: ${errTag(e)}`)
      return c.json({ code: 'INTERNAL', message: 'Lỗi máy chủ kênh' }, 500)
    }
  }
  app.post('/internal/telegram/connect', wrap((b) => connectTelegram(d, { orgId: str(b, 'orgId'), spaceId: str(b, 'spaceId'), ownerId: str(b, 'ownerId'), botId: str(b, 'botId'), token: str(b, 'token') })))
  // Nối/nối lại kênh ứng dụng (Zalo Bot; Slack, Lark ở task sau). Có channelId: nối lại. Chỉ nhận các trường token đã biết.
  app.post('/internal/channels/connect', wrap((b) => {
    const pick = (ks: string[]) => Object.fromEntries(ks.flatMap((k) => (typeof b[k] === 'string' && b[k] ? [[k, str(b, k)]] : [])))
    const cred = pick(['token', 'botToken', 'appToken', 'appId', 'appSecret', 'domain'])
    const channelId = optStr(b, 'channelId')
    if (channelId) return reconnectApp(d, { channelId, cred })
    const kind = str(b, 'kind')
    if (kind !== 'zalo_bot' && kind !== 'slack' && kind !== 'lark') throw new InternalError('BAD_REQUEST', 'Loại kênh chưa hỗ trợ')
    return connectApp(d, { kind, orgId: str(b, 'orgId'), spaceId: str(b, 'spaceId'), ownerId: str(b, 'ownerId'), botId: str(b, 'botId'), cred })
  }))
  // NC4 Email: nối và nối lại bằng địa chỉ + mật khẩu ứng dụng. Mật khẩu chỉ đi trong thân, không log; lỗi nhập mang `field` để web viền đúng khối.
  const mailHost = (b: Body, k: string): MailHost | undefined => {
    const v = b[k]
    if (v === undefined || v === null) return undefined
    const h = v as Partial<MailHost>
    if (typeof v !== 'object' || Array.isArray(v) || typeof h.host !== 'string' || !h.host.trim() || h.host.length > 253 || /[\s/]/.test(h.host)
      || !Number.isInteger(h.port) || h.port! < 1 || h.port! > 65535 || (h.secure !== 'tls' && h.secure !== 'starttls')) throw new InternalError('BAD_REQUEST', `${k} không hợp lệ`)
    return { host: h.host.trim(), port: h.port!, secure: h.secure }
  }
  const mailLong = (b: Body, k: string) => { const v = b[k]; if (typeof v !== 'string' || !v || v.length > 1024) throw new InternalError('BAD_REQUEST', `thiếu ${k}`); return v }
  app.post('/internal/email/connect', wrap((b) => {
    const provider = str(b, 'provider')
    if (provider !== 'google' && provider !== 'zoho' && provider !== 'other') throw new InternalError('BAD_REQUEST', 'provider sai')
    const region = optStr(b, 'zohoRegion'), name = optStr(b, 'name'), username = optStr(b, 'username'), imap = mailHost(b, 'imap'), smtp = mailHost(b, 'smtp')
    if (region !== undefined && region !== 'com' && region !== 'eu' && region !== 'in') throw new InternalError('BAD_REQUEST', 'vùng Zoho sai')
    return connectEmail(d, { orgId: str(b, 'orgId'), spaceId: str(b, 'spaceId'), ownerId: str(b, 'ownerId'), botId: str(b, 'botId'), provider, address: str(b, 'address'), password: mailLong(b, 'password'),
      ...(name ? { name } : {}), ...(region ? { zohoRegion: region } : {}), ...(username ? { username } : {}), ...(imap ? { imap } : {}), ...(smtp ? { smtp } : {}) })
  }))
  app.post('/internal/email/reconnect', wrap(async (b) => {
    const username = optStr(b, 'username'), imap = mailHost(b, 'imap'), smtp = mailHost(b, 'smtp')
    await reconnectEmail(d, { channelId: str(b, 'channelId'), password: mailLong(b, 'password'), ...(username ? { username } : {}), ...(imap ? { imap } : {}), ...(smtp ? { smtp } : {}) })
  }))
  // NC8a: kênh widget (nối, sửa cấu hình/origin, đổi khoá). actorId do API đặt; chỉ người nối sửa được.
  const strs = (b: Body, k: string): string[] => { const v = b[k]; if (!Array.isArray(v) || v.length > 50 || !v.every((x) => typeof x === 'string' && x.length <= 300)) throw new InternalError('BAD_REQUEST', `thiếu ${k}`); return v as string[] }
  app.post('/internal/widget/connect', wrap((b) => connectWidget(d, { orgId: str(b, 'orgId'), spaceId: str(b, 'spaceId'), ownerId: str(b, 'ownerId'), botId: str(b, 'botId'), name: str(b, 'name'), origins: strs(b, 'origins') })))
  app.post('/internal/widget/update', wrap(async (b) => {
    await updateWidget(d, { channelId: str(b, 'channelId'), actorId: str(b, 'actorId'), ...(b.widget !== undefined ? { widget: b.widget as never } : {}), ...(b.origins !== undefined ? { origins: strs(b, 'origins') } : {}) })
  }))
  app.post('/internal/widget/rotate', wrap((b) => rotateWidgetKey(d, { channelId: str(b, 'channelId'), actorId: str(b, 'actorId') })))
  // GĐ 6E2: nối bằng đăng nhập. userId do API đặt (người đang đăng nhập). code dài (Meta ~ vài trăm ký tự): trần 4096. Không log thân (code, state).
  const long = (b: Body, k: string, max = 4096): string => { const v = b[k]; if (typeof v !== 'string' || !v || v.length > max) throw new InternalError('BAD_REQUEST', `thiếu ${k}`); return v }
  const provider = (b: Body) => { const p = str(b, 'provider'); if (p !== 'meta' && p !== 'zalo') throw new InternalError('BAD_REQUEST', 'provider sai'); return p }
  const ids = (b: Body, k: string) => { const v = b[k]; if (!Array.isArray(v) || v.length > 50 || !v.every((x) => typeof x === 'string' && x.length > 0 && x.length <= 64)) throw new InternalError('BAD_REQUEST', `thiếu ${k}`); return v as string[] }
  app.post('/internal/oauth/providers', wrap(async () => oauthProviders(d)))
  app.post('/internal/oauth/start', wrap((b) => {
    const channelId = optStr(b, 'channelId')
    return oauthStart(d, { provider: provider(b), userId: str(b, 'userId'), orgId: str(b, 'orgId'), spaceId: str(b, 'spaceId'), ...(channelId ? { channelId } : { botId: str(b, 'botId') }) })
  }))
  app.post('/internal/oauth/callback', wrap((b) => {
    const code = typeof b.code === 'string' && b.code ? long(b, 'code') : undefined
    return oauthCallback(d, { provider: provider(b), userId: str(b, 'userId'), state: long(b, 'state', 256), ...(code ? { code } : {}) })
  }))
  app.post('/internal/oauth/pages', wrap((b) => oauthPages(d, { oauthId: str(b, 'oauthId'), userId: str(b, 'userId') })))
  app.post('/internal/oauth/connect', wrap((b) => oauthConnect(d, { oauthId: str(b, 'oauthId'), userId: str(b, 'userId'), pages: ids(b, 'pages'), instagram: ids(b, 'instagram') })))
  app.post('/internal/channels/reconnect', wrap((b) => { const token = optStr(b, 'token'); return reconnectChannel(d, { channelId: str(b, 'channelId'), ...(token ? { token } : {}) }) }))
  app.post('/internal/channels/remove', wrap((b) => removeChannel(d, str(b, 'channelId'))))
  app.post('/internal/threads/leave', wrap((b) => leaveThread(d, str(b, 'threadId'))))
  // GĐ 6E3: API đã kiểm quyền (người nối kênh) và gọi trước khi lưu "Mọi tin"; bot chính nhắn câu báo vào nhóm.
  app.post('/internal/rooms/listen-on', wrap((b) => roomListenOn(d, str(b, 'roomId'))))
  // GĐ 6E3: tắt Phòng ở API làm phòng mất chủ phòng → báo người nối kênh bot chính (chỉ khi phòng thật sự không còn chủ).
  app.post('/internal/rooms/owner-cleared', wrap((b) => roomOwnerCleared(d, str(b, 'roomId'), b.declined === true)))
  app.post('/internal/outbox/kick', wrap(async () => { await o.outbox?.tick() }))
  if (o.zalo) {
    const z = o.zalo
    // Ảnh QR chỉ đi trong phản hồi, không log. ownerId/userId do API đặt (người đang đăng nhập), không lấy từ trình duyệt.
    // API bỏ chờ (đóng kết nối) thì signal huỷ lượt, không tính vào giới hạn.
    app.post('/internal/zalo/login/start', wrap((b, c) => {
      const ownerId = str(b, 'ownerId'), channelId = optStr(b, 'channelId')
      return z.start(channelId ? { ownerId, channelId } : { ownerId, orgId: str(b, 'orgId'), spaceId: str(b, 'spaceId'), botId: str(b, 'botId') }, c.req.raw.signal)
    }))
    app.post('/internal/zalo/login/status', wrap(async (b) => z.status(str(b, 'loginId'), str(b, 'userId'))))
    app.post('/internal/zalo/login/cancel', wrap(async (b) => { z.cancel(str(b, 'loginId'), str(b, 'userId')) }))
  }
  return app
}
