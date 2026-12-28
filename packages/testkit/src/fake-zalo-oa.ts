import { createHash } from 'node:crypto'
import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { TINY_PNG } from './fake-meta.ts'

export interface ZoSent { userId: string; text?: string; attachmentId?: string; fileToken?: string; messageId: string }
export interface ZoHistory { userId: string; msgId: string; text: string; time: number; fromOa: boolean }
export interface FakeZaloOa {
  /** Gốc OAuth v4 giả (ARIS_ZALO_OAUTH_URL, đã gồm /v4) và gốc OA API giả (ARIS_ZALO_OA_API_URL). */
  oauthUrl: string; apiUrl: string
  appId: string; appSecret: string; oa: { id: string; name: string }
  /** Cặp mã hiện hành (đổi mỗi lần làm mới). */
  access: string; refresh: string
  sent: ZoSent[]; uploads: Array<{ kind: 'image' | 'file'; name: string; size: number }>
  calls: { exchange: number; refresh: number }
  users: Map<string, { name: string; avatar: string | null }>
  /** Lịch sử hội thoại cho API lấy bù (listrecentchat, conversation). */
  history: ZoHistory[]
  webhookUrl: string | null
  deny(next: boolean): void
  failNext(f: { error: number; times?: number }): void
  /** Mã truy cập hiện hành bị từ chối (-216) từ lần gọi kế (mã làm mới vẫn dùng được). */
  expireAccess(): void
  /** Mã làm mới hiện hành bị từ chối (-14014). */
  revokeRefresh(): void
  push(body: Record<string, unknown>, o?: { badSignature?: boolean }): Promise<number>
  dm(p: { userId: string; text?: string; msgId?: string; at?: number; image?: string }): Promise<number>
  echo(p: { userId: string; text: string; msgId?: string; at?: number }): Promise<number>
  media(name: string): string
  close(): Promise<void>
}

const read = (req: IncomingMessage) => new Promise<Buffer>((r) => { const cs: Buffer[] = []; req.on('data', (c: Buffer) => cs.push(c)); req.on('end', () => r(Buffer.concat(cs))) })

/**
 * CHỈ DÙNG CHO TEST: Zalo OA (OAuth v4 + OA API) giả, http 127.0.0.1.
 * OAuth: GET /v4/oa/permission (tự chuyển về redirect_uri kèm code, oa_id), POST /v4/oa/access_token (header secret_key; PKCE S256; mã làm mới dùng một lần).
 * API (header access_token): GET /v2.0/oa/getoa, POST /v3.0/oa/message/cs, POST /v2.0/oa/upload/image|file, GET /v3.0/oa/user/detail,
 * GET /v2.0/oa/listrecentchat, GET /v2.0/oa/conversation, GET /_media/:name. Webhook ký `mac=sha256(app_id + thân + timestamp + secret)`.
 * Mã lỗi (-216 mã truy cập sai, -14014 mã làm mới sai, -230 quá thời hạn) theo tài liệu lúc viết; kiểm lại khi kiểm thật (Task 11).
 * Điều khiển e2e: /_ctl/dm|echo|sent|deny|fail|expire|user|history.
 */
