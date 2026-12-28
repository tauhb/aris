import { CHANNEL_TEXT_MAX, SOCKET_START_GAP_MS } from '@aris/contracts/channels'
import { ZALO_PHOTO_MIMES } from '../files.ts'
import type { LiveDriver, LiveSet } from '../live/hub.ts'
import { LARK_BUTTON_VALUE, larkCard } from '../lark/card.ts'
import { asLarkError, type LarkApi, type LarkClient, type LarkCreds, type LarkRawAction, type LarkRawMessage } from '../lark/client.ts'
import { splitText } from '../text.ts'
import { LookupRetry, SendError, eachPart, type ChannelAdapter, type Inbound, type InboundEvent, type OutMessage, type SendOpts, type ThreadRef } from './types.ts'

/** Lark chờ ack ~3 giây: chạy đua việc ghi với chừng này, quá thì ack trước, việc ghi vẫn chạy tiếp. */
export const LARK_ACK_MS = 2_500
const SEEN_MAX = 500
const NAME_TTL_MS = 3_600_000
const NAME_MAX = 1000

/**
 * Chữ gửi Lark (tin text): khử cú pháp Lark hiểu trong tin text để chữ của khách/bot không nhắc cả nhóm, chèn link giả hay tự định dạng:
 * thẻ `<at …>`, `<a href>`, `<b>/<i>/<u>/<s>` (chèn ký tự rộng 0 sau `<`) và link kiểu `[nhãn](url)` (chèn ký tự rộng 0 giữa `]` và `(`). Còn lại giữ nguyên.
 */
export const larkSafeText = (s: string) => s.replace(/<(\s*\/?\s*(?:at|a)\b)/gi, '<\u200b$1').replace(/<(\/?[biusBIUS]>)/g, '<\u200b$1').replace(/\]\(/g, ']\u200b(')

function messageText(raw: LarkRawMessage, botOpenId: string): string {
  let c: Record<string, unknown> = {}
  try { const p = JSON.parse(raw.content) as unknown; if (p && typeof p === 'object') c = p as Record<string, unknown> } catch { /* nội dung hỏng */ }
  const fixMentions = (t: string) => {
    // Khoá dài trước: `@_user_10` không bị `@_user_1` thay mất một phần.
    for (const m of [...raw.mentions].sort((a, b) => b.key.length - a.key.length)) t = t.split(m.key).join(m.openId === botOpenId ? '' : `@${m.name || 'ai đó'}`)
    return t.split('\n').map((l) => l.replace(/[ \t]{2,}/g, ' ').trim()).join('\n').trim()
  }
  switch (raw.messageType) {
    case 'text': return fixMentions(typeof c.text === 'string' ? c.text : '')
    case 'post': {
      // Tin định dạng: { title, content: [[{ tag, text }]] } (có khi bọc theo ngôn ngữ: { vi_vn: {…} }).
      const body = (Array.isArray(c.content) ? c : Object.values(c).find((v) => v && typeof v === 'object' && Array.isArray((v as { content?: unknown }).content))) as { title?: unknown; content?: unknown } | undefined
      if (!body) return ''
      const lines = (body.content as unknown[]).map((line) => Array.isArray(line) ? line.map((n) => {
        const x = n as { tag?: string; text?: unknown; user_id?: unknown; user_name?: unknown }
        if (x.tag === 'text' || x.tag === 'a') return typeof x.text === 'string' ? x.text : ''
        // `user_id` của nút at trong tin post là khoá nhắc (`@_user_N`): để fixMentions thay theo mentions (biết đâu là bot). Dạng cũ (open_id) thì tự xử lý.
        if (x.tag === 'at') {
          if (typeof x.user_id === 'string' && raw.mentions.some((m) => m.key === x.user_id)) return x.user_id
          return x.user_id === botOpenId ? '' : `@${typeof x.user_name === 'string' ? x.user_name : 'ai đó'}`
        }
        return ''
      }).join('') : '')
      const title = typeof body.title === 'string' && body.title.trim() ? [body.title.trim()] : []
      return fixMentions([...title, ...lines].join('\n'))
    }
    case 'image': return '[Ảnh]'
    case 'file': return '[Tệp]'
    case 'audio': return '[Tin nhắn thoại]'
    case 'media': return '[Video]'
    case 'sticker': return '[Nhãn dán]'
    default: return ''
  }
}

/**
 * Tin Lark → InboundEvent. Bỏ tin không phải người (`sender_type` khác user) và tin của chính bot. p2p → direct (luôn tính nhắc bot);
 * nhóm: nhắc bot khi `mentions` có open_id bot. Trả lời trong thread Lark (`parentId`) nhận như tin thường. Chữ rỗng sau khi làm sạch → bỏ.
 */
