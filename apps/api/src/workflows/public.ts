// NC19: trang công khai của workflow: biểu mẫu /f/<mã> (kích hoạt trigger.form) và link tiếp tục /w/resume/<token> (bước "Chờ link").
// Không có phiên đăng nhập, không cookie nên không có CSRF để chống; thay vào đó: giới hạn theo IP, ô bẫy, Content-Type form, thân nhỏ,
// mọi giá trị người dùng đi qua esc() trước khi vào HTML, không ghi token hay giá trị biểu mẫu ra log.
import { createHash, randomUUID } from 'node:crypto'
import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { normChoices, STEP_CONFIG, WORKFLOW_LIMITS } from '@aris/contracts/workflows'
import { readLinkToken, waitingStepOf, workflowByForm, workflowLinkSecret } from '@aris/db'
import type { AppDeps } from '../app.ts'
import { COMMON, esc, FORM_CSP, HTML, PLAIN_CSP, plainPage, shell } from '../apps/serve.ts'
import { clientIp } from '../client-ip.ts'
import { RuntimeError } from '../runtime-client.ts'

type Status = 200 | 400 | 404 | 413 | 415 | 429 | 503
type Field = ReturnType<typeof STEP_CONFIG['trigger.form']['parse']>['fields'][number]

const CODE = /^[A-Za-z0-9_-]{22}$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
const NUMBER = /^-?\d{1,15}([.,]\d{1,10})?$/
// Thân form đã urlencode: chữ có dấu phồng gấp ~9 lần (3 byte UTF-8, mỗi byte thành %XX). Lệch brief (32 KB): nới lên 256 KB để biểu mẫu tiếng Việt dài không bị chặn oan;
// dữ liệu thật vẫn bị chặn bởi giới hạn từng trường và INPUT_MAX bên dưới.
const FORM_BODY_MAX = 256 * 1024
/** Tổng dữ liệu một lần gửi (JSON), dưới 64 KB dữ liệu bước của engine. */
const INPUT_MAX = 60 * 1024
// Dữ liệu link ≤ 8 KB JSON; urlencode tiếng Việt phồng ~9 lần nên thân cho phép lớn hơn nhiều, giới hạn thật nằm ở kiểm JSON.
const LINK_BODY_MAX = 80 * 1024
const TOKEN_MAX = 300
const TEXT_MAX = 500
const LONG_MAX = 5000
const FORM_TYPE = 'application/x-www-form-urlencoded'
/** Tên trường của người soạn đi với tiền tố này để không bao giờ đụng ô bẫy `website` hay trường ẩn của hệ thống. */
const PREFIX = 'f_'

const NOT_USABLE = plainPage('Liên kết này hiện không dùng được', 'Liên kết đã dùng rồi, hết hạn hoặc không đúng. Bạn liên hệ người gửi link để xin liên kết mới.')
const FORM_CLOSED = plainPage('Biểu mẫu đã đóng', 'Biểu mẫu này không còn nhận thông tin nữa.')

/** Giới hạn cửa sổ trượt theo khoá, trong bộ nhớ. Kiểm và ghi trong cùng một bước đồng bộ nên gửi song song cũng không vượt `max`. */
function windowLimiter(o: { max: number; windowMs: number; maxKeys?: number }) {
  const hits = new Map<string, number[]>()
  const maxKeys = o.maxKeys ?? 50_000
  return {
    hit(id: string): boolean {
      const now = Date.now()
      const live = (hits.get(id) ?? []).filter((t) => t > now - o.windowMs)
      if (live.length >= o.max) { hits.delete(id); hits.set(id, live); return false }
      live.push(now)
      hits.delete(id)
      hits.set(id, live)
      if (hits.size > maxKeys) hits.delete(hits.keys().next().value!)
      return true
    },
  }
}

/** Ký tự điều khiển (trừ xuống dòng, tab) không có chỗ trong dữ liệu biểu mẫu. */
const clean = (s: string) => s.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')

