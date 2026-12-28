import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'

/** Cùng dạng `SocketLike` của apps/channels (testkit không import ngược từ app). */
export interface FakeSlackSocket {
  send(data: string): void
  close(): void
  onmessage: ((ev: { data: string }) => void) | null
  onclose: (() => void) | null
  onopen: (() => void) | null
  onerror: (() => void) | null
}
export interface FakeSlackTransport { socket(url: string): FakeSlackSocket }
export interface SlackPosted { method: string; channel: string; text?: string; blocks?: unknown; ts: string; user?: string }
export interface FakeSlackUser { name: string; email?: string; /** Mặc định true khi có email. */ emailConfirmed?: boolean
  /** Workspace của người (mặc định workspace của bot). */ teamId?: string; deleted?: boolean; isBot?: boolean; restricted?: boolean; stranger?: boolean }
export interface FakeSlack {
  /** Gốc Web API giả (thay cho https://slack.com/api), đặt vào ARIS_SLACK_API_URL. */
  url: string; botToken: string; appToken: string; teamId: string; botUserId: string
  /** Socket Mode trong bộ nhớ: `socket(url)` chỉ nhận URL do `apps.connections.open` trả. */
  transport: FakeSlackTransport
  users: Map<string, FakeSlackUser>
  /** Tên kênh theo mã (conversations.info); kênh không có ở đây: channel_not_found. */
  chans: Map<string, string>
  /** chat.postMessage, chat.update, chat.postEphemeral, files.completeUploadExternal (ts = file_id). */
  posted: SlackPosted[]
  /** envelope_id aris đã ack. */
  acks: string[]
  /** Số lần apps.connections.open thành công. */
  opens: number
  /** Kênh riêng (D…) của tin `dm` gần nhất. */
  lastDmChannel: string
  /** Bytes đã tải lên qua upload_url, theo file_id. */
  uploads: Map<string, Buffer>
  /** Lỗi cho `times` lần gọi Web API kế tiếp (mặc định 1). `ratelimited` → HTTP 429 + Retry-After (giây). */
  failNext(f: { error: string; times?: number; retryAfter?: number }): void
  /** `team`: workspace của người gửi (Slack Connect: khác workspace bot). */
  dm(p: { user: string; text: string; channel?: string; ts?: string; team?: string }): void
  channelMsg(p: { channel: string; user: string; text: string; mention?: boolean; ts?: string; team?: string }): void
  /** Bot khác trong kênh (app mới: user + bot_id; app cũ: chỉ bot_id với subtype bot_message). */
  botMsg(p: { channel: string; botId: string; user?: string; text: string; ts?: string }): void
  click(p: { user: string; channel: string; messageTs: string; value: string; team?: string }): void
  /** Thả (added) hoặc gỡ cảm xúc lên tin `ts` (reaction_added/reaction_removed, item.type message). */
  reaction(p: { user: string; channel: string; ts: string; reaction: string; added: boolean; team?: string; eventId?: string }): void
  /** Quyền đã cấp mà auth.test báo qua header x-oauth-scopes; null: không gửi header. */
  scopes: string[] | null
  /** Slack xoay socket: gửi envelope `disconnect` (lý do mặc định refresh_requested). */
  rotate(reason?: string): void
  /** Socket mới không gửi `hello` (giả treo lúc bắt tay). */
  holdHello: boolean
  /** Mất socket (mạng): gọi onclose của socket đang mở. */
  drop(): void
  close(): Promise<void>
}

const read = (req: IncomingMessage) => new Promise<Buffer>((r) => { const cs: Buffer[] = []; req.on('data', (c: Buffer) => cs.push(c)); req.on('end', () => r(Buffer.concat(cs))) })

/**
 * CHỈ DÙNG CHO TEST: không kiểm chặt như Slack thật (không giới hạn kích thước, không kiểm scope, không kiểm kênh có tồn tại).
 * Web API giả (http, 127.0.0.1): `POST /api/<method>` với `Authorization: Bearer <token>`, thân JSON hoặc form. Token sai → `{ ok: false, error: 'invalid_auth' }`.
 * Socket Mode: `transport.socket(url)` trả socket trong bộ nhớ (onopen rồi `hello`); envelope đẩy vào socket mở gần nhất.
 * Dạng envelope/payload theo tài liệu Slack (events_api, interactive block_actions, disconnect); kiểm lại khi kiểm thật (Task 10).
 * Điều khiển cho e2e: `/_ctl/dm|channel|click|posted|user|fail|drop`.
 */
