import { applyApiAuth, sourceFetch, SourceEgressError, type SourceNet } from '@aris/contracts/source-egress'
import type { ApiOperation, ApiSpec } from '@aris/db'

export const API_RESPONSE_MAX = 1_000_000
export const API_CUT_NOTE = '[đã cắt: phản hồi quá 1 MB]'
/** Tham số của bot sai hay thiếu: báo lại bot, không gửi gì. */
export class ApiArgError extends Error {}
export interface BuiltRequest { url: string; method: string; headers: Record<string, string>; body?: string; secretHeaders: string[] }
export interface ApiCallResult { ok: boolean; text: string; /** Đã gửi request ra ngoài (để nhiễm lượt). */ sent: boolean; reauth?: boolean; /** Mã HTTP của phản hồi (khi đã nhận). */ status?: number
  /** Thao tác không phải GET/HEAD đã qua chuyển hướng: yêu cầu đã tới một máy chủ, mọi lỗi sau đó đều không chắc đã chạy hay chưa. */ passed?: boolean }

/** Header bot không được đặt qua tham số. */
const RESERVED = new Set(['host', 'content-length', 'content-type', 'authorization', 'cookie', 'connection', 'transfer-encoding', 'proxy-authorization'])
const NAME = /^[_A-Za-z][_0-9A-Za-z]*$/
const TYPE = /^[[\]!_0-9A-Za-z]+$/
const SELECTION = /^[_0-9A-Za-z{} ]*$/
const PATH = /^[_A-Za-z][_0-9A-Za-z]*(\.[_A-Za-z][_0-9A-Za-z]*){0,4}$/
/** Tên header theo token RFC 7230; phương thức HTTP. */
const TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/
const METHOD = /^[A-Z]+$/
/** Giá trị header: chỉ latin1, không có CR/LF/NUL (Node ném lỗi lúc gửi, tức lỗi sau khi đã tính là gửi). */
// biome-ignore lint/suspicious/noControlCharactersInRegex: kiểm ký tự điều khiển trong giá trị header
const HEADER_VALUE = /^[^\u0000\r\n\u0100-\uffff]*$/
/** Mật khẩu Basic ngắn hơn mức này không che riêng (quá ngắn thì che nhầm chữ thường). */
const BASIC_PASS_MIN = 6
/** Phần đầu khoá dài từ mức này ở cuối văn bản bị cắt thì che (khoá vắt qua mốc cắt). */
const TAIL_MIN = 4

/** Bí mật cần che của một nguồn API: khoá; Basic thêm mật khẩu đứng riêng khi đủ dài. */
export function apiSecrets(spec: ApiSpec, secret: string | null): string[] {
  if (!secret) return []
  const out = [secret]
  if (spec.auth.type === 'basic' && secret.includes(':')) { const pass = secret.slice(secret.indexOf(':') + 1); if (pass.length >= BASIC_PASS_MIN) out.push(pass) }
  return out
}

/** Các dạng một bí mật có thể hiện lại trong phản hồi: thô, percent-encoding (hoa, thường), dạng form (URLSearchParams), chuỗi JSON, base64, base64url. */
function formsOf(t: string): string[] {
  const pct = encodeURIComponent(t), form = new URLSearchParams({ k: t }).toString().slice(2)
  const lower = (x: string) => x.replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase())
  return [...new Set([t, pct, lower(pct), form, lower(form), JSON.stringify(t).slice(1, -1), Buffer.from(t).toString('base64'), Buffer.from(t).toString('base64url')])].filter(Boolean)
    .sort((a, b) => b.length - a.length)
}

/**
 * Che bí mật (mọi dạng ở formsOf) trong văn bản trả bot. `tail`: văn bản đã bị cắt ở cuối, che cả phần đầu của bí mật (từ TAIL_MIN ký tự) nằm ở cuối.
 * Dùng chung cho kết quả kết nối MCP và nguồn API.
 */
