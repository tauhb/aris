// GĐ 6E2: phần trình duyệt của nối bằng đăng nhập. Secret app, token, đổi mã: ở apps/channels. Ở đây: phiên aris, quyền bot/kênh, trang trả về cửa sổ cha.
import { randomBytes } from 'node:crypto'
import { ORPCError } from '@orpc/server'
import { eq } from 'drizzle-orm'
import { Hono, type Context } from 'hono'
import { getCookie, setCookie } from 'hono/cookie'
import { OAUTH_KIND_PROVIDER, OAUTH_MESSAGE, OAUTH_NONCE_RE, oauthChannelName, type OAuthPopupResult } from '@aris/contracts/channels'
import { schema, withTenant } from '@aris/db'
import type { AppDeps } from '../app.ts'
import { STYLE } from '../apps/serve.ts'
import type { OAuthOrigins } from '../env.ts'
import { ChannelsError } from './client.ts'
import { ownerChannel, usableBot, type ChCtx } from './service.ts'

const NO_STORE = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff' }
const MSG = {
  login: 'Bạn cần đăng nhập aris rồi bấm Nối lại.',
  crossSite: 'Liên kết nối phải mở từ trong aris.',
  internal: 'Có lỗi khi nối. Bấm Nối lại sau ít phút.',
  wrongKind: 'Kênh này không nối bằng đăng nhập này',
  badState: 'Liên kết đăng nhập không hợp lệ hoặc đã hết hạn. Bấm Nối lại.',
} as const
/** Trần độ dài tham số từ nền tảng (state của aris 43 ký tự; code Meta/Zalo vài trăm ký tự). Quá trần coi như liên kết hỏng. */
const STATE_MAX = 256, CODE_MAX = 4096
const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`)
/** JSON nhúng trong <script>: thoát `<` (chặn </script>, <!--) và U+2028/U+2029. */
const scriptJson = (v: unknown) => JSON.stringify(v).replace(/[<\u2028\u2029]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`)
const TEXT: Record<OAuthPopupResult['status'], string> = { pages: 'Đã đăng nhập. Quay lại aris để chọn Page.', connected: 'Đã nối xong. Bạn có thể đóng cửa sổ này.', cancelled: 'Đã huỷ.', error: '' }

/** Địa chỉ chuyển hướng apps/channels trả về phải thuộc trang đăng nhập của đúng nhà cung cấp (phòng thủ thêm lớp; không theo người dùng). */
export function oauthRedirectAllowed(origins: OAuthOrigins, provider: 'meta' | 'zalo', url: string): boolean {
  try { const u = new URL(url); return !u.username && !u.password && origins[provider].includes(u.origin) } catch { return false }
}

/** Cookie giữ mã lượt đăng nhập từ start tới callback (để trang kết quả biết tên BroadcastChannel). Chỉ đường oauth, 10 phút. */
const BC_COOKIE = 'aris_oauth_bc'
const bcOf = (v: string | undefined) => (v && OAUTH_NONCE_RE.test(v) ? v : null)

/**
 * Trang nhỏ trong cửa sổ đăng nhập: báo kết quả cho cửa sổ aris (đúng origin web) rồi tự đóng. Không bao giờ chứa code, state, token.
 * Báo qua window.opener; thêm BroadcastChannel tên gắn với lượt (cùng origin aris, cùng dạng dữ liệu) khi trang đăng nhập đã cắt opener.
 */
