import { request as httpsRequest } from 'node:https'
import { isIP } from 'node:net'
import type { SearchSource } from '@aris/db'
import { HandError } from '../computers/hub.ts'
import { pinnedLookup, resolveChecked, type SafeFetchOptions } from '../secrets/egress.ts'

/** Kết quả tìm gọn, cùng khuôn WebSearchResult của dsh-web (runtime không phụ thuộc trực tiếp gói đó). */
export interface WebSearchSource { url: string; title?: string; snippet?: string; publishedAt?: string }
export interface WebSearchResult { content?: string; sources: WebSearchSource[]; truncated: boolean }

/** Mạng cho các nguồn tìm: luật egress như web_fetch (phân giải, chặn IP nội bộ, nối đúng IP đã kiểm), chỉ https. */
export interface SearchNet extends Pick<SafeFetchOptions, 'lookup' | 'ca' | 'ports' | 'isBlocked'> {
  timeoutMs: number; maxBytes: number
  /** Chỉ test đặt: thay địa chỉ gốc của từng nguồn. */
  baseUrls?: Partial<Record<SearchSource, string>>
  /** Chỉ test đặt: hạn chung của cả chuỗi (ms), mặc định SEARCH_CHAIN_BUDGET_MS. */
  budgetMs?: number
  /** Chuỗi đặt: thời gian còn lại của hạn chung; hạn của một nguồn là min(timeoutMs riêng, capMs). */
  capMs?: number
}
export const SEARCH_NET: SearchNet = { timeoutMs: 20_000, maxBytes: 2_000_000 }

export type SearchErrorCode = 'NO_KEY' | 'RATE_LIMITED' | 'REJECTED' | 'EMPTY' | 'NETWORK' | 'BAD_RESPONSE'
/** Lỗi của một nguồn: message ngắn, không chứa khoá hay thân phản hồi. */
export class SearchSourceError extends Error {
  /** reason 'too_large': phản hồi vượt maxBytes (code vẫn BAD_RESPONSE như cũ). */
  constructor(readonly code: SearchErrorCode, message: string, readonly reason?: 'too_large') { super(message); this.name = 'SearchSourceError' }
}

export interface SearchParams { query: string; maxResults: number; key?: string }

/** Che mọi chỗ khoá xuất hiện (kể cả dạng mã hoá URL) bằng ••••. */
export function maskKeys(text: string, keys: Array<string | null | undefined>): string {
  let out = text
  for (const k of keys) {
    if (!k) continue
    for (const v of new Set([k, encodeURIComponent(k)])) out = out.split(v).join('••••')
  }
  return out
}

export interface HttpsReply { status: number; text: string; location?: string }

/** Một yêu cầu https (không theo redirect, không giải nén) có trần thời gian và byte. */
type Init = { method?: 'GET' | 'POST'; headers?: Record<string, string>; body?: string; /** Số lần chuyển hướng cùng origin được theo (chỉ GET). Mặc định 0. */ maxRedirects?: number }

/** Một đồng hồ cho cả lời gọi của một nguồn, kể cả mọi lượt chuyển hướng: min(net.timeoutMs, net.capMs). */
export async function httpsText(url: string, init: Init, net: SearchNet, signal: AbortSignal): Promise<HttpsReply> {
  const limitMs = Math.max(0, Math.min(net.timeoutMs, net.capMs ?? Number.POSITIVE_INFINITY))
  const deadline = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => { timedOut = true; deadline.abort() }, limitMs)
  const both = AbortSignal.any([signal, deadline.signal])
  try {
    let u = url
    for (let hop = 0; ; hop++) {
      const r = await onceText(u, init, net, both)
      if (r.status < 300 || r.status >= 400 || r.location === undefined || hop >= (init.maxRedirects ?? 0) || (init.method ?? 'GET') !== 'GET') return r
      let next: URL
      try { next = new URL(r.location, u) } catch { throw new SearchSourceError('BAD_RESPONSE', 'địa chỉ chuyển hướng không hợp lệ') }
      if (next.origin !== new URL(u).origin) throw new SearchSourceError('BAD_RESPONSE', 'nguồn chuyển hướng sang origin khác, không theo')
      u = next.toString()
    }
  } catch (e) {
    if (timedOut && !signal.aborted) throw new SearchSourceError('NETWORK', `quá ${limitMs >= 1000 ? Math.round(limitMs / 1000) : (limitMs / 1000).toFixed(1).replace('.', ',')} giây chưa có phản hồi`)
    throw e
  } finally {
    clearTimeout(timer)
  }
}

