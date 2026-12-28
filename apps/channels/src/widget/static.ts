import { readFileSync } from 'node:fs'
import { Hono } from 'hono'
import { frameAncestors, normalizeOrigin, originAllowed } from '@aris/contracts/widget'
import { loadWidgetChannel } from '@aris/db'
import type { Deps } from '../deps.ts'

// Đọc một lần lúc khởi động, giữ trong bộ nhớ.
const read = (n: string) => readFileSync(new URL(`../../static/${n}`, import.meta.url), 'utf8')
const FILES = { frameHtml: read('frame.html'), frameJs: read('frame.js'), frameCss: read('frame.css'), loader: read('loader.js') }

const BLOCKED = `<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Khung chat Aris</title><link rel="stylesheet" href="../frame.css"></head><body><div id="aris-frame"><div class="card"><strong>Website này chưa được phép nhúng</strong><span>Chủ kênh thêm địa chỉ trong cài đặt Aris.</span></div></div></body></html>`

const JS = 'application/javascript; charset=utf-8'

/**
 * Tệp tĩnh của khung chat. Gắn TRƯỚC middleware mã khách và tra kênh của `widgetRoutes`:
 * loader luôn 200 (khoá sai chỉ cảnh báo), frame tự tra kênh để đặt `frame-ancestors`.
 */
export function staticRoutes(d: Deps) {
  const app = new Hono()
  app.get('/frame.js', (c) => c.body(FILES.frameJs, 200, { 'content-type': JS, 'cache-control': 'max-age=300', 'x-content-type-options': 'nosniff' }))
  app.get('/frame.css', (c) => c.body(FILES.frameCss, 200, { 'content-type': 'text/css; charset=utf-8', 'cache-control': 'max-age=300', 'x-content-type-options': 'nosniff' }))

  app.get('/:key/loader.js', async (c) => {
    const ch = await loadWidgetChannel(d.sys, c.req.param('key')).catch(() => null)
    const ok = !!ch && ch.status === 'connected'
    return c.body(ok ? FILES.loader : "console.warn('Aris: mã nhúng không còn dùng được.')", 200, { 'content-type': JS, 'cache-control': 'max-age=300', 'x-content-type-options': 'nosniff' })
  })

  app.get('/:key/frame', async (c) => {
    const ch = await loadWidgetChannel(d.sys, c.req.param('key')).catch(() => null)
    if (!ch || ch.status !== 'connected') return c.json({ code: 'NOT_FOUND', message: 'Không tìm thấy.' }, 404)
    // Xem trước (preview=1): chỉ trang cài đặt của chính Aris được nhúng, không phụ thuộc danh sách website; frame.js không mở phiên ở chế độ này.
    const preview = c.req.query('preview') === '1'
    const ancestors = preview ? (normalizeOrigin(d.env.baseUrl) ?? "'none'") : frameAncestors(ch.allowedOrigins)
    // Bản cài chung tên miền với web: khung chỉ nạp và gọi trong `/w/` của dịch vụ kênh, không mở iframe, không gửi form.
    const w = `${d.env.publicUrl}/w/`
    const csp = `default-src 'none'; img-src 'self' data:; connect-src ${w}; style-src ${w}; script-src ${w}; frame-ancestors ${ancestors}; base-uri 'none'; form-action 'none'`
    const headers = { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': csp, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'strict-origin-when-cross-origin' }
    // Referer có origin ngoài danh sách: trang báo chưa được phép (CSP vẫn chặn nhúng ở trình duyệt).
    const ref = c.req.header('referer')
    const from = ref ? normalizeOrigin(ref) : null
    if (!preview && from && !originAllowed(from, ch.allowedOrigins)) return c.body(BLOCKED, 200, headers)
    return c.body(FILES.frameHtml, 200, headers)
  })
  return app
}