export function parseLarkMessage(raw: LarkRawMessage, botOpenId: string, now = Date.now()): InboundEvent | null {
  const direct = raw.chatType === 'p2p'
  // App khác trong nhóm: người gửi tự động (GĐ 6E3). Nhắn riêng từ app, hay loại người gửi lạ: bỏ.
  const app = raw.senderType === 'app'
  if ((raw.senderType !== 'user' && !app) || (app && direct) || !raw.senderOpenId || raw.senderOpenId === botOpenId) return null
  const text = messageText(raw, botOpenId)
  if (!text) return null
  // create_time là mili giây; thiếu/lệch hiện tại quá 1 ngày → giờ hiện tại.
  const at = raw.createTime > 0 && Math.abs(raw.createTime - now) < 86_400_000 ? new Date(raw.createTime) : new Date(now)
  const mentions = direct ? [] : raw.mentions.map((m) => m.openId).filter(Boolean)
  return { type: 'message', message: {
    thread: { kind: direct ? 'direct' : 'group', externalId: raw.chatId }, from: { externalId: raw.senderOpenId, name: raw.senderOpenId, ...(app ? { automated: true } : {}) },
    externalId: raw.messageId, text, mentionsBot: direct || raw.mentions.some((m) => m.openId === botOpenId), at,
    ...(mentions.length ? { mentions } : {}),
  } }
}

/** Hạn riêng của GET message lấy App ID (trong hàng ghi nối tiếp của kênh: không giữ hàng tới hạn 15 giây của SDK). */
export const LARK_SENDER_APP_MS = 3_000
const APP_TTL_MS = 3_600_000
const APP_MAX = 1000
export type SenderAppCache = Map<string, { appId: string; at: number }>

/**
 * GĐ 6E3: tin của app trong nhóm — lấy App ID từ chính tin (open_id của bot khác theo từng app nên không so được) và điền vào `from.handle`
 * để nhận ra bot aris một cách tất định (không dựa vào cuộc đua chỉ mục chống trùng). Không lấy được: null (bỏ tin; tin app chưa từng được nhận trước 6E3).
 * Chỉ gọi GET khi nhóm có phòng (`inRoom`; nhóm không phòng: bỏ tin app như trước 6E3, không tốn lượt gọi); App ID đệm theo open_id người gửi
 * (một open_id ứng đúng một app; TTL 1 giờ, tối đa APP_MAX mục); GET quá `timeoutMs` (mặc định 3 giây) coi như không lấy được.
 */
export async function withSenderApp(api: Pick<LarkApi, 'messageSenderApp'>, m: Inbound, messageId: string,
  o: { inRoom?: () => Promise<boolean>; cache?: SenderAppCache; timeoutMs?: number; now?: () => number } = {}): Promise<Inbound | null> {
  if (!m.from.automated) return m
  if (o.inRoom && !(await o.inRoom().catch(() => false))) return null
  const now = (o.now ?? Date.now)()
  const hit = o.cache?.get(m.from.externalId)
  if (hit && now - hit.at < APP_TTL_MS) return { ...m, from: { ...m.from, handle: hit.appId } }
  let t: NodeJS.Timeout | undefined
  const late = new Promise<null>((r) => { t = setTimeout(() => r(null), o.timeoutMs ?? LARK_SENDER_APP_MS); t.unref?.() })
  const appId = api.messageSenderApp ? await Promise.race([api.messageSenderApp(messageId).catch(() => null), late]).finally(() => clearTimeout(t)) : null
  if (!appId) return null
  if (o.cache) {
    o.cache.delete(m.from.externalId)
    if (o.cache.size >= APP_MAX) o.cache.delete(o.cache.keys().next().value!)
    o.cache.set(m.from.externalId, { appId, at: now })
  }
  return { ...m, from: { ...m.from, handle: appId } }
}

/** LarkError (theo trường kind) → SendError có phân loại; câu cố định, không mang thông điệp gốc. */
export function larkSendError(e: unknown): SendError {
  if (e instanceof SendError) return e
  const x = asLarkError(e)
  switch (x?.kind) {
    case 'auth': return new SendError('permanent', 'auth', 'Lark từ chối App ID/App Secret')
    case 'rate': return new SendError('temporary', 'rate', 'Lark giới hạn tốc độ', 30_000)
    case 'gone': return new SendError('permanent', 'gone', 'Bot chưa được mời vào nhóm này')
    case 'upstream': return new SendError('temporary', 'upstream', 'Chưa gọi được Lark')
    case 'bad_request': return new SendError('permanent', 'bad_request', 'Lark không nhận tin')
    default: return new SendError('temporary', 'network', 'Chưa gọi được Lark')
  }
}

