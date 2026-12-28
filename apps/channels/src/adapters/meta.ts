import { createHmac, createHash, timingSafeEqual } from 'node:crypto'
import { CHANNEL_TEXT_MAX } from '@aris/contracts/channels'
import { MetaError, metaGraph } from '../oauth/meta.ts'
import { splitText } from '../text.ts'
import { LookupRetry, SendError, eachPart, type ChannelAdapter, type InboundEvent, type OutMessage, type SendOpts, type ThreadRef } from './types.ts'

/** Ảnh Meta nhận bằng URL (loại khác Messenger gửi kiểu file, Instagram gửi chữ kèm link). */
export const META_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp'])
const h = (s: string) => createHash('sha256').update(s).digest()
const safeEqual = (a: string, b: string) => timingSafeEqual(h(a), h(b))

/** X-Hub-Signature-256 = "sha256=" + HMAC-SHA256(thân thô, App Secret). So sánh hằng thời gian. */
export function metaSignatureOk(raw: string, header: string, appSecret: string): boolean {
  if (!header.startsWith('sha256=')) return false
  return safeEqual(header.slice(7).toLowerCase(), createHmac('sha256', appSecret).update(raw).digest('hex'))
}

interface MetaMsgEvent {
  sender?: { id?: string | number }; recipient?: { id?: string | number }; timestamp?: number
  message?: { mid?: string; text?: string; is_echo?: boolean; app_id?: string | number; attachments?: Array<{ type?: string; payload?: { url?: string; title?: string } }> }
}
/** timestamp mili giây; thiếu, sai hay ở tương lai quá 5 phút → giờ hiện tại. Không kẹp quá khứ (thời hạn trả lời tính theo giờ khách nhắn). */
function metaTime(ts: unknown): Date {
  const now = Date.now()
  return typeof ts === 'number' && Number.isFinite(ts) && ts > 0 && ts < now + 300_000 ? new Date(ts) : new Date(now)
}

/**
 * Webhook Meta → sự kiện cho ingest. object 'page' → Messenger (entry.id = page_id), 'instagram' → Instagram (entry.id = ig_user_id).
 * Echo (tin Page gửi đi): app_id của aris thì bỏ (aris tự gửi); app khác (gõ từ Facebook/Instagram) → own_message.
 * Webhook không có tên khách: tên tạm, lấy tên thật sau (refreshContact).
 */
export function parseMetaWebhook(body: unknown, appId: string): Array<{ kind: 'messenger' | 'instagram'; ref: string; ev: InboundEvent }> {
  const b = body as { object?: string; entry?: Array<{ id?: string | number; messaging?: MetaMsgEvent[] }> } | null
  const kind = b?.object === 'page' ? 'messenger' : b?.object === 'instagram' ? 'instagram' : null
  if (!kind || !Array.isArray(b!.entry)) return []
  const out: Array<{ kind: 'messenger' | 'instagram'; ref: string; ev: InboundEvent }> = []
  for (const e of b!.entry) {
    const ref = String(e.id ?? '')
    for (const m of Array.isArray(e.messaging) ? e.messaging : []) {
      const msg = m.message
      if (!ref || !msg?.mid || !m.sender?.id || !m.recipient?.id) continue
      const at = metaTime(m.timestamp)
      const files = (msg.attachments ?? []).filter((a) => typeof a.payload?.url === 'string' && ['image', 'file', 'audio', 'video'].includes(a.type ?? ''))
      const text = msg.text || (files.some((a) => a.type === 'image') ? '[Ảnh]' : files.length ? '[Tệp]' : '')
      if (!text) continue
      if (msg.is_echo) {
        // Echo Instagram có thể không mang app_id: ingest nhận ra tin aris theo mã đã lưu (mọi phần) và cửa sổ "aris đang gửi".
        const app = msg.app_id === undefined || msg.app_id === null || msg.app_id === '' ? null : String(msg.app_id)
        if (app === appId) continue
        out.push({ kind, ref, ev: { type: 'own_message', thread: { kind: 'direct', externalId: String(m.recipient.id) }, externalId: msg.mid, text, at, ...(app === null ? { appUnknown: true } : {}) } })
        continue
      }
      const uid = String(m.sender.id)
      out.push({ kind, ref, ev: { type: 'message', message: {
        thread: { kind: 'direct', externalId: uid }, from: { externalId: uid, name: kind === 'messenger' ? 'Khách Messenger' : 'Khách Instagram', provisional: true },
        externalId: msg.mid, text, mentionsBot: true, at,
        attachments: files.map((a) => ({ url: a.payload!.url!, kind: a.type === 'image' ? 'image' as const : a.type === 'audio' ? 'audio' as const : 'file' as const, ...(a.payload?.title ? { name: a.payload.title } : {}) })),
      } } })
    }
  }
  return out
}

