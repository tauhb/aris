import type { InboundEvent, InboundSink } from '../adapters/types.ts'
import type { LiveClose } from '../live/hub.ts'
import { SLACK_AUTH, SlackError, type SlackApi } from './api.ts'
import { mdFit } from './blocks.ts'

export interface SocketLike {
  send(data: string): void
  close(): void
  onmessage: ((ev: { data: string }) => void) | null
  onclose: (() => void) | null
  onopen: (() => void) | null
  onerror: (() => void) | null
}
export interface SlackTransport { socket(url: string): SocketLike }
/** WebSocket có sẵn của Node. Chỉ mở URL wss:// (URL do `apps.connections.open` trả, dạng wss://wss-primary.slack.com/...). */
export const nodeSlackTransport: SlackTransport = {
  socket(url) {
    if (!url.startsWith('wss://')) throw new SlackError('bad_socket_url')
    return new globalThis.WebSocket(url) as unknown as SocketLike
  },
}

const SEEN_MAX = 500
const NAME_TTL_MS = 3_600_000
const NAME_MAX = 1000
/** Tin hệ thống/sửa/xoá/bot: không phải tin người nhắn. */
const IGNORED_SUBTYPES = new Set(['message_changed', 'message_deleted', 'message_replied', 'channel_join', 'channel_leave', 'group_join', 'group_leave',
  'channel_topic', 'channel_purpose', 'channel_name', 'thread_broadcast', 'pinned_item', 'unpinned_item', 'me_message', 'ekm_access_denied'])
/** Giá trị nút aris: `<id channel_message>|<lựa chọn>`. */
const BUTTON_VALUE = /^[A-Za-z0-9_-]{1,64}\|[a-z0-9_-]{1,32}$/
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

interface SlackEvent {
  type?: string; subtype?: string; channel?: string; channel_type?: string; user?: string; bot_id?: string; text?: string; ts?: string; thread_ts?: string
  reaction?: string; item?: { type?: string; channel?: string; ts?: string }; item_user?: string; event_ts?: string
}