export async function startFakeZaloOa(o: { oa?: { id: string; name: string }; refreshDelayMs?: number } = {}): Promise<FakeZaloOa> {
  const appId = '3100000000000001', appSecret = 'zalo-app-secret-gia-e2e'
  const oa = o.oa ?? { id: '4300000001', name: 'An Phát CSKH' }
  const sent: ZoSent[] = [], uploads: FakeZaloOa['uploads'] = [], history: ZoHistory[] = []
  const users = new Map<string, { name: string; avatar: string | null }>()
  const codes = new Map<string, string>(), fails: number[] = []
  const calls = { exchange: 0, refresh: 0 }
  let denyNext = false, n = 1, url = ''
  let api: FakeZaloOa
  const rotate = () => { api.access = `zo-access-${n}`; api.refresh = `zo-refresh-${n}`; n++ }
  const server = createServer(async (req, res) => {
    const raw = await read(req)
    const u = new URL(req.url ?? '/', 'http://x')
    const q = (k: string) => u.searchParams.get(k) ?? ''
    const json = (status: number, b: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(b)) }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const body = (): any => { try { return raw.length ? JSON.parse(raw.toString('utf8')) : {} } catch { return null } }
    const ctl = /^\/_ctl\/(\w+)$/.exec(u.pathname)
    if (ctl) {
      const b = body() ?? {}
      if (ctl[1] === 'sent') return json(200, sent)
      if (ctl[1] === 'deny') { denyNext = !!b.next; return json(200, { ok: true }) }
      if (ctl[1] === 'fail') { api.failNext(b); return json(200, { ok: true }) }
      if (ctl[1] === 'expire') { api.expireAccess(); return json(200, { ok: true }) }
      if (ctl[1] === 'user') { users.set(String(b.id), { name: String(b.name), avatar: b.avatar ? String(b.avatar) : null }); return json(200, { ok: true }) }
      if (ctl[1] === 'history') { history.push(...(b.items as ZoHistory[])); return json(200, { ok: true }) }
      if (ctl[1] === 'dm') return json(200, { status: await api.dm(b) })
      if (ctl[1] === 'echo') return json(200, { status: await api.echo(b) })
      return json(404, {})
    }
    if (u.pathname.startsWith('/_media/')) { res.writeHead(200, { 'content-type': 'image/png' }); return res.end(TINY_PNG) }
    if (u.pathname === '/v4/oa/permission') {
      const back = new URL(q('redirect_uri'))
      back.searchParams.set('state', q('state'))
      if (q('app_id') !== appId) return json(400, { error: -14002 })
      if (denyNext) { denyNext = false } else { const code = `zcode-${n++}`; codes.set(code, q('code_challenge')); back.searchParams.set('code', code); back.searchParams.set('oa_id', oa.id) }
      res.writeHead(302, { location: back.toString() }); return res.end()
    }
    if (u.pathname === '/v4/oa/access_token' && req.method === 'POST') {
      const f = new URLSearchParams(raw.toString('utf8'))
      if (req.headers.secret_key !== appSecret || f.get('app_id') !== appId) return json(200, { error: -14002, error_name: 'Invalid app' })
      if (f.get('grant_type') === 'authorization_code') {
        const ch = codes.get(f.get('code') ?? '')
        codes.delete(f.get('code') ?? '')
        if (!ch || createHash('sha256').update(f.get('code_verifier') ?? '').digest('base64url') !== ch) return json(200, { error: -14019, error_name: 'Invalid code verifier' })
        calls.exchange++; rotate()
        return json(200, { access_token: api.access, refresh_token: api.refresh, expires_in: '90000' })
      }
      if (f.get('grant_type') === 'refresh_token') {
        if (o.refreshDelayMs) await new Promise((r) => setTimeout(r, o.refreshDelayMs))
        if (f.get('refresh_token') !== api.refresh) return json(200, { error: -14014, error_name: 'Invalid refresh token' })
        calls.refresh++; rotate()
        return json(200, { access_token: api.access, refresh_token: api.refresh, expires_in: '90000' })
      }
      return json(200, { error: -14003 })
    }
    if (req.headers.access_token !== api.access) return json(200, { error: -216, message: 'Access token is invalid' })
    if (u.pathname === '/v2.0/oa/getoa') return json(200, { error: 0, data: { oa_id: oa.id, name: oa.name } })
    if (u.pathname === '/v3.0/oa/message/cs' && req.method === 'POST') {
      const e = fails.shift(); if (e) return json(200, { error: e, message: 'lỗi giả' })
      const b = body()
      const att = b?.message?.attachment
      const messageId = `zmsg-${n++}`
      sent.push({ userId: String(b?.recipient?.user_id ?? ''), messageId, ...(typeof b?.message?.text === 'string' ? { text: b.message.text } : {}),
        ...(att?.payload?.elements?.[0]?.attachment_id ? { attachmentId: String(att.payload.elements[0].attachment_id) } : {}), ...(att?.payload?.token ? { fileToken: String(att.payload.token) } : {}) })
      history.push({ userId: String(b?.recipient?.user_id ?? ''), msgId: messageId, text: String(b?.message?.text ?? ''), time: Date.now(), fromOa: true })
      return json(200, { error: 0, data: { message_id: messageId, user_id: b?.recipient?.user_id } })
    }
    const up = /^\/v2\.0\/oa\/upload\/(image|file)$/.exec(u.pathname)
    if (up && req.method === 'POST') {
      const kind = up[1] as 'image' | 'file'
      const name = /filename="([^"]+)"/.exec(raw.toString('latin1'))?.[1] ?? 'tep'
      uploads.push({ kind, name, size: raw.length })
      return json(200, { error: 0, data: kind === 'image' ? { attachment_id: `att-${n++}` } : { token: `ftok-${n++}` } })
    }
    if (u.pathname === '/v3.0/oa/user/detail') {
      const id = JSON.parse(q('data') || '{}').user_id as string
      const p = users.get(id)
      return p ? json(200, { error: 0, data: { user_id: id, display_name: p.name, avatar: p.avatar, avatars: p.avatar ? { 240: p.avatar } : {} } }) : json(200, { error: -213, message: 'user not found' })
    }
    if (u.pathname === '/v2.0/oa/listrecentchat') {
      const last = new Map<string, ZoHistory>()
      for (const h of [...history].sort((a, b) => a.time - b.time)) last.set(h.userId, h)
      return json(200, { error: 0, data: [...last.values()].sort((a, b) => b.time - a.time).map(toMsg) })
    }
    if (u.pathname === '/v2.0/oa/conversation') {
      const d = JSON.parse(q('data') || '{}') as { user_id: string; offset: number; count: number }
      const list = history.filter((h) => h.userId === String(d.user_id)).sort((a, b) => b.time - a.time)
      return json(200, { error: 0, data: list.slice(d.offset, d.offset + d.count).map(toMsg) })
    }
    json(404, { error: -201 })
  })
  const toMsg = (h: ZoHistory) => ({ src: h.fromOa ? 0 : 1, time: h.time, type: 'text', message: h.text, message_id: h.msgId, from_id: h.fromOa ? oa.id : h.userId, to_id: h.fromOa ? h.userId : oa.id })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const push = async (b: Record<string, unknown>, p: { badSignature?: boolean } = {}) => {
    if (!api.webhookUrl) throw new Error('chưa có webhookUrl')
    const text = JSON.stringify(b)
    const mac = createHash('sha256').update(`${appId}${text}${String(b.timestamp ?? '')}${p.badSignature ? 'sai' : appSecret}`).digest('hex')
    return (await fetch(api.webhookUrl, { method: 'POST', headers: { 'content-type': 'application/json', 'x-zevent-signature': `mac=${mac}` }, body: text })).status
  }
  api = {
    oauthUrl: `${url}/v4`, apiUrl: url, appId, appSecret, oa, access: '', refresh: '', sent, uploads, calls, users, history, webhookUrl: null,
    deny: (v) => { denyNext = v },
    failNext: (f) => { for (let i = 0; i < (f.times ?? 1); i++) fails.push(f.error) },
    expireAccess: () => { api.access = `zo-expired-${n++}` },
    revokeRefresh: () => { api.refresh = `zo-revoked-${n++}` },
    push,
    dm: (p) => {
      const msgId = p.msgId ?? `zin-${n++}`, at = p.at ?? Date.now()
      history.push({ userId: p.userId, msgId, text: p.text ?? '', time: at, fromOa: false })
      return push({ app_id: appId, user_id_by_app: `app-${p.userId}`, event_name: p.image ? 'user_send_image' : 'user_send_text', timestamp: String(at),
        sender: { id: p.userId }, recipient: { id: oa.id }, message: { msg_id: msgId, ...(p.text ? { text: p.text } : {}), ...(p.image ? { attachments: [{ type: 'image', payload: { url: p.image, thumbnail: p.image } }] } : {}) } })
    },
    echo: (p) => push({ app_id: appId, event_name: 'oa_send_text', timestamp: String(p.at ?? Date.now()), sender: { id: oa.id }, recipient: { id: p.userId }, message: { msg_id: p.msgId ?? `zout-${n++}`, text: p.text } }),
    media: (name) => `${url}/_media/${encodeURIComponent(name)}`,
    close: () => new Promise((r) => server.close(() => r())),
  }
  return api
}