export async function startFakeSlack(o: { port?: number; botToken?: string; appToken?: string } = {}): Promise<FakeSlack> {
  const botToken = o.botToken ?? 'xoxb-1000000001-gia-e2e-khong-dung-that'
  const appToken = o.appToken ?? 'xapp-1-A0000000001-gia-e2e-khong-dung-that'
  const teamId = 'T0ANPHAT1', botUserId = 'U0ARISBOT'
  const users = new Map<string, FakeSlackUser>()
  const chans = new Map<string, string>()
  const posted: SlackPosted[] = []
  const acks: string[] = []
  const uploads = new Map<string, Buffer>()
  const fails: Array<{ error: string; retryAfter?: number }> = []
  const urls = new Set<string>()
  const sockets: Array<FakeSlackSocket & { closed: boolean }> = []
  const dmChannels = new Map<string, string>()
  let seq = 1, sec = 1_700_000_000, env = 1
  const nextTs = () => `${sec++}.${String(seq++).padStart(6, '0')}`
  let api: FakeSlack

  const live = () => [...sockets].reverse().find((s) => !s.closed) ?? null
  const push = (e: Record<string, unknown>) => {
    const s = live()
    if (!s) throw new Error('fake-slack: chưa có socket mở')
    const data = JSON.stringify(e)
    setImmediate(() => { if (!s.closed) s.onmessage?.({ data }) })
  }
  const envelope = (type: string, payload: Record<string, unknown>) => push({ envelope_id: `env-${env++}`, type, payload, accepts_response_payload: false })
  const event = (ev: Record<string, unknown>, eventId?: string) => envelope('events_api', { team_id: teamId, api_app_id: 'A0ARIS', type: 'event_callback', ...(eventId ? { event_id: eventId } : {}), event: ev })

  const server = createServer(async (req, res) => {
    const raw = await read(req)
    const json = (status: number, body: unknown, headers: Record<string, string> = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(body)) }
    const path = (req.url ?? '').split('?')[0]!
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const parse = (): any => {
      if (!raw.length) return {}
      if (String(req.headers['content-type'] ?? '').includes('application/x-www-form-urlencoded')) return Object.fromEntries(new URLSearchParams(raw.toString('utf8')))
      try { return JSON.parse(raw.toString('utf8')) } catch { return null }
    }
    const ctl = /^\/_ctl\/(\w+)$/.exec(path)
    if (ctl) {
      const b = parse()
      if (!b) return json(400, { ok: false })
      try {
        if (ctl[1] === 'posted') return json(200, posted)
        if (ctl[1] === 'dm') { api.dm(b); return json(200, { ok: true, channel: api.lastDmChannel }) }
        if (ctl[1] === 'channel') { api.channelMsg(b); return json(200, { ok: true }) }
        if (ctl[1] === 'botmsg') { api.botMsg(b); return json(200, { ok: true }) }
        if (ctl[1] === 'chan') { api.chans.set(String(b.id), String(b.name)); return json(200, { ok: true }) }
        if (ctl[1] === 'reaction') { api.reaction(b); return json(200, { ok: true }) }
        if (ctl[1] === 'click') { api.click(b); return json(200, { ok: true }) }
        if (ctl[1] === 'user') { users.set(String(b.id), { name: String(b.name), ...(b.email ? { email: String(b.email) } : {}), ...(b.emailConfirmed === false ? { emailConfirmed: false } : {}) }); return json(200, { ok: true }) }
        if (ctl[1] === 'fail') { api.failNext(b); return json(200, { ok: true }) }
        if (ctl[1] === 'drop') { api.drop(); return json(200, { ok: true }) }
      } catch (e) { return json(409, { ok: false, error: (e as Error).message }) }
      return json(404, {})
    }
    const up = /^\/upload\/([\w-]+)$/.exec(path)
    if (up && req.method === 'POST') { uploads.set(up[1]!, raw); res.writeHead(200, { 'content-type': 'text/plain' }); res.end('OK'); return }
    const m = /^\/api\/([\w.]+)$/.exec(path)
    if (!m) return json(404, { ok: false, error: 'unknown_method' })
    const method = m[1]!
    const token = /^Bearer (.+)$/.exec(String(req.headers.authorization ?? ''))?.[1] ?? ''
    const f = fails.shift()
    if (f) {
      if (f.error === 'ratelimited') return json(429, { ok: false, error: 'ratelimited' }, { 'retry-after': String(f.retryAfter ?? 30) })
      return json(200, { ok: false, error: f.error })
    }
    const b = parse() as Record<string, unknown> | null
    if (!b) return json(200, { ok: false, error: 'invalid_json' })
    const ok = (body: Record<string, unknown> = {}, headers: Record<string, string> = {}) => json(200, { ok: true, ...body }, headers)
    if (method === 'apps.connections.open') {
      if (token === botToken) return json(200, { ok: false, error: 'not_allowed_token_type' })
      if (token !== appToken) return json(200, { ok: false, error: 'invalid_auth' })
      const url = `fake-slack://${seq++}`
      urls.add(url)
      api.opens++
      return ok({ url })
    }
    if (token === appToken) return json(200, { ok: false, error: 'not_allowed_token_type' })
    if (token !== botToken) return json(200, { ok: false, error: 'invalid_auth' })
    const s = (k: string) => (typeof b[k] === 'string' ? (b[k] as string) : undefined)
    switch (method) {
      case 'auth.test': return ok({ url: 'https://anphat.slack.com/', team: 'An Phát Team', user: 'aris', team_id: teamId, user_id: botUserId, bot_id: 'B0ARIS' }, api.scopes ? { 'x-oauth-scopes': api.scopes.join(',') } : {})
      case 'users.info': {
        const id = s('user') ?? ''
        const u = users.get(id)
        if (!u) return json(200, { ok: false, error: 'user_not_found' })
        return ok({ user: { id, team_id: u.teamId ?? teamId, name: u.name.toLowerCase(), real_name: u.name, is_bot: u.isBot === true, deleted: u.deleted === true,
          is_restricted: u.restricted === true, is_ultra_restricted: false, ...(u.stranger ? { is_stranger: true } : {}),
          ...(u.email ? { is_email_confirmed: u.emailConfirmed !== false } : {}),
          profile: { display_name: u.name, real_name: u.name, ...(u.email ? { email: u.email } : {}) } } })
      }
      case 'conversations.info': {
        const id = s('channel') ?? ''
        const n = chans.get(id)
        return n ? ok({ channel: { id, name: n } }) : json(200, { ok: false, error: 'channel_not_found' })
      }
      case 'chat.postMessage': {
        const ts = nextTs()
        posted.push({ method, channel: s('channel') ?? '', ...(s('text') !== undefined ? { text: s('text')! } : {}), ...(b.blocks ? { blocks: b.blocks } : {}), ts })
        return ok({ channel: s('channel'), ts })
      }
      case 'chat.update': {
        const ts = s('ts') ?? ''
        posted.push({ method, channel: s('channel') ?? '', ...(s('text') !== undefined ? { text: s('text')! } : {}), ...(b.blocks ? { blocks: b.blocks } : {}), ts })
        return ok({ channel: s('channel'), ts })
      }
      case 'chat.postEphemeral': {
        const ts = nextTs()
        posted.push({ method, channel: s('channel') ?? '', text: s('text') ?? '', ts, user: s('user') ?? '' })
        return ok({ message_ts: ts })
      }
      case 'files.getUploadURLExternal': {
        const id = `F${seq++}`
        return ok({ upload_url: `${origin}/upload/${id}`, file_id: id })
      }
      case 'files.completeUploadExternal': {
        const files = (typeof b.files === 'string' ? JSON.parse(b.files) : b.files) as Array<{ id: string; title?: string }> | undefined
        const id = files?.[0]?.id ?? ''
        if (!uploads.has(id)) return json(200, { ok: false, error: 'file_not_found' })
        posted.push({ method, channel: s('channel_id') ?? '', ...(s('initial_comment') ? { text: s('initial_comment')! } : {}), ts: id })
        return ok({ files: [{ id, title: files?.[0]?.title }] })
      }
    }
    return json(200, { ok: false, error: 'unknown_method' })
  })
  await new Promise<void>((r) => server.listen(o.port ?? 0, '127.0.0.1', () => r()))
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

  const transport: FakeSlackTransport = {
    socket(url) {
      if (!urls.delete(url)) throw new Error('fake-slack: URL socket không do apps.connections.open trả')
      const sock: FakeSlackSocket & { closed: boolean } = {
        closed: false, onmessage: null, onclose: null, onopen: null, onerror: null,
        send(data) {
          if (sock.closed) return
          try { const j = JSON.parse(data) as { envelope_id?: string }; if (j.envelope_id) acks.push(j.envelope_id) } catch { /* bỏ */ }
        },
        // Như WebSocket thật: đóng thì onclose tới sau (bất đồng bộ).
        close() { if (sock.closed) return; sock.closed = true; setImmediate(() => sock.onclose?.()) },
      }
      sockets.push(sock)
      setImmediate(() => { if (sock.closed) return; sock.onopen?.(); if (!api.holdHello) sock.onmessage?.({ data: JSON.stringify({ type: 'hello', num_connections: 1, connection_info: { app_id: 'A0ARIS' } }) }) })
      return sock
    },
  }

  api = {
    url: `${origin}/api`, botToken, appToken, teamId, botUserId, transport, users, chans, posted, acks, opens: 0, lastDmChannel: '', uploads,
    failNext: (f) => { for (let i = 0; i < (f.times ?? 1); i++) fails.push({ error: f.error, ...(f.retryAfter !== undefined ? { retryAfter: f.retryAfter } : {}) }) },
    dm(p) {
      const channel = p.channel ?? dmChannels.get(p.user) ?? `D${String(dmChannels.size + 1).padStart(8, '0')}`
      dmChannels.set(p.user, channel)
      api.lastDmChannel = channel
      event({ type: 'message', channel, channel_type: 'im', user: p.user, text: p.text, ts: p.ts ?? nextTs(), ...(p.team ? { user_team: p.team } : {}) })
    },
    channelMsg(p) {
      const ts = p.ts ?? nextTs()
      const text = p.mention ? `<@${botUserId}> ${p.text}` : p.text
      const team = p.team ? { user_team: p.team } : {}
      event({ type: 'message', channel: p.channel, channel_type: 'channel', user: p.user, text, ts, ...team })
      // Như Slack thật: tin nhắc bot trong kênh tới hai lần (message và app_mention, cùng ts).
      if (p.mention) event({ type: 'app_mention', channel: p.channel, user: p.user, text, ts, ...team })
    },
    botMsg(p) {
      event({ type: 'message', channel: p.channel, channel_type: 'channel', text: p.text, ts: p.ts ?? nextTs(), bot_id: p.botId, ...(p.user ? { user: p.user } : { subtype: 'bot_message' }) })
    },
    click(p) {
      envelope('interactive', {
        type: 'block_actions', api_app_id: 'A0ARIS', team: { id: teamId }, user: { id: p.user, name: users.get(p.user)?.name ?? p.user, team_id: p.team ?? teamId }, channel: { id: p.channel },
        container: { type: 'message', message_ts: p.messageTs, channel_id: p.channel }, actions: [{ type: 'button', action_id: 'aris_btn', value: p.value, action_ts: nextTs() }],
      })
    },
    reaction(p) {
      event({ type: p.added ? 'reaction_added' : 'reaction_removed', user: p.user, reaction: p.reaction, item: { type: 'message', channel: p.channel, ts: p.ts }, item_user: botUserId, event_ts: nextTs(), ...(p.team ? { user_team: p.team } : {}) }, p.eventId ?? `Ev${seq++}`)
    },
    scopes: ['chat:write', 'im:history', 'reactions:read'],
    rotate(reason = 'refresh_requested') { push({ type: 'disconnect', reason, debug_info: { host: 'fake' } }) },
    holdHello: false,
    drop() { const s = live(); if (!s) throw new Error('fake-slack: chưa có socket mở'); s.closed = true; setImmediate(() => s.onclose?.()) },
    close: () => new Promise((r) => { for (const s of sockets) s.closed = true; server.close(() => r()) }),
  }
  return api
}
