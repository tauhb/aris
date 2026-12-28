// Phục vụ trang App (NC8b): link công khai /a/<key>/, tài sản, thư viện đóng gói /a-lib/<ver>/…, xem nội bộ /app-preview/….
//
// Đường dẫn của trang luôn kết thúc bằng "/" (/a/<key>/): trang của bot tham chiếu tài sản bằng `asset/<tên>` tương đối,
// mà CSP chặn <base> (base-uri 'none'), nên /a/<key> chuyển hướng 308 sang /a/<key>/ cho đường tương đối trỏ đúng chỗ.
//
// Trang chạy trong CSP sandbox không allow-same-origin, tức origin rỗng. Đã thử Chrome: yêu cầu ảnh/font từ tài liệu sandbox
// KHÔNG mang cookie SameSite=Lax (coi là khác site), kể cả khi tài liệu mở thẳng ở tab. Vì vậy tài sản của trang có mật khẩu
// và của xem nội bộ không thể kiểm bằng cookie: tài liệu (đã qua kiểm cookie mở khoá hay phiên đăng nhập) được phục vụ ở một
// đường có "vé" ký HMAC (/a/<key>/u/<vé>/, /app-preview/<page>/<version>/<vé>/), và tài sản tương đối nằm dưới đường đó.
// Vé chỉ mở tài sản; tài liệu ở đường có vé vẫn đòi cookie mở khoá hay phiên đăng nhập.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { and, eq } from 'drizzle-orm'
import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { getCookie, setCookie } from 'hono/cookie'
import { APP_LIB_VERSION, APP_LIMITS, appCsp, assetMime, assetNameOk } from '@aris/contracts/apps'
import { bindingData, countView, injectData, pageForServe, readFile, scriptJson, schema, withTenant, type AppPageRow, type AppVersionRow, type Tenant } from '@aris/db'
import type { AppDeps } from '../app.ts'
import { clientIp } from '../client-ip.ts'
import { verifyPassword } from './password.ts'

const KEY = /^[A-Za-z0-9_-]{16,64}$/
const TICKET = /^(\d{13,15})\.([A-Za-z0-9_-]{43})$/
const PREVIEW_TTL_MS = 3600_000
const PW_MAX = 256

export const FORM_CSP = "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'"
export const PLAIN_CSP = "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'"
export const HTML = 'text/html; charset=utf-8'
export const COMMON = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cache-control': 'no-store' } as const

export const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!)

// Trang do Aris vẽ (404, 410, mật khẩu, biểu mẫu công khai, cửa sổ nối tài khoản): một khối giữa nền khung. Chạy dưới CSP
// riêng chặt (không script, không font, ảnh hay tệp ngoài): chỉ style nội tuyến, chữ hệ thống, mũi tên ô chọn vẽ bằng gradient.
// Màu chép từ apps/web/src/styles/tokens.css (test apps/web/test/outside-colors.test.ts so lại); bản tối theo máy.
export const STYLE = `:root{color-scheme:light dark;--frame:#d9e8e5;--sheet-bg:#ffffff;--ground:#ffffff;--text:#10201f;--muted:#4d5f5d;--control:#788b88;--accent:#0b6468;--negative:#a3261d;--primary:#10201f;--primary-ink:#ffffff;--primary-hover:#26403d;--r-block:22px;--r-control:10px;--gap-block:8px}
@media (prefers-color-scheme:dark){:root{--frame:#080d0c;--sheet-bg:#1a2221;--ground:#1a2221;--text:#eef4f3;--muted:#a9b8b5;--control:#6d827e;--accent:#5fd0c3;--negative:#ff9a8d;--primary:#eef4f3;--primary-ink:#080d0c;--primary-hover:#d2e3e0}}
body{margin:0;background:var(--frame);color:var(--text);font:15px/22px system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{min-height:100vh;display:flex;align-items:center;justify-content:center;padding:var(--gap-block);box-sizing:border-box}
.k{background:var(--sheet-bg);border-radius:var(--r-block);width:100%;max-width:440px;min-height:320px;padding:40px;box-sizing:border-box;display:flex;flex-direction:column;justify-content:center;gap:6px;overflow-wrap:anywhere}
form{display:flex;flex-direction:column;gap:14px}
.t{font-size:22px;line-height:28px;font-weight:600;letter-spacing:-.02em;margin:0}
.m{color:var(--muted);margin:0;white-space:pre-line}
label{display:flex;flex-direction:column;gap:6px;font-size:14px;font-weight:500}
input,select,textarea{box-sizing:border-box;border:1px solid var(--control);border-radius:var(--r-control);padding:0 12px;font:15px system-ui,sans-serif;color:var(--text);background:var(--ground)}
input,select{min-height:44px}
select{-webkit-appearance:none;appearance:none;padding-right:36px;background:linear-gradient(45deg,transparent 50%,var(--muted) 50%) right 18px center/5px 5px no-repeat,linear-gradient(135deg,var(--muted) 50%,transparent 50%) right 13px center/5px 5px no-repeat,var(--ground)}
@media (forced-colors:active){select{-webkit-appearance:auto;appearance:auto}}
textarea{padding:10px 12px;min-height:96px;resize:vertical}
input[aria-invalid=true],select[aria-invalid=true],textarea[aria-invalid=true]{border:2px solid var(--negative)}
.h{position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden}
.e{font-size:13px;color:var(--negative);margin:-8px 0 0}
button{min-height:44px;border:0;border-radius:var(--r-control);background:var(--primary);color:var(--primary-ink);font:600 15px system-ui,sans-serif;cursor:pointer}
button:hover{background:var(--primary-hover)}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
@media (max-width:767px){main{padding:0;align-items:stretch}.k{max-width:none;min-height:0;border-radius:0;padding:24px}}`