export function scrubSecrets(text: string, secrets: Array<string | null>, tail = false): string {
  let out = text
  const forms = [...new Set(secrets.filter((x): x is string => !!x).flatMap(formsOf))].sort((a, b) => b.length - a.length)
  for (const f of forms) out = out.split(f).join('[đã che]')
  if (tail) {
    for (const f of forms) for (let k = f.length - 1; k >= TAIL_MIN; k--) if (out.endsWith(f.slice(0, k))) { out = `${out.slice(0, out.length - k)}[đã che]`; break }
  }
  return out
}

export { derivedKind } from '@aris/contracts'

/** Cây chọn từ danh sách đường dẫn `a.b.c` (tối đa 50 đường dẫn, sâu 5 tầng). */
function selectionOf(paths: unknown[]): string {
  if (paths.length > 50 || paths.some((p) => typeof p !== 'string' || !PATH.test(p))) throw new ApiArgError('select sai dạng: danh sách tên trường dạng a.b, tối đa 50')
  type Node = Map<string, Node>
  const root: Node = new Map()
  for (const p of paths as string[]) {
    let cur = root
    for (const seg of p.split('.')) { if (!cur.has(seg)) cur.set(seg, new Map()); cur = cur.get(seg)! }
  }
  const render = (n: Node): string => [...n].map(([k, v]) => (v.size ? `${k} { ${render(v)} }` : k)).join(' ')
  return render(root)
}

export function graphqlDocument(op: ApiOperation, select?: unknown): string {
  const g = op.graphql
  // Tên trường, đối số, kiểu và chọn mặc định đến từ introspection của nguồn ngoài: kiểm khuôn trước khi ghép vào document.
  if (!g || (g.op !== 'query' && g.op !== 'mutation') || !NAME.test(g.field) || g.args.some((a) => !NAME.test(a.name) || !TYPE.test(a.type)) || !SELECTION.test(g.selection)) throw new ApiArgError('thao tác GraphQL không hợp lệ')
  const defs = g.args.map((a) => `$${a.name}: ${a.type}`).join(', ')
  const call = g.args.length ? `${g.field}(${g.args.map((a) => `${a.name}: $${a.name}`).join(', ')})` : g.field
  const sel = Array.isArray(select) && select.length ? selectionOf(select) : g.selection
  return `${g.op} Aris${defs ? `(${defs})` : ''} { ${call}${sel ? ` { ${sel} }` : ''} }`
}

