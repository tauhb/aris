import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'

/** Cùng hình LarkClient của apps/channels (kiểm bằng kiểu khi truyền FakeLark làm LarkClient). */
type Creds = { appId: string; appSecret: string; domain: 'lark' | 'feishu' }
export interface FakeLarkRaw { messageId: string; chatId: string; chatType: 'p2p' | 'group'; senderOpenId: string; senderType: string; messageType: string; content: string; mentions: Array<{ key: string; openId: string; name: string }>; createTime: number; parentId?: string }
type Handlers = {
  message(m: FakeLarkRaw): Promise<void>
  action(a: { operatorOpenId: string; openMessageId: string; chatId: string; value: string }): Promise<{ toast?: string }>
  reaction(r: { messageId: string; emojiType: string; operatorOpenId: string; operatorType: string; eventId?: string }, added: boolean): Promise<void>
  ready(): void
  closed(e: { kind: 'network' | 'auth'; code: string }): void
}
export type FakeLarkSent = { appId: string; chatId: string; kind: 'text' | 'card' | 'image' | 'file'; text?: string; card?: Record<string, unknown>; name?: string; messageId: string }

/** Lỗi cùng hình LarkError của apps/channels (đọc theo name/code/kind, không instanceof). */
const AUTH = new Set([99991661, 99991663, 99991664, 99991665, 99991668, 99991671, 10003, 10014])
const RATE = new Set([99991400, 230020])
const GONE = new Set([230002, 230001, 230011])
const kindOf = (code: number) => (AUTH.has(code) ? 'auth' : RATE.has(code) ? 'rate' : GONE.has(code) ? 'gone' : code >= 500 && code < 600 ? 'upstream' : 'bad_request')
export const fakeLarkError = (code: number, kind: string = kindOf(code)) => Object.assign(new Error(`lark ${code}`), { name: 'LarkError', code, kind })

/**
 * CHỈ DÙNG CHO TEST. Lark giả trong bộ nhớ, cùng hình LarkClient (api/connect). Kiểm lại với Lark thật khi kiểm thật (Task 10).
 * `apps`: appId → secret, open_id bot, tên app, đã phát hành chưa. `users`: open_id → tên, email (đóng vai `enterprise_email` đã xác minh).
 * Điều khiển: dm/groupMsg/click/drop/failNext; `acked` ghi thời gian (ms) handler tin trả về (ack). `serve(port)` cho e2e (/_ctl/*).
 */
export class FakeLark {
  readonly appId = 'cli_a1b2c3d4e5f60718'
  readonly secret = 'S'.repeat(32)
  apps = new Map<string, { secret: string; botOpenId: string; name: string; published: boolean }>([[this.appId, { secret: this.secret, botOpenId: 'ou_bot_tin', name: 'Tín An Phát', published: true }]])
  users = new Map<string, { name: string; email: string | null }>()
  sent: FakeLarkSent[] = []
  patched: Array<{ appId: string; messageId: string; card: Record<string, unknown> }> = []
  left: Array<{ appId: string; chatId: string }> = []
  acked: number[] = []
  connects = 0
  lastP2pChat = ''
  /** Chat nhóm bot KHÔNG ở trong: gửi vào → 230002. */
  notIn = new Set<string>()
  private lives = new Map<string, Handlers>()
  private fails: number[] = []
  private seq = 1

  failNext(code: number) { this.fails.push(code) }
  private check(c: Creds) {
    const f = this.fails.shift()
    if (f !== undefined) throw fakeLarkError(f)
    const a = this.apps.get(c.appId)
    if (!a || a.secret !== c.appSecret) throw fakeLarkError(10014, 'auth')
    return a
  }
  private id() { return `om_${this.seq++}` }

  api(c: Creds) {
    const send = async (chatId: string, s: Omit<FakeLarkSent, 'appId' | 'chatId' | 'messageId'>) => {
      this.check(c)
      if (this.notIn.has(chatId)) throw fakeLarkError(230002)
      const messageId = this.id()
      this.sent.push({ appId: c.appId, chatId, ...s, messageId })
      return messageId
    }
    return {
      botInfo: async () => {
        const a = this.check(c)
        if (!a.published) throw fakeLarkError(10003, 'auth')
        return { openId: a.botOpenId, name: a.name }
      },
      sendText: (chatId: string, text: string) => send(chatId, { kind: 'text', text }),
      sendCard: (chatId: string, card: Record<string, unknown>) => send(chatId, { kind: 'card', card }),
      patchCard: async (messageId: string, card: Record<string, unknown>) => { this.check(c); this.patched.push({ appId: c.appId, messageId, card }) },
      uploadImage: async (_data: Buffer) => { this.check(c); return `img_${this.seq++}` },
      sendImage: (chatId: string, imageKey: string) => send(chatId, { kind: 'image', name: imageKey }),
      uploadFile: async (name: string, _data: Buffer) => { this.check(c); return `file_${name}` },
      sendFile: (chatId: string, fileKey: string) => send(chatId, { kind: 'file', name: fileKey }),
      userEmail: async (openId: string) => { try { this.check(c) } catch { return null } return this.users.get(openId)?.email?.toLowerCase() ?? null },
      userName: async (openId: string) => { try { this.check(c) } catch { return null } return this.users.get(openId)?.name ?? null },
      leaveChat: async (chatId: string) => { this.check(c); this.left.push({ appId: c.appId, chatId }) },
    }
  }

