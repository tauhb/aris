import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'

export interface ZbSent { method: string; chatId: string; text?: string; photo?: string; voice?: string; caption?: string }
export interface FakeZaloBot {
  /** Gốc Zalo Bot API giả, đặt vào ARIS_ZALO_BOT_API_URL. */
  url: string; token: string; id: string; name: string
  sent: ZbSent[]; webhook: { url: string; secret: string } | null
  /** Lỗi cho `times` lần gọi send* kế tiếp (mặc định 1). */
  failNext(f: { status: number; times?: number }): void
  /** Gửi một update vào webhook đã đặt, kèm header secret (secret sai thì truyền `secret`). Trả mã HTTP của aris. */
  push(update: Record<string, unknown>, o?: { secret?: string }): Promise<number>
  dm(p: { chatId: string; name: string; text: string; messageId?: string }): Promise<number>
  groupMsg(p: { chatId: string; fromId: string; name: string; text: string; mention?: boolean; messageId?: string }): Promise<number>
  /** Tải link tệp tạm như máy chủ Zalo (fetch thật, đi qua route công khai của aris). */
  fetchLink(url: string): Promise<{ status: number; type: string | null; body: Buffer }>
  close(): Promise<void>
}

const read = (req: IncomingMessage) => new Promise<Buffer>((r) => { const cs: Buffer[] = []; req.on('data', (c: Buffer) => cs.push(c)); req.on('end', () => r(Buffer.concat(cs))) })

const msgUpdate = (p: { chatId: string; group: boolean; fromId: string; name: string; text: string; messageId: string }) => ({
  ok: true,
  result: { event_name: 'message.text.received', message: { message_id: p.messageId, date: Date.now(), text: p.text,
    chat: { id: p.chatId, chat_type: p.group ? 'GROUP' : 'PRIVATE' }, from: { id: p.fromId, display_name: p.name, is_bot: false } } },
})

/** CHỈ DÙNG CHO TEST: không kiểm chặt như Zalo Bot Platform thật (không giới hạn kích thước, không kiểm URL ảnh).
 * Zalo Bot API giả (http, 127.0.0.1): `POST /bot<token>/<method>` JSON — getMe, setWebhook, deleteWebhook, sendMessage, sendPhoto, sendVoice. Token sai: 401.
 * Header secret (`x-bot-api-secret-token`) và dạng update theo tài liệu Zalo Bot Platform; kiểm lại khi kiểm thật (Task 10).
 * Điều khiển cho e2e: `/_ctl/dm|group|sent|fail`. */
export async function startFakeZaloBot(o: { token?: string; id?: string; name?: string } = {}): Promise<FakeZaloBot> {
  const token = o.token ?? '5100000001:zalo-bot-gia-e2e-token-khong-dung-that'
  const id = o.id ?? '5100000001'
  const name = o.name ?? 'Shop An Phát Bot'
  const sent: ZbSent[] = []
  let webhook: { url: string; secret: string } | null = null, nextId = 1000, msgId = 1
  const fails: Array<{ status: number }> = []
  let api: FakeZaloBot
  const server = createServer(async (req, res) => {
    const raw = await read(req)
    const json = (status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)) }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const parse = (): any => { try { return raw.length ? JSON.parse(raw.toString('utf8')) : {} } catch { return null } }
    const path = (req.url ?? '').split('?')[0]!
    const ctl = /^\/_ctl\/(\w+)$/.exec(path)
    if (ctl) {
      const b = parse()
      if (!b) return json(400, { ok: false, error_code: 400, description: 'Bad Request' })
      if (ctl[1] === 'sent') return json(200, sent)
      if (ctl[1] === 'fail') { api.failNext(b); return json(200, { ok: true }) }
      if (ctl[1] === 'dm') return json(200, { status: await api.dm(b) })
      if (ctl[1] === 'group') return json(200, { status: await api.groupMsg(b) })
      return json(404, {})
    }
    const m = /^\/bot([^/]+)\/(\w+)$/.exec(path)
    if (!m || m[1] !== token) return json(401, { ok: false, error_code: 401, description: 'Unauthorized' })
    const method = m[2]!
    const body = parse() as Record<string, unknown> | null
    if (!body) return json(400, { ok: false, error_code: 400, description: 'Bad Request' })
    const ok = (result: unknown) => json(200, { ok: true, result })
    if (method === 'getMe') return ok({ id, account_name: 'anphat_bot', display_name: name })
    if (method === 'setWebhook') { webhook = { url: String(body.url), secret: String(body.secret_token ?? '') }; return ok(true) }
    if (method === 'deleteWebhook') { webhook = null; return ok(true) }
    if (/^send(Message|Photo|Voice)$/.test(method)) {
      const f = fails.shift()
      if (f) return json(f.status, { ok: false, error_code: f.status, description: 'Error' })
      const s = (k: string) => (typeof body[k] === 'string' ? { [k]: body[k] as string } : {})
      sent.push({ method, chatId: String(body.chat_id), ...s('text'), ...s('photo'), ...s('voice'), ...s('caption') })
      return ok({ message_id: nextId++ })
    }
    json(404, { ok: false, error_code: 404, description: 'Not Found' })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const push = async (update: Record<string, unknown>, p: { secret?: string } = {}) => {
    if (!webhook) throw new Error('chưa có webhook')
    const r = await fetch(webhook.url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-bot-api-secret-token': p.secret ?? webhook.secret }, body: JSON.stringify(update) })
    return r.status
  }
  api = {
    url, token, id, name, sent, get webhook() { return webhook },
    failNext: (f) => { for (let i = 0; i < (f.times ?? 1); i++) fails.push({ status: f.status }) },
    push,
    dm: (p) => push(msgUpdate({ chatId: p.chatId, group: false, fromId: p.chatId, name: p.name, text: p.text, messageId: p.messageId ?? `m${msgId++}` })),
    groupMsg: (p) => push(msgUpdate({ chatId: p.chatId, group: true, fromId: p.fromId, name: p.name, text: p.mention ? `@${name} ${p.text}` : p.text, messageId: p.messageId ?? `m${msgId++}` })),
    fetchLink: async (u) => { const r = await fetch(u); return { status: r.status, type: r.headers.get('content-type'), body: Buffer.from(await r.arrayBuffer()) } },
    close: () => new Promise((r) => server.close(() => r())),
  }
  return api
}