/** Dựng request từ thao tác và đối số của bot; khoá gắn sau cùng (tham số không đè được header đăng nhập). */
export function buildRequest(spec: ApiSpec, op: ApiOperation, args: Record<string, unknown>, secret: string | null): BuiltRequest {
  if (spec.auth.type !== 'none' && !secret) throw new ApiArgError('nguồn cần khoá mà chưa có khoá')
  const headers: Record<string, string> = { accept: 'application/json' }
  if (op.graphql) {
    for (const a of op.graphql.args) if (a.type.endsWith('!') && (args[a.name] === undefined || args[a.name] === null)) throw new ApiArgError(`thiếu tham số ${a.name}`)
    const query = graphqlDocument(op, args.select)
    const variables = Object.fromEntries(op.graphql.args.filter((a) => args[a.name] !== undefined).map((a) => [a.name, args[a.name]]))
    const url = new URL(spec.baseUrl)
    headers['content-type'] = 'application/json'
    const secretHeaders = applyApiAuth(headers, url, spec.auth, secret)
    checkHeaders(headers)
    return { url: url.toString(), method: 'POST', headers, body: JSON.stringify({ query, variables }), secretHeaders }
  }
  const b = op.bind ?? { path: [], query: [], header: [], body: false }
  let path = op.path ?? '/'
  for (const name of b.path) {
    const v = args[name]
    if (v === undefined || v === null || v === '') throw new ApiArgError(`thiếu tham số ${name}`)
    // '.' và '..' qua encodeURIComponent vẫn nguyên, URL sẽ gộp thành đoạn đường dẫn khác (đi ra ngoài thao tác đã khai).
    if (String(v) === '.' || String(v) === '..') throw new ApiArgError(`tham số ${name} không hợp lệ`)
    path = path.replaceAll(`{${name}}`, encodeURIComponent(String(v)))
  }
  const base = new URL(spec.baseUrl)
  const url = new URL(`${base.pathname.replace(/\/+$/, '')}${path.startsWith('/') ? path : `/${path}`}`, base.origin)
  for (const [k, v] of base.searchParams) url.searchParams.append(k, v)
  for (const name of b.query) {
    const v = args[name]
    if (v === undefined || v === null) continue
    for (const one of Array.isArray(v) ? v : [v]) url.searchParams.append(name, typeof one === 'object' ? JSON.stringify(one) : String(one))
  }
  for (const name of b.header) {
    const v = args[name]
    if (v === undefined || v === null || RESERVED.has(name.toLowerCase())) continue
    if (!TOKEN.test(name)) throw new ApiArgError(`header ${name.slice(0, 64)} không hợp lệ`)
    // Ký tự điều khiển (xuống dòng, NUL…) thành dấu cách: không chèn được header khác.
    // biome-ignore lint/suspicious/noControlCharactersInRegex: bỏ ký tự điều khiển khỏi giá trị header
    headers[name.toLowerCase()] = String(v).replace(/[\u0000-\u001f\u007f]+/g, ' ')
  }
  const required = Array.isArray((op.params as { required?: unknown }).required) ? (op.params as { required: unknown[] }).required : []
  let body: string | undefined
  if (b.body && args.body !== undefined) { body = JSON.stringify(args.body); headers['content-type'] = 'application/json' }
  else if (b.body && required.includes('body')) throw new ApiArgError('thiếu tham số body')
  const method = (op.method ?? 'GET').toUpperCase()
  if (!METHOD.test(method)) throw new ApiArgError('thao tác có phương thức không hợp lệ')
  const secretHeaders = applyApiAuth(headers, url, spec.auth, secret)
  checkHeaders(headers)
  return { url: url.toString(), method, headers, ...(body !== undefined ? { body } : {}), secretHeaders }
}

/** Kiểm mọi header trước khi gửi (cả header khoá): sai thì BAD_PARAMS, không gửi. Câu lỗi chỉ nêu tên header, không nêu giá trị. */
function checkHeaders(headers: Record<string, string>): void {
  for (const [k, v] of Object.entries(headers)) {
    if (!TOKEN.test(k)) throw new ApiArgError(`header ${k.slice(0, 64)} không hợp lệ`)
    if (!HEADER_VALUE.test(v)) throw new ApiArgError(`giá trị header ${k} không hợp lệ (chỉ nhận ký tự latin1)`)
  }
}

/** Khoá api_key đặt trong query: applyApiAuth không trả tên header, sourceFetch cần tên tham số để che khoá trong URL trả về. */
const secretQueryOf = (spec: ApiSpec): string[] => (spec.auth.type === 'api_key' && spec.auth.in === 'query' ? [spec.auth.name ?? 'X-Api-Key'] : [])

const sameOrigin = (a: string, b: string) => { try { return new URL(a).origin === new URL(b).origin } catch { return false } }

