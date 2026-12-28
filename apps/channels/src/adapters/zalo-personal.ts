import { CATCHUP, CHANNEL_TEXT_MAX } from '@aris/contracts/channels'
import { splitText } from '../text.ts'
import type { ZaloConn, ZaloCred, ZaloRawMessage } from '../zalo/client.ts'
import { cutText } from './telegram.ts'
import { type ChannelAdapter, type InboundEvent, type InboundSink, type OutMessage, SendError, cardAsText, eachPart, type SendOpts, type ThreadRef, type ZaloLive } from './types.ts'

export const ZALO_FILE_MAX = 25 * 1024 * 1024
const ECHO_TTL_MS = 3 * 60_000
const GROUP_NAME_MS = 5_000
const PLACEHOLDER: Record<string, string> = { 'chat.photo': '[Ảnh]', 'chat.voice': '[Tin nhắn thoại]', 'chat.sticker': '[Nhãn dán]', 'chat.video.msg': '[Video]', 'chat.gif': '[Ảnh động]' }
const EXT: Record<string, string> = { 'application/pdf': '.pdf', 'image/png': '.png', 'image/jpeg': '.jpg', 'audio/mpeg': '.mp3', 'text/plain': '.txt' }
const NET_RE = /fetch failed|ECONN|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|socket hang up|timeout/i

/** Chữ của tin Zalo: chữ thường giữ nguyên; ảnh kèm chú thích; tệp kèm tên; loại khác thành chữ giữ chỗ (chưa tải tệp về). */
export function zaloText(m: Pick<ZaloRawMessage, 'msgType' | 'content'>): string {
  if (typeof m.content === 'string') return m.content
  const c = (m.content ?? {}) as { title?: unknown; description?: unknown }
  const title = typeof c.title === 'string' ? c.title : ''
  if (m.msgType === 'share.file') return `[Tệp: ${title || 'không tên'}]`
  if (m.msgType === 'chat.photo') { const cap = typeof c.description === 'string' && c.description ? c.description : title; return cap ? `[Ảnh] ${cap}` : '[Ảnh]' }
  return PLACEHOLDER[m.msgType] ?? (title || '[Tin nhắn]')
}
const withExt = (name: string, mime: string) => (/\.[A-Za-z0-9]{1,8}$/.test(name) ? name : `${name}${EXT[mime] ?? '.bin'}`)
/** Lỗi kiểm tra cục bộ của zca-js 2.2.0 (không có `code`, chưa gọi Zalo): gửi lại cũng hỏng. */
const LOCAL_RE = /^File extension .* is not allowed|size exceed maximum size of|^Exceed maximum file of|^Missing message content/
/**
 * Mã lỗi Zalo (`error_code` của phản hồi) đã biết → loại lỗi gửi. zca-js không công bố bảng mã; chỉ thêm mã đã thấy khi kiểm thật.
 * Mã không có ở đây: lỗi tạm (thử lại theo lịch hàng đợi).
 */
export const ZALO_SEND_CODES: Record<string, 'blocked' | 'gone' | 'rate'> = {}
/** Không nối thông điệp gốc (có thể chứa cookie, URL). */
export function toSendError(e: unknown): SendError {
  if (e instanceof SendError) return e
  const x = e as { name?: string; message?: string; code?: unknown; cause?: { code?: string } }
  const msg = typeof x?.message === 'string' ? x.message : ''
  const code = x?.code ?? null
  if (code === null && LOCAL_RE.test(msg)) return new SendError('permanent', 'bad_request', 'Zalo không nhận tin hoặc tệp này')
  if (code !== null && (typeof code === 'number' || typeof code === 'string')) {
    const known = ZALO_SEND_CODES[String(code)]
    if (known === 'rate') return new SendError('temporary', 'rate', 'Zalo đang giới hạn gửi tin')
    if (known === 'blocked') return new SendError('permanent', 'blocked', 'Khách chặn hoặc không nhận tin từ tài khoản này')
    if (known === 'gone') return new SendError('permanent', 'gone', 'Hội thoại Zalo không còn')
  }
  if (NET_RE.test(`${x?.name ?? ''} ${msg} ${x?.cause?.code ?? ''}`)) return new SendError('temporary', 'network', 'Không gọi được Zalo')
  return new SendError('temporary', 'upstream', 'Zalo chưa nhận tin')
}

