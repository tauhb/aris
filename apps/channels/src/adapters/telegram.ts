import type { ChannelAdapter, InboundEvent, InboundSink, OutMessage, ThreadRef } from './types.ts'
import { SendError, cardAsText } from './types.ts'

export const TELEGRAM_TEXT_MAX = 4096
/** Tiền tố "URL" của tệp Telegram chưa đổi: file_id, không có token. `attachInbound` đổi qua `fileUrl` của bộ nối ngay lúc tải. */
export const TG_FILE = 'tg-file:'
const CAPTION_MAX = 1024

interface TgUser { id: number; is_bot: boolean; first_name?: string; last_name?: string; username?: string }
interface TgChat { id: number; type: 'private' | 'group' | 'supergroup' | 'channel'; title?: string }
interface TgEntity { type: string; offset: number; length: number }
interface TgMessage {
  message_id: number; date: number; chat: TgChat; from?: TgUser; text?: string; caption?: string; entities?: TgEntity[]; caption_entities?: TgEntity[]
  photo?: unknown[]; document?: { file_name?: string }; voice?: { file_id?: string }; audio?: { file_id?: string; file_name?: string }; sticker?: unknown; reply_to_message?: { from?: TgUser }
}
type TgReactionType = { type: 'emoji'; emoji: string } | { type: string; emoji?: undefined }
interface TgReaction { chat: TgChat; message_id: number; user?: TgUser; actor_chat?: TgChat; date: number; old_reaction?: TgReactionType[]; new_reaction?: TgReactionType[] }
interface TgUpdate { message?: TgMessage; my_chat_member?: { chat: TgChat; new_chat_member: { status: string } }; message_reaction?: TgReaction }
interface TgResponse<T> { ok: boolean; result?: T; error_code?: number; description?: string; parameters?: { retry_after?: number } }

export interface TelegramOptions { token: string; apiUrl: string; webhookUrl?: string; webhookSecret?: string; timeoutMs?: number; fileTimeoutMs?: number; fetch?: typeof fetch }

const personName = (u: TgUser) => [u.first_name, u.last_name].filter(Boolean).join(' ') || u.username || 'Khách'

const TOKEN_RE = /^\d{5,}:[\w-]{20,}$/
const SECRET_RE = /^[A-Za-z0-9_-]{1,256}$/
const MAX_RESPONSE = 1_000_000
const MAX_FILE = 50 * 1024 * 1024
const MAX_PHOTO = 10 * 1024 * 1024
const MAX_RETRY_AFTER_S = 300

/** Cắt tối đa `max` đơn vị UTF-16 mà không để lại nửa cặp surrogate. */
export function cutText(s: string, max: number): string {
  if (s.length <= max) return s
  let end = max
  const c = s.charCodeAt(end - 1)
  if (c >= 0xd800 && c <= 0xdbff) end--
  return s.slice(0, end)
}

/** Đọc body có đếm byte; vượt giới hạn thì huỷ stream và coi là lỗi tạm thời của upstream. */
async function readLimited(res: Response, max: number): Promise<string> {
  const tooBig = () => new SendError('temporary', 'upstream', 'Phản hồi Telegram quá lớn')
  const len = Number(res.headers.get('content-length'))
  if (Number.isFinite(len) && len > max) { await res.body?.cancel().catch(() => {}); throw tooBig() }
  if (!res.body) return ''
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let n = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    n += value.byteLength
    if (n > max) { await reader.cancel().catch(() => {}); throw tooBig() }
    chunks.push(value)
  }
  return Buffer.concat(chunks).toString('utf8')
}

export class TelegramAdapter implements ChannelAdapter {
  readonly kind = 'telegram' as const
  /** Token nằm trong trường private thật, không lộ qua JSON.stringify, console.log hay spread. */
  readonly #token: string
  private o: Omit<TelegramOptions, 'token'>
  constructor(o: TelegramOptions) {
    if (typeof o.token !== 'string' || !TOKEN_RE.test(o.token)) throw new SendError('permanent', 'auth', 'Token không đúng')
    this.#token = o.token
    const { token: _t, ...rest } = o
    this.o = rest
  }
  toJSON() { return { kind: 'telegram' } }