/** Gọi một thao tác qua bộ chặn địa chỉ: 30 giây, 1 MB (cắt kèm ghi chú), chuyển hướng ≤3. Không tự gọi lại. */
export async function callApi(p: { spec: ApiSpec; op: ApiOperation; args: Record<string, unknown>; secret: string | null; net: SourceNet; label: string }): Promise<ApiCallResult> {
  let req: BuiltRequest
  try { req = buildRequest(p.spec, p.op, p.args, p.secret) } catch (e) {
    if (e instanceof ApiArgError) return { ok: false, sent: false, text: `[BAD_PARAMS] ${e.message}` }
    throw e
  }
  let r: Awaited<ReturnType<typeof sourceFetch>>
  const writes = !['GET', 'HEAD'].includes(req.method.toUpperCase())
  try {
    r = await sourceFetch(req.url, { method: req.method, headers: req.headers, body: req.body, maxBytes: API_RESPONSE_MAX, secretHeaders: req.secretHeaders, secretQuery: secretQueryOf(p.spec) }, p.net)
  } catch (e) {
    if (!(e instanceof SourceEgressError)) throw e
    const passed = (writes && e.hops > 0) || undefined
    if (e.code === 'TIMEOUT') return { ok: false, sent: true, passed, text: `[TIMEOUT] Gọi ${p.label} quá 30 giây chưa có phản hồi. Chưa biết thao tác đã chạy hay chưa; đừng tự gọi lại thao tác ghi.` }
    if (e.code === 'NETWORK') return { ok: false, sent: true, passed, text: `[NETWORK] ${e.message}` }
    return { ok: false, sent: e.hops > 0, passed, text: `[${e.code.startsWith('DENIED') ? 'DENIED' : e.code}] ${e.message}` }
  }
  const passed = (writes && r.hops > 0) || undefined
  // Ruling (controller): chỉ 401 từ đúng origin gốc mới là khoá hỏng (needs_reauth). 403, hay 401 sau chuyển hướng sang origin khác,
  // chỉ báo bot: một thành viên gọi thao tác không có quyền không được làm hỏng kết nối dùng chung của cả công ty.
  if (r.status === 401 && sameOrigin(r.url, req.url)) return { ok: false, sent: true, passed, reauth: true, status: r.status, text: `[NEEDS_REAUTH] ${p.label} từ chối khoá (HTTP 401).` }
  if (r.status === 401 || r.status === 403) return { ok: false, sent: true, passed, status: r.status, text: `[FORBIDDEN] ${p.label}: API từ chối quyền với thao tác này (HTTP ${r.status}).` }
  const secrets = apiSecrets(p.spec, p.secret)
  if (r.status === 429) {
    // Retry-After do máy chủ ngoài viết: che khoá, cắt ngắn trước khi đưa bot.
    const ra = r.headers['retry-after'] === undefined ? undefined : scrubSecrets(r.headers['retry-after'], secrets).slice(0, 64)
    return { ok: false, sent: true, passed, status: 429, text: `[RATE_LIMITED] ${p.label} báo gọi quá nhiều. Thử lại sau ${ra ? `${/^\d+$/.test(ra) ? `${ra} giây` : ra} (Retry-After: ${ra})` : 'ít phút'}.` }
  }
  // Che trước mọi lần cắt: khoá vắt qua mốc cắt không lọt phần nào; thân bị cắt ở 1 MB thì che cả phần đầu khoá nằm ở cuối.
  let text = scrubSecrets(r.body.toString('utf8'), secrets, r.truncated)
  if (r.truncated) text = `${text}\n${API_CUT_NOTE}`
  if (r.status >= 500) return { ok: false, sent: true, passed, status: r.status, text: `[HTTP_${r.status}] ${p.label} lỗi máy chủ. Không tự gọi lại thao tác ghi.\n${scrubSecrets(text.slice(0, 2000), secrets, true)}` }
  if (p.op.graphql && !r.truncated) {
    try { const j = JSON.parse(text) as { data?: unknown; errors?: unknown[] }; if (j.errors?.length && (j.data === null || j.data === undefined || p.op.graphql.op === 'mutation')) return { ok: false, sent: true, passed, status: r.status, text } } catch { /* không phải JSON: trả nguyên */ }
  }
  return { ok: r.status < 400, sent: true, passed, status: r.status, text: r.status < 400 ? text : `HTTP ${r.status}\n${text}` }
}
