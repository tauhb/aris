import { createHash, timingSafeEqual } from 'node:crypto'
import { CATCHUP, CHANNEL_TEXT_MAX } from '@aris/contracts/channels'
import { splitText } from '../text.ts'
import type { ZaloTokenSource } from '../zalo-oa/tokens.ts'
import { LookupRetry, SendError, eachPart, type ChannelAdapter, type InboundEvent, type OutMessage, type SendOpts, type ThreadRef } from './types.ts'

/** Sự kiện lệch giờ quá chừng này (gửi lại, phát lại) bị bỏ. */
export const ZALO_EVENT_MAX_AGE_MS = 15 * 60_000
/** Mã lỗi Zalo OA (theo tài liệu lúc viết; kiểm thật Task 11). */
export const ZALO_AUTH_CODES = [-216, -124]
export const ZALO_WINDOW_CODES = [-230, -232]
export const ZALO_RATE_CODES = [-32]
/** Zalo nhận tải lên: ảnh JPG/PNG ≤ 1 MB, tệp PDF/DOC/DOCX ≤ 5 MB. */
export const ZALO_OA_UPLOAD = {
  image: { mimes: ['image/jpeg', 'image/png'], max: 1024 * 1024 },
  file: { mimes: ['application/pdf', 'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'], max: 5 * 1024 * 1024 },
} as const
const h = (s: string) => createHash('sha256').update(s).digest()
const safeEqual = (a: string, b: string) => timingSafeEqual(h(a), h(b))

/**
 * Khoá ký webhook: một chỗ duy nhất. Hiện dùng Secret key của app (ARIS_ZALO_APP_SECRET, cùng khoá đổi mã).
 * Nghi vấn: tài liệu Zalo gọi khoá này là "OA Secret Key" ở trang Webhook, có thể khác App Secret. Task 11 kiểm thật; khác thì đổi ở đây (và thêm biến môi trường).
 */
export const zaloOaWebhookKey = (z: { appSecret: string }): string => z.appSecret

/**
 * timestamp của sự kiện → mili giây: 13 chữ số là mili giây; 10 chữ số là giây (nhân 1000). Dạng khác: null (bỏ sự kiện).
 * Chữ ký vẫn tính trên chuỗi timestamp nguyên văn trong thân.
 */
export function zaloEventMs(ts: string): number | null {
  if (/^\d{13}$/.test(ts)) return Number(ts)
  if (/^\d{10}$/.test(ts)) return Number(ts) * 1000
  return null
}

/** X-ZEvent-Signature = sha256(app_id + thân thô + timestamp + Secret key), hex; nhận cả dạng "mac=<hex>". So hằng thời gian. */
export function zaloOaSignatureOk(raw: string, header: string, p: { appId: string; secret: string; timestamp: string }): boolean {
  const got = header.replace(/^mac\s*=\s*/i, '').trim().toLowerCase()
  return !!got && safeEqual(got, createHash('sha256').update(`${p.appId}${raw}${p.timestamp}${p.secret}`).digest('hex'))
}

export function zaloSendError(code: number): SendError {
  if (ZALO_AUTH_CODES.includes(code)) return new SendError('permanent', 'auth', 'Zalo từ chối mã truy cập')
  if (ZALO_WINDOW_CODES.includes(code)) return new SendError('permanent', 'window', 'Quá thời hạn hoặc hết lượt tin của Zalo')
  if (ZALO_RATE_CODES.includes(code)) return new SendError('temporary', 'rate', 'Zalo giới hạn tốc độ', 60_000)
  return new SendError('permanent', 'bad_request', 'Zalo từ chối tin', undefined, `zalo:${code}`)
}

interface ZoEvent { event_name?: string; timestamp?: string | number; sender?: { id?: string | number }; recipient?: { id?: string | number }
  message?: { msg_id?: string | number; text?: string; attachments?: Array<{ type?: string; payload?: { url?: string; name?: string } }> } }
const zaloTime = (ts: unknown) => { const n = zaloEventMs(String(ts ?? '')); return n !== null ? new Date(n) : new Date() }
const placeholder = (name: string, hasFile: boolean) => (name.endsWith('_image') || name.endsWith('_gif') ? '[Ảnh]' : name.endsWith('_sticker') ? '[Nhãn dán]' : name.endsWith('_audio') ? '[Tin nhắn thoại]' : hasFile ? '[Tệp]' : '')

