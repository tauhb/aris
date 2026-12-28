import { LIB_LIMITS } from '@aris/contracts'
import { request as httpRequest, type IncomingMessage } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { isIP } from 'node:net'
import type { Readable } from 'node:stream'
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib'
import { HandError } from './computers/hub.ts'
import { pinnedLookup, resolveChecked, type SafeFetchOptions } from './secrets/egress.ts'

/**
 * Tải trang cho tool `web_fetch` của bot. Runner dsh không tự ra mạng: bridge chuyển lời gọi về đây (tin `web.fetch`).
 * Luật như safeFetch: phân giải DNS, chặn mọi IP thuộc BLOCKED_CIDRS, nối đúng IP đã kiểm (TLS vẫn kiểm theo tên miền),
 * chỉ theo redirect cùng origin (tối đa 5, mỗi bước kiểm lại), có trần thời gian và dung lượng.
 * Khác safeFetch ở chỗ trang web hay dùng http: nhận http cổng 80 và https cổng 443.
 * Phân loại nội dung, giải mã charset và các trần giữ như provider `web-fetch-http` của dsh; dsh (tool-web) vẫn đổi html sang markdown.
 */
export interface WebFetchNet extends Pick<SafeFetchOptions, 'lookup' | 'ca' | 'isBlocked'> {
  timeoutMs: number; maxBytes: number; maxBodyChars: number; maxRedirects: number; userAgent: string
  /** Chỉ test đặt: các cổng được phép cho cả http và https, thay cho 80/443. */
  ports?: number[]
}

/** Trần mặc định giống provider http của dsh (5 MB, 100.000 ký tự, 30 giây, 5 redirect). */
export const WEB_NET: WebFetchNet = { timeoutMs: 30_000, maxBytes: 5_000_000, maxBodyChars: 100_000, maxRedirects: 5, userAgent: 'aris-web-fetch/1.0' }

/** Mã lỗi trùng với mã của dsh-web để model và log đọc như nhau. */
export type WebFetchCode = 'WEB_INVALID_URL' | 'WEB_BLOCKED_URL' | 'WEB_REDIRECT_BLOCKED' | 'WEB_FETCH_TOO_LARGE' | 'WEB_FETCH_TIMEOUT'
  | 'WEB_UNSUPPORTED_CONTENT_TYPE' | 'WEB_PROVIDER_ERROR' | 'WEB_ABORTED'

/** Lỗi trả cho model: message mở đầu bằng [mã] để model biết vì sao và không thử lại vô ích. */
export class WebFetchError extends Error {
  constructor(readonly code: WebFetchCode, message: string) { super(`[${code}] ${message}`); this.name = 'WebFetchError' }
}

export interface WebFetchResult { url: string; statusCode: number; body: { kind: 'html' | 'text'; content: string }; truncated: boolean }

const MAX_URL_LENGTH = 2048
const PORT_RULE = 'web_fetch chỉ tải trang công khai qua http cổng 80 hoặc https cổng 443'

export async function webFetch(url: string, net: WebFetchNet, signal?: AbortSignal): Promise<WebFetchResult> {
  if (signal?.aborted) throw new WebFetchError('WEB_ABORTED', 'web_fetch đã bị huỷ')
  const deadline = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => { timedOut = true; deadline.abort() }, net.timeoutMs)
  const onAbort = () => deadline.abort()
  signal?.addEventListener('abort', onAbort, { once: true })
  try {
    return await follow(url, net, deadline.signal)
  } catch (e) {
    if (timedOut) throw new WebFetchError('WEB_FETCH_TIMEOUT', `quá ${Math.round(net.timeoutMs / 1000)} giây chưa tải xong`)
    if (signal?.aborted) throw new WebFetchError('WEB_ABORTED', 'web_fetch đã bị huỷ')
    if (e instanceof WebFetchError) throw e
    if (e instanceof HandError) throw new WebFetchError(e.code === 'DENIED' ? 'WEB_BLOCKED_URL' : 'WEB_PROVIDER_ERROR', e.message)
    throw new WebFetchError('WEB_PROVIDER_ERROR', `tải thất bại: ${(e as Error).message ?? String(e)}`)
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
    // Huỷ mọi yêu cầu còn dở (thân redirect, luồng bị cắt): trả xong thì không còn socket nào chạy.
    deadline.abort()
  }
}

/** Chờ p nhưng dừng ngay khi signal bị huỷ (DNS treo không giữ lời gọi quá hạn). */
function untilAborted<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new Error('aborted'))
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Error('aborted'))
    signal.addEventListener('abort', onAbort, { once: true })
    p.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort))
  })
}