/** Mã lỗi Graph → SendError (spec "Lỗi"). Không đưa thông điệp gốc vào lỗi. */
export function metaSendError(e: unknown): SendError {
  if (e instanceof SendError) return e
  if (!(e instanceof MetaError)) return new SendError('temporary', 'network', 'Lỗi gửi Meta')
  if (e.status === 0) return new SendError('temporary', 'network', 'Chưa gọi được Meta')
  if (e.code === 190) return new SendError('permanent', 'auth', 'Meta từ chối token Page')
  if (e.code === 10 && e.subcode === 2018278) return new SendError('permanent', 'window', 'Quá thời hạn trả lời của Meta')
  if (e.code === 4 || e.code === 32 || e.code === 613) return new SendError('temporary', 'rate', 'Meta giới hạn tốc độ', 60_000)
  if (e.code === 551 || e.subcode === 1545041) return new SendError('permanent', 'blocked', 'Khách không nhận tin nữa')
  if (e.status >= 500) return new SendError('temporary', 'upstream', 'Meta lỗi máy chủ')
  return new SendError('permanent', 'bad_request', 'Meta không nhận tin')
}

export interface MetaAdapterOptions { kind: 'messenger' | 'instagram'; pageId: string; pageToken: string; graphUrl: string; appSecret?: string; linkFor?(fileId: string, o?: { long?: boolean }): Promise<string> }

/** Messenger và Instagram dùng chung Send API `/me/messages` bằng token Page. Nhận tin qua webhook app (/hook/meta), không có kết nối giữ. */
export class MetaAdapter implements ChannelAdapter {
  readonly kind: 'messenger' | 'instagram'
  constructor(private o: MetaAdapterOptions) { this.kind = o.kind }
  /** Có appSecret thì metaGraph kèm appsecret_proof (app bật "Require App Secret"; token Page lộ ra không dùng được nơi khác). */
  private g() { return metaGraph({ graphUrl: this.o.graphUrl, ...(this.o.appSecret ? { appSecret: this.o.appSecret } : {}) }) }
  async verify() {
    try { const p = await this.g().call<{ id: string; name?: string }>('GET', `/${this.o.pageId}`, { fields: 'name', access_token: this.o.pageToken }); return { externalRef: this.o.pageId, name: p.name ?? this.o.pageId } }
    catch (e) { throw metaSendError(e) }
  }
  async start() { try { await this.g().subscribe(this.o.pageId, this.o.pageToken) } catch (e) { throw metaSendError(e) } }
  /** Gỡ đăng ký nhận tin do removeChannel lo (một Page có thể có cả kênh Messenger và Instagram). */
  async stop() {}
  async leave(_t: ThreadRef) {}
  private async link(fileId: string, long: boolean): Promise<string> {
    if (!this.o.linkFor) throw new SendError('permanent', 'bad_request', 'Thiếu link tệp')
    return this.o.linkFor(fileId, { long }).catch((e: unknown) => { throw e instanceof SendError ? e : new SendError('temporary', 'upstream', 'Chưa tạo được link tệp') })
  }
  async send(t: ThreadRef, m: OutMessage, opts?: SendOpts): Promise<{ externalId: string }> {
    const base = { recipient: { id: t.externalId }, ...(opts?.humanAgent ? { messaging_type: 'MESSAGE_TAG', tag: 'HUMAN_AGENT' } : { messaging_type: 'RESPONSE' }) }
    const post = async (message: Record<string, unknown>) => {
      try { return (await this.g().call<{ message_id?: string }>('POST', '/me/messages', { access_token: this.o.pageToken }, { ...base, message })).message_id ?? '' }
      catch (e) { throw metaSendError(e) }
    }
    if ('text' in m) {
      const ids = await eachPart(splitText(m.text, CHANNEL_TEXT_MAX[this.kind]), opts, (part) => post({ text: part }), (id) => id)
      return { externalId: ids.at(-1) ?? '', ...(ids.length > 1 ? { partIds: ids } : {}) }
    }
    if ('card' in m) return this.send(t, { text: `${m.card.title}\n${m.card.body}` }, opts)
    if (!m.file.id) throw new SendError('permanent', 'bad_request', 'Thiếu link tệp')
    const image = META_IMAGE_MIMES.has(m.file.mime)
    if (this.kind === 'instagram' && !image) return this.send(t, { text: `${m.file.name}: ${await this.link(m.file.id, true)}` }, opts)
    // Meta tải tệp ngay khi nhận: link ngắn hạn.
    const url = await this.link(m.file.id, false)
    const type = image ? 'image' : m.file.mime.startsWith('audio/') ? 'audio' : 'file'
    return { externalId: await post({ attachment: { type, payload: { url, is_reusable: false } } }) }
  }
  async profile(userId: string) {
    const fields = this.kind === 'messenger' ? 'name,profile_pic' : 'name,username,profile_pic'
    try {
      const j = await this.g().call<{ name?: string; username?: string; profile_pic?: string }>('GET', `/${encodeURIComponent(userId)}`, { fields, access_token: this.o.pageToken })
      const name = j.name || (j.username ? `@${j.username}` : '')
      return name ? { name, avatarUrl: j.profile_pic ?? null } : null
    } catch (e) {
      if (e instanceof MetaError && (e.status === 0 || e.status >= 500 || [4, 32, 613].includes(e.code))) throw new LookupRetry(String(e.code))
      return null
    }
  }
}