/** user_send_* → tin khách (recipient = OA); oa_send_* → tin OA gửi (echo, sender = OA). Sự kiện khác (follow, seen…) → null. */
export function parseZaloOaWebhook(body: unknown): { oaId: string; ev: InboundEvent } | null {
  const b = body as ZoEvent | null
  const name = String(b?.event_name ?? '')
  const msgId = b?.message?.msg_id === undefined || b?.message?.msg_id === null ? '' : String(b.message.msg_id)
  if (!msgId || !b?.sender?.id || !b.recipient?.id) return null
  const files = (b.message?.attachments ?? []).filter((a) => typeof a.payload?.url === 'string')
  const text = b.message?.text || placeholder(name, files.length > 0)
  if (!text) return null
  const at = zaloTime(b.timestamp)
  if (name.startsWith('user_send_')) {
    const uid = String(b.sender.id)
    return { oaId: String(b.recipient.id), ev: { type: 'message', message: {
      thread: { kind: 'direct', externalId: uid }, from: { externalId: uid, name: 'Khách Zalo', provisional: true }, externalId: msgId, text, mentionsBot: true, at,
      attachments: files.map((a) => ({ url: a.payload!.url!, kind: a.type === 'image' || a.type === 'gif' ? 'image' as const : a.type === 'audio' ? 'audio' as const : 'file' as const, ...(a.payload?.name ? { name: a.payload.name } : {}) })),
    } } }
  }
  if (name.startsWith('oa_send_')) return { oaId: String(b.sender.id), ev: { type: 'own_message', thread: { kind: 'direct', externalId: String(b.recipient.id) }, externalId: msgId, text, at } }
  return null
}

export interface ZaloOaOptions { oaId: string; apiUrl: string; tokens: ZaloTokenSource; linkFor?(fileId: string, o?: { long?: boolean }): Promise<string> }

