import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'

export interface TgBotSpec { token: string; username: string; name: string; id: number; /** Privacy mode (BotFather): chỉ nhận tin nhắc bot, trả lời tin của bot hoặc lệnh. Mặc định tắt. */ privacy?: boolean }
export interface TgSent { method: string; chatId: string; text?: string; fileName?: string; /** Bot gửi (chỉ ghi cho bot thêm bằng addBot). */ bot?: string }
export interface FakeTelegram {
  /** Gốc Bot API giả, đặt vào ARIS_TELEGRAM_API_URL. */
  url: string; token: string; username: string
  sent: TgSent[]; left: string[]; allowedUpdates: string[] | null; webhook: { url: string; secret: string } | null; deleted: number
  /** Lỗi cho `times` lần gọi send* kế tiếp (mặc định 1). */
  failNext(f: { status: number; description?: string; retryAfter?: number; times?: number }): void
  /** Gửi một update vào webhook đã đặt, kèm header secret (secret sai thì truyền `secret`). Trả mã HTTP của aris. */
  push(update: Record<string, unknown>, o?: { secret?: string }): Promise<number>
  dm(p: { chatId: number; name: string; text: string; messageId?: number }): Promise<number>
  groupMsg(p: { chatId: number; title: string; fromId: number; name: string; text: string; mention?: boolean; replyToBot?: boolean; messageId?: number }): Promise<number>
  addToGroup(p: { chatId: number; title: string }): Promise<number>
  /** GĐ 6E3: thêm bot cùng máy giả (cùng địa chỉ API, khác token). */
  addBot(b: TgBotSpec): void
  setPrivacy(username: string, on: boolean): void
  addBotToGroup(username: string, p: { chatId: number; title: string }): Promise<number>
  /** Một tin trong nhóm tới mọi bot đang ở nhóm, cùng message_id (như Telegram); privacy lọc theo từng bot. Trả mã HTTP theo username. */
  groupMsgAll(p: { chatId: number; title: string; fromId: number; name: string; text: string; mentions?: string[]; replyTo?: string; messageId?: number }): Promise<Record<string, number>>
  /** Phục vụ một tệp tại `${url}${path}` (GET, vd '/voice/v1.ogg'); getFile giả trả file_path = file_id (vd 'voice/v1.ogg') và `/file/bot<token>/<file_path>` đọc cùng kho này. */
  serveFile(path: string, data: Buffer, mime: string): void
  close(): Promise<void>
}

const read = (req: IncomingMessage) => new Promise<Buffer>((r) => { const cs: Buffer[] = []; req.on('data', (c: Buffer) => cs.push(c)); req.on('end', () => r(Buffer.concat(cs))) })

/** CHỈ DÙNG CHO TEST: không kiểm chặt như Telegram thật (không giới hạn kích thước, không kiểm token đúng định dạng).
 * Telegram Bot API giả (http, 127.0.0.1): getMe, setWebhook, deleteWebhook, sendMessage, sendPhoto/sendAudio/sendDocument (multipart), leaveChat. Token sai: 401. */
