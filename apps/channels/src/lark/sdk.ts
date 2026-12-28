/**
 * Bản thật của LarkClient trên `@larksuiteoapi/node-sdk` 1.74.0 (ghim; chỗ DUY NHẤT import SDK). Nạp lười (import động) để tiến trình không có kênh Lark không nạp SDK.
 * Không log appSecret/tenant token: SDK dùng logger riêng chỉ in chuỗi đã che token, mức warn; lỗi SDK (axios) đổi thành LarkError chỉ mang mã số.
 */
import { createHash } from 'node:crypto'
import type { HttpInstance, HttpRequestOptions, Logger } from '@larksuiteoapi/node-sdk'
import { LARK_SDK_APP_ID, LarkError, larkErrorKind, type LarkApi, type LarkClient, type LarkCreds, type LarkHandlers, type LarkRawAction, type LarkRawMessage, type LarkRawReaction } from './client.ts'

type Sdk = typeof import('@larksuiteoapi/node-sdk')
let sdkP: Promise<Sdk> | null = null
const sdk = () => (sdkP ??= import('@larksuiteoapi/node-sdk'))

/** Chờ kết nối dài sẵn sàng tối đa chừng này rồi coi như lỗi mạng (hub nối lại theo lịch). */
const READY_MS = 30_000
/** Kiểm sống của SDK (giây): sau mỗi ping, không có khung nào về trong chừng này thì SDK cắt socket → onReconnecting → báo hub. */
const PING_TIMEOUT_S = 20