type Parsed = { ok: true; params: Map<string, string> } | { ok: false; status: 400 | 415 }
/** Thân form urlencoded; tham số lặp (hai giá trị cho một tên) bị từ chối vì không có nghĩa rõ ràng. */
async function readForm(c: Context): Promise<Parsed> {
  if ((c.req.header('content-type') ?? '').split(';')[0]!.trim().toLowerCase() !== FORM_TYPE) return { ok: false, status: 415 }
  const text = await c.req.text().catch(() => null)
  if (text === null) return { ok: false, status: 400 }
  return paramsOf(new URLSearchParams(text))
}
function paramsOf(sp: URLSearchParams): Parsed {
  const params = new Map<string, string>()
  for (const [k, v] of sp) {
    if (params.has(k)) return { ok: false, status: 400 }
    params.set(k, v)
  }
  return { ok: true, params }
}

/** Kiểm các trường theo FormFieldZ. `shown` giữ nguyên chữ người dùng đã gõ để dựng lại form khi lỗi. */
function validate(fields: Field[], params: Map<string, string>) {
  const shown: Record<string, string> = {}
  const errors: Record<string, string> = {}
  const input: Record<string, string | number> = {}
  for (const f of fields) {
    const raw = clean(params.get(PREFIX + f.key) ?? '')
    const v = f.type === 'long' ? raw.trim() : raw.replace(/\n/g, ' ').trim()
    shown[f.key] = v
    if (!v) {
      if (f.required) errors[f.key] = f.type === 'choice' ? `Vui lòng chọn ${f.label}` : `Vui lòng nhập ${f.label}`
      input[f.key] = ''
      continue
    }
    if (f.type === 'email') {
      if (v.length > 254 || !EMAIL.test(v)) { errors[f.key] = 'Email chưa đúng định dạng'; continue }
    } else if (f.type === 'number') {
      if (!NUMBER.test(v)) { errors[f.key] = 'Vui lòng nhập một con số'; continue }
      input[f.key] = Number(v.replace(',', '.'))
      continue
    } else if (f.type === 'choice') {
      if (!normChoices(f.choices).includes(v)) { errors[f.key] = 'Lựa chọn này không có trong danh sách'; continue }
    } else if (v.length > (f.type === 'long' ? LONG_MAX : TEXT_MAX)) {
      errors[f.key] = `Tối đa ${f.type === 'long' ? LONG_MAX : TEXT_MAX} ký tự`
      continue
    }
    input[f.key] = v
  }
  return { shown, errors, input }
}

function fieldHtml(f: Field, value: string, error: string | undefined): string {
  const name = PREFIX + f.key
  const aria = error ? ` aria-invalid="true" aria-describedby="e-${esc(f.key)}"` : ''
  const req = f.required ? ' required' : ''
  let control: string
  if (f.type === 'long') control = `<textarea name="${esc(name)}" maxlength="${LONG_MAX}"${req}${aria}>${esc(value)}</textarea>`
  else if (f.type === 'choice') {
    control = `<select name="${esc(name)}"${req}${aria}><option value=""></option>${normChoices(f.choices).map((ch) => `<option value="${esc(ch)}"${ch === value ? ' selected' : ''}>${esc(ch)}</option>`).join('')}</select>`
  } else {
    // Số: type=text + inputmode để gõ được dấu phẩy và để giữ nguyên chữ người dùng gõ khi báo lỗi (type=number xoá giá trị không hợp lệ).
    const kind = f.type === 'email' ? 'type="email"' : f.type === 'number' ? 'type="text" inputmode="decimal"' : 'type="text"'
    control = `<input ${kind} name="${esc(name)}" value="${esc(value)}" maxlength="${f.type === 'email' ? 254 : TEXT_MAX}"${req}${aria}>`
  }
  const err = error ? `<p id="e-${esc(f.key)}" class="e" role="alert">${esc(error)}</p>` : ''
  return `<label>${esc(f.label)}${f.required ? ' *' : ''}${control}</label>${err}`
}