/** Kiểm URL trước khi ra mạng: độ dài, scheme, không chứa mật khẩu. */
function parseUrl(input: string): URL {
  if (input.length > MAX_URL_LENGTH) throw new WebFetchError('WEB_INVALID_URL', `URL dài quá ${MAX_URL_LENGTH} ký tự`)
  let u: URL
  try { u = new URL(input) } catch { throw new WebFetchError('WEB_INVALID_URL', `URL không hợp lệ: ${input.slice(0, 200)}`) }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new WebFetchError('WEB_INVALID_URL', `scheme "${u.protocol}" không được hỗ trợ (chỉ http và https)`)
  if (u.username || u.password) throw new WebFetchError('WEB_BLOCKED_URL', 'URL không được chứa tên đăng nhập hay mật khẩu')
  return u
}

const isRedirect = (s: number) => s === 301 || s === 302 || s === 303 || s === 307 || s === 308

async function follow(input: string, net: WebFetchNet, signal: AbortSignal): Promise<WebFetchResult> {
  let u = parseUrl(input)
  for (let hops = 0; ; hops++) {
    const res = await once(u, net, signal)
    const status = res.statusCode ?? 0
    if (!isRedirect(status)) return await readBody(res, u, net)
    // Không đọc thân redirect: máy chủ có thể gửi mãi.
    res.destroy()
    if (hops >= net.maxRedirects) throw new WebFetchError('WEB_REDIRECT_BLOCKED', `quá ${net.maxRedirects} lần chuyển hướng`)
    const location = res.headers.location
    if (typeof location !== 'string') throw new WebFetchError('WEB_PROVIDER_ERROR', `phản hồi chuyển hướng (HTTP ${status}) không có Location`)
    let next: URL
    try { next = new URL(location, u) } catch { throw new WebFetchError('WEB_PROVIDER_ERROR', 'Location của chuyển hướng không hợp lệ') }
    next = parseUrl(next.toString())
    // Khác origin thì không tự theo: model gọi lại địa chỉ mới, lời gọi đó qua cửa duyệt và luật mạng từ đầu.
    if (next.origin !== u.origin) throw new WebFetchError('WEB_REDIRECT_BLOCKED', `máy chủ chuyển hướng sang origin khác (${next.origin}); không tự theo, gọi lại web_fetch với địa chỉ đó nếu cần`)
    u = next
  }
}

/** Một yêu cầu GET: kiểm cổng, tên, IP rồi nối đúng IP đã kiểm. */
async function once(u: URL, net: WebFetchNet, signal: AbortSignal): Promise<IncomingMessage> {
  const https = u.protocol === 'https:'
  const port = u.port ? Number(u.port) : https ? 443 : 80
  if (!(net.ports ?? [https ? 443 : 80]).includes(port)) throw new WebFetchError('WEB_BLOCKED_URL', `cổng ${port} không được phép; ${PORT_RULE}`)
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (host === 'localhost' || host.endsWith('.localhost')) throw new WebFetchError('WEB_BLOCKED_URL', `${host} là máy nội bộ; ${PORT_RULE}`)
  let ip: string
  try { ip = await untilAborted(resolveChecked(host, net), signal) } catch (e) {
    if (signal.aborted) throw e
    if (e instanceof HandError) throw new WebFetchError('WEB_BLOCKED_URL', `${host}: ${e.message}; ${PORT_RULE}`)
    throw new WebFetchError('WEB_PROVIDER_ERROR', `không phân giải được ${host}: ${(e as Error).message}`)
  }
  if (signal.aborted) throw new Error('aborted')
  return new Promise((resolve, reject) => {
    const options = {
      host, port, path: `${u.pathname}${u.search}`, method: 'GET', signal, agent: false, lookup: pinnedLookup(ip),
      headers: { 'user-agent': net.userAgent, accept: 'text/html,application/xhtml+xml,text/*;q=0.9,application/json;q=0.8', 'accept-encoding': 'gzip, deflate, br' },
    }
    const req = https
      ? httpsRequest({ ...options, servername: isIP(host) ? undefined : host, ca: net.ca }, resolve)
      : httpRequest(options, resolve)
    req.on('error', reject)
    req.end()
  })
}

