import { CHANNEL_TEXT_MAX, SOCKET_START_GAP_MS } from '@aris/contracts/channels'
import type { LiveDriver, LiveSet } from '../live/hub.ts'
import { SLACK_AUTH, SlackApi, SlackError, slackSendError } from '../slack/api.ts'
import { cardBlocks, md, mdFit } from '../slack/blocks.ts'
import { SlackSession, type SlackTransport } from '../slack/socket.ts'
import { splitText } from '../text.ts'
import { LookupRetry, SendError, eachPart, type ChannelAdapter, type OutMessage, type SendOpts, type ThreadRef } from './types.ts'

/** Mã lỗi Slack tạm thời khi tra người (users.info): thử lại sau. */
const SLACK_LOOKUP_RETRY = new Set(['network', 'upstream', 'ratelimited', 'internal_error', 'fatal_error', 'service_unavailable', 'request_timeout'])

export { parseSlackAction, parseSlackEvent } from '../slack/socket.ts'

export interface SlackAdapterOptions {
  channelId?: string; botToken: string; appToken: string; apiUrl: string; fetch?: typeof fetch; live?: LiveSet | null
  /** Workspace của kênh (phần đầu externalRef `team:bot`); thiếu thì `userEmail` luôn null. */
  teamId?: string
}
/** Gốc upload_url hợp lệ: Slack thật chỉ files.slack.com; Slack giả (apiUrl khác slack.com) thì cùng gốc với apiUrl. */
export const slackUploadOrigin = (apiUrl: string) => (/^https:\/\/slack\.com\//.test(`${apiUrl}/`) ? 'https://files.slack.com/' : `${new URL(apiUrl).origin}/`)

/** Slack: gửi bằng Web API (bot token), nhận bằng Socket Mode (app token, do LiveHub giữ qua slackDriver). Token chỉ ở header, không vào lỗi/log. */
export class SlackAdapter implements ChannelAdapter {
  readonly kind = 'slack' as const
  private bot: SlackApi
  constructor(private o: SlackAdapterOptions) {
    this.bot = new SlackApi({ token: o.botToken, apiUrl: o.apiUrl, ...(o.fetch ? { fetch: o.fetch } : {}) })
  }
  /**
   * auth.test (bot token) rồi apps.connections.open (app token đúng loại). Lỗi: SlackError, bộ nối dịch câu.
   * Lỗi token ở bước app token đổi thành `not_allowed_token_type` (câu về App token), để người dùng biết token nào sai.
   */
  async verify() {
    const { json: a, scopes } = await this.bot.callWithScopes<{ user_id?: string; team_id?: string; team?: string }>('auth.test')
    if (!a.user_id || !a.team_id) throw new SlackError('bad_auth_test')
    try {
      const r = await new SlackApi({ token: this.o.appToken, apiUrl: this.o.apiUrl, ...(this.o.fetch ? { fetch: this.o.fetch } : {}) }).call<{ url?: string }>('apps.connections.open')
      if (!r.url) throw new SlackError('no_url')
    } catch (e) {
      if (e instanceof SlackError && (SLACK_AUTH.has(e.code) || e.code === 'not_allowed_token_type')) throw new SlackError('not_allowed_token_type')
      throw e
    }
    return { externalRef: `${a.team_id}:${a.user_id}`, name: a.team || 'Slack', grantedScopes: scopes }
  }
  /** Nhận tin do LiveHub giữ (Socket Mode), không có gì để bật ở đây. */
  async start() {}
  async stop() { if (this.o.channelId) await this.o.live?.drop(this.o.channelId) }
  async leave(_t: ThreadRef) { /* bot không tự rời kênh Slack: chỉ xoá hội thoại phía aris */ }

  async send(t: ThreadRef, m: OutMessage, opts?: SendOpts): Promise<{ externalId: string; partIds?: string[] }> {
    try {
      if ('text' in m) {
        // Thoát &, <, >: chữ khách/bot không thành `<!channel>`, nhắc tên hay link giả.
        const rs = await eachPart(splitText(m.text, CHANNEL_TEXT_MAX.slack), opts, (part) => this.bot.call<{ ts: string }>('chat.postMessage', { channel: t.externalId, text: md(part) }), (r) => r.ts,
          (e) => e instanceof SendError ? e : slackSendError(e))
        return { externalId: rs.at(-1)?.ts ?? '', ...(rs.length > 1 ? { partIds: rs.map((x) => x.ts) } : {}) }
      }
      if ('card' in m) return { externalId: (await this.bot.call<{ ts: string }>('chat.postMessage', { channel: t.externalId, text: mdFit(m.card.title, 2900), blocks: cardBlocks(m.card) })).ts }
      const up = await this.bot.call<{ upload_url?: string; file_id?: string }>('files.getUploadURLExternal', { filename: m.file.name, length: m.file.data.length }, true)
      if (!up.upload_url || !up.file_id) throw new SlackError('no_upload_url')
      // Chỉ tải lên đúng máy chủ tệp của Slack (không gửi tệp tới URL lạ dù Web API trả về).
      if (!up.upload_url.startsWith(slackUploadOrigin(this.o.apiUrl))) throw new SlackError('bad_upload_url')
      let r: Response
      try { r = await (this.o.fetch ?? fetch)(up.upload_url, { method: 'POST', body: new Uint8Array(m.file.data), signal: AbortSignal.timeout(60_000) }) } catch { throw new SlackError('network') }
      if (!r.ok) throw new SlackError(r.status >= 500 ? 'upstream' : 'upload_failed')
      await this.bot.call('files.completeUploadExternal', { files: [{ id: up.file_id, title: m.file.name }], channel_id: t.externalId, ...(m.caption ? { initial_comment: mdFit(m.caption, 2900) } : {}) })
      // Tin tệp: externalId là file_id (không phải ts tin); sửa/xoá tin tệp không dùng tới.
      return { externalId: up.file_id }
    } catch (e) { throw e instanceof SendError ? e : slackSendError(e) }
  }

  /** Sửa thẻ đã gửi (chat.update theo ts). Tin không phải thẻ: bỏ qua. */
  async update(t: ThreadRef, externalId: string, m: OutMessage) {
    if (!('card' in m)) return
    try { await this.bot.call('chat.update', { channel: t.externalId, ts: externalId, text: mdFit(m.card.title, 2900), blocks: cardBlocks(m.card) }) } catch (e) { throw slackSendError(e) }
  }

  /**
   * Email người nhắn (users:read.email). Chỉ nhận thành viên thật của chính workspace kênh: `team_id` trùng, không xoá, không bot/app,
   * không người ngoài (is_stranger), không khách mời (is_restricted/is_ultra_restricted), và email đã xác minh (`is_email_confirmed === true`). Còn lại null.
   */
  async userEmail(userId: string): Promise<string | null> {
    if (!this.o.teamId) return null
    try {
      type U = { team_id?: string; deleted?: boolean; is_bot?: boolean; is_app_user?: boolean; is_stranger?: boolean; is_restricted?: boolean; is_ultra_restricted?: boolean; is_email_confirmed?: boolean; profile?: { email?: string } }
      const u = (await this.bot.call<{ user?: U }>('users.info', { user: userId }, true)).user
      const email = u?.profile?.email
      if (!u || u.team_id !== this.o.teamId || u.deleted || u.is_bot || u.is_app_user || u.is_stranger || u.is_restricted || u.is_ultra_restricted || u.is_email_confirmed !== true) return null
      return typeof email === 'string' && email.includes('@') ? email.trim().toLowerCase() : null
    } catch (e) {
      // Lỗi tạm (mạng, 5xx, giới hạn tốc độ): thử lại sau, không coi là người lạ.
      if (e instanceof SlackError && SLACK_LOOKUP_RETRY.has(e.code)) throw new LookupRetry(e.code)
      return null
    }
  }

  /** Tin riêng (ephemeral) chỉ người bấm thấy. Lỗi thì bỏ. */
  async answerAction(a: { thread: ThreadRef; from: { externalId: string } }, text: string) {
    await this.bot.call('chat.postEphemeral', { channel: a.thread.externalId, user: a.from.externalId, text: mdFit(text, 2900) }).catch(() => {})
  }
}

/** Driver LiveHub cho Slack: mỗi kênh một SlackSession (Socket Mode). Khoá lớp 0x534c. Token hỏng → disconnected/auth, không nối lại. */
export function slackDriver(o: { apiUrl: string; transport: SlackTransport; fetch?: typeof fetch; helloMs?: number; staleMs?: number
  /** NC20: quyền đã cấp đọc lại từ auth.test mỗi khi phiên mở (kênh nối trước khi lưu scope); lỗi chỉ ghi log. */
  onScopes?: (channelId: string, scopes: string[]) => Promise<void> }): LiveDriver {
  const api = (token: string) => new SlackApi({ token, apiUrl: o.apiUrl, ...(o.fetch ? { fetch: o.fetch } : {}) })
  return {
    kind: 'slack', lockClass: 0x534c, startGapMs: SOCKET_START_GAP_MS, onAuth: { status: 'disconnected', detail: 'auth' },
    errorKind: (e) => (e instanceof SlackError && (SLACK_AUTH.has(e.code) || e.code === 'not_allowed_token_type') ? 'auth' : 'network'),
    async open(ch, cred, h) {
      if (cred.kind !== 'slack') throw Object.assign(new Error('sai loại'), { name: 'BadCredential' })
      const [teamId = '', botUserId = ''] = (ch.externalRef ?? '').split(':')
      const adapter = new SlackAdapter({ channelId: ch.id, botToken: cred.botToken, appToken: cred.appToken, apiUrl: o.apiUrl, teamId, ...(o.fetch ? { fetch: o.fetch } : {}) })
      const s = new SlackSession({ app: api(cred.appToken), bot: api(cred.botToken), transport: o.transport, botUserId, teamId, sink: h.sink, ready: h.ready, closed: h.closed, ...(o.helloMs ? { helloMs: o.helloMs } : {}), ...(o.staleMs ? { staleMs: o.staleMs } : {}) })
      try { await s.open() } catch (e) { await s.stop(); throw e }
      if (o.onScopes) {
        const save = o.onScopes
        // Không chặn phiên: lỗi (mạng, DB) chỉ ghi log, lần mở sau thử lại.
        void api(cred.botToken).callWithScopes('auth.test').then(({ scopes }) => (scopes ? save(ch.id, scopes) : undefined))
          .catch((e) => console.error(`[channels] đọc quyền Slack lỗi: kênh ${ch.id} (${(e as Error).name})`))
      }
      return { adapter, stop: () => s.stop() }
    },
  }
}
