import { createHmac } from 'node:crypto'
import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'

export interface MetaPage { id: string; name: string; token: string; tasks?: string[]; ig?: { id: string; username: string } }
export interface MetaSent { pageToken: string; recipient: string; messagingType: string; tag?: string; text?: string; attachment?: { type: string; url: string } }
export interface FakeMeta {
  /** Gốc Graph giả (ARIS_META_GRAPH_URL) và trang đăng nhập giả (ARIS_META_DIALOG_URL). */
  url: string; dialogUrl: string
  appId: string; appSecret: string; verifyToken: string
  pages: MetaPage[]; sent: MetaSent[]; subscribed: Set<string>
  profiles: Map<string, { name: string; pic: string | null }>
  /** Địa chỉ webhook của aris (test đặt: `${pub}/hook/meta`). */
  webhookUrl: string | null
  calls: { exchange: number; longLived: number }
  deny(next: boolean): void
  failNext(f: { code: number; subcode?: number; status?: number; times?: number }): void
  push(body: unknown, o?: { badSignature?: boolean }): Promise<number>
  dm(p: { pageId: string; psid: string; text?: string; mid?: string; at?: number; image?: string }): Promise<number>
  igDm(p: { igId: string; igsid: string; text: string; mid?: string; at?: number }): Promise<number>
  echo(p: { pageId: string; psid: string; text: string; appId?: string; mid?: string }): Promise<number>
  /** URL một ảnh PNG nhỏ do máy giả phục vụ (ảnh đại diện, ảnh khách gửi). */
  media(name: string): string
  close(): Promise<void>
}

const read = (req: IncomingMessage) => new Promise<Buffer>((r) => { const cs: Buffer[] = []; req.on('data', (c: Buffer) => cs.push(c)); req.on('end', () => r(Buffer.concat(cs))) })
/** PNG 1×1 trong suốt. */
export const TINY_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')

/**
 * CHỈ DÙNG CHO TEST: Meta (Graph API + trang đăng nhập) giả, http 127.0.0.1. Không kiểm quyền, phiên bản, giới hạn như Meta thật.
 * Đường: GET /dialog/oauth (tự chuyển về redirect_uri), GET /oauth/access_token, GET /me/accounts, POST|DELETE /:page/subscribed_apps,
 * GET /:id (tên Page / hồ sơ PSID, IGSID), POST /me/messages, GET /_media/:name. Điều khiển e2e: /_ctl/dm|igdm|echo|sent|deny|fail|profile|subscribed.
 * Dạng payload webhook và lỗi theo tài liệu Messenger Platform; kiểm lại khi kiểm thật (Task 11).
 */