/** Đọc thân phản hồi cuối: phân loại, chặn trần byte, giải mã theo charset. */
async function readBody(res: IncomingMessage, u: URL, net: WebFetchNet): Promise<WebFetchResult> {
  const contentType = typeof res.headers['content-type'] === 'string' ? res.headers['content-type'] : null
  const kind = classifyContentType(contentType)
  if (!kind) { res.destroy(); throw new WebFetchError('WEB_UNSUPPORTED_CONTENT_TYPE', `không đọc được loại nội dung "${contentType ?? 'không rõ'}" (chỉ html, văn bản, json, xml)`) }
  let decoder: TextDecoder
  try { decoder = decoderFor(parseCharset(contentType)) } catch (e) { res.destroy(); throw e }
  const declared = Number(res.headers['content-length'])
  if (Number.isFinite(declared) && declared > net.maxBytes) { res.destroy(); throw new WebFetchError('WEB_FETCH_TOO_LARGE', `trang lớn hơn ${net.maxBytes} byte`) }
  let stream: Readable
  try { stream = decoded(res) } catch (e) { res.destroy(); throw e }
  const { bytes, truncatedByBytes } = await readCapped(stream, net.maxBytes, res)
  let text: string
  try { text = decoder.decode(bytes, { stream: decoder.fatal && truncatedByBytes }) } catch {
    throw new WebFetchError('WEB_UNSUPPORTED_CONTENT_TYPE', 'nội dung không phải UTF-8 hợp lệ theo charset khai báo')
  }
  const truncatedByChars = text.length > net.maxBodyChars
  return {
    url: u.toString(), statusCode: res.statusCode ?? 0,
    body: { kind, content: truncatedByChars ? text.slice(0, net.maxBodyChars) : text },
    truncated: truncatedByBytes || truncatedByChars,
  }
}

/** Giải nén theo Content-Encoding (trần byte tính trên dữ liệu đã giải nén nên bom nén cũng bị chặn). */
function decoded(res: IncomingMessage): Readable {
  const raw = String(res.headers['content-encoding'] ?? '').trim()
  const enc = raw.toLowerCase()
  if (enc.includes(',')) throw new WebFetchError('WEB_UNSUPPORTED_CONTENT_TYPE', `không đọc được nội dung nén nhiều lớp (Content-Encoding: ${raw.slice(0, 100)})`)
  const z = enc === 'gzip' || enc === 'x-gzip' ? createGunzip() : enc === 'deflate' ? createInflate() : enc === 'br' ? createBrotliDecompress() : undefined
  if (!z && enc !== '' && enc !== 'identity') throw new WebFetchError('WEB_UNSUPPORTED_CONTENT_TYPE', `không đọc được kiểu nén "${raw.slice(0, 100)}" (chỉ gzip, deflate, br)`)
  if (!z) return res
  res.on('error', (e) => z.destroy(e))
  return res.pipe(z)
}

async function readCapped(stream: Readable, max: number, res: IncomingMessage): Promise<{ bytes: Uint8Array; truncatedByBytes: boolean }> {
  const chunks: Buffer[] = []
  let total = 0, truncatedByBytes = false
  try {
    for await (const chunk of stream as AsyncIterable<Buffer>) {
      const room = max - total
      if (chunk.length > room) { chunks.push(chunk.subarray(0, room)); total += room; truncatedByBytes = true; break }
      chunks.push(chunk); total += chunk.length
    }
  } finally {
    if (truncatedByBytes || !res.complete) { res.destroy(); stream.destroy() }
  }
  return { bytes: Buffer.concat(chunks, total), truncatedByBytes }
}

/** Như dsh: text/html, xhtml là html; text/* và json, xml là văn bản; còn lại (ảnh, nhị phân, không khai) không đọc. */
export function classifyContentType(contentType: string | null): 'html' | 'text' | undefined {
  const mime = (contentType ?? '').replace(/;.*$/s, '').trim().toLowerCase()
  if (mime === 'text/html' || mime === 'application/xhtml+xml') return 'html'
  if (mime.startsWith('text/')) return 'text'
  if (mime === 'application/json' || mime === 'application/xml' || mime.endsWith('+json') || mime.endsWith('+xml')) return 'text'
  return undefined
}

function parseCharset(contentType: string | null): string | undefined {
  return /;\s*charset\s*=\s*"?([^";]+)"?/i.exec(contentType ?? '')?.[1]?.trim().toLowerCase()
}

/** Charset khai báo, mặc định UTF-8. Khai hỏng mà có nhãn UTF-8 thì giải mã UTF-8 nghiêm ngặt; charset lạ thì từ chối. */
function decoderFor(charset: string | undefined): TextDecoder {
  const declared = charset ?? 'utf-8'
  try { return new TextDecoder(declared) } catch {
    if (declared.split(/[\s,]+/).some(isUtf8Label)) return new TextDecoder('utf-8', { fatal: true })
    throw new WebFetchError('WEB_UNSUPPORTED_CONTENT_TYPE', `charset "${declared}" không được hỗ trợ`)
  }
}