/** Chữ Slack → chữ thường: bỏ nhắc bot, `<@U…>` → `@U…`, link/kênh về chữ đọc được, thực thể HTML về ký tự. */
function cleanText(raw: string, botUserId: string): string {
  let t = raw
  if (botUserId) t = t.replace(new RegExp(`<@${esc(botUserId)}(\\|[^>]*)?>`, 'g'), ' ')
  return t
    .replace(/<@([A-Z0-9]+)(\|[^>]*)?>/g, '@$1')
    .replace(/<#([A-Z0-9]+)\|([^>]*)>/g, (_m, id: string, name: string) => `#${name || id}`)
    .replace(/<!(here|channel|everyone)(\|[^>]*)?>/g, '@$1')
    .replace(/<((?:https?|mailto):[^|>]+)\|([^>]+)>/g, (_m, url: string, label: string) => (label === url ? url : `${label} (${url})`))
    .replace(/<((?:https?|mailto):[^>]+)>/g, '$1')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .replace(/[ \t]{2,}/g, ' ').replace(/ *\n */g, '\n').trim()
}

/**
 * Payload `events_api` → tin vào, hoặc null. Bỏ tin của bot (bot_id, chính bot), tin hệ thống/sửa/xoá, tin trong thread Slack (ngoài phạm vi).
 * Tin `message` trong kênh có nhắc bot cũng bỏ: bản `app_mention` cùng ts mang tin đó. `from.name` là id; SlackSession điền tên thật trước khi đẩy vào sink.
 */
export function parseSlackEvent(payload: Record<string, unknown>, botUserId: string): InboundEvent | null {
  const e = payload.event as SlackEvent | undefined
  if (e && (e.type === 'reaction_added' || e.type === 'reaction_removed')) return parseSlackReaction(e, botUserId)
  if (!e || (e.type !== 'message' && e.type !== 'app_mention')) return null
  // Tin bot: app mới có cả user (bot user) lẫn bot_id; bot cũ chỉ có bot_id (subtype bot_message).
  const uid = e.user ?? e.bot_id
  if (!e.channel || !e.ts || !uid || uid === botUserId) return null
  if (e.subtype && e.subtype !== 'bot_message' && IGNORED_SUBTYPES.has(e.subtype)) return null
  if (e.thread_ts && e.thread_ts !== e.ts) return null
  const isDm = e.channel_type === 'im' || e.channel.startsWith('D')
  const automated = !!e.bot_id || e.subtype === 'bot_message'
  if (automated && isDm) return null
  const raw = typeof e.text === 'string' ? e.text : ''
  if (e.type === 'message' && !isDm && botUserId && raw.includes(`<@${botUserId}`)) return null
  const text = cleanText(raw, botUserId)
  if (!text) return null
  const sec = Number(e.ts)
  const mentions = isDm ? [] : [...raw.matchAll(/<@([A-Z0-9]+)/g)].map((x) => x[1]!)
  return { type: 'message', message: {
    thread: { kind: isDm ? 'direct' : 'group', externalId: e.channel }, from: { externalId: uid, name: uid, ...(automated ? { automated: true } : {}) },
    externalId: e.ts, text, mentionsBot: isDm || e.type === 'app_mention', at: Number.isFinite(sec) ? new Date(sec * 1000) : new Date(),
    ...(mentions.length ? { mentions } : {}),
  } }
}

/** reaction_added/reaction_removed lên tin (bỏ tệp…, bỏ reaction của chính bot). `emoji` giữ tên gốc (kể cả ::skin-tone); `from.name` là id, SlackSession điền tên thật. */
function parseSlackReaction(e: SlackEvent, botUserId: string): InboundEvent | null {
  const item = e.item
  if (!item || item.type !== 'message' || !item.channel || !item.ts || !e.user || !e.reaction || e.user === botUserId) return null
  const sec = Number(e.event_ts)
  return { type: 'reaction', platform: 'slack', thread: { kind: item.channel.startsWith('D') ? 'direct' : 'group', externalId: item.channel }, externalMessageId: item.ts, emoji: e.reaction,
    added: e.type === 'reaction_added', from: { externalId: e.user, name: e.user }, at: Number.isFinite(sec) && sec > 0 ? new Date(sec * 1000) : new Date() }
}

/** Payload `interactive` → sự kiện bấm nút aris, hoặc null (không phải block_actions, không phải nút aris, value sai định dạng). */
export function parseSlackAction(payload: Record<string, unknown>): InboundEvent | null {
  if (payload.type !== 'block_actions') return null
  const user = payload.user as { id?: string; name?: string; username?: string } | undefined
  const channel = (payload.channel as { id?: string } | undefined)?.id ?? (payload.container as { channel_id?: string } | undefined)?.channel_id
  const ts = (payload.container as { message_ts?: string } | undefined)?.message_ts ?? (payload.message as { ts?: string } | undefined)?.ts
  const a = (payload.actions as Array<{ action_id?: string; value?: string; action_ts?: string }> | undefined)?.find((x) => x?.action_id === 'aris_btn')
  if (!user?.id || !channel || !ts || !a || typeof a.value !== 'string' || !BUTTON_VALUE.test(a.value)) return null
  const sec = Number(a.action_ts)
  return { type: 'action', thread: { kind: channel.startsWith('D') ? 'direct' : 'group', externalId: channel }, from: { externalId: user.id, name: user.name || user.username || user.id },
    value: a.value, messageExternalId: ts, at: Number.isFinite(sec) ? new Date(sec * 1000) : new Date() }
}

/** Hạn chờ `hello` sau khi mở socket. */
export const SLACK_HELLO_MS = 15_000
/** Không nhận khung nào quá chừng này: coi socket đã chết im lặng, báo hub nối lại. 30 phút: workspace yên lặng không làm gọi apps.connections.open dày (Node không lộ ping/pong khung điều khiển). */
export const SLACK_STALE_MS = 30 * 60_000
/** Trần số lần Slack xoay socket trong một phút; quá thì báo hub (nối lại theo lịch). */
const ROTATE_MAX_PER_MIN = 3

/** Sự kiện/lượt bấm của workspace hoặc app khác (Slack Connect, app khác cùng socket): bỏ. Thiếu trường thì không xét. */
const differs = (v: unknown, want: string) => typeof v === 'string' && v !== '' && want !== '' && v !== want
function foreign(type: string | undefined, p: Record<string, unknown>, teamId: string, appId: string): boolean {
  if (differs(p.api_app_id, appId)) return true
  if (type === 'events_api') {
    const e = (p.event ?? {}) as { team?: unknown; user_team?: unknown; source_team?: unknown }
    return differs(p.team_id, teamId) || differs(e.user_team, teamId) || differs(e.team, teamId) || differs(e.source_team, teamId)
  }
  if (type === 'interactive') {
    const team = (p.team as { id?: unknown } | undefined)?.id, userTeam = (p.user as { team_id?: unknown } | undefined)?.team_id
    return differs(team, teamId) || differs(userTeam, teamId)
  }
  return false
}

/**
 * Một kết nối Socket Mode của một kênh: ack envelope ngay (trước khi xử lý) trên đúng socket nhận; xử lý tuần tự (điền tên rồi sink) theo kênh.
 * `disconnect` (Slack xoay socket): mở socket mới, socket cũ vẫn ack/xử lý tới khi socket mới nhận `hello` rồi mới đóng; không báo hub.
 * Báo hub `closed` (hub nối lại theo lịch): socket đóng ngoài ý muốn, mở lại lỗi (auth/mạng), không có `hello` trong 15 giây, im quá 30 phút (`stale`),
 * `disconnect` lý do `link_disabled`, xoay quá 3 lần/phút. Bỏ sự kiện của workspace/app khác. Chống trùng: envelope gửi lại, tin nhắc bot hai lần.
 */
export class SlackSession {
  private ws: SocketLike | null = null
  private pending: SocketLike | null = null
  private stopped = false
  private dead = false
  private appId = ''
  private seen: string[] = []
  private names = new Map<string, { name: Promise<string>; at: number }>()
  private chans = new Map<string, { name: Promise<string>; at: number }>()
  private queue: Promise<unknown> = Promise.resolve()
  private rotations: number[] = []
  private helloTimer: NodeJS.Timeout | null = null
  private staleTimer: NodeJS.Timeout | null = null
  constructor(private o: { app: SlackApi; bot: SlackApi; transport: SlackTransport; botUserId: string; teamId: string; sink: InboundSink; ready(): void; closed(c: LiveClose): void
    now?: () => number; helloMs?: number; staleMs?: number }) {}
  private now() { return (this.o.now ?? Date.now)() }

  /** Lấy URL socket (app token) rồi mở. Lỗi: ném SlackError (driver phân loại auth/mạng). */
  async open(): Promise<void> {
    const r = await this.o.app.call<{ url?: string }>('apps.connections.open')
    if (!r.url) throw new SlackError('no_url')
    if (this.stopped || this.dead) return
    const ws = this.o.transport.socket(r.url)
    if (this.ws) this.pending = ws; else this.ws = ws
    ws.onmessage = (ev) => { if (ws === this.ws || ws === this.pending) this.onRaw(ws, String(ev.data)) }
    ws.onclose = () => this.onClose(ws)
    ws.onerror = () => { /* onclose theo sau */ }
    this.arm('hello', this.o.helloMs ?? SLACK_HELLO_MS, () => this.fail({ kind: 'network', code: 'hello_timeout' }))
    this.arm('stale', this.o.staleMs ?? SLACK_STALE_MS, () => this.fail({ kind: 'network', code: 'stale' }))
  }

  private arm(which: 'hello' | 'stale', ms: number, fn: () => void) {
    const k = which === 'hello' ? 'helloTimer' : 'staleTimer'
    if (this[k]) clearTimeout(this[k]!)
    const t = setTimeout(fn, ms); t.unref?.()
    this[k] = t
  }
  private disarm() { for (const k of ['helloTimer', 'staleTimer'] as const) { if (this[k]) clearTimeout(this[k]!); this[k] = null } }

  private onClose(ws: SocketLike) {
    if (this.stopped || this.dead) return
    if (ws === this.pending) { this.pending = null; this.fail({ kind: 'network', code: 'rotate_failed' }); return }
    if (ws !== this.ws) return
    this.ws = null
    // Socket cũ đóng trong lúc chờ socket mới: chờ socket mới nhận hello.
    if (!this.pending) this.fail({ kind: 'network', code: 'socket_closed' })
  }

  /** Đóng mọi socket, báo hub một lần. */
  private fail(c: LiveClose) {
    if (this.stopped || this.dead) return
    this.dead = true
    this.disarm()
    for (const s of [this.ws, this.pending]) { try { s?.close() } catch { /* đã đóng */ } }
    this.ws = null; this.pending = null
    this.o.closed(c)
  }

  private onRaw(ws: SocketLike, raw: string) {
    if (this.dead) return
    this.arm('stale', this.o.staleMs ?? SLACK_STALE_MS, () => this.fail({ kind: 'network', code: 'stale' }))
    let env: { envelope_id?: string; type?: string; reason?: string; payload?: Record<string, unknown>; connection_info?: { app_id?: unknown } }
    try { env = JSON.parse(raw) } catch { return }
    if (typeof env.envelope_id === 'string') { try { ws.send(JSON.stringify({ envelope_id: env.envelope_id })) } catch { /* socket đang đóng: Slack gửi lại */ } }
    if (env.type === 'hello') { this.hello(ws, env.connection_info?.app_id); return }
    if (env.type === 'disconnect') { this.rotate(env.reason); return }
    const p = env.payload ?? {}
    if (foreign(env.type, p, this.o.teamId, this.appId)) return
    const ev = env.type === 'events_api' ? parseSlackEvent(p, this.o.botUserId) : env.type === 'interactive' ? parseSlackAction(p) : null
    if (!ev) return
    const key = ev.type === 'message' ? `m:${ev.message.thread.externalId}:${ev.message.externalId}` : ev.type === 'action' ? `a:${ev.messageExternalId}:${ev.from.externalId}:${ev.value}` : ev.type === 'reaction' ? (typeof p.event_id === 'string' && p.event_id ? `r:${p.event_id}` : '') : ''
    if (key) { if (this.seen.includes(key)) return; this.seen.push(key); if (this.seen.length > SEEN_MAX) this.seen.shift() }
    // Tuần tự theo kênh: tin sau không vượt tin trước (điền tên có thể chậm khác nhau).
    const run = () => this.enrich(ev).then((x) => this.o.sink(x))
    const job = this.queue.then(run, run)
    this.queue = job.catch((e) => console.error(`[channels] slack xử lý tin lỗi (${(e as Error)?.name ?? 'Error'})`))
  }

  private hello(ws: SocketLike, appId: unknown) {
    if (this.helloTimer) { clearTimeout(this.helloTimer); this.helloTimer = null }
    if (typeof appId === 'string' && /^A[A-Z0-9]{1,30}$/.test(appId)) this.appId = appId
    if (ws === this.pending) {
      const old = this.ws
      this.ws = ws; this.pending = null
      try { old?.close() } catch { /* đã đóng */ }
    }
    this.o.ready()
  }

  /** Slack sắp đóng socket này: mở socket mới ngay (socket cũ còn chạy tới khi socket mới nhận hello). link_disabled hay xoay quá dày: báo hub. */
  private rotate(reason?: string) {
    if (this.stopped || this.dead) return
    if (reason === 'link_disabled') { this.fail({ kind: 'network', code: 'link_disabled' }); return }
    const now = this.now()
    this.rotations = this.rotations.filter((t) => now - t < 60_000)
    if (this.rotations.length >= ROTATE_MAX_PER_MIN) { this.fail({ kind: 'network', code: 'rotate_limit' }); return }
    this.rotations.push(now)
    if (this.pending) return
    void this.open().catch((e) => {
      this.fail(e instanceof SlackError && (SLACK_AUTH.has(e.code) || e.code === 'not_allowed_token_type') ? { kind: 'auth' } : { kind: 'network', code: 'rotate_failed' })
    })
  }

  /** Tin: điền tên hiển thị (users.info, đệm 1 giờ; lỗi/thiếu quyền giữ id). Nút: gắn trả lời riêng (ephemeral) cho đúng người bấm. */
  private async enrich(ev: InboundEvent): Promise<InboundEvent> {
    if (ev.type === 'message') {
      const m = ev.message
      const [name, title] = await Promise.all([this.name(m.from.externalId), m.thread.kind === 'group' ? this.chanName(m.thread.externalId) : Promise.resolve(undefined)])
      return { ...ev, message: { ...m, from: { ...m.from, name }, thread: { ...m.thread, ...(title ? { title } : {}) } } }
    }
    if (ev.type === 'action') {
      const channel = ev.thread.externalId, user = ev.from.externalId
      return { ...ev, respond: (text: string) => { void this.o.bot.call('chat.postEphemeral', { channel, user, text: mdFit(text, 2900) }).catch(() => {}) } }
    }
    if (ev.type === 'reaction') return { ...ev, from: { ...ev.from, name: await this.name(ev.from.externalId) } }
    return ev
  }

  /** Tên hiển thị, đệm promise (nhiều tin cùng người chỉ gọi users.info một lần). */
  private name(userId: string): Promise<string> {
    const now = this.now()
    const hit = this.names.get(userId)
    if (hit && now - hit.at < NAME_TTL_MS) return hit.name
    const name = this.o.bot.call<{ user?: { name?: string; real_name?: string; profile?: { display_name?: string; real_name?: string } } }>('users.info', { user: userId }, true)
      .then((r) => r.user?.profile?.display_name || r.user?.real_name || r.user?.profile?.real_name || r.user?.name || userId, () => userId) // thiếu quyền, người đã rời…: giữ id
    if (this.names.size >= NAME_MAX) this.names.delete(this.names.keys().next().value!)
    this.names.set(userId, { name, at: now })
    return name
  }

  /** Tên kênh Slack "#ten" (conversations.info, đệm 1 giờ). App cài trước GĐ 6E3 chưa có quyền channels:read/groups:read: giữ "#<mã kênh>". */
  private chanName(channel: string): Promise<string> {
    const now = this.now()
    const hit = this.chans.get(channel)
    if (hit && now - hit.at < NAME_TTL_MS) return hit.name
    const name = this.o.bot.call<{ channel?: { name?: string } }>('conversations.info', { channel }, true).then((r) => `#${r.channel?.name || channel}`, () => `#${channel}`)
    if (this.chans.size >= NAME_MAX) this.chans.delete(this.chans.keys().next().value!)
    this.chans.set(channel, { name, at: now })
    return name
  }

  async stop() {
    this.stopped = true
    this.disarm()
    for (const s of [this.ws, this.pending]) { try { s?.close() } catch { /* đã đóng */ } }
    this.ws = null; this.pending = null
  }
}