  /** Gọi Bot API. URL chứa token: không bao giờ đưa URL hay token vào lỗi, log. */
  private async call<T>(method: string, body?: Record<string, unknown> | FormData): Promise<T> {
    const f = this.o.fetch ?? fetch
    const multipart = body instanceof FormData
    const timeout = multipart ? (this.o.fileTimeoutMs ?? 120_000) : (this.o.timeoutMs ?? 20_000)
    const init: RequestInit = { method: 'POST', signal: AbortSignal.timeout(timeout), redirect: 'error' }
    if (body instanceof FormData) init.body = body
    else if (body) { init.body = JSON.stringify(body); init.headers = { 'content-type': 'application/json' } }
    let res: Response
    let text: string
    try {
      res = await f(`${this.o.apiUrl}/bot${this.#token}/${method}`, init)
      text = await readLimited(res, MAX_RESPONSE)
    } catch (e) {
      if (e instanceof SendError) throw e
      // Không nối thông điệp gốc: lỗi fetch của Node có thể chứa URL (có token).
      throw new SendError('temporary', 'network', 'Không gọi được Telegram')
    }
    let j: TgResponse<T> | null = null
    try { const v = JSON.parse(text) as unknown; if (v && typeof v === 'object') j = v as TgResponse<T> } catch { /* body hỏng */ }
    if (res.ok) {
      if (j?.ok) return j.result as T
      // Telegram đã nhận HTTP 200 nhưng body hỏng/không ok: không biết tin đã đi chưa. Thử lại có nguy cơ gửi trùng, chấp nhận vì mất tin tệ hơn.
      throw new SendError('temporary', 'upstream', 'Telegram trả phản hồi không hợp lệ')
    }
    const code = j?.error_code ?? res.status
    const desc = j?.description ?? ''
    if (code === 429) {
      const hdr = Number.parseInt(res.headers.get('retry-after') ?? '', 10)
      const s = j?.parameters?.retry_after ?? (Number.isFinite(hdr) ? hdr : 5)
      throw new SendError('temporary', 'rate', 'Telegram đang giới hạn tốc độ', Math.min(MAX_RETRY_AFTER_S, Math.max(1, Number(s) || 5)) * 1000)
    }
    if (code >= 500) throw new SendError('temporary', 'upstream', 'Telegram lỗi tạm thời')
    if (code === 401 || code === 404) throw new SendError('permanent', 'auth', 'Token không đúng')
    if (code === 403) throw new SendError('permanent', 'blocked', 'Khách đã chặn bot hoặc bot không còn trong nhóm')
    if (code === 400 && /chat not found|kicked|not a member|group chat was upgraded/i.test(desc)) throw new SendError('permanent', 'gone', 'Không còn hội thoại này')
    throw new SendError('permanent', 'bad_request', 'Telegram từ chối tin')
  }

  /** getFile → URL tải. URL có token: trả cho nơi gọi dùng ngay, không log; lỗi trả null (không kèm thông điệp gốc). */
  async fileUrl(fileId: string): Promise<string | null> {
    try {
      const r = await this.call<{ file_path?: string }>('getFile', { file_id: fileId })
      return r.file_path ? `${this.o.apiUrl}/file/bot${this.#token}/${r.file_path}` : null
    } catch { return null }
  }

  async verify() {
    const me = await this.call<TgUser>('getMe')
    if (!me.username) throw new SendError('permanent', 'auth', 'Token không đúng')
    return { externalRef: `@${me.username}`, name: me.first_name ?? me.username }
  }

  /** Telegram dùng webhook nên bỏ qua sink. */
  async start(_sink?: InboundSink) {
    if (!this.o.webhookUrl || !this.o.webhookSecret) throw new Error('thiếu địa chỉ hoặc secret webhook')
    if (!SECRET_RE.test(this.o.webhookSecret)) throw new Error('secret webhook không hợp lệ (1-256 ký tự A-Z a-z 0-9 _ -)')
    await this.call('setWebhook', { url: this.o.webhookUrl, secret_token: this.o.webhookSecret, allowed_updates: ['message', 'my_chat_member', 'message_reaction'], drop_pending_updates: false })
  }