/** Che chuỗi giống token (tenant/app/user token, Bearer, secret=…) trước khi in. */
const redact = (s: string) => s.replace(/\b(?:t|a|u)-[A-Za-z0-9._-]{8,}/g, '[token]').replace(/Bearer\s+\S+/gi, 'Bearer [token]').replace(/(secret|token|ticket)([=:"\s]+)[^\s&"',}]+/gi, '$1$2[ẩn]')
/** SDK gọi logger với một mảng đối số: trải mảng (một mức), chỉ in phần tử chuỗi đã che token; object (lỗi axios mang header/config.data) không in. */
export const sdkLogText = (msg: unknown[]) => msg.flatMap((m) => (Array.isArray(m) ? m : [m])).filter((m): m is string => typeof m === 'string').map(redact).join(' ').slice(0, 300)
const sdkLog = (level: string) => (...msg: unknown[]) => {
  const text = sdkLogText(msg)
  if (text) console.error(`[channels] lark sdk ${level}: ${text}`)
}
const quietLogger: Logger = { error: sdkLog('error'), warn: sdkLog('warn'), info: () => {}, debug: () => {}, trace: () => {} }

/** Hạn mỗi lời gọi Open API (kể cả lấy tenant token); tải ảnh/tệp lâu hơn. Lời gọi treo không chặn sync/hàng đợi gửi. */
export const LARK_CALL_MS = 15_000
export const LARK_UPLOAD_MS = 60_000
export interface LarkSdkOptions {
  timeoutMs?: number; uploadTimeoutMs?: number
  /** CHỈ CHO TEST: gốc Open API thay cho miền Lark/Feishu thật. */
  domainUrl?: string
}

/**
 * Đệm tenant token RIÊNG theo (appId, sha256(appSecret), miền): SDK mặc định đệm chung theo appId, nên verify bằng secret sai sau một lần đúng
 * sẽ dùng lại token cũ và "qua". Trần số đệm (bỏ cái cũ nhất).
 */
const CACHE_MAX = 500
const caches = new Map<string, InstanceType<Sdk['DefaultCache']>>()
function cacheFor(s: Sdk, c: LarkCreds, domain: string) {
  const k = `${c.appId}:${createHash('sha256').update(c.appSecret).digest('hex')}:${domain}`
  let v = caches.get(k)
  if (!v) {
    v = new s.DefaultCache()
    caches.set(k, v)
    if (caches.size > CACHE_MAX) caches.delete(caches.keys().next().value!)
  }
  return v
}
/** httpInstance của SDK kèm hạn giờ (axios `timeout`): mặc định o.ms, tải ảnh/tệp o.uploadMs. */
function timedHttp(s: Sdk, o: { ms: number; uploadMs: number }): HttpInstance {
  const base = s.defaultHttpInstance as unknown as HttpInstance // axios instance của SDK (interceptor trả thẳng data)
  const t = (url?: string) => (/\/open-apis\/im\/v1\/(?:images|files)(?:[/?]|$)/.test(url ?? '') ? o.uploadMs : o.ms)
  const w = <D>(url: string | undefined, opts?: HttpRequestOptions<D>): HttpRequestOptions<D> => ({ ...opts, timeout: Math.min(opts?.timeout ?? Infinity, t(url ?? opts?.url)) })
  return {
    request: (opts) => base.request(w(opts.url, opts)),
    get: (url, opts) => base.get(url, w(url, opts)),
    delete: (url, opts) => base.delete(url, w(url, opts)),
    head: (url, opts) => base.head(url, w(url, opts)),
    options: (url, opts) => base.options(url, w(url, opts)),
    post: (url, data, opts) => base.post(url, data, w(url, opts)),
    put: (url, data, opts) => base.put(url, data, w(url, opts)),
    patch: (url, data, opts) => base.patch(url, data, w(url, opts)),
  }
}

/** Lỗi ném từ SDK (axios: HTTP 4xx/5xx kèm thân `{ code }`) → LarkError; không giữ message (có thể chứa URL/token). */
const toLarkError = (e: unknown): LarkError => {
  if (e instanceof LarkError) return e
  const r = (e as { response?: { status?: number; data?: { code?: unknown } } })?.response
  const code = typeof r?.data?.code === 'number' ? r.data.code : 0
  if (code) return new LarkError(code, larkErrorKind(code))
  if (r?.status && r.status >= 500) return new LarkError(r.status, 'upstream')
  if (r?.status === 429) return new LarkError(99991400, 'rate')
  return new LarkError(0, 'network')
}
const wrap = async <T>(p: Promise<{ code?: number; data?: T } | null | undefined>): Promise<T> => {
  let r: { code?: number; data?: T } | null | undefined
  try { r = await p } catch (e) { throw toLarkError(e) }
  if (r?.code) throw new LarkError(r.code, larkErrorKind(r.code))
  return (r?.data ?? {}) as T
}
/** Tải lên (image/file.create) trả thẳng `{ image_key }` / `{ file_key }` (không bọc `data`). */
const upload = async (p: Promise<Record<string, unknown> | null>, key: 'image_key' | 'file_key'): Promise<string> => {
  let r: Record<string, unknown> | null
  try { r = await p } catch (e) { throw toLarkError(e) }
  const v = r?.[key]
  if (typeof v !== 'string' || !v) throw new LarkError(typeof r?.code === 'number' && r.code ? r.code : -2, typeof r?.code === 'number' && r.code ? larkErrorKind(r.code) : 'bad_request')
  return v
}

const str = (v: unknown) => (typeof v === 'string' ? v : '')
/** Payload `im.message.receive_v1` (SDK đã gộp header + event) → LarkRawMessage; thiếu trường bắt buộc → null. */
export function toRawMessage(d: unknown): LarkRawMessage | null {
  const x = d as { sender?: { sender_id?: { open_id?: unknown }; sender_type?: unknown }; message?: Record<string, unknown> } | null
  const m = x?.message
  if (!m) return null
  const messageId = str(m.message_id), chatId = str(m.chat_id), chatType = str(m.chat_type), senderOpenId = str(x?.sender?.sender_id?.open_id)
  if (!messageId || !chatId || !senderOpenId || (chatType !== 'p2p' && chatType !== 'group')) return null
  const mentions = Array.isArray(m.mentions) ? (m.mentions as Array<{ key?: unknown; id?: { open_id?: unknown }; name?: unknown }>)
    .map((t) => ({ key: str(t?.key), openId: str(t?.id?.open_id), name: str(t?.name) })).filter((t) => t.key) : []
  const parentId = str(m.parent_id)
  return { messageId, chatId, chatType, senderOpenId, senderType: str(x?.sender?.sender_type), messageType: str(m.message_type), content: str(m.content), mentions,
    createTime: Number(str(m.create_time)) || 0, ...(parentId ? { parentId } : {}) }
}
/** Payload `card.action.trigger` → LarkRawAction (value lấy `action.value.v`, hoặc chuỗi JSON có `v`); thiếu → null. */
export function toRawAction(d: unknown): LarkRawAction | null {
  const x = d as { operator?: { open_id?: unknown }; action?: { value?: unknown }; context?: { open_message_id?: unknown; open_chat_id?: unknown }; open_message_id?: unknown; open_chat_id?: unknown } | null
  let v = x?.action?.value
  if (typeof v === 'string') { try { v = JSON.parse(v) } catch { return null } }
  const value = str((v as { v?: unknown } | null)?.v)
  const operatorOpenId = str(x?.operator?.open_id), openMessageId = str(x?.context?.open_message_id) || str(x?.open_message_id), chatId = str(x?.context?.open_chat_id) || str(x?.open_chat_id)
  if (!value || !operatorOpenId || !openMessageId || !chatId) return null
  return { operatorOpenId, openMessageId, chatId, value }
}
/** Payload `im.message.reaction.created_v1`/`deleted_v1` → LarkRawReaction; thiếu trường → null. Giữ operator_type để bộ nối quyết bỏ reaction của app. */
export function toRawReaction(d: unknown): LarkRawReaction | null {
  const x = d as { message_id?: unknown; reaction_type?: { emoji_type?: unknown }; operator_type?: unknown; event_id?: unknown; user_id?: { open_id?: unknown } } | null
  const operatorType = str(x?.operator_type), eventId = str(x?.event_id)
  const messageId = str(x?.message_id), emojiType = str(x?.reaction_type?.emoji_type), operatorOpenId = str(x?.user_id?.open_id)
  if (!messageId || !emojiType || !operatorOpenId || !operatorType) return null
  return { messageId, emojiType, operatorOpenId, operatorType, ...(eventId ? { eventId } : {}) }
}
/**
 * Sự kiện của app khác (header app_id lệch kênh), hoặc người gửi/người bấm thuộc tenant khác tenant của app (nhóm liên thông với tổ chức ngoài): bỏ.
 * Thiếu trường thì không xét (SDK gộp header + event vào cùng object).
 */
const differs = (v: unknown, want: unknown) => typeof v === 'string' && v !== '' && typeof want === 'string' && want !== '' && v !== want
const foreign = (d: unknown, appId: string) => {
  const x = d as { app_id?: unknown; tenant_key?: unknown; sender?: { tenant_key?: unknown }; operator?: { tenant_key?: unknown } } | null
  return differs(x?.app_id, appId) || differs(x?.sender?.tenant_key, x?.tenant_key) || differs(x?.operator?.tenant_key, x?.tenant_key)
}

/** Mã lỗi trong câu lỗi của SDK (`code=…`) để phân loại; câu gốc không bao giờ ra ngoài. */
const sdkErrorCode = (e: unknown) => Number(/code=(-?\d+)/.exec(String((e as Error)?.message ?? ''))?.[1] ?? 0)
/** Lỗi lấy địa chỉ kết nối dài: 403/514 (cổng WS) hoặc mã token/app hỏng → auth; còn lại → mạng. */
const wsErrorKind = (code: number): 'auth' | 'network' => (code === 403 || code === 514 || larkErrorKind(code) === 'auth' ? 'auth' : 'network')

/** Cho test: sự kiện bị bỏ vì app/tenant khác. */
export const larkForeignEvent = foreign

export function larkSdkClient(o: LarkSdkOptions = {}): LarkClient {
  // Domain của SDK là enum số (Feishu 0, Lark 1); domainUrl (test) là chuỗi gốc.
  const params = (s: Sdk, c: LarkCreds) => {
    const domain = o.domainUrl ?? (c.domain === 'feishu' ? s.Domain.Feishu : s.Domain.Lark)
    return { appId: c.appId, appSecret: c.appSecret, domain, loggerLevel: s.LoggerLevel.warn, logger: quietLogger,
      cache: cacheFor(s, c, String(domain)), httpInstance: timedHttp(s, { ms: o.timeoutMs ?? LARK_CALL_MS, uploadMs: o.uploadTimeoutMs ?? LARK_UPLOAD_MS }) }
  }
  return {
    api(c) {
      // Một sdk.Client cho mỗi lần gọi api(c) (rẻ); tenant token đệm riêng theo appId + băm secret + miền (cacheFor).
      const cl = sdk().then((s) => new s.Client(params(s, c)))
      const msg = async (chatId: string, msg_type: string, content: unknown) =>
        (await wrap((await cl).im.v1.message.create({ params: { receive_id_type: 'chat_id' }, data: { receive_id: chatId, msg_type, content: JSON.stringify(content) } }))).message_id ?? ''
      const user = async (openId: string) => (await wrap((await cl).contact.v3.user.get({ path: { user_id: openId }, params: { user_id_type: 'open_id' } }))).user
      const api: LarkApi = {
        async botInfo() {
          // bot/v3/info trả { code, msg, bot } (không bọc trong data).
          let r: { code?: number; bot?: { open_id?: string; app_name?: string } }
          try { r = await (await cl).request({ method: 'GET', url: '/open-apis/bot/v3/info' }) } catch (e) { throw toLarkError(e) }
          if (r?.code) throw new LarkError(r.code, larkErrorKind(r.code))
          if (!r?.bot?.open_id) throw new LarkError(-1, 'bad_request') // app chưa bật Bot / chưa phát hành
          return { openId: r.bot.open_id, name: r.bot.app_name || 'Lark bot' }
        },
        async messageSenderApp(messageId) {
          let r: { code?: number; data?: { items?: Array<{ sender?: { id?: string; id_type?: string } }> } }
          try { r = await (await cl).request({ method: 'GET', url: `/open-apis/im/v1/messages/${encodeURIComponent(messageId)}` }) } catch (e) { throw toLarkError(e) }
          if (r?.code) throw new LarkError(r.code, larkErrorKind(r.code))
          const s = r?.data?.items?.[0]?.sender
          return s?.id_type === 'app_id' && typeof s.id === 'string' && s.id ? s.id : null
        },
        sendText: (chatId, text) => msg(chatId, 'text', { text }),
        sendCard: (chatId, card) => msg(chatId, 'interactive', card),
        async patchCard(id, card) { await wrap((await cl).im.v1.message.patch({ path: { message_id: id }, data: { content: JSON.stringify(card) } })) },
        uploadImage: async (data) => upload((await cl).im.v1.image.create({ data: { image_type: 'message', image: data } }) as Promise<Record<string, unknown> | null>, 'image_key'),
        sendImage: (chatId, key) => msg(chatId, 'image', { image_key: key }),
        uploadFile: async (name, data) => upload((await cl).im.v1.file.create({ data: { file_type: /\.pdf$/i.test(name) ? 'pdf' : 'stream', file_name: name, file: data } }) as Promise<Record<string, unknown> | null>, 'file_key'),
        sendFile: (chatId, key) => msg(chatId, 'file', { file_key: key }),
        /**
         * Chỉ `enterprise_email` (email doanh nghiệp do tenant cấp, đã xác minh), không dùng `email` (người dùng tự khai). contact.v3 bằng tenant token chỉ trả
         * người trong tenant của app (người ngoài tenant: lỗi → null). Bỏ tài khoản chưa kích hoạt (chỉ nhận `is_activated === true`), đã nghỉ, bị khoá.
         */
        async userEmail(openId) {
          try {
            const u = await user(openId) as { enterprise_email?: string; status?: { is_activated?: boolean; is_resigned?: boolean; is_frozen?: boolean; is_exited?: boolean } } | undefined
            const e = u?.enterprise_email?.trim().toLowerCase()
            // Chỉ tài khoản đã kích hoạt rõ ràng (`is_activated === true`); thiếu trường cũng không khớp.
            if (!e || !e.includes('@') || u?.status?.is_activated !== true || u?.status?.is_resigned || u?.status?.is_frozen || u?.status?.is_exited) return null
            return e
          } catch (err) {
            // Lỗi tạm (mạng, 5xx, giới hạn tốc độ): ném để adapter đổi thành "thử lại sau"; lỗi khác (người ngoài tenant…) → null.
            if (err instanceof LarkError && (err.kind === 'network' || err.kind === 'upstream' || err.kind === 'rate')) throw err
            return null
          }
        },
        async userName(openId) { try { return (await user(openId))?.name || null } catch { return null } },
        // Bot rời nhóm: xoá chính app khỏi thành viên nhóm (member_id_type=app_id).
        async leaveChat(chatId) { await wrap((await cl).im.v1.chatMembers.delete({ path: { chat_id: chatId }, params: { member_id_type: 'app_id' }, data: { id_list: [c.appId] } })) },
      }
      return api
    },

    /**
     * Kết nối dài (WSClient). SDK 1.74.0 không có callback "đã đóng" khi `autoReconnect: false` (đóng sau khi đã sẵn sàng thì SDK im lặng).
     * Nên bật `autoReconnect: true` và dùng callback chính thức `onReconnecting` (bắn ngay khi socket đã từng sẵn sàng bị đóng) làm tín hiệu đóng:
     * đóng hẳn client (SDK bỏ vòng nối lại của nó) rồi báo hub `closed`, hub tự quyết nối lại theo RECONNECT_MS. `onError` (lỗi không thử lại được) cũng vậy.
     * Kiểm sống: `wsConfig.pingTimeout` của SDK. Chờ sẵn sàng tối đa READY_MS.
     */
    async connect(c, h) {
      if (!LARK_SDK_APP_ID.test(c.appId)) throw new LarkError(-3, 'auth')
      const s = await sdk()
      const dispatcher = new s.EventDispatcher({ loggerLevel: s.LoggerLevel.warn, logger: quietLogger }).register({
        'im.message.receive_v1': async (data: unknown) => {
          if (foreign(data, c.appId)) return
          const raw = toRawMessage(data)
          if (raw) await h.message(raw).catch(() => {})
        },
        'im.message.reaction.created_v1': async (data: unknown) => {
          const raw = foreign(data, c.appId) ? null : toRawReaction(data)
          if (raw) await h.reaction(raw, true).catch(() => {})
        },
        'im.message.reaction.deleted_v1': async (data: unknown) => {
          const raw = foreign(data, c.appId) ? null : toRawReaction(data)
          if (raw) await h.reaction(raw, false).catch(() => {})
        },
        'card.action.trigger': async (data: unknown) => {
          const raw = foreign(data, c.appId) ? null : toRawAction(data)
          const r = raw ? await h.action(raw).catch(() => ({} as { toast?: string })) : {}
          return r.toast ? { toast: { type: 'info', content: r.toast } } : {}
        },
      })
      let settle: ((e?: LarkError) => void) | null = null
      const ready = new Promise<void>((res, rej) => { settle = (e) => { settle = null; if (e) rej(e); else res() } })
      let done = false
      let ws: InstanceType<Sdk['WSClient']> | null = null
      const shut = () => { try { ws?.close({ force: true }) } catch { /* đã đóng */ } }
      const lost = (kind: 'network' | 'auth', code: string) => {
        if (done) return
        done = true
        shut()
        if (settle) settle(new LarkError(0, kind === 'auth' ? 'auth' : 'network'))
        else h.closed({ kind, code })
      }
      ws = new s.WSClient({
        ...params(s, c), autoReconnect: true, handshakeTimeoutMs: 15_000, wsConfig: { pingTimeout: PING_TIMEOUT_S },
        onReady: () => { if (settle) { settle(); h.ready() } },
        onReconnecting: () => lost('network', 'ws_closed'),
        onError: (e: Error) => { const code = sdkErrorCode(e); lost(wsErrorKind(code), code ? String(code) : 'ws_failed') },
      })
      const timer = setTimeout(() => lost('network', 'ready_timeout'), READY_MS)
      timer.unref?.()
      try {
        await ws.start({ eventDispatcher: dispatcher })
        await ready
      } catch (e) { done = true; shut(); throw e instanceof LarkError ? e : new LarkError(0, 'network') } finally { clearTimeout(timer) }
      return { close: () => { done = true; shut() } }
    },
  }
}