export interface ZaloAdapterOptions {
  channelId: string; conn: ZaloConn; selfUid: string
  /** Mốc lấy bù (ms epoch): tin cũ hơn không lấy. */
  catchUpSince: number
  /** Kết nối đóng không do aris (bị đá: 3000/3003; mất mạng: mã khác). */
  onClosed(code: number): void
  /** Websocket sẵn sàng (mỗi lần nối). */
  onReady?(): void
  now?: () => number
}

/** Khoá echo của tin chữ: chuẩn hoá khoảng trắng/xuống dòng (Zalo có thể đổi \r\n, gộp dấu cách, khoảng trắng không ngắt). */
const textKey = (threadId: string, text: string) => `t:${threadId}:${text.replace(/\s+/gu, ' ').trim()}`

export class ZaloPersonalAdapter implements ChannelAdapter {
  readonly kind = 'zalo_personal' as const
  private stopped = false
  private chain: Promise<void> = Promise.resolve()
  /** Khoá echo → lúc ghi và nhóm (các khoá của cùng một lần gửi tệp: khớp một là xoá cả nhóm). */
  private sent = new Map<string, { at: number; group: string[] | null }>()
  /** Số tệp đang gửi theo hội thoại: tin của chính tài khoản tới trong lúc đó là echo (Zalo có thể đẩy echo trước khi sendFile trả về). */
  private sending = new Map<string, number>()
  private groups = new Map<string, string>()
  private pages = new Map<boolean, { n: number; oldest: string }>()
  private replied = new Map<string, number>()
  private caughtUp = 0
  private asked = false
  constructor(private o: ZaloAdapterOptions) {}
  /** Không lộ phiên qua JSON.stringify/console.log. */
  toJSON() { return { kind: 'zalo_personal', channelId: this.o.channelId } }
  private now() { return this.o.now?.() ?? Date.now() }
  credentials(): ZaloCred { return this.o.conn.credentials() }

  async verify() { const a = await this.o.conn.account(); return { externalRef: a.uid, name: a.name } }

  async start(sink: InboundSink) {
    // Xếp hàng từng sự kiện: ingest của cùng hội thoại không chạy chồng nhau.
    const enqueue = (make: () => Promise<InboundEvent | null>) => {
      this.chain = this.chain.then(async () => { const e = await make(); if (e && !this.stopped) await sink(e) })
        .catch((err) => console.error(`[channels] zalo ingest lỗi: kênh ${this.o.channelId} (${(err as Error)?.name ?? 'Error'})`))
    }
    this.o.conn.listen({
      message: (m) => enqueue(() => this.toEvent(m, false)),
      old: (ms, group) => this.onOld(ms, group, (m) => enqueue(() => this.toEvent(m, true))),
      group: (g) => {
        if (!g.memberUids.includes(this.o.selfUid) || !g.groupId) return
        const thread = { kind: 'group' as const, externalId: g.groupId }
        enqueue(async () => (g.type === 'join' ? { type: 'joined_group', thread: { ...thread, title: g.title } } : { type: 'left_group', thread }))
      },
      ready: () => {
        if (this.stopped) return
        this.o.onReady?.()
        if (this.asked) return
        this.asked = true; this.o.conn.requestOld(false, null); this.o.conn.requestOld(true, null)
      },
      closed: (code) => { if (!this.stopped) this.o.onClosed(code) },
      error: (e) => console.error(`[channels] zalo lỗi kết nối: kênh ${this.o.channelId} (${(e as Error)?.name ?? 'Error'})`),
    })
  }

  async stop() { this.stopped = true; this.o.conn.close() }