  async stop() { await this.call('deleteWebhook', { drop_pending_updates: false }) }

  async leave(thread: ThreadRef) { await this.call('leaveChat', { chat_id: thread.externalId }) }

  async send(thread: ThreadRef, m: OutMessage): Promise<{ externalId: string }> {
    if ('text' in m) {
      // Chia đoạn làm ở tầng trên (mỗi đoạn một tin trong hàng đợi) để thử lại không gửi trùng.
      if (m.text.length > TELEGRAM_TEXT_MAX) throw new SendError('permanent', 'bad_request', 'Tin quá dài')
      const r = await this.call<{ message_id: number }>('sendMessage', { chat_id: thread.externalId, text: m.text })
      return { externalId: String(r.message_id) }
    }
    // Thẻ chỉ dùng ở Slack/Lark (chế độ Thành viên); phòng hờ: gửi chữ.
    if ('card' in m) return this.send(thread, { text: cardAsText(m.card) })
    const size = m.file.data.byteLength
    // Ảnh trên 10 MB sendPhoto không nhận: gửi dưới dạng tệp.
    const isPhoto = m.file.mime.startsWith('image/') && m.file.mime !== 'image/svg+xml' && size <= MAX_PHOTO
    const method = isPhoto ? 'sendPhoto' : m.file.mime === 'audio/mpeg' ? 'sendAudio' : 'sendDocument'
    if (size > MAX_FILE) throw new SendError('permanent', 'bad_request', 'Tệp quá lớn để gửi qua Telegram')
    const build = (field: string) => {
      const form = new FormData()
      form.set('chat_id', thread.externalId)
      form.set(field, new Blob([new Uint8Array(m.file.data)], { type: m.file.mime }), m.file.name)
      if (m.caption) form.set('caption', cutText(m.caption, CAPTION_MAX))
      return form
    }
    try {
      const r = await this.call<{ message_id: number }>(method, build(method === 'sendPhoto' ? 'photo' : method === 'sendAudio' ? 'audio' : 'document'))
      return { externalId: String(r.message_id) }
    } catch (e) {
      // Ảnh Telegram không nhận (kích thước/tỉ lệ lạ) trả 400: gửi lại một lần dưới dạng tệp.
      if (method === 'sendPhoto' && e instanceof SendError && e.code === 'bad_request') {
        const r = await this.call<{ message_id: number }>('sendDocument', build('document'))
        return { externalId: String(r.message_id) }
      }
      throw e
    }
  }
}

