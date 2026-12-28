import { createHash } from 'node:crypto'
import { json, startHttps } from './tls.ts'

export type OAuthTokens = { access_token: string; refresh_token?: string; expires_in?: number; scope?: string; token_type?: string }
export type FakeOAuth = {
  url: string; port: number; ca: string
  authorizeUrl: string; tokenUrl: string; revokeUrl: string; registerUrl: string; userinfoUrl: string
  /**
   * Đăng ký trước: đổi `code` này sẽ ra `tokens`. `challenge` gắn PKCE cho riêng mã này; bỏ trống thì lấy challenge
   * của lần /authorize gần nhất lúc gọi issue. Mã không có challenge nào thì không đổi được.
   * `userinfo`: trả ở /userinfo cho access token của mã này.
   */
  issue(code: string, tokens: OAuthTokens, opts?: { challenge?: string; userinfo?: Record<string, unknown> }): void
  failRefresh(on: boolean): void
  revoked: string[]
  /** Các lần gọi /authorize (query), để test tự dẫn chuyển hướng. */
  authorizations: Array<Record<string, string>>
  /** Các lần đổi mã / làm mới (form đã giải). */
  tokenRequests: Array<Record<string, string>>
  registrations: Array<Record<string, unknown>>
  close(): Promise<void>
}

const s256 = (v: string) => createHash('sha256').update(v).digest('base64url')

/** `metadata`: đè lên metadata của máy chủ uỷ quyền (vd. `registration_endpoint: undefined` để giả máy chủ không cho đăng ký client động).
 * `register`: đè lên phản hồi đăng ký client động (vd. `token_endpoint_auth_method: 'client_secret_basic'`).
 * tokenRequests ghi kèm `authorization` khi lời gọi có header đó (client gửi secret kiểu Basic). */
export async function startFakeOAuth(o: { metadata?: Record<string, unknown>; register?: Record<string, unknown> } = {}): Promise<FakeOAuth> {
  const codes = new Map<string, { tokens: OAuthTokens; challenge?: string; userinfo?: Record<string, unknown> }>()
  const userinfos = new Map<string, Record<string, unknown>>()
  const refreshes = new Map<string, OAuthTokens>()
  const revoked: string[] = [], authorizations: Array<Record<string, string>> = [], tokenRequests: Array<Record<string, string>> = [], registrations: Array<Record<string, unknown>> = []
  let failRefresh = false, n = 0, lastChallenge: string | undefined
  const srv = await startHttps((origin) => (req, res, body) => {
    const u = new URL(req.url ?? '/', origin)
    if (u.pathname === '/.well-known/oauth-authorization-server') {
      return json(res, 200, { issuer: origin, authorization_endpoint: `${origin}/authorize`, token_endpoint: `${origin}/token`, revocation_endpoint: `${origin}/revoke`,
        registration_endpoint: `${origin}/register`, response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'], code_challenge_methods_supported: ['S256'], ...o.metadata })
    }
    if (u.pathname === '/authorize') {
      const q = Object.fromEntries(u.searchParams)
      authorizations.push(q)
      if (q.code_challenge) lastChallenge = q.code_challenge
      return json(res, 200, { ok: true, ...q })
    }
    if (u.pathname === '/userinfo') {
      const info = userinfos.get((req.headers.authorization ?? '').replace(/^Bearer /, ''))
      return info ? json(res, 200, info) : json(res, 401, { error: 'invalid_token' })
    }
    if (req.method !== 'POST') { res.writeHead(404); return void res.end() }
    if (u.pathname === '/register') {
      const b = JSON.parse(body || '{}') as Record<string, unknown>
      registrations.push(b)
      n++
      return json(res, 201, { ...b, client_id: `fake-client-${n}`, client_secret: `fake-secret-${n}`, ...o.register })
    }
    const form = Object.fromEntries(new URLSearchParams(body))
    if (u.pathname === '/revoke') { if (form.token) revoked.push(form.token); res.writeHead(200); return void res.end() }
    if (u.pathname !== '/token') { res.writeHead(404); return void res.end() }
    tokenRequests.push(req.headers.authorization ? { ...form, authorization: req.headers.authorization } : form)
    const bad = (error: string) => json(res, 400, { error })
    if (form.grant_type === 'authorization_code') {
      const c = codes.get(form.code ?? '')
      if (!c) return bad('invalid_grant')
      if (!c.challenge || !form.code_verifier || s256(form.code_verifier) !== c.challenge) return bad('invalid_grant')
      codes.delete(form.code!)
      userinfos.set(c.tokens.access_token, c.userinfo ?? { sub: `fake-sub-${form.code}`, email: 'nguoi-thu@test.vn' })
      if (c.tokens.refresh_token) refreshes.set(c.tokens.refresh_token, c.tokens)
      return json(res, 200, { token_type: 'Bearer', expires_in: 3600, ...c.tokens })
    }
    if (form.grant_type === 'refresh_token') {
      const t = refreshes.get(form.refresh_token ?? '')
      if (failRefresh || !t) return bad('invalid_grant')
      n++
      return json(res, 200, { token_type: 'Bearer', expires_in: 3600, ...t, access_token: `${t.access_token}-r${n}` })
    }
    return bad('unsupported_grant_type')
  })
  return {
    url: srv.url, port: srv.port, ca: srv.ca,
    authorizeUrl: `${srv.url}/authorize`, userinfoUrl: `${srv.url}/userinfo`, tokenUrl: `${srv.url}/token`, revokeUrl: `${srv.url}/revoke`, registerUrl: `${srv.url}/register`,
    issue: (code, tokens, opts) => { codes.set(code, { tokens, challenge: opts?.challenge ?? lastChallenge, userinfo: opts?.userinfo }) },
    failRefresh: (on) => { failRefresh = on },
    revoked, authorizations, tokenRequests, registrations, close: srv.close,
  }
}