export async function startFakeTelegram(o: { token?: string; username?: string; name?: string } = {}): Promise<FakeTelegram> {
  const token = o.token ?? '7000000001:AAE-gia-e2e-token-khong-dung-that-0001'
  const username = o.username ?? 'shop_anphat_bot'
  const sent: TgSent[] = [], left: string[] = []
  let deleted = 0, nextId = 1000, updateId = 1, msgId = 1
  interface Bot extends TgBotSpec { webhook: { url: string; secret: string } | null; allowedUpdates: string[] | null }
  const bots = new Map<string, Bot>([[token, { token, username, name: o.name ?? 'Shop An Phát', id: 7000000001, privacy: false, webhook: null, allowedUpdates: null }]])
  const byName = (u: string) => [...bots.values()].find((b) => b.username === u.replace(/^@/, ''))
  const groups = new Map<number, Set<string>>()
  const join = (chatId: number, u: string) => { const g = groups.get(chatId) ?? new Set<string>(); g.add(u); groups.set(chatId, g) }
  const fails: Array<{ status: number; description?: string; retryAfter?: number }> = []
  const files = new Map<string, { data: Buffer; mime: string }>()
  let api: FakeTelegram
  const server = createServer(async (req, res) => {
    const raw = await read(req)
    const json = (status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)) }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const parse = (): any => { try { return raw.length ? JSON.parse(raw.toString('utf8')) : {} } catch { return null } }
    // Điều khiển cho e2e (test chạy ở tiến trình khác global-setup): /_ctl/dm|group|add|fail|sent|left.
    const ctl = /^\/_ctl\/(\w+)$/.exec((req.url ?? '').split('?')[0]!)
    if (ctl) {
      const b = parse()
      if (!b) return json(400, { ok: false, error_code: 400, description: 'Bad Request: invalid JSON' })
      if (ctl[1] === 'sent') return json(200, sent)
      if (ctl[1] === 'left') return json(200, left)
      if (ctl[1] === 'fail') { api.failNext(b); return json(200, { ok: true }) }
      if (ctl[1] === 'dm') return json(200, { status: await api.dm(b) })
      if (ctl[1] === 'group') return json(200, { status: await api.groupMsg(b) })
      if (ctl[1] === 'add') return json(200, { status: await api.addToGroup(b) })
      if (ctl[1] === 'bot') { api.addBot(b); return json(200, { ok: true }) }
      if (ctl[1] === 'botJoin') return json(200, { status: await api.addBotToGroup(b.username, b) })
      if (ctl[1] === 'groupAll') return json(200, { status: await api.groupMsgAll(b) })
      if (ctl[1] === 'privacy') { api.setPrivacy(b.username, !!b.on); return json(200, { ok: true }) }
      return json(404, {})
    }
    // Tải tệp: `/file/bot<token>/<file_path>` (như Telegram thật) hoặc đường dẫn trực tiếp đã serveFile.
    if (req.method === 'GET') {
      const p = (req.url ?? '').split('?')[0]!
      const viaBot = /^\/file\/bot([^/]+)(\/.+)$/.exec(p)
      const f = viaBot ? (bots.has(viaBot[1]!) ? files.get(viaBot[2]!) : undefined) : files.get(p)
      if (!f) { res.writeHead(404); return void res.end() }
      res.writeHead(200, { 'content-type': f.mime }); return void res.end(f.data)
    }
    const m = /^\/bot([^/]+)\/(\w+)$/.exec((req.url ?? '').split('?')[0]!)
    if (!m || !bots.has(m[1]!)) return json(401, { ok: false, error_code: 401, description: 'Unauthorized' })
    const me = bots.get(m[1]!)!
    const method = m[2]!
    const ct = req.headers['content-type'] ?? ''
    let body: Record<string, unknown> = {}
    let fileName: string | undefined
    if (ct.startsWith('multipart/form-data')) {
      const form = await new Request('http://x', { method: 'POST', headers: { 'content-type': ct }, body: new Uint8Array(raw) }).formData()
      for (const [k, v] of form) { if (typeof v === 'string') body[k] = v; else fileName = v.name }
    } else {
      const b = parse()
      if (!b) return json(400, { ok: false, error_code: 400, description: 'Bad Request: invalid JSON' })
      body = b
    }
    const ok = (result: unknown) => json(200, { ok: true, result })
    if (method === 'getMe') return ok({ id: me.id, is_bot: true, first_name: me.name, username: me.username })
    if (method === 'setWebhook') { me.webhook = { url: String(body.url), secret: String(body.secret_token ?? '') }; me.allowedUpdates = Array.isArray(body.allowed_updates) ? body.allowed_updates.map(String) : null; return ok(true) }
    if (method === 'deleteWebhook') { me.webhook = null; deleted++; return ok(true) }
    if (method === 'getFile') return ok({ file_id: String(body.file_id), file_path: String(body.file_id) })
    if (method === 'leaveChat') { left.push(String(body.chat_id)); return ok(true) }
    if (/^send(Message|Photo|Audio|Document)$/.test(method)) {
      const f = fails.shift()
      if (f) return json(f.status, { ok: false, error_code: f.status, description: f.description ?? 'Error', ...(f.retryAfter ? { parameters: { retry_after: f.retryAfter } } : {}) })
      sent.push({ method, chatId: String(body.chat_id), ...(typeof body.text === 'string' ? { text: body.text } : {}), ...(fileName ? { fileName } : {}), ...(me.token !== token ? { bot: me.username } : {}) })
      return ok({ message_id: nextId++ })
    }
    json(404, { ok: false, error_code: 404, description: 'Not Found' })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const pushTo = async (bot: Bot, update: Record<string, unknown>, secret?: string) => {
    if (!bot.webhook) throw new Error(bot.token === token ? 'chưa có webhook' : `chưa có webhook cho @${bot.username}`)
    const r = await fetch(bot.webhook.url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': secret ?? bot.webhook.secret }, body: JSON.stringify({ update_id: updateId++, ...update }) })
    return r.status
  }
  const push = (update: Record<string, unknown>, p: { secret?: string } = {}) => pushTo(bots.get(token)!, update, p.secret)
  const now = () => Math.floor(Date.now() / 1000)
  api = {
    url, token, username, sent, left, get webhook() { return bots.get(token)!.webhook }, get allowedUpdates() { return bots.get(token)!.allowedUpdates }, get deleted() { return deleted },
    failNext: (f) => { for (let i = 0; i < (f.times ?? 1); i++) fails.push(f) },
    push,
    dm: (p) => push({ message: { message_id: p.messageId ?? msgId++, date: now(), chat: { id: p.chatId, type: 'private', first_name: p.name }, from: { id: p.chatId, is_bot: false, first_name: p.name }, text: p.text } }),
    groupMsg: (p) => {
      const text = p.mention ? `@${username} ${p.text}` : p.text
      return push({ message: {
        message_id: p.messageId ?? msgId++, date: now(), chat: { id: p.chatId, type: 'supergroup', title: p.title }, from: { id: p.fromId, is_bot: false, first_name: p.name }, text,
        ...(p.mention ? { entities: [{ type: 'mention', offset: 0, length: username.length + 1 }] } : {}),
        ...(p.replyToBot ? { reply_to_message: { message_id: 1, date: now(), chat: { id: p.chatId, type: 'supergroup' }, from: { id: 7000000001, is_bot: true, first_name: 'Shop', username }, text: 'tin cũ' } } : {}),
      } })
    },
    addToGroup: (p) => { join(p.chatId, username); return push({ my_chat_member: { chat: { id: p.chatId, type: 'supergroup', title: p.title }, from: { id: 1, is_bot: false, first_name: 'Lan' }, date: now(),
      old_chat_member: { status: 'left', user: { id: 7000000001, is_bot: true } }, new_chat_member: { status: 'member', user: { id: 7000000001, is_bot: true } } } }) },
    addBot: (b) => { bots.set(b.token, { privacy: false, ...b, webhook: null, allowedUpdates: null }) },
    setPrivacy: (u, on) => { const b = byName(u); if (b) b.privacy = on },
    addBotToGroup: async (u, p) => {
      const b = byName(u)
      if (!b) throw new Error(`không có bot @${u}`)
      join(p.chatId, b.username)
      return pushTo(b, { my_chat_member: { chat: { id: p.chatId, type: 'supergroup', title: p.title }, from: { id: 1, is_bot: false, first_name: 'Lan' }, date: now(),
        old_chat_member: { status: 'left', user: { id: b.id, is_bot: true } }, new_chat_member: { status: 'member', user: { id: b.id, is_bot: true } } } })
    },
    groupMsgAll: async (p) => {
      const id = p.messageId ?? msgId++
      const mentions = (p.mentions ?? []).map((u) => `@${u.replace(/^@/, '')}`)
      const text = [...mentions, p.text].join(' ')
      let at = 0
      const entities = mentions.map((m) => { const e = { type: 'mention', offset: at, length: m.length }; at += m.length + 1; return e })
      const reply = p.replyTo ? byName(p.replyTo) : undefined
      const message = { message_id: id, date: now(), chat: { id: p.chatId, type: 'supergroup', title: p.title }, from: { id: p.fromId, is_bot: false, first_name: p.name }, text,
        ...(entities.length ? { entities } : {}),
        ...(reply ? { reply_to_message: { message_id: 1, date: now(), chat: { id: p.chatId, type: 'supergroup' }, from: { id: reply.id, is_bot: true, first_name: reply.name, username: reply.username }, text: 'tin cũ' } } : {}) }
      const out: Record<string, number> = {}
      for (const u of groups.get(p.chatId) ?? []) {
        const b = byName(u)!
        // Privacy mode: chỉ tin nhắc bot này hoặc trả lời tin của bot này.
        if (b.privacy && !mentions.includes(`@${b.username}`) && reply?.username !== b.username) continue
        if (b.webhook) out[b.username] = await pushTo(b, { message })
      }
      return out
    },
    serveFile: (path, data, mime) => { files.set(path, { data, mime }) },
    close: () => new Promise((r) => server.close(() => r())),
  }
  return api
}