function popup(c: Context, appOrigin: string, provider: string, result: OAuthPopupResult, bc: string | null = null): Response {
  const nonce = randomBytes(16).toString('base64url')
  const text = result.status === 'error' ? result.message : TEXT[result.status]
  const msg = scriptJson({ type: OAUTH_MESSAGE, provider, result })
  const viaBc = bc ? `try{var b=new BroadcastChannel(${scriptJson(oauthChannelName(bc))});b.postMessage(${msg});b.close()}catch(e){}` : ''
  const script = `try{if(window.opener)window.opener.postMessage(${msg},${scriptJson(appOrigin)})}catch(e){}try{${viaBc}}finally{window.close()}`
  const html = `<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>aris</title>`
    + `<style>${STYLE}</style></head>`
    + `<body><main><div class="k"><p class="m">${escapeHtml(text)}</p></div></main><script nonce="${nonce}">${script}</script></body></html>`
  return c.body(html, 200, { ...NO_STORE, 'content-type': 'text/html; charset=utf-8',
    'content-security-policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'` })
}
/** Câu cho người dùng: lỗi quyền/kiểm của aris và câu tiếng Việt của apps/channels giữ nguyên; lỗi máy chủ kênh (chưa chạy, lỗi trong, sai khoá nội bộ) và lỗi lạ thành một câu chung. */
const errText = (e: unknown) => {
  if (e instanceof ChannelsError) return e.code === 'UNAVAILABLE' || e.code === 'INTERNAL' || e.code === 'FORBIDDEN' ? MSG.internal : e.message
  if (e instanceof ORPCError) return e.code === 'INTERNAL_SERVER_ERROR' ? MSG.internal : e.message
  return MSG.internal
}

export function channelOAuthRoutes(deps: AppDeps): Hono {
  const app = new Hono()
  const appOrigin = new URL(deps.env.baseUrl).origin
  /** Phiên aris → ngữ cảnh như RPC (role để kiểm quyền đặt bot). userId chỉ lấy từ phiên, không bao giờ từ query. */
  const ctxOf = async (headers: Headers): Promise<ChCtx | null> => {
    const s = await deps.auth.api.getSession({ headers })
    if (!s) return null
    const [m] = await deps.systemDb.select().from(schema.member).where(eq(schema.member.userId, s.user.id))
    return m ? { deps, tenant: { userId: s.user.id, orgId: m.organizationId }, user: { id: s.user.id }, orgId: m.organizationId, role: m.role as ChCtx['role'] } : null
  }
  const providerOf = (c: Context) => { const p = c.req.param('provider'); return p === 'meta' || p === 'zalo' ? p : null }

  app.get('/:provider/start', async (c) => {
    const provider = providerOf(c)
    if (!provider) return c.body(null, 404)
    const bc = bcOf(c.req.query('bc'))
    const ctx = await ctxOf(c.req.raw.headers)
    if (!ctx) return popup(c, appOrigin, provider, { status: 'error', message: MSG.login }, bc)
    // Chỉ mở từ trong aris (same-origin) hay gõ thẳng (none); trình duyệt cũ không gửi header thì cho qua.
    const site = c.req.header('sec-fetch-site')
    if (site !== undefined && site !== 'same-origin' && site !== 'none') return popup(c, appOrigin, provider, { status: 'error', message: MSG.crossSite }, bc)
    const botId = c.req.query('botId'), channelId = c.req.query('channelId')
    try {
      const target = await withTenant(deps.appDb, ctx.tenant, async (tx) => {
        if (channelId) {
          // Nối lại: chỉ người nối (ownerChannel), và kênh phải cùng nhà cung cấp.
          const ch = await ownerChannel(tx, ctx, channelId)
          if ((OAUTH_KIND_PROVIDER as Record<string, string>)[ch.kind] !== provider) throw new ORPCError('BAD_REQUEST', { message: MSG.wrongKind })
          return { orgId: ch.orgId, spaceId: ch.spaceId, channelId: ch.id }
        }
        // Mới: bot phải thấy được qua RLS và người gọi là chủ bot hoặc quản trị (usableBot).
        const [b] = await tx.select({ id: schema.bot.id, spaceId: schema.bot.spaceId }).from(schema.bot).where(eq(schema.bot.id, botId ?? ''))
        if (!b) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy bot' })
        await usableBot(tx, ctx, b.id, b.spaceId)
        return { orgId: ctx.orgId, spaceId: b.spaceId, botId: b.id }
      })
      const { url } = await deps.channels.oauthStart({ provider, userId: ctx.user.id, ...target })
      if (!oauthRedirectAllowed(deps.env.oauthOrigins, provider, url)) {
        console.error(`[channels-oauth] start: địa chỉ đăng nhập không thuộc ${provider}`)
        return popup(c, appOrigin, provider, { status: 'error', message: MSG.internal }, bc)
      }
      if (bc) setCookie(c, BC_COOKIE, bc, { path: '/api/channels/oauth/', httpOnly: true, sameSite: 'Lax', secure: appOrigin.startsWith('https:'), maxAge: 600 })
      return c.body(null, 302, { ...NO_STORE, location: url })
    } catch (e) {
      if (!(e instanceof ChannelsError || e instanceof ORPCError)) console.error(`[channels-oauth] start lỗi: ${(e as Error)?.name ?? 'unknown'}`)
      return popup(c, appOrigin, provider, { status: 'error', message: errText(e) }, bc)
    }
  })

  app.get('/:provider/callback', async (c) => {
    const provider = providerOf(c)
    if (!provider) return c.body(null, 404)
    const bc = bcOf(getCookie(c, BC_COOKIE))
    const ctx = await ctxOf(c.req.raw.headers)
    if (!ctx) return popup(c, appOrigin, provider, { status: 'error', message: MSG.login }, bc)
    // code/state chỉ chuyển tiếp tới apps/channels (gắn đúng người ở đó): không lưu, không log, không đưa vào trang trả về.
    const state = c.req.query('state') ?? '', code = c.req.query('code')
    if (!state || state.length > STATE_MAX || (code && code.length > CODE_MAX)) return popup(c, appOrigin, provider, { status: 'error', message: MSG.badState }, bc)
    try {
      return popup(c, appOrigin, provider, await deps.channels.oauthCallback({ provider, userId: ctx.user.id, state, ...(code ? { code } : {}) }), bc)
    } catch (e) {
      if (!(e instanceof ChannelsError)) console.error(`[channels-oauth] callback lỗi: ${(e as Error)?.name ?? 'unknown'}`)
      return popup(c, appOrigin, provider, { status: 'error', message: errText(e) }, bc)
    }
  })
  return app
}