  private async toEvent(m: ZaloRawMessage, catchUp: boolean): Promise<InboundEvent | null> {
    if (m.threadId === this.o.selfUid) return null // "Cloud của tôi"
    const thread: ThreadRef = { kind: m.group ? 'group' : 'direct', externalId: m.threadId }
    const text = zaloText(m)
    if (!text) return null
    const at = new Date(m.ts || this.now())
    if (m.isSelf) {
      if (catchUp || this.isEcho(m, text)) return null
      return { type: 'own_message', thread, externalId: m.msgId, text: cutText(text, 8000), at }
    }
    const title = m.group ? await this.groupTitle(m.threadId) : undefined
    const mentionsBot = !m.group || m.mentionUids.includes(this.o.selfUid) || m.quoteOwnerUid === this.o.selfUid
    const mentions = m.group ? m.mentionUids.filter(Boolean) : []
    // Tin thoại: content.href là địa chỉ âm thanh (tải sau khi ghi tin; chỉ miền Zalo qua MEDIA_HOSTS).
    const href = m.msgType === 'chat.voice' && m.content && typeof m.content === 'object' ? (m.content as { href?: unknown }).href : undefined
    return {
      type: 'message',
      message: { thread: { ...thread, ...(title ? { title } : {}) }, from: { externalId: m.fromUid, name: m.fromName || 'Khách' }, externalId: m.msgId, text: cutText(text, 8000), mentionsBot, at,
        ...(typeof href === 'string' && href ? { attachments: [{ url: href, kind: 'audio' as const }] } : {}),
        ...(catchUp ? { catchUp: true } : {}), ...(mentions.length ? { mentions } : {}), ...(m.group && m.quoteOwnerUid ? { replyTo: m.quoteOwnerUid } : {}) },
    }
  }

  /** Một trang tin cũ (trang mới trước). Bỏ tin trước mốc, bỏ tin khách đã có tin của tài khoản mới hơn; tối đa CATCHUP.maxPages trang mỗi loại, CATCHUP.maxMessages tin mỗi lần nối. */
  private onOld(ms: ZaloRawMessage[], group: boolean, emit: (m: ZaloRawMessage) => void) {
    const since = this.o.catchUpSince
    const rows = ms.filter((m) => m.msgId && m.group === group)
    if (!rows.length) return
    for (const m of rows) if (m.isSelf) this.replied.set(m.threadId, Math.max(this.replied.get(m.threadId) ?? 0, m.ts))
    const waiting = rows.filter((m) => !m.isSelf && m.ts >= since && m.ts > (this.replied.get(m.threadId) ?? 0)).sort((a, b) => a.ts - b.ts)
    for (const m of waiting) { if (this.caughtUp >= CATCHUP.maxMessages) break; this.caughtUp++; emit(m) }
    const oldest = rows.reduce((a, b) => (b.ts < a.ts ? b : a))
    const page = this.pages.get(group) ?? { n: 0, oldest: '' }
    if (oldest.ts > since && page.n + 1 < CATCHUP.maxPages && page.oldest !== oldest.msgId && this.caughtUp < CATCHUP.maxMessages) {
      this.pages.set(group, { n: page.n + 1, oldest: oldest.msgId })
      this.o.conn.requestOld(group, oldest.msgId)
    }
  }

  private async groupTitle(id: string): Promise<string> {
    const hit = this.groups.get(id)
    if (hit) return hit
    const name = await Promise.race([
      this.o.conn.groupName(id).catch(() => ''),
      new Promise<string>((r) => { const t = setTimeout(() => r(''), GROUP_NAME_MS); t.unref?.() }),
    ])
    if (name) this.groups.set(id, name)
    return name || 'Nhóm Zalo'
  }

