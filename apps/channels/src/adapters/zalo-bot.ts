import { CHANNEL_TEXT_MAX } from '@aris/contracts/channels'
import { ZALO_PHOTO_MIMES } from '../files.ts'
import { splitText } from '../text.ts'
import { SendError, cardAsText, eachPart, type ChannelAdapter, type InboundEvent, type InboundSink, type OutMessage, type SendOpts, type ThreadRef } from './types.ts'

type ZbRes<T> = { ok: boolean; result?: T; description?: string; error_code?: number }
interface ZbMsg {
  message_id?: string | number; date?: number; chat?: { id?: string | number; chat_type?: string }; from?: { id?: string | number; display_name?: string; is_bot?: boolean }
  text?: string; caption?: string; photo_url?: string; voice_url?: string
}
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const DAY_MS = 86_400_000
/** `date` của Zalo: mili giây (giây nếu < 1e12). Thiếu, sai hay lệch hiện tại quá một ngày → giờ hiện tại. */
function msgTime(date: unknown): Date {
  const now = Date.now()
  if (typeof date !== 'number' || !Number.isFinite(date)) return new Date(now)
  const ms = date < 1e12 ? date * 1000 : date
  return Math.abs(ms - now) > DAY_MS ? new Date(now) : new Date(ms)
}

/** Một update webhook (dạng `{ result: { message } }` hoặc `{ message }`) → InboundEvent, hoặc null (tin của bot, sticker không chữ…). */
export function parseZaloBotUpdate(body: unknown, bot: { id: string; name: string }): InboundEvent | null {
  const b = body as { message?: ZbMsg; result?: { message?: ZbMsg } } | null
  const m = b?.message ?? b?.result?.message
  if (!m?.chat?.id || !m.from?.id || m.from.is_bot || String(m.from.id) === bot.id) return null
  const raw = typeof m.text === 'string' ? m.text : typeof m.caption === 'string' ? m.caption : ''
  const placeholder = m.photo_url ? '[Ảnh]' : m.voice_url ? '[Tin nhắn thoại]' : ''
  if (!raw && !placeholder) return null
  // Chỉ đúng PRIVATE là tin riêng; loại khác (GROUP, thiếu…) coi là nhóm: bot chỉ trả lời khi được nhắc.
  const group = String(m.chat.chat_type ?? '').toUpperCase() !== 'PRIVATE'
  const name = bot.name.normalize('NFC').trim()
  const said = raw.normalize('NFC')
  // Nhắc tên trọn từ: trước "@" là đầu chuỗi/khoảng trắng, sau tên là khoảng trắng, dấu câu hoặc hết chuỗi.
  const mention = name ? new RegExp(`(^|\\s)@${esc(name)}(?=$|[\\s\\p{P}])`, 'iu') : null
  const mentionsBot = !group || (mention?.test(said) ?? false)
  const text = (group && mention ? said.replace(mention, ' ') : said).trim() || placeholder
  return { type: 'message', message: {
    thread: { kind: group ? 'group' : 'direct', externalId: String(m.chat.id) }, from: { externalId: String(m.from.id), name: m.from.display_name || 'Khách Zalo' },
    externalId: m.message_id === undefined || m.message_id === null || m.message_id === '' ? null : String(m.message_id), text, mentionsBot, at: msgTime(m.date),
    ...(typeof m.voice_url === 'string' && m.voice_url ? { attachments: [{ url: m.voice_url, kind: 'audio' as const }] } : {}),
  } }
}

export interface ZaloBotOptions { token: string; apiUrl: string; webhookUrl?: string; webhookSecret?: string; fetch?: typeof fetch; linkFor?(fileId: string): Promise<string> }