export const shell = (title: string, inner: string) => `<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title><style>${STYLE}</style></head><body><main>${inner}</main></body></html>`
export const plainPage = (title: string, body: string) => shell(title, `<div class="k"><h1 class="t">${esc(title)}</h1><p class="m">${esc(body)}</p></div>`)
function passwordForm(key: string, title: string, error: string | null): string {
  const err = error ? `<p id="pw-err" class="e" role="alert">${esc(error)}</p>` : ''
  const aria = error ? ' aria-invalid="true" aria-describedby="pw-err"' : ''
  return shell(title, `<div class="k"><form method="post" action="/a/${key}/unlock"><h1 class="t">${esc(title)}</h1><p class="m">Trang này cần mật khẩu.</p>`
    + `<label>Mật khẩu<input type="password" name="password" autocomplete="current-password" required autofocus maxlength="${PW_MAX}"${aria}></label>${err}`
    + '<button type="submit">Mở trang</button></form></div>')
}

const NOT_FOUND_HTML = plainPage('Không tìm thấy trang', 'Link không đúng hoặc không còn dùng được.')
const EXPIRED_HTML = plainPage('Link đã hết hạn', 'Bạn liên hệ người gửi link để xin link mới.')

/**
 * Giới hạn mở khoá theo (IP, trang), trong bộ nhớ của tiến trình. Giữ chỗ đồng bộ TRƯỚC khi đọc thân và chạy scrypt, nên
 * nhiều yêu cầu song song cũng chỉ tối đa `max` lần tới hàm băm mỗi cửa sổ. Sai `max` lần trong `windowMs` thì khoá cố định
 * `lockMs` tính từ lần sai cuối (không trượt), hết khoá thì đếm lại từ đầu. Đúng mật khẩu thì trả chỗ (không tính là sai).
 */
function unlockLimiter(o: { max: number; windowMs: number; lockMs: number; maxKeys?: number }) {
  type S = { fails: number[]; pending: number; lockedUntil: number }
  const map = new Map<string, S>()
  const maxKeys = o.maxKeys ?? 50_000
  return {
    /** null: đang khoá hoặc hết chỗ. Không thì hàm báo kết quả, trả true khi chưa bị khoá sau lần này. */
    reserve(id: string): null | ((ok: boolean) => boolean) {
      const now = Date.now()
      let s = map.get(id)
      if (!s) {
        s = { fails: [], pending: 0, lockedUntil: 0 }
        map.set(id, s)
        if (map.size > maxKeys) map.delete(map.keys().next().value!)
      }
      s.fails = s.fails.filter((t) => t > now - o.windowMs)
      if (s.lockedUntil > now || s.fails.length + s.pending >= o.max) return null
      s.pending++
      const st = s
      return (ok) => {
        st.pending--
        const t = Date.now()
        if (!ok) {
          st.fails.push(t)
          if (st.fails.length >= o.max) { st.lockedUntil = t + o.lockMs; st.fails = [] }
        }
        if (st.pending === 0 && st.fails.length === 0 && st.lockedUntil <= t) map.delete(id)
        return st.lockedUntil <= t
      }
    },
  }
}