function isUtf8Label(label: string): boolean {
  try { return new TextDecoder(label).encoding === 'utf-8' } catch { return false }
}

/** Tối đa lời gọi web_fetch đang tải cùng lúc: mỗi runner (scope) và cả runtime. */
export const WEB_FETCH_LIMITS = { perScope: 4, total: 16 }
const BUSY = '[WEB_PROVIDER_ERROR] aris đang bận tải nhiều trang cùng lúc; đợi một lát rồi gọi lại web_fetch'

type Msg = { type: string; [k: string]: unknown }

/**
 * Sổ lời gọi web_fetch của các runner (tin web.fetch, web.cancel). Khoá `${scope}:${callId}`; `conn` là kết nối runner đã gửi.
 * Quá giới hạn thì trả bận ngay, không tải. callId trùng lời gọi đang chạy thì bỏ lời gọi sau (giữ lời gọi đầu, không gửi gì cho mã đó).
 */
export class WebFetchCalls {
  private calls = new Map<string, { ac: AbortController; scope: string; conn: object }>()
  private readonly perScope: number
  private readonly total: number
  private readonly fetch: typeof webFetch
  constructor(private o: { net: () => WebFetchNet; send: (scope: string, m: Msg) => void; perScope?: number; total?: number; fetch?: typeof webFetch }) {
    this.perScope = o.perScope ?? WEB_FETCH_LIMITS.perScope
    this.total = o.total ?? WEB_FETCH_LIMITS.total
    this.fetch = o.fetch ?? webFetch
  }

  /** Xử lý tin của runner nếu là tin web_fetch; trả false cho tin khác. */
  handle(scope: string, m: Msg, conn: object): boolean {
    if (m.type === 'web.cancel') { this.calls.get(`${scope}:${String(m.callId)}`)?.ac.abort(); return true }
    if (m.type !== 'web.fetch') return false
    const callId = String(m.callId), key = `${scope}:${callId}`
    if (this.calls.has(key)) { console.error(`[runtime] web.fetch trùng callId ${callId} của runner ${scope}, bỏ lời gọi sau`); return true }
    const inScope = [...this.calls.values()].filter((c) => c.scope === scope).length
    if (inScope >= this.perScope || this.calls.size >= this.total) {
      this.o.send(scope, { type: 'web.result', callId, ok: false, code: 'WEB_PROVIDER_ERROR', message: BUSY })
      return true
    }
    const entry = { ac: new AbortController(), scope, conn }
    this.calls.set(key, entry)
    void this.fetch(String(m.url ?? ''), this.o.net(), entry.ac.signal).then(
      (result): Msg => ({ type: 'web.result', callId, ok: true, result }),
      (e): Msg => ({ type: 'web.result', callId, ok: false, code: e instanceof WebFetchError ? e.code : 'WEB_PROVIDER_ERROR', message: e instanceof WebFetchError ? e.message : `[WEB_PROVIDER_ERROR] ${String((e as Error)?.message ?? e)}` }),
    ).then((r) => { if (this.calls.get(key) === entry) this.calls.delete(key); this.o.send(scope, r) })
    return true
  }

  /** Runner mất kết nối: huỷ lời gọi của đúng kết nối đó. */
  abortConn(scope: string, conn: object) { for (const c of this.calls.values()) if (c.scope === scope && c.conn === conn) c.ac.abort() }
  abortAll() { for (const c of this.calls.values()) c.ac.abort() }
}

/**
 * NC6b: kiểm một link cho lint của Thủ thư (GET, đọc tối đa LIB_LIMITS.linkMaxBytes, quá LIB_LIMITS.linkTimeoutMs là hỏng, cùng luật chặn địa chỉ nội bộ của web_fetch).
 * Chuyển hướng sang origin khác, loại nội dung lạ, quá lớn: link vẫn sống. Bị chặn, không kết nối được, quá giờ, HTTP ≥ 400: link hỏng.
 */
export async function checkLinkVia(url: string, net: WebFetchNet, signal?: AbortSignal): Promise<{ ok: boolean; status: number }> {
  try {
    const r = await webFetch(url, { ...net, timeoutMs: LIB_LIMITS.linkTimeoutMs, maxBytes: LIB_LIMITS.linkMaxBytes, maxBodyChars: 1_000 }, signal)
    return { ok: r.statusCode < 400, status: r.statusCode }
  } catch (e) {
    const code = (e as { code?: string }).code
    if (code === 'WEB_REDIRECT_BLOCKED' || code === 'WEB_UNSUPPORTED_CONTENT_TYPE' || code === 'WEB_FETCH_TOO_LARGE') return { ok: true, status: 0 }
    return { ok: false, status: 0 }
  }
}