function formPage(code: string, submitId: string, cfg: { title: string; intro: string; fields: Field[] }, shown: Record<string, string>, errors: Record<string, string>, top: string | null): string {
  const topErr = top ? `<p class="e" role="alert">${esc(top)}</p>` : ''
  return shell(cfg.title, `<div class="k"><form method="post" action="/f/${esc(code)}"><h1 class="t">${esc(cfg.title)}</h1>${cfg.intro ? `<p class="m">${esc(cfg.intro)}</p>` : ''}${topErr}`
    + `<input type="hidden" name="submitId" value="${esc(submitId)}" autocomplete="off">`
    + cfg.fields.map((f) => fieldHtml(f, shown[f.key] ?? '', errors[f.key])).join('')
    // Ô bẫy: người thật không thấy và không tới được bằng bàn phím; bot điền mọi ô thì lộ ra.
    + '<div class="h" aria-hidden="true"><label>Website<input type="text" name="website" tabindex="-1" autocomplete="off"></label></div>'
    + '<button type="submit">Gửi</button></form></div>')
}

function confirmPage(token: string, stepRunId: string, data: Map<string, string>): string {
  const hidden = [...data].map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`).join('')
  return shell('Xác nhận tiếp tục', `<div class="k"><form method="post" action="/w/resume/${esc(token)}"><h1 class="t">Xác nhận tiếp tục</h1><p class="m">Bấm nút bên dưới để quy trình chạy tiếp.</p>`
    + `<input type="hidden" name="stepRunId" value="${esc(stepRunId)}">${hidden}<button type="submit">Tiếp tục</button></form></div>`)
}

export function workflowPublicRoutes(deps: AppDeps): Hono {
  const app = new Hono()
  // Lỗi bất ngờ: trang chung có đủ header an toàn; chỉ ghi tên lỗi (thông điệp có thể chứa giá trị người dùng hay token trong URL).
  app.onError((e, c) => {
    console.warn('[workflow] trang công khai lỗi', e instanceof Error ? e.name : 'lỗi lạ')
    return c.body(plainPage('Chưa xử lý được', 'Hệ thống đang bận, bạn thử lại sau ít phút.'), 503, { 'content-type': HTML, 'content-security-policy': PLAIN_CSP, ...COMMON })
  })
  const secret = workflowLinkSecret(deps.env.masterKey)
  // 10 lần gửi/phút/IP (trong bộ nhớ). 200/giờ/workflow (riêng cho biểu mẫu) do runtime đếm trong DB dưới khoá space nên gửi song song không lách được.
  const formLimiter = windowLimiter({ max: WORKFLOW_LIMITS.formPerMinutePerIp, windowMs: 60_000 })

  const page = (c: Context, body: string, status: Status, csp: string = PLAIN_CSP, extra: Record<string, string> = {}) =>
    c.body(body, status, { 'content-type': HTML, 'content-security-policy': csp, ...COMMON, ...extra })
  const closed = (c: Context) => page(c, FORM_CLOSED, 404)
  const notUsable = (c: Context, status: Status = 404) => page(c, NOT_USABLE, status)
  // Có ARIS_APP_ORIGIN: trang công khai chỉ phục vụ ở origin đó (link phát ra cũng ở đó), không phục vụ trên tên miền chính nơi có phiên đăng nhập.
  const appHost = deps.env.appOrigin ? new URL(deps.env.appOrigin).host : null
  const hostGuard = async (c: Context, next: () => Promise<void>) => {
    if (appHost && new URL(c.req.url).host !== appHost) return notUsable(c)
    await next()
  }
  app.use('/f/*', hostGuard)
  app.use('/w/*', hostGuard)
  const tooBig = (c: Context) => page(c, plainPage('Dữ liệu quá lớn', 'Dữ liệu gửi lên vượt quá mức cho phép. Bạn hãy rút gọn nội dung rồi gửi lại.'), 413)
  const unavailable = (c: Context) => page(c, plainPage('Chưa xử lý được', 'Hệ thống đang bận, bạn thử lại sau ít phút.'), 503)

  // ----- Biểu mẫu -----
  app.get('/f/:code', async (c) => {
    const code = c.req.param('code')
    if (!CODE.test(code)) return closed(c)
    const w = await workflowByForm(deps.systemDb, code)
    const cfg = w && form(w.graph)
    if (!w || !cfg || !w.runAs) return closed(c)
    return page(c, formPage(code, randomUUID(), cfg, {}, {}, null), 200, FORM_CSP)
  })

  app.post('/f/:code', bodyLimit({ maxSize: FORM_BODY_MAX, onError: (c) => tooBig(c) }), async (c) => {
    const code = c.req.param('code')
    if (!CODE.test(code)) return closed(c)
    if (!formLimiter.hit(clientIp(c))) return page(c, plainPage('Thử lại sau', 'Bạn gửi quá nhiều lần. Thử lại sau ít phút.'), 429, PLAIN_CSP, { 'retry-after': '60' })
    const w = await workflowByForm(deps.systemDb, code)
    const cfg = w && form(w.graph)
    if (!w || !cfg || !w.runAs) return closed(c)
    const body = await readForm(c)
    const posted = body.ok ? body.params.get('submitId') ?? '' : ''
    // Mã lần gửi do trang GET sinh: gửi lại (bấm đúp, thử lại sau lỗi) cùng mã thì runtime không tạo lần chạy thứ hai.
    const hasId = UUID.test(posted)
    const submitId = hasId ? posted.toLowerCase() : randomUUID()
    const again = (shown: Record<string, string>, errors: Record<string, string>, top: string | null, status: Status) => page(c, formPage(code, submitId, cfg, shown, errors, top), status, FORM_CSP)
    if (!body.ok) return again({}, {}, body.status === 415 ? 'Biểu mẫu gửi lên không đúng dạng.' : 'Dữ liệu gửi lên không hợp lệ.', body.status)
    // Ô bẫy có giá trị: trả trang cảm ơn như thường, không chạy gì (bot không biết mình bị bỏ qua).
    if (body.params.get('website')) return page(c, plainPage('Đã gửi', cfg.thanks), 200)
    const { shown, errors, input } = validate(cfg.fields, body.params)
    if (Object.keys(errors).length) return again(shown, errors, null, 400)
    if (!hasId) return again(shown, {}, 'Phiên điền biểu mẫu đã hết hiệu lực. Bạn kiểm tra lại thông tin rồi bấm Gửi.', 400)
    if (Buffer.byteLength(JSON.stringify(input)) > INPUT_MAX) return again(shown, {}, 'Nội dung quá dài, bạn hãy rút gọn rồi gửi lại.', 400)
    // Khoá chống chạy đôi gồm cả nội dung: bấm đúp và gửi lại y nguyên thì trùng; cùng submitId mà nội dung khác thì là lần gửi khác, không bị nuốt.
    const dedupeKey = createHash('sha256').update(`${submitId}\n${JSON.stringify(input)}`).digest('hex')
    try {
      await deps.runtime.workflows('start', { workflowId: w.id, mode: 'real', trigger: 'form', input, runAs: w.runAs, tainted: true, dedupeKey })
    } catch (e) {
      if (e instanceof RuntimeError) {
        if (e.code === 'LIMIT') return again(shown, {}, 'Biểu mẫu này vừa nhận quá nhiều lượt gửi. Bạn giữ nguyên thông tin và bấm Gửi lại sau ít phút.', 429)
        if (e.code === 'INVALID' || e.code === 'NOT_FOUND') return closed(c)
      }
      // Chỉ ghi tên lỗi: thông điệp và dữ liệu có thể chứa giá trị người dùng.
      console.warn('[workflow] gửi biểu mẫu chưa được', e instanceof Error ? e.name : 'lỗi lạ')
      // Không rõ đã nhận chưa (hết hạn chờ, mất kết nối): form giữ cùng mã lần gửi nên bấm Gửi lại không tạo trùng.
      return again(shown, {}, 'Chưa rõ biểu mẫu đã được nhận chưa. Bạn bấm Gửi lại: nếu đã nhận rồi thì sẽ không bị gửi hai lần.', 503)
    }
    return page(c, plainPage('Đã gửi', cfg.thanks), 200)
  })

  // ----- Link tiếp tục -----
  // /w/tiep giữ vĩnh viễn: link đã gửi khách qua email, tin nhắn.
  const runOf = (token: string): string | null => (token.length > TOKEN_MAX ? null : readLinkToken(token, secret))

  app.on('GET', ['/w/resume/:token', '/w/tiep/:token'], async (c) => {
    const token = c.req.param('token')
    const runId = runOf(token)
    if (!runId) return notUsable(c)
    // Chỉ link của lần chạy còn đang chờ link: đã bấm, hết hạn hay bị huỷ thì không có bước chờ.
    const step = await deps.systemDb.transaction((tx) => waitingStepOf(tx, runId, 'link'))
    if (!step) return notUsable(c)
    const raw = new URL(c.req.url).search
    if (raw.length > LINK_BODY_MAX) return tooBig(c)
    const q = paramsOf(new URLSearchParams(raw))
    if (!q.ok) return notUsable(c, 400)
    q.params.delete('stepRunId')
    if (dataBytes(q.params) > WORKFLOW_LIMITS.linkDataBytes) return tooBig(c)
    return page(c, confirmPage(token, step.id, q.params), 200, FORM_CSP)
  })

  app.on('POST', ['/w/resume/:token', '/w/tiep/:token'], bodyLimit({ maxSize: LINK_BODY_MAX, onError: (c) => tooBig(c) }), async (c) => {
    const runId = runOf(c.req.param('token'))
    if (!runId) return notUsable(c)
    const body = await readForm(c)
    if (!body.ok) return notUsable(c, body.status)
    const q = paramsOf(new URL(c.req.url).searchParams)
    if (!q.ok) return notUsable(c, 400)
    const stepRunId = body.params.get('stepRunId') ?? ''
    if (!UUID.test(stepRunId)) return notUsable(c)
    body.params.delete('stepRunId')
    q.params.delete('stepRunId')
    const data = new Map<string, string>()
    for (const [k, v] of q.params) data.set(clean(k), clean(v))
    for (const [k, v] of body.params) {
      if (data.has(clean(k))) return notUsable(c, 400)
      data.set(clean(k), clean(v))
    }
    if (dataBytes(data) > WORKFLOW_LIMITS.linkDataBytes) return tooBig(c)
    const obj = Object.fromEntries(data)
    try {
      const r = await deps.runtime.workflows('link', { runId, stepRunId, data: obj }) as { ok?: boolean }
      if (r.ok === true) return page(c, plainPage('Đã tiếp tục', 'Cảm ơn bạn, quy trình đã được chạy tiếp. Bạn có thể đóng trang này.'), 200)
      return notUsable(c)
    } catch (e) {
      if (e instanceof RuntimeError && e.code === 'INVALID') return tooBig(c)
      if (e instanceof RuntimeError && e.code === 'NOT_FOUND') return notUsable(c)
      console.warn('[workflow] bấm link tiếp tục chưa được', e instanceof Error ? e.name : 'lỗi lạ')
      return unavailable(c)
    }
  })

  return app
}

const dataBytes = (m: Map<string, string>) => Buffer.byteLength(JSON.stringify(Object.fromEntries(m)))

function form(graph: { steps: Array<{ kind: string; config: unknown }> }) {
  const step = graph.steps.find((s) => s.kind === 'trigger.form')
  const p = step && STEP_CONFIG['trigger.form'].safeParse(step.config)
  return p?.success ? p.data : null
}