export interface LarkAdapterOptions { channelId?: string; client: LarkClient; creds: LarkCreds; live?: LiveSet | null }

/**
 * Lark: gửi bằng Open API (tenant token do SDK giữ), nhận bằng kết nối dài do LiveHub Lark giữ (larkDriver). Trả lời riêng người bấm nút:
 * toast trong phản hồi callback (`respond` của sự kiện action), không có API riêng nên không có `answerAction`.
 */
export class LarkAdapter implements ChannelAdapter {
  readonly kind = 'lark' as const
  private api: LarkApi
  constructor(private o: LarkAdapterOptions) { this.api = o.client.api(o.creds) }
  /** Kiểm App ID/App Secret + Bot đã bật: externalRef = appId, tên = tên app. Lỗi: LarkError (bộ nối dịch câu). */
  async verify() {
    const b = await this.api.botInfo()
    return { externalRef: this.o.creds.appId, name: b.name }
  }
  async start() {}
  async stop() { if (this.o.channelId) await this.o.live?.drop(this.o.channelId) }
  async leave(t: ThreadRef) { if (t.kind === 'group') { try { await this.api.leaveChat(t.externalId) } catch (e) { throw larkSendError(e) } } }

  async send(t: ThreadRef, m: OutMessage, opts?: SendOpts): Promise<{ externalId: string; partIds?: string[] }> {
    try {
      if ('text' in m) {
        const ids = await eachPart(splitText(m.text, CHANNEL_TEXT_MAX.lark), opts, (part) => this.api.sendText(t.externalId, larkSafeText(part)), (x) => x, larkSendError)
        return { externalId: ids.at(-1) ?? '', ...(ids.length > 1 ? { partIds: ids } : {}) }
      }
      if ('card' in m) return { externalId: await this.api.sendCard(t.externalId, larkCard(m.card)) }
      let id: string
      if (ZALO_PHOTO_MIMES.has(m.file.mime)) id = await this.api.sendImage(t.externalId, await this.api.uploadImage(m.file.data))
      else id = await this.api.sendFile(t.externalId, await this.api.uploadFile(m.file.name, m.file.data))
      // Tin ảnh/tệp Lark không có chú thích: gửi chú thích thành tin chữ ngay sau.
      if (m.caption?.trim()) await this.api.sendText(t.externalId, larkSafeText(Array.from(m.caption).slice(0, CHANNEL_TEXT_MAX.lark).join('')))
      return { externalId: id }
    } catch (e) { throw larkSendError(e) }
  }

  /** Sửa thẻ đã gửi (patch theo message_id; thẻ có `update_multi`). Tin không phải thẻ: bỏ qua. */
  async update(_t: ThreadRef, externalId: string, m: OutMessage) {
    if (!('card' in m)) return
    try { await this.api.patchCard(externalId, larkCard(m.card)) } catch (e) { throw larkSendError(e) }
  }

  /** Email doanh nghiệp đã xác minh của người cùng tenant (xem LarkApi.userEmail); null nếu không có. */
  async userEmail(openId: string): Promise<string | null> {
    try { return await this.api.userEmail(openId) } catch (e) {
      if (e instanceof LookupRetry) throw e
      const k = asLarkError(e)?.kind
      if (k === 'network' || k === 'upstream' || k === 'rate') throw new LookupRetry(k)
      return null
    }
  }
}

const credsOf = (cred: { kind: string; appId?: string; appSecret?: string; domain?: string }): LarkCreds => {
  if (cred.kind !== 'lark' || !cred.appId || !cred.appSecret) throw Object.assign(new Error('sai loại'), { name: 'BadCredential' })
  return { appId: cred.appId, appSecret: cred.appSecret, domain: cred.domain === 'feishu' ? 'feishu' : 'lark' }
}

/**
 * Driver LiveHub cho Lark: mỗi kênh một kết nối dài. Khoá lớp 0x4c4b. App ID/Secret hỏng → disconnected/auth, không nối lại.
 * open_id bot lấy bằng botInfo() mỗi lần mở (đệm trong closure của lần mở). Chống trùng (Lark giao ít nhất một lần): 500 khoá gần nhất.
 * Tin: ghi (ingest) chạy đua với ackMs rồi ack. Nút: kiểm value như Slack, gắn `respond` ghi câu vào toast của chính lượt callback.
 */