async function onceText(url: string, init: Init, net: SearchNet, signal: AbortSignal): Promise<HttpsReply> {
  let u: URL
  try { u = new URL(url) } catch { throw new SearchSourceError('NETWORK', 'địa chỉ nguồn không hợp lệ') }
  if (u.protocol !== 'https:') throw new SearchSourceError('NETWORK', 'nguồn tìm chỉ gọi qua https')
  const port = u.port ? Number(u.port) : 443
  if (!(net.ports ?? [443]).includes(port)) throw new SearchSourceError('NETWORK', `cổng ${port} không được phép`)
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (host === 'localhost' || host.endsWith('.localhost')) throw new SearchSourceError('NETWORK', 'địa chỉ nguồn là máy nội bộ, bị chặn')
  // `signal` đã gồm hạn của nguồn (httpsText đặt); hết hạn thì httpsText đổi thành lỗi "quá N giây".
  const deadline = new AbortController()
  const onAbort = () => deadline.abort()
  if (signal.aborted) deadline.abort(); else signal.addEventListener('abort', onAbort, { once: true })
  try {
    let ip: string
    try {
      ip = await new Promise<string>((resolve, reject) => {
        deadline.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
        resolveChecked(host, net).then(resolve, reject)
      })
    } catch (e) {
      if (deadline.signal.aborted) throw e
      if (e instanceof HandError) throw new SearchSourceError('NETWORK', 'địa chỉ nguồn thuộc mạng nội bộ hoặc bị chặn')
      throw new SearchSourceError('NETWORK', 'không phân giải được tên miền của nguồn')
    }
    return await new Promise<HttpsReply>((resolve, reject) => {
      const req = httpsRequest({
        host, port, path: `${u.pathname}${u.search}`, method: init.method ?? 'GET', signal: deadline.signal, agent: false, lookup: pinnedLookup(ip),
        servername: isIP(host) ? undefined : host, ca: net.ca,
        headers: { 'accept-encoding': 'identity', 'user-agent': 'aris-web-search/1.0', ...init.headers, ...(init.body !== undefined ? { 'content-length': String(Buffer.byteLength(init.body)) } : {}) },
      }, (res) => {
        const st = res.statusCode ?? 0
        if (st >= 300 && st < 400) { const loc = res.headers.location; res.destroy(); resolve({ status: st, text: '', ...(typeof loc === 'string' ? { location: loc } : {}) }); return }
        const chunks: Buffer[] = []
        let total = 0
        res.on('data', (c: Buffer) => {
          total += c.length
          if (total > net.maxBytes) { res.destroy(); reject(new SearchSourceError('BAD_RESPONSE', 'phản hồi quá lớn', 'too_large')); return }
          chunks.push(c)
        })
        res.on('end', () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks, total).toString('utf8') }))
        res.on('error', reject)
      })
      req.on('error', reject)
      req.end(init.body)
    })
  } catch (e) {
    if (e instanceof SearchSourceError) throw e
    if (signal.aborted) throw e
    throw new SearchSourceError('NETWORK', 'không kết nối được tới nguồn')
  } finally {
    signal.removeEventListener('abort', onAbort)
    deadline.abort()
  }
}

/** Mã HTTP không phải 2xx đổi thành lỗi nguồn (không kèm thân phản hồi). */
export function checkStatus(status: number): void {
  if (status >= 200 && status < 300) return
  if (status === 429) throw new SearchSourceError('RATE_LIMITED', 'vượt giới hạn lượt tìm (HTTP 429)')
  if (status === 401 || status === 403) throw new SearchSourceError('REJECTED', `khoá bị từ chối (HTTP ${status})`)
  if (status === 402) throw new SearchSourceError('REJECTED', 'hết hạn mức hoặc cần thanh toán (HTTP 402)')
  throw new SearchSourceError('BAD_RESPONSE', `nguồn trả lỗi HTTP ${status}`)
}

export function parseJson(text: string): unknown {
  try { return JSON.parse(text) } catch { throw new SearchSourceError('BAD_RESPONSE', 'phản hồi không phải JSON') }
}

export const str = (v: unknown): string | undefined => (typeof v === 'string' && v.length > 0 ? v : undefined)
export const base = (net: SearchNet, source: SearchSource, fallback: string): string => (net.baseUrls?.[source] ?? fallback).replace(/\/+$/, '')