/** Update Telegram thành sự kiện chung. Bỏ tin của bot (kể cả chính mình), kênh broadcast, tin không có chữ hay tệp. */
export function parseTelegramUpdate(raw: unknown, botRef: string): InboundEvent | null {
  const u = raw as TgUpdate
  const handle = botRef.replace(/^@/, '').toLowerCase()
  if (u?.my_chat_member) {
    const c = u.my_chat_member.chat
    if (!c) return null
    if (c.type !== 'group' && c.type !== 'supergroup') return null
    const thread = { kind: 'group' as const, externalId: String(c.id) }
    const st = u.my_chat_member.new_chat_member?.status
    if (st === 'member' || st === 'administrator') return { type: 'joined_group', thread: { ...thread, title: c.title ?? 'Nhóm' } }
    if (st === 'left' || st === 'kicked') return { type: 'left_group', thread }
    return null
  }
  const m = u?.message
  if (!m?.from || !m.chat) return null
  const group = m.chat.type === 'group' || m.chat.type === 'supergroup'
  if (!group && m.chat.type !== 'private') return null
  // Tin bot: nhắn riêng hoặc của chính bot này thì bỏ; bot khác trong nhóm (hiếm: Telegram thường không chuyển tin bot cho bot) là người gửi tự động.
  const fromHandle = m.from.username ? `@${m.from.username.toLowerCase()}` : undefined
  if (m.from.is_bot && (!group || fromHandle === `@${handle}`)) return null
  const audioId = m.voice?.file_id ?? m.audio?.file_id
  const raw0 = typeof m.text === 'string' ? m.text : typeof m.caption === 'string' ? m.caption : ''
  const text = raw0 || (m.photo ? '[Ảnh]' : m.document ? `[Tệp: ${m.document.file_name ?? 'không tên'}]` : m.voice || m.audio ? '[Tin nhắn thoại]' : m.sticker ? '[Nhãn dán]' : '')
  if (!text) return null
  const entities = [...(m.entities ?? []), ...(m.caption_entities ?? [])].sort((a, b) => a.offset - b.offset)
  // `/lenh@tenbot` trong nhóm là lệnh gọi riêng bot này.
  const cmd = /^\/\w+@(\w+)/.exec(raw0)
  const mentions = [...(cmd ? [`@${cmd[1]!.toLowerCase()}`] : []), ...entities.filter((e) => e.type === 'mention').map((e) => raw0.slice(e.offset, e.offset + e.length).toLowerCase())]
  const mentioned = mentions.includes(`@${handle}`)
  const rf = m.reply_to_message?.from
  const replyTo = rf?.is_bot && rf.username ? `@${rf.username.toLowerCase()}` : null
  const replyToBot = replyTo === `@${handle}`
  return {
    type: 'message',
    message: {
      thread: { kind: group ? 'group' : 'direct', externalId: String(m.chat.id), ...(group ? { title: m.chat.title ?? 'Nhóm' } : {}) },
      from: { externalId: String(m.from.id), name: personName(m.from), ...(group && m.from.is_bot ? { automated: true } : {}), ...(group && fromHandle ? { handle: fromHandle } : {}) },
      externalId: String(m.message_id),
      text: cutText(text, 8000),
      mentionsBot: !group || mentioned || replyToBot,
      at: new Date(m.date * 1000),
      ...(typeof audioId === 'string' && audioId ? { attachments: [{ url: `${TG_FILE}${audioId}`, kind: 'audio' as const }] } : {}),
      ...(group && mentions.length ? { mentions } : {}),
      ...(group && replyTo ? { replyTo } : {}),
    },
  }
}

/** NC20: update message_reaction thành các sự kiện thả/gỡ cảm xúc (so old/new theo emoji). Bỏ reaction ẩn danh (actor_chat, không có user), custom_emoji, paid và bot. */
export function parseTelegramReactions(raw: unknown): InboundEvent[] {
  const r = (raw as TgUpdate | null)?.message_reaction
  if (!r?.user || !r.chat || r.user.is_bot) return []
  const group = r.chat.type === 'group' || r.chat.type === 'supergroup'
  if (!group && r.chat.type !== 'private') return []
  const emojis = (a: TgReactionType[] | undefined) => (Array.isArray(a) ? a : []).flatMap((x) => (x?.type === 'emoji' && typeof x.emoji === 'string' ? [x.emoji] : []))
  const oldE = emojis(r.old_reaction), newE = emojis(r.new_reaction)
  const base = {
    type: 'reaction' as const, platform: 'telegram' as const,
    thread: { kind: group ? ('group' as const) : ('direct' as const), externalId: String(r.chat.id) },
    externalMessageId: String(r.message_id), from: { externalId: String(r.user.id), name: personName(r.user) }, at: new Date(r.date * 1000),
  }
  // Gỡ trước, thêm sau: đổi 👍 → ❤️ (cùng điểm) mà thêm trước rồi gỡ sau thì quy tắc "gỡ khi cùng điểm" xoá mất đánh giá vừa ghi.
  return [
    ...oldE.filter((e) => !newE.includes(e)).map((emoji) => ({ ...base, emoji, added: false })),
    ...newE.filter((e) => !oldE.includes(e)).map((emoji) => ({ ...base, emoji, added: true })),
  ]
}