export function larkDriver(client: LarkClient, o: { ackMs?: number; groupHasRoom?: (channelId: string, chatId: string) => Promise<boolean> } = {}): LiveDriver {
  const ackMs = o.ackMs ?? LARK_ACK_MS
  const inTime = async <T>(p: Promise<T>, fallback: T): Promise<T> => {
    let t: NodeJS.Timeout | undefined
    try { return await Promise.race([p, new Promise<T>((r) => { t = setTimeout(() => r(fallback), ackMs); t.unref?.() })]) } finally { clearTimeout(t) }
  }
  return {
    kind: 'lark', lockClass: 0x4c4b, startGapMs: SOCKET_START_GAP_MS, onAuth: { status: 'disconnected', detail: 'auth' },
    errorKind: (e) => (asLarkError(e)?.kind === 'auth' ? 'auth' : 'network'),
    async open(ch, cred, h) {
      const creds = credsOf(cred as { kind: string })
      const adapter = new LarkAdapter({ channelId: ch.id, client, creds })
      const api = client.api(creds)
      const botOpenId = (await api.botInfo()).openId
      const seen: string[] = []
      const fresh = (k: string) => { if (seen.includes(k)) return false; seen.push(k); if (seen.length > SEEN_MAX) seen.shift(); return true }
      const names = new Map<string, { name: Promise<string>; at: number }>()
      const nameOf = (openId: string) => {
        const now = Date.now(), hit = names.get(openId)
        if (hit && now - hit.at < NAME_TTL_MS) return hit.name
        const name = api.userName(openId).then((n) => n || openId, () => openId)
        if (names.size >= NAME_MAX) names.delete(names.keys().next().value!)
        names.set(openId, { name, at: now })
        return name
      }
      // Callback nút không mang loại chat (p2p/nhóm đều là oc_…): nhớ loại theo tin đã nhận; chưa gặp thì 'group' (bên xử lý nút tra hội thoại theo id tin, không theo loại).
      const kinds = new Map<string, 'direct' | 'group'>()
      const apps: SenderAppCache = new Map()
      // Xếp hàng ghi theo kênh: tin tới sau không vượt tin tới trước (kể cả khi ack trước vì quá hạn).
      let queue: Promise<unknown> = Promise.resolve()
      const enqueue = (fn: () => Promise<void>) => { const p = queue.then(fn, fn); queue = p.catch(() => {}); return p }
      const conn = await client.connect(creds, {
        message: async (r) => {
          const ev = parseLarkMessage(r, botOpenId)
          if (!ev || ev.type !== 'message' || !fresh(`m:${r.messageId}`)) return
          if (kinds.size >= NAME_MAX) kinds.delete(kinds.keys().next().value!)
          kinds.set(r.chatId, ev.message.thread.kind)
          const work = enqueue(async () => {
            const msg = await withSenderApp(api, ev.message, r.messageId, { cache: apps, ...(o.groupHasRoom ? { inRoom: () => o.groupHasRoom!(ch.id, r.chatId) } : {}) })
            if (!msg) return
            const name = await nameOf(msg.from.externalId)
            await h.sink({ ...ev, message: { ...msg, from: { ...msg.from, name } } })
          }).catch((e) => console.error(`[channels] lark xử lý tin lỗi (${(e as Error)?.name ?? 'Error'})`))
          await inTime(work, undefined)
        },
        action: async (a: LarkRawAction) => {
          if (!LARK_BUTTON_VALUE.test(a.value) || !fresh(`a:${a.openMessageId}:${a.operatorOpenId}:${a.value}`)) return {}
          let toast: string | undefined
          const ev: InboundEvent = { type: 'action', thread: { kind: kinds.get(a.chatId) ?? 'group', externalId: a.chatId }, from: { externalId: a.operatorOpenId, name: a.operatorOpenId },
            value: a.value, messageExternalId: a.openMessageId, at: new Date(), respond: (t: string) => { toast = t.slice(0, 200) } }
          await inTime(enqueue(() => h.sink(ev)).catch(() => {}), undefined)
          return toast ? { toast } : {}
        },
        reaction: async (r, added) => {
          // Reaction của app/bot (kể cả chính bot) không phải ý kiến của người.
          if (r.operatorType !== 'user' || r.operatorOpenId === botOpenId || (r.eventId && !fresh(`r:${r.eventId}`))) return
          const work = enqueue(async () => {
            const name = await nameOf(r.operatorOpenId)
            await h.sink({ type: 'reaction', platform: 'lark', externalMessageId: r.messageId, emoji: r.emojiType, added, from: { externalId: r.operatorOpenId, name }, at: new Date() })
          }).catch((e) => console.error(`[channels] lark xử lý cảm xúc lỗi (${(e as Error)?.name ?? 'Error'})`))
          await inTime(work, undefined)
        },
        ready: h.ready,
        closed: (e) => h.closed(e.kind === 'auth' ? { kind: 'auth' } : { kind: 'network', code: e.code }),
      })
      return { adapter, stop: async () => { conn.close() } }
    },
  }
}