  private remember(threadId: string, text: string, msgId?: string, group: string[] | null = null) {
    const t = this.now()
    for (const [k, v] of this.sent) if (t - v.at > ECHO_TTL_MS) this.sent.delete(k)
    const put = (k: string) => { this.sent.set(k, { at: t, group }); group?.push(k) }
    if (msgId) put(`id:${msgId}`)
    if (text) put(textKey(threadId, text))
  }
  /** Xoá một khoá; khoá thuộc nhóm (một lần gửi tệp) thì xoá cả nhóm. true nếu có khoá. */
  private forget(k: string): boolean {
    const v = this.sent.get(k)
    if (!v) return false
    for (const x of v.group ?? [k]) this.sent.delete(x)
    return true
  }
  /** Khớp một lần là xoá (chủ gõ lại đúng chữ đó sau vẫn là tin người trực). Ưu tiên msgId. */
  private isEcho(m: ZaloRawMessage, text: string) {
    const tk = textKey(m.threadId, text)
    if (this.forget(`id:${m.msgId}`)) { this.forget(tk); return true }
    if ((this.sending.get(m.threadId) ?? 0) > 0) { this.forget(tk); return true }
    return this.forget(tk)
  }

  async send(thread: ThreadRef, m: OutMessage, opts?: SendOpts): Promise<{ externalId: string; partIds?: string[] }> {
    if (this.stopped) throw new SendError('temporary', 'network', 'Kênh Zalo đang nối lại')
    const isGroup = thread.kind === 'group'
    try {
      if ('text' in m) {
        // Tin bot đã chia theo CHANNEL_TEXT_MAX ở turns.ts; tin người trực dài (tới 4000) chia ở đây.
        const ids = await eachPart(splitText(m.text, CHANNEL_TEXT_MAX.zalo_personal), opts, async (part) => {
          this.remember(thread.externalId, part)
          const id = (await this.o.conn.sendText(thread.externalId, isGroup, part)).msgId
          this.remember(thread.externalId, '', id)
          return id
        }, (id) => id, toSendError)
        return { externalId: ids.at(-1) ?? '', ...(ids.length > 1 ? { partIds: ids } : {}) }
      }
      // Thẻ chỉ dùng ở Slack/Lark (chế độ Thành viên); phòng hờ: gửi chữ.
      if ('card' in m) return await this.send(thread, { text: cardAsText(m.card) }, opts)
      if (m.file.data.byteLength > ZALO_FILE_MAX) throw new SendError('permanent', 'bad_request', 'Tệp quá lớn để gửi qua Zalo')
      const name = withExt(m.file.name, m.file.mime)
      // Echo của tệp/ảnh về dưới dạng chữ giữ chỗ (zaloText): ghi trước các dạng có thể gặp.
      // Một nhóm khoá cho cả lần gửi: echo khớp một dạng thì xoá các dạng còn lại (chủ gõ đúng chữ đó sau vẫn là tin người trực).
      const group: string[] = []
      if (m.caption) this.remember(thread.externalId, m.caption, undefined, group)
      if (m.file.mime.startsWith('image/')) this.remember(thread.externalId, m.caption ? `[Ảnh] ${m.caption}` : '[Ảnh]', undefined, group)
      this.remember(thread.externalId, `[Tệp: ${name}]`, undefined, group)
      const id = thread.externalId
      this.sending.set(id, (this.sending.get(id) ?? 0) + 1)
      try {
        const r = await this.o.conn.sendFile(id, isGroup, { name, data: m.file.data }, m.caption)
        this.remember(id, '', r.msgId, group)
        return { externalId: r.msgId }
      } finally {
        const n = (this.sending.get(id) ?? 1) - 1
        if (n > 0) this.sending.set(id, n); else this.sending.delete(id)
      }
    } catch (e) { throw toSendError(e) }
  }

  async leave(thread: ThreadRef) {
    try { await this.o.conn.leaveGroup(thread.externalId) } catch (e) { throw toSendError(e) }
  }
}

/** Kênh Zalo không giữ ở tiến trình này (đang nối lại, bị đăng xuất, tiến trình khác giữ): gửi thì lỗi tạm; xoá kênh thì nhả nếu có. */
export function detachedZalo(channelId: string, live: ZaloLive | null): ChannelAdapter {
  const off = () => new SendError('temporary', 'network', 'Kênh Zalo chưa kết nối')
  return {
    kind: 'zalo_personal',
    async verify() { throw off() },
    async start() { throw new Error('kênh Zalo do ZaloManager mở') },
    async stop() { await live?.drop(channelId) },
    async send() { throw off() },
    async leave() { throw off() },
  }
}