/** Origin lấy từ cấu hình (không bao giờ từ Host hay dữ liệu yêu cầu); có ký tự phá CSP thì từ chối khi khởi động. */
function configOrigin(raw: string, name: string): URL {
  let u: URL
  try { u = new URL(raw) } catch { throw new Error(`${name} không phải URL hợp lệ`) }
  if (!/^https?:$/.test(u.protocol) || u.origin === 'null' || /[;,\s'"]/.test(raw) || /[;,\s'"]/.test(u.origin)) throw new Error(`${name} không hợp lệ cho CSP`)
  return u
}

/** `revalidate`: hỏi lại máy chủ mỗi lần (no-cache + ETag) thay vì immutable: tệp sẽ còn sửa ở cùng đường /a-lib/1/. */
type Lib = { data: Buffer; mime: string; revalidate?: boolean; etag?: string }
const withEtag = (l: Lib): Lib => ({ ...l, etag: `"${createHash('sha256').update(l.data).digest('hex').slice(0, 32)}"` })
function loadLibs(): Record<string, Lib> {
  const require = createRequire(import.meta.url)
  // chart.js không xuất đường dist/*: lấy thư mục của tệp chính rồi đọc bản UMD cạnh nó.
  const chartDir = dirname(require.resolve('chart.js'))
  const js = 'text/javascript; charset=utf-8'
  return {
    'chart.umd.js': { data: readFileSync(join(chartDir, 'chart.umd.js')), mime: js },
    'mermaid.min.js': { data: readFileSync(require.resolve('mermaid/dist/mermaid.min.js')), mime: js },
    'aris-app.css': { data: readFileSync(new URL('../../static/aris-app.css', import.meta.url)), mime: 'text/css; charset=utf-8' },
    // NC25b: aris.runWorkflow (postMessage lên khung Aris). Thêm vào phiên bản thư viện hiện tại (tăng APP_LIB_VERSION sẽ đổi CSP và làm hỏng
    // mọi trang đang nạp /a-lib/1/); vì cùng đường sẽ còn sửa nên tệp này không immutable mà hỏi lại bằng ETag.
    'aris-app.js': withEtag({ data: readFileSync(new URL('../../static/aris-app.js', import.meta.url)), mime: js, revalidate: true }),
  }
}

export function appServeRoutes(deps: AppDeps): Hono {
  const app = new Hono()
  const { env } = deps
  // Spec: sai 5 lần / 15 phút / (IP, trang) → khoá 15 phút.
  const limiter = unlockLimiter({ windowMs: APP_LIMITS.failWindowMs, max: APP_LIMITS.failMax, lockMs: APP_LIMITS.failWindowMs })
  const libs = loadLibs()
  const served = configOrigin(env.appOrigin ?? env.baseUrl, env.appOrigin ? 'ARIS_APP_ORIGIN' : 'ARIS_BASE_URL')
  const base = configOrigin(env.baseUrl, 'ARIS_BASE_URL')
  const origin = served.origin
  const libBase = `${origin}/a-lib/${APP_LIB_VERSION}/`
  // Xem nội bộ chạy trên origin chính: thư viện lấy từ origin chính để đường gốc /a-lib/… trong trang của bot trỏ đúng.
  const previewLibBase = `${base.origin}/a-lib/${APP_LIB_VERSION}/`
  // Cookie mở khoá có Secure, trừ khi origin phục vụ là http trên máy cục bộ (dev, test, e2e chạy http://localhost):
  // trình duyệt không lưu cookie Secure gửi qua http nên không bỏ thì không mở khoá được ở đó. Mọi origin khác luôn Secure.
  const secureCookie = !(served.protocol === 'http:' && (['localhost', '127.0.0.1', '[::1]'].includes(served.hostname) || served.hostname.endsWith('.localhost')))

  const mac = (parts: Array<string | number | null>) => createHmac('sha256', env.authSecret).update(JSON.stringify(parts)).digest('base64url')
  const ticket = (parts: Array<string | null>, ttlMs: number) => { const exp = Date.now() + ttlMs; return `${exp}.${mac([...parts, exp])}` }
  function ticketOk(t: string | undefined, parts: Array<string | null>): boolean {
    const m = TICKET.exec(t ?? '')
    if (!m) return false
    const exp = Number(m[1])
    if (!(exp > Date.now())) return false
    const want = Buffer.from(mac([...parts, exp])), got = Buffer.from(m[2]!)
    return want.length === got.length && timingSafeEqual(want, got)
  }
  // Ký theo (pageId, public_key, password_hash): đổi mật khẩu hay đổi khoá thì cookie và vé cũ tự hết hiệu lực.
  const unlockParts = (p: AppPageRow) => ['app-unlock', p.id, p.publicKey, p.passwordHash]
  const assetParts = (p: AppPageRow) => ['app-asset', p.id, p.publicKey, p.passwordHash]
  const previewParts = (pageId: string, versionId: string) => ['app-preview', pageId, versionId]
  const cookieName = (p: AppPageRow) => `aris_app_${p.id}`
  const unlocked = (c: Context, p: AppPageRow) => ticketOk(getCookie(c, cookieName(p)), unlockParts(p))

  const hostIsApp = (c: Context) => new URL(c.req.url).host === served.host
  /** Có ARIS_APP_ORIGIN: /a/* chỉ phục vụ khi Host khớp origin đó (trang của bot không chạy trên tên miền chính). */
  const hostOk = (c: Context) => !env.appOrigin || hostIsApp(c)
  /** /a-lib/* là tệp tĩnh vô hại: phục vụ ở origin trang App và cả origin chính (cho xem nội bộ). */
  const libHostOk = (c: Context) => hostOk(c) || new URL(c.req.url).host === base.host

  const html = (c: Context, body: string, status: 200 | 401 | 404 | 410 | 429, csp: string) => c.body(body, status, { 'content-type': HTML, 'content-security-policy': csp, ...COMMON })
  // 404 giống hệt nhau cho mọi trường hợp (khoá sai, đổi khoá, thu hồi, lưu trữ, tài sản không có): cùng thân, cùng header.
  const notFound = (c: Context) => html(c, NOT_FOUND_HTML, 404, PLAIN_CSP)
  const expired = (c: Context) => html(c, EXPIRED_HTML, 410, PLAIN_CSP)
  const form = (c: Context, p: AppPageRow, key: string, error: string | null, status: 200 | 401 | 429) => html(c, passwordForm(key, p.title, error), status, FORM_CSP)

  /** Trang có khai dữ liệu bảng: chạy truy vấn lúc phục vụ (sau khi qua mật khẩu và hạn dùng) và chèn khối JSON. */
  const dataCache = (v: AppVersionRow) => (v.bindings?.length ? { 'cache-control': 'private, no-store' } : {})
  async function htmlOf(version: AppVersionRow): Promise<string> {
    if (!version.bindings?.length) return version.html
    const data = await bindingData(deps.systemDb, version.spaceId, version.bindings, { now: new Date(), timeoutMs: 2000 })
    return injectData(version.html, scriptJson(data))
  }
  async function pageResponse(c: Context, version: AppVersionRow, assetBase: string, embed: string[] | null) {
    return c.body(await htmlOf(version), 200, { 'content-type': HTML, 'content-security-policy': appCsp({ lib: libBase, asset: assetBase, embed }), ...COMMON, ...dataCache(version) })
  }
  async function assetResponse(c: Context, version: AppVersionRow, name: string) {
    const a = assetNameOk(name) ? version.assets.find((x) => x.name === name) : undefined
    if (!a) return notFound(c)
    const f = await deps.systemDb.transaction((tx) => readFile(tx, env.masterKey, a.fileId))
    if (!f || f.id !== a.fileId) return notFound(c)
    return c.body(new Uint8Array(f.data), 200, {
      // Kiểu theo đuôi tên (danh sách trắng ảnh/font), không theo mime đã lưu: không bao giờ trả text/html.
      'content-type': assetMime(name), 'cache-control': 'private, max-age=300', 'content-security-policy': "sandbox; default-src 'none'",
      'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
      // Font tải từ trang sandbox (origin rỗng) đi chế độ CORS: cần cho phép mọi origin (không kèm thông tin đăng nhập).
      'access-control-allow-origin': '*',
    })
  }

  type Loaded = { page: AppPageRow; version: AppVersionRow; key: string }
  /** Trang theo khoá: Response (404/410) hoặc trang và bản đang hiện. */
  async function load(c: Context): Promise<Response | Loaded> {
    const key = c.req.param('key') ?? ''
    if (!hostOk(c) || !KEY.test(key)) return notFound(c)
    const got = await pageForServe(deps.systemDb, key)
    if (!got) return notFound(c)
    if (got.page.expiresAt && got.page.expiresAt.getTime() <= Date.now()) return expired(c)
    return { ...got, key }
  }

  app.get('/a-lib/:ver/:file', (c) => {
    if (!libHostOk(c) || c.req.param('ver') !== APP_LIB_VERSION) return notFound(c)
    const f = Object.hasOwn(libs, c.req.param('file')) ? libs[c.req.param('file')] : undefined
    if (!f) return notFound(c)
    const common = { 'x-content-type-options': 'nosniff', 'access-control-allow-origin': '*' }
    if (f.revalidate && f.etag) {
      const h = { ...common, 'cache-control': 'no-cache', etag: f.etag }
      if (c.req.header('if-none-match') === f.etag) return c.body(null, 304, h)
      return c.body(new Uint8Array(f.data), 200, { ...h, 'content-type': f.mime })
    }
    return c.body(new Uint8Array(f.data), 200, { ...common, 'content-type': f.mime, 'cache-control': 'public, max-age=31536000, immutable' })
  })

  app.get('/a/:key', (c) => {
    const key = c.req.param('key')
    if (!hostOk(c) || !KEY.test(key)) return notFound(c)
    return c.redirect(`/a/${key}/`, 308)
  })

  app.get('/a/:key/', async (c) => {
    const got = await load(c)
    if (got instanceof Response) return got
    const { page, version, key } = got
    if (page.passwordHash) {
      if (!unlocked(c, page)) return form(c, page, key, null, 200)
      return c.redirect(`/a/${key}/u/${ticket(assetParts(page), APP_LIMITS.unlockTtlMs)}/`, 303)
    }
    // Chỉ đếm khi trả HTML của trang thành công (GET, không tính HEAD); không lưu gì về người xem.
    if (c.req.method === 'GET') await countView(deps.systemDb, page.id)
    return pageResponse(c, version, `${origin}/a/${key}/asset/`, page.embedOrigins)
  })

  app.get('/a/:key/u/:t/', async (c) => {
    const got = await load(c)
    if (got instanceof Response) return got
    const { page, version, key } = got
    if (!page.passwordHash) return c.redirect(`/a/${key}/`, 308)
    if (!unlocked(c, page)) return form(c, page, key, null, 200)
    const t = c.req.param('t')
    if (!ticketOk(t, assetParts(page))) return c.redirect(`/a/${key}/u/${ticket(assetParts(page), APP_LIMITS.unlockTtlMs)}/`, 303)
    if (c.req.method === 'GET') await countView(deps.systemDb, page.id)
    // Có mật khẩu: không cho nhúng, dù có danh sách website.
    return pageResponse(c, version, `${origin}/a/${key}/u/${t}/asset/`, null)
  })

  app.get('/a/:key/asset/:name', async (c) => {
    const got = await load(c)
    if (got instanceof Response) return got
    if (got.page.passwordHash) return notFound(c)
    return assetResponse(c, got.version, c.req.param('name'))
  })

  app.get('/a/:key/u/:t/asset/:name', async (c) => {
    const got = await load(c)
    if (got instanceof Response) return got
    if (!got.page.passwordHash || !ticketOk(c.req.param('t'), assetParts(got.page))) return notFound(c)
    return assetResponse(c, got.version, c.req.param('name'))
  })

  app.post('/a/:key/unlock', bodyLimit({ maxSize: 4096, onError: (c) => notFound(c) }), async (c) => {
    const got = await load(c)
    if (got instanceof Response) return got
    const { page, key } = got
    if (!page.passwordHash) return c.redirect(`/a/${key}/`, 303)
    const done = limiter.reserve(`${clientIp(c)}:${page.id}`)
    if (!done) return form(c, page, key, 'Thử lại sau 15 phút.', 429)
    let ok = false, open = false
    try {
      const body = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>)
      const pw = typeof body.password === 'string' ? body.password : ''
      // verifyPassword chuẩn hoá NFC giống lúc băm; mật khẩu rỗng hay quá dài coi như sai (không băm chuỗi khổng lồ).
      ok = pw.length > 0 && pw.length <= PW_MAX && await verifyPassword(pw, page.passwordHash)
    } finally {
      // Lỗi giữa chừng cũng tính là một lần sai: chỗ đã giữ luôn được trả, không kẹt khoá.
      open = done(ok)
    }
    if (!ok) return open ? form(c, page, key, 'Mật khẩu chưa đúng.', 401) : form(c, page, key, 'Thử lại sau 15 phút.', 429)
    setCookie(c, cookieName(page), ticket(unlockParts(page), APP_LIMITS.unlockTtlMs), {
      path: `/a/${key}`, httpOnly: true, secure: secureCookie, sameSite: 'Lax', maxAge: Math.floor(APP_LIMITS.unlockTtlMs / 1000),
    })
    return c.redirect(`/a/${key}/`, 303)
  })

  // Xem nội bộ: trên origin chính (cần phiên đăng nhập). Có ARIS_APP_ORIGIN thì không phục vụ trên origin của trang App.
  async function tenantOf(c: Context): Promise<Tenant | null> {
    const s = await deps.auth.api.getSession({ headers: c.req.raw.headers })
    if (!s) return null
    const [m] = await deps.systemDb.select().from(schema.member).where(eq(schema.member.userId, s.user.id))
    return m ? { userId: s.user.id, orgId: m.organizationId } : null
  }
  /** Bản của trang mà người đăng nhập thấy được (RLS theo thành viên space); 401 chưa đăng nhập, 404 không thấy. */
  async function previewVersion(c: Context): Promise<Response | AppVersionRow> {
    if (env.appOrigin && hostIsApp(c)) return notFound(c)
    const t = await tenantOf(c)
    if (!t) return c.body('Chưa đăng nhập', 401, { 'content-type': 'text/plain; charset=utf-8', ...COMMON })
    const { pageId, versionId } = c.req.param() as { pageId: string; versionId: string }
    const [v] = await withTenant(deps.appDb, t, (tx) => tx.select().from(schema.appVersion).where(and(eq(schema.appVersion.id, versionId), eq(schema.appVersion.pageId, pageId))))
    return v ?? notFound(c)
  }
  const previewTicketUrl = (pageId: string, versionId: string) => `/app-preview/${pageId}/${versionId}/${ticket(previewParts(pageId, versionId), PREVIEW_TTL_MS)}/`
  // frame-ancestors là origin web Aris (đã kiểm không có ký tự phá CSP); chỉ web Aris nhúng được khung xem trước.
  const previewCsp = (assetBase: string) => appCsp({ lib: previewLibBase, asset: assetBase, embed: null }).replace("frame-ancestors 'none'", `frame-ancestors ${base.origin}`)

  const previewStart = async (c: Context) => {
    const v = await previewVersion(c)
    if (v instanceof Response) return v
    return c.redirect(previewTicketUrl(v.pageId, v.id), 303)
  }
  app.get('/app-preview/:pageId/:versionId', previewStart)
  app.get('/app-preview/:pageId/:versionId/', previewStart)

  app.get('/app-preview/:pageId/:versionId/:t/', async (c) => {
    const v = await previewVersion(c)
    if (v instanceof Response) return v
    const t = c.req.param('t')
    if (!ticketOk(t, previewParts(v.pageId, v.id))) return c.redirect(previewTicketUrl(v.pageId, v.id), 303)
    // Không cộng lượt xem.
    return c.body(await htmlOf(v), 200, { 'content-type': HTML, 'content-security-policy': previewCsp(`${base.origin}/app-preview/${v.pageId}/${v.id}/${t}/asset/`), ...COMMON, ...dataCache(v) })
  })

  app.get('/app-preview/:pageId/:versionId/:t/asset/:name', async (c) => {
    if (env.appOrigin && hostIsApp(c)) return notFound(c)
    const { pageId, versionId, t } = c.req.param() as { pageId: string; versionId: string; t: string }
    if (!ticketOk(t, previewParts(pageId, versionId))) return notFound(c)
    const [v] = await deps.systemDb.select().from(schema.appVersion).where(and(eq(schema.appVersion.id, versionId), eq(schema.appVersion.pageId, pageId)))
    return v ? assetResponse(c, v, c.req.param('name')) : notFound(c)
  })

  return app
}