/** Zalo Bot Platform: gọi `POST <api>/bot<token>/<method>` JSON. Token chỉ nằm trong URL gọi đi, không bao giờ vào thông điệp lỗi. */
export class ZaloBotAdapter implements ChannelAdapter {
  readonly kind = 'zalo_bot' as const
  constructor(private o: ZaloBotOptions) {
    if (!/^[^\s/?#]{10,300}$/.test(o.token)) throw new SendError('permanent', 'auth', 'Token Zalo Bot sai định dạng')
  }
  private async call<T>(method: string, body: Record<string, unknown> = {}): Promise<T> {
    let res: Response
    try {
      res = await (this.o.fetch ?? fetch)(`${this.o.apiUrl}/bot${this.o.token}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(20_000) })
    } catch { throw new SendError('temporary', 'network', 'Chưa gọi được Zalo Bot') }
    const j = await res.json().catch(() => null) as ZbRes<T> | null
    const code = j?.error_code ?? res.status
    if (res.status === 401 || res.status === 403 || code === 401 || code === 403) throw new SendError('permanent', 'auth', 'Zalo Bot từ chối token')
    if (res.status === 429 || code === 429) throw new SendError('temporary', 'rate', 'Zalo Bot giới hạn tốc độ', 30_000)
    if (res.status >= 500 || (typeof code === 'number' && code >= 500)) throw new SendError('temporary', 'upstream', 'Zalo Bot lỗi máy chủ')
    if (!j?.ok) throw new SendError('permanent', 'bad_request', 'Zalo Bot không nhận tin')
    return j.result as T
  }
  async verify() {
    const me = await this.call<{ id?: string | number; display_name?: string; account_name?: string }>('getMe')
    if (!me?.id) throw new SendError('permanent', 'auth', 'Zalo Bot không trả thông tin bot')
    return { externalRef: String(me.id), name: me.display_name || me.account_name || 'Zalo Bot' }
  }
  async start(_sink?: InboundSink) {
    if (!this.o.webhookUrl || !this.o.webhookSecret) throw new Error('thiếu webhook')
    await this.call('setWebhook', { url: this.o.webhookUrl, secret_token: this.o.webhookSecret })
  }
  async stop() { await this.call('deleteWebhook').catch(() => {}) }
  async leave(_t: ThreadRef) { /* Zalo Bot Platform không có API rời nhóm: chỉ xoá hội thoại phía aris. */ }
  async send(t: ThreadRef, m: OutMessage, opts?: SendOpts): Promise<{ externalId: string; partIds?: string[] }> {
    const id = (r: { message_id?: string | number } | undefined) => ({ externalId: String(r?.message_id ?? '') })
    if ('text' in m) {
      const rs = await eachPart(splitText(m.text, CHANNEL_TEXT_MAX.zalo_bot), opts, (part) => this.call('sendMessage', { chat_id: t.externalId, text: part }) as Promise<{ message_id?: string | number } | undefined>, (r) => String(r?.message_id ?? ''))
      return { ...id(rs.at(-1)), ...(rs.length > 1 ? { partIds: rs.map((x) => String(x?.message_id ?? '')) } : {}) }
    }
    if ('card' in m) return this.send(t, { text: cardAsText(m.card) }, opts)
    if (!this.o.linkFor || !m.file.id) throw new SendError('permanent', 'bad_request', 'Thiếu link tệp')
    const fileId = m.file.id
    // Tệp không được phép: linkFor ném SendError permanent. Lỗi khác (DB…): lỗi tạm, hàng đợi thử lại theo lịch.
    const url = await this.o.linkFor(fileId).catch((e: unknown) => { throw e instanceof SendError ? e : new SendError('temporary', 'upstream', 'Chưa tạo được link tệp') })
    if (ZALO_PHOTO_MIMES.has(m.file.mime)) return id(await this.call('sendPhoto', { chat_id: t.externalId, photo: url, ...(m.caption ? { caption: m.caption.slice(0, CHANNEL_TEXT_MAX.zalo_bot) } : {}) }))
    if (m.file.mime.startsWith('audio/')) return id(await this.call('sendVoice', { chat_id: t.externalId, voice: url }))
    return id(await this.call('sendMessage', { chat_id: t.externalId, text: `${m.file.name}: ${url}` }))
  }
}