  async connect(c: Creds, h: Handlers): Promise<{ close(): void }> {
    this.check(c)
    this.connects++
    this.lives.set(c.appId, h)
    queueMicrotask(() => { if (this.lives.get(c.appId) === h) h.ready() })
    return { close: () => { if (this.lives.get(c.appId) === h) this.lives.delete(c.appId) } }
  }
  /** Đang giữ kết nối dài của app nào. */
  connected() { return [...this.lives.keys()] }

  private live(appId?: string) {
    const h = this.lives.get(appId ?? this.appId)
    if (!h) throw new Error(`FakeLark: app ${appId ?? this.appId} chưa kết nối`)
    return h
  }
  private async deliver(appId: string | undefined, raw: FakeLarkRaw) {
    const t = Date.now()
    await this.live(appId).message(raw)
    this.acked.push(Date.now() - t)
    return raw.messageId
  }
  /** Tin riêng (p2p) từ open_id; chat p2p cố định theo người. */
  dm(p: { appId?: string; openId: string; text: string; senderType?: string }) {
    this.lastP2pChat = `oc_p2p_${p.openId}`
    return this.deliver(p.appId, { messageId: this.id(), chatId: this.lastP2pChat, chatType: 'p2p', senderOpenId: p.openId, senderType: p.senderType ?? 'user',
      messageType: 'text', content: JSON.stringify({ text: p.text }), mentions: [], createTime: Date.now() })
  }
  /** Tin nhóm; `mentionBot` thêm `@_user_1` trỏ open_id bot. */
  groupMsg(p: { appId?: string; chatId: string; openId: string; text: string; mentionBot?: boolean }) {
    const bot = this.apps.get(p.appId ?? this.appId)!
    const mentions = p.mentionBot ? [{ key: '@_user_1', openId: bot.botOpenId, name: bot.name }] : []
    return this.deliver(p.appId, { messageId: this.id(), chatId: p.chatId, chatType: 'group', senderOpenId: p.openId, senderType: 'user', messageType: 'text',
      content: JSON.stringify({ text: p.mentionBot ? `@_user_1 ${p.text}` : p.text }), mentions, createTime: Date.now() })
  }
  /** Bấm nút trên thẻ: trả phản hồi callback (toast). */
  click(p: { appId?: string; openId: string; messageId: string; chatId: string; value: string }) {
    return this.live(p.appId).action({ operatorOpenId: p.openId, openMessageId: p.messageId, chatId: p.chatId, value: p.value })
  }
  /** Thả (added, mặc định) hoặc gỡ cảm xúc lên tin; không có chat_id như Lark thật. `operatorType: 'app'` giả reaction của bot. */
  react(p: { appId?: string; openId: string; messageId: string; emojiType: string; added?: boolean; operatorType?: string; eventId?: string }) {
    return this.live(p.appId).reaction({ messageId: p.messageId, emojiType: p.emojiType, operatorOpenId: p.openId, operatorType: p.operatorType ?? 'user', eventId: p.eventId ?? `ev_${this.seq++}` }, p.added !== false)
  }
  /** Kết nối dài rớt (mạng). */
  drop(appId?: string) { const k = appId ?? this.appId; const h = this.lives.get(k); this.lives.delete(k); h?.closed({ kind: 'network', code: 'drop' }) }

  /** Cổng điều khiển cho e2e (tiến trình channels nạp FakeLark): POST 127.0.0.1:<cổng>/_ctl/<lệnh>. */
  async serve(port = 0): Promise<{ url: string; close(): Promise<void> }> {
    const read = (req: IncomingMessage) => new Promise<Record<string, unknown>>((r) => { const cs: Buffer[] = []; req.on('data', (c: Buffer) => cs.push(c)); req.on('end', () => { try { r(JSON.parse(Buffer.concat(cs).toString() || '{}')) } catch { r({}) } }) })
    const s = (v: unknown) => (typeof v === 'string' ? v : '')
    const app = (b: Record<string, unknown>) => (s(b.appId) ? { appId: s(b.appId) } : {})
    const ops: Record<string, (b: Record<string, unknown>) => unknown> = {
      dm: (b) => this.dm({ ...app(b), openId: s(b.openId), text: s(b.text) }),
      group: (b) => this.groupMsg({ ...app(b), chatId: s(b.chatId), openId: s(b.openId), text: s(b.text), mentionBot: b.mentionBot === true }),
      click: (b) => this.click({ ...app(b), openId: s(b.openId), messageId: s(b.messageId), chatId: s(b.chatId), value: s(b.value) }),
      react: (b) => this.react({ ...app(b), openId: s(b.openId), messageId: s(b.messageId), emojiType: s(b.emojiType), added: b.added !== false }),
      sent: () => this.sent, patched: () => this.patched,
      user: (b) => { this.users.set(s(b.openId), { name: s(b.name), email: s(b.email) || null }) },
      drop: (b) => this.drop(s(b.appId) || undefined),
      state: () => ({ connected: this.connected(), lastP2pChat: this.lastP2pChat, appId: this.appId }),
    }
    const server = createServer(async (req, res) => {
      const op = /^\/_ctl\/(\w+)$/.exec(req.url ?? '')?.[1]
      if (req.method !== 'POST' || !op || !Object.hasOwn(ops, op)) { res.writeHead(404).end(); return }
      try {
        const out = await ops[op]!(await read(req))
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(out ?? { ok: true }))
      } catch (e) {
        res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: (e as Error)?.message ?? 'lỗi' }))
      }
    })
    await new Promise<void>((r) => server.listen(port, '127.0.0.1', () => r()))
    return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => new Promise((r) => server.close(() => r())) }
  }
}