export async function startFakeMeta(o: { pages?: MetaPage[] } = {}): Promise<FakeMeta> {
  const appId = '900000000000001', appSecret = 'meta-app-secret-gia-e2e', verifyToken = 'meta-verify-gia-e2e'
  const pages: MetaPage[] = o.pages ?? [
    { id: '1001', name: 'An Phát Shop', token: 'page-token-1001', ig: { id: '17841400000000001', username: 'anphat.shop' } },
    { id: '1002', name: 'An Phát Outlet', token: 'page-token-1002' },
    { id: '1003', name: 'Kho Bình Dương', token: 'page-token-1003' },
  ]
  const sent: MetaSent[] = [], subscribed = new Set<string>(), profiles = new Map<string, { name: string; pic: string | null }>()
  const codes = new Map<string, string>(), fails: Array<{ code: number; subcode?: number; status?: number }> = []
  const calls = { exchange: 0, longLived: 0 }
  let denyNext = false, n = 1, url = ''
  let api: FakeMeta
  const server = createServer(async (req, res) => {
    const raw = await read(req)
    const u = new URL(req.url ?? '/', 'http://x')
    const q = (k: string) => u.searchParams.get(k) ?? ''
    const json = (status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)) }
    const err = (status: number, code: number, subcode?: number) => json(status, { error: { message: 'lỗi giả', type: 'OAuthException', code, ...(subcode ? { error_subcode: subcode } : {}) } })
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const body = (): any => { try { return raw.length ? JSON.parse(raw.toString('utf8')) : {} } catch { return null } }
    const pageOf = (token: string) => pages.find((p) => p.token === token)
    const ctl = /^\/_ctl\/(\w+)$/.exec(u.pathname)
    if (ctl) {
      const b = body() ?? {}
      if (ctl[1] === 'sent') return json(200, sent)
      if (ctl[1] === 'subscribed') return json(200, [...subscribed])
      if (ctl[1] === 'deny') { denyNext = !!b.next; return json(200, { ok: true }) }
      if (ctl[1] === 'fail') { api.failNext(b); return json(200, { ok: true }) }
      if (ctl[1] === 'profile') { profiles.set(String(b.id), { name: String(b.name), pic: b.pic ? String(b.pic) : null }); return json(200, { ok: true }) }
      if (ctl[1] === 'dm') return json(200, { status: await api.dm(b) })
      if (ctl[1] === 'igdm') return json(200, { status: await api.igDm(b) })
      if (ctl[1] === 'echo') return json(200, { status: await api.echo(b) })
      return json(404, {})
    }
    if (u.pathname.startsWith('/_media/')) { res.writeHead(200, { 'content-type': 'image/png' }); return res.end(TINY_PNG) }
    if (u.pathname === '/dialog/oauth') {
      const back = new URL(q('redirect_uri'))
      back.searchParams.set('state', q('state'))
      if (q('client_id') !== appId) return json(400, { error: 'client_id sai' })
      if (denyNext) { denyNext = false; back.searchParams.set('error', 'access_denied'); back.searchParams.set('error_reason', 'user_denied') }
      else { const code = `code-${n++}`; codes.set(code, q('redirect_uri')); back.searchParams.set('code', code) }
      res.writeHead(302, { location: back.toString() }); return res.end()
    }
    if (u.pathname === '/oauth/access_token') {
      if (q('client_id') !== appId || q('client_secret') !== appSecret) return err(400, 101)
      if (q('grant_type') === 'fb_exchange_token') { calls.longLived++; return q('fb_exchange_token').startsWith('user-short-') ? json(200, { access_token: 'user-long-1', token_type: 'bearer', expires_in: 5_184_000 }) : err(400, 190) }
      const red = codes.get(q('code'))
      if (!red || red !== q('redirect_uri')) return err(400, 100)
      codes.delete(q('code')); calls.exchange++
      return json(200, { access_token: `user-short-${n++}`, token_type: 'bearer', expires_in: 3600 })
    }
    if (u.pathname === '/me/accounts') {
      if (q('access_token') !== 'user-long-1') return err(400, 190)
      return json(200, { data: pages.map((p) => ({ id: p.id, name: p.name, access_token: p.token, tasks: p.tasks ?? ['MANAGE', 'MESSAGING'], ...(p.ig ? { instagram_business_account: { id: p.ig.id, username: p.ig.username } } : {}) })) })
    }
    const sub = /^\/(\d+)\/subscribed_apps$/.exec(u.pathname)
    if (sub) {
      const p = pageOf(q('access_token'))
      if (!p || p.id !== sub[1]) return err(400, 190)
      const f = fails.shift(); if (f) return err(f.status ?? 400, f.code, f.subcode)
      if (req.method === 'DELETE') subscribed.delete(p.id); else subscribed.add(p.id)
      return json(200, { success: true })
    }
    if (u.pathname === '/me/messages' && req.method === 'POST') {
      const p = pageOf(q('access_token'))
      if (!p) return err(400, 190)
      const f = fails.shift(); if (f) return err(f.status ?? 400, f.code, f.subcode)
      const b = body()
      if (!b?.recipient?.id) return err(400, 100)
      const att = b.message?.attachment
      sent.push({ pageToken: p.token, recipient: String(b.recipient.id), messagingType: String(b.messaging_type ?? ''), ...(b.tag ? { tag: String(b.tag) } : {}),
        ...(typeof b.message?.text === 'string' ? { text: b.message.text } : {}), ...(att ? { attachment: { type: String(att.type), url: String(att.payload?.url ?? '') } } : {}) })
      return json(200, { recipient_id: b.recipient.id, message_id: `m_${n++}` })
    }
    const node = /^\/([\w.-]+)$/.exec(u.pathname)
    if (node && req.method === 'GET') {
      const page = pages.find((p) => p.id === node[1])
      if (page) return pageOf(q('access_token')) === page ? json(200, { id: page.id, name: page.name }) : err(400, 190)
      if (!pageOf(q('access_token'))) return err(400, 190)
      const pr = profiles.get(node[1]!)
      return pr ? json(200, { id: node[1], name: pr.name, profile_pic: pr.pic }) : err(400, 100, 2018218)
    }
    json(404, { error: { code: 803, message: 'không có' } })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const push = async (b: unknown, p: { badSignature?: boolean } = {}) => {
    if (!api.webhookUrl) throw new Error('chưa có webhookUrl')
    const text = JSON.stringify(b)
    const sig = `sha256=${createHmac('sha256', p.badSignature ? 'sai' : appSecret).update(text).digest('hex')}`
    return (await fetch(api.webhookUrl, { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': sig }, body: text })).status
  }
  const entry = (object: 'page' | 'instagram', id: string, ev: Record<string, unknown>) => ({ object, entry: [{ id, time: Date.now(), messaging: [ev] }] })
  api = {
    url, dialogUrl: `${url}/dialog/oauth`, appId, appSecret, verifyToken, pages, sent, subscribed, profiles, webhookUrl: null, calls,
    deny: (v) => { denyNext = v },
    failNext: (f) => { for (let i = 0; i < (f.times ?? 1); i++) fails.push({ code: f.code, ...(f.subcode ? { subcode: f.subcode } : {}), ...(f.status ? { status: f.status } : {}) }) },
    push,
    dm: (p) => push(entry('page', p.pageId, { sender: { id: p.psid }, recipient: { id: p.pageId }, timestamp: p.at ?? Date.now(),
      message: { mid: p.mid ?? `mid.${n++}`, ...(p.text ? { text: p.text } : {}), ...(p.image ? { attachments: [{ type: 'image', payload: { url: p.image } }] } : {}) } })),
    igDm: (p) => push(entry('instagram', p.igId, { sender: { id: p.igsid }, recipient: { id: p.igId }, timestamp: p.at ?? Date.now(), message: { mid: p.mid ?? `igmid.${n++}`, text: p.text } })),
    echo: (p) => push(entry('page', p.pageId, { sender: { id: p.pageId }, recipient: { id: p.psid }, timestamp: Date.now(),
      message: { mid: p.mid ?? `mid.${n++}`, text: p.text, is_echo: true, app_id: Number(p.appId ?? '263902037430900') } })),
    media: (name) => `${url}/_media/${encodeURIComponent(name)}`,
    close: () => new Promise((r) => server.close(() => r())),
  }
  return api
}