/** Zalo OA: tin tư vấn /v3.0/oa/message/cs, tải lên trước khi gửi ảnh/tệp. Mã truy cập trong header access_token, không vào lỗi/log. */
export class ZaloOaAdapter implements ChannelAdapter {
  readonly kind = 'zalo_oa' as const
  constructor(private o: ZaloOaOptions) {}
  /** Mã bị từ chối (-216, -124): làm mới đúng một lần rồi gọi lại. */
  private async call<T>(path: string, init: { method?: 'GET' | 'POST'; json?: unknown; form?: FormData; query?: Record<string, string> } = {}): Promise<T> {
    let token = await this.o.tokens.get()
    for (let attempt = 0; ; attempt++) {
      const u = new URL(`${this.o.apiUrl}${path}`)
      for (const [k, v] of Object.entries(init.query ?? {})) u.searchParams.set(k, v)
      let r: Response
      try {
        r = await fetch(u, { method: init.method ?? 'GET', headers: { access_token: token, ...(init.json !== undefined ? { 'content-type': 'application/json' } : {}) },
          ...(init.json !== undefined ? { body: JSON.stringify(init.json) } : init.form ? { body: init.form } : {}), redirect: 'error', signal: AbortSignal.timeout(30_000) })
      } catch { throw new SendError('temporary', 'network', 'Chưa gọi được Zalo') }
      if (r.status >= 500) throw new SendError('temporary', 'upstream', 'Zalo lỗi máy chủ')
      if (r.status === 429) throw new SendError('temporary', 'rate', 'Zalo giới hạn tốc độ', 60_000)
      const j = await r.json().catch(() => null) as { error?: number; data?: T } | null
      const code = typeof j?.error === 'number' ? j.error : r.ok ? 0 : -1
      if (code === 0 && j) return j.data as T
      if (ZALO_AUTH_CODES.includes(code) && attempt === 0) { token = await this.o.tokens.refresh(token); continue }
      throw zaloSendError(code)
    }
  }
  async verify() { const d = await this.call<{ oa_id?: string | number; name?: string }>('/v2.0/oa/getoa'); return { externalRef: String(d?.oa_id ?? this.o.oaId), name: d?.name || 'Zalo OA' } }
  /** Webhook đặt một lần ở app Zalo (cấu hình của anh): không có bước bật/tắt theo kênh. */
  async start() {}
  async stop() {}
  async leave(_t: ThreadRef) {}
  async send(t: ThreadRef, m: OutMessage, opts?: SendOpts): Promise<{ externalId: string; partIds?: string[] }> {
    const post = async (message: unknown) => (await this.call<{ message_id?: string | number }>('/v3.0/oa/message/cs', { method: 'POST', json: { recipient: { user_id: t.externalId }, message } }))?.message_id
    const id = (x: unknown) => ({ externalId: x === undefined || x === null ? '' : String(x) })
    if ('text' in m) {
      // Mỗi phần là một tin Zalo (mỗi phần một lượt miễn phí): trả mã mọi phần để outbox đếm đúng và nhận ra echo/lấy bù của từng phần.
      const ids = await eachPart(splitText(m.text, CHANNEL_TEXT_MAX.zalo_oa), opts, async (part) => id(await post({ text: part })).externalId, (x) => x)
      return { externalId: ids.at(-1) ?? '', ...(ids.length > 1 ? { partIds: ids } : {}) }
    }
    if ('card' in m) return this.send(t, { text: `${m.card.title}\n${m.card.body}` }, opts)
    const f = m.file, size = f.data.byteLength
    const kind = (ZALO_OA_UPLOAD.image.mimes as readonly string[]).includes(f.mime) && size <= ZALO_OA_UPLOAD.image.max ? 'image'
      : (ZALO_OA_UPLOAD.file.mimes as readonly string[]).includes(f.mime) && size <= ZALO_OA_UPLOAD.file.max ? 'file' : null
    if (!kind) {
      // Loại hay cỡ Zalo không nhận: chữ kèm link tạm dài hạn (người nhận bấm sau).
      if (!this.o.linkFor || !f.id) throw new SendError('permanent', 'bad_request', 'Thiếu link tệp')
      const url = await this.o.linkFor(f.id, { long: true }).catch((e: unknown) => { throw e instanceof SendError ? e : new SendError('temporary', 'upstream', 'Chưa tạo được link tệp') })
      return this.send(t, { text: `${f.name}: ${url}` })
    }
    const form = new FormData()
    form.set('file', new Blob([new Uint8Array(f.data)], { type: f.mime }), f.name)
    if (kind === 'image') {
      const up = await this.call<{ attachment_id?: unknown }>('/v2.0/oa/upload/image', { method: 'POST', form })
      if (typeof up?.attachment_id !== 'string' || !up.attachment_id) throw new SendError('temporary', 'upstream', 'Zalo chưa nhận ảnh tải lên')
      return id(await post({ attachment: { type: 'template', payload: { template_type: 'media', elements: [{ media_type: 'image', attachment_id: up.attachment_id }] } } }))
    }
    const up = await this.call<{ token?: unknown }>('/v2.0/oa/upload/file', { method: 'POST', form })
    if (typeof up?.token !== 'string' || !up.token) throw new SendError('temporary', 'upstream', 'Zalo chưa nhận tệp tải lên')
    return id(await post({ attachment: { type: 'file', payload: { token: up.token } } }))
  }
  async profile(userId: string) {
    try {
      const d = await this.call<{ display_name?: string; avatar?: string; avatars?: Record<string, string> }>('/v3.0/oa/user/detail', { query: { data: JSON.stringify({ user_id: userId }) } })
      return d?.display_name ? { name: d.display_name, avatarUrl: d.avatars?.['240'] ?? d.avatar ?? null } : null
    } catch (e) {
      // Lỗi tạm, hay mã bị từ chối (kênh vừa mất kết nối, đã báo người nối): để lần sau, không đánh dấu đã hỏi hồ sơ.
      if (e instanceof SendError && (e.kind === 'temporary' || e.code === 'auth')) throw new LookupRetry(e.code)
      return null
    }
  }
  /**
   * Lấy bù: tin từ `since` (hội thoại gần đây → từng hội thoại, mỗi trang 10 tin), tối đa CATCHUP.maxPages trang mỗi hội thoại và CATCHUP.maxMessages tin.
   * src 1: khách gửi (catchUp: true, cũ quá CATCHUP.replyMs thì ingest chuyển Cần người); src 0: OA gửi (own_message). Trả theo thứ tự thời gian.
   */
  async recent(since: Date): Promise<InboundEvent[]> {
    type Zm = { src?: number; time?: number; message?: string; message_id?: string | number; from_id?: string | number; to_id?: string | number; type?: string }
    const users = new Set<string>()
    for (const x of (await this.call<Zm[]>('/v2.0/oa/listrecentchat', { query: { data: JSON.stringify({ offset: 0, count: 10 }) } })) ?? []) {
      if ((x.time ?? 0) >= since.getTime()) users.add(String(x.src === 1 ? x.from_id : x.to_id))
    }
    const out: InboundEvent[] = []
    for (const uid of users) {
      for (let page = 0; page < CATCHUP.maxPages && out.length < CATCHUP.maxMessages; page++) {
        const list = (await this.call<Zm[]>('/v2.0/oa/conversation', { query: { data: JSON.stringify({ user_id: uid, offset: page * 10, count: 10 }) } })) ?? []
        for (const x of list) {
          if ((x.time ?? 0) < since.getTime() || !x.message_id) continue
          const at = new Date(x.time!), text = x.message || (x.type === 'photo' || x.type === 'image' ? '[Ảnh]' : '[Tệp]')
          out.push(x.src === 1
            ? { type: 'message', message: { thread: { kind: 'direct', externalId: uid }, from: { externalId: uid, name: 'Khách Zalo', provisional: true }, externalId: String(x.message_id), text, mentionsBot: true, at, catchUp: true } }
            : { type: 'own_message', thread: { kind: 'direct', externalId: uid }, externalId: String(x.message_id), text, at })
        }
        if (list.length < 10 || list.some((x) => (x.time ?? 0) < since.getTime())) break
      }
    }
    const t = (e: InboundEvent) => (e.type === 'message' ? e.message.at : e.type === 'own_message' ? e.at : new Date(0)).getTime()
    return out.sort((a, b) => t(a) - t(b)).slice(0, CATCHUP.maxMessages)
  }
}
