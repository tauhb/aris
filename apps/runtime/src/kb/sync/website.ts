import { KB_SYNC_LIMITS, sha256, type WebsiteConfig } from '@aris/db'
import { htmlToMarkdown } from '../extract.ts'
import { SyncError, type Downloaded, type Listing, type Lister, type RemoteItem } from './types.ts'

export type PageFetch = (url: string, signal?: AbortSignal) => Promise<{ status: number; url: string; html?: string; text?: string }>

const TRACKING = /^(utm_.*|fbclid|gclid)$/i

export function normalizeUrl(raw: string): string | null {
  let u: URL
  try { u = new URL(raw) } catch { return null }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
  if (u.username || u.password) return null
  u.hash = ''
  for (const k of [...u.searchParams.keys()]) if (TRACKING.test(k)) u.searchParams.delete(k)
  if (u.pathname.length > 1 && u.pathname.endsWith('/')) u.pathname = u.pathname.replace(/\/+$/, '') || '/'
  return u.toString()
}

/** Luật Disallow của nhóm `*` và `ArisBot`; so tiền tố đường dẫn. true = được phép. */
export function parseRobots(txt: string): (path: string) => boolean {
  const rules: string[] = []
  let agents: string[] = []
  let inRules = false
  for (const line of txt.split(/\r?\n/)) {
    const m = /^\s*([a-z-]+)\s*:\s*(.*?)\s*$/i.exec(line.replace(/#.*$/, ''))
    if (!m) continue
    const key = m[1]!.toLowerCase(), val = m[2]!
    if (key === 'user-agent') {
      if (inRules) { agents = []; inRules = false }
      agents.push(val.toLowerCase())
    } else {
      inRules = true
      if (key === 'disallow' && val && agents.some((a) => a === '*' || a === 'arisbot')) rules.push(val)
    }
  }
  return (path) => !rules.some((r) => path.startsWith(r))
}

type Got = { kind: 'ok'; status: number; url: string; html?: string; text?: string } | { kind: 'skip' } | { kind: 'fail'; reason: string; code?: string }

const TIME_NOTE = 'Hết giờ, lần sau làm tiếp.'
/** Đuôi tệp rõ ràng không phải trang HTML: không tải. */
const NON_HTML = /\.(pdf|jpe?g|png|gif|webp|svg|zip|mp4|mp3|docx?|xlsx?|pptx?)$/i
const decodeXml = (s: string) => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
const locs = (xml: string) => [...xml.matchAll(/<loc>\s*([\s\S]*?)\s*<\/loc>/gi)].map((m) => decodeXml(m[1]!.trim()))

export function websiteLister(cfg: WebsiteConfig, d: { fetch: PageFetch; sleep?: (ms: number) => Promise<void>; gapMs?: number; deadline?: Date; now?: () => number }): Lister {
  const sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const gap = d.gapMs ?? 500
  const clock = d.now ?? Date.now
  const expired = () => d.deadline !== undefined && clock() >= d.deadline.getTime()
  const maxPages = Math.max(1, Math.min(cfg.maxPages ?? KB_SYNC_LIMITS.webDefaultPages, KB_SYNC_LIMITS.webMaxPages))
  const pages = new Map<string, string>()
  const prefix = normalizeUrl(cfg.prefix)
  const prefixHost = (() => { try { return new URL(cfg.prefix).host.toLowerCase() } catch { return null } })()
  const inScope = (u: string) => prefix !== null && new URL(u).host.toLowerCase() === prefixHost && u.startsWith(prefix)

  const get = async (url: string, signal?: AbortSignal): Promise<Got> => {
    if (signal?.aborted) throw new SyncError('Đã huỷ', 'temporary')
    try {
      const r = await d.fetch(url, signal)
      return { kind: 'ok', ...r }
    } catch (e) {
      if (signal?.aborted) throw new SyncError('Đã huỷ', 'temporary')
      const code = (e as { code?: unknown })?.code
      if (code === 'WEB_REDIRECT_BLOCKED') return { kind: 'skip' }
      const status = (e as { status?: unknown })?.status
      return { kind: 'fail', reason: typeof status === 'number' ? `HTTP ${status}` : ((e as Error).message ?? 'Lỗi mạng'), ...(typeof code === 'string' ? { code } : {}) }
    }
  }
  const startError = (g: Got): SyncError | null => {
    if (g.kind === 'ok') {
      if (g.status === 200) return null
      return g.status === 404 ? new SyncError('Không tìm thấy trang bắt đầu', 'gone') : new SyncError(`Không mở được trang bắt đầu (${g.status === 0 ? 'chuyển hướng ra ngoài' : g.status})`, 'temporary')
    }
    return new SyncError(`Không mở được trang bắt đầu (${g.kind === 'skip' ? 'chuyển hướng ra ngoài' : g.reason})`, 'temporary')
  }

  async function list(signal?: AbortSignal): Promise<Listing> {
    pages.clear()
    const start = normalizeUrl(cfg.startUrl)
    if (!start) throw new SyncError('Địa chỉ bắt đầu không hợp lệ', 'invalid')
    const origin = new URL(start).origin
    const out: Listing = { items: [], complete: true, skipped: 0, failed: [] }
    const gone: string[] = []
    let first = true
    let timedOut = false

    // robots.txt: một lần; lỗi hoặc không phải 200 thì cho phép hết.
    const rg = await get(`${origin}/robots.txt`, signal)
    const allowed = rg.kind === 'ok' && rg.status === 200 ? parseRobots(rg.text ?? rg.html ?? '') : () => true
    const ok = (u: string) => allowed(new URL(u).pathname)

    /** Tải một trang nội dung; trả HTML nếu cần dò link tiếp. */
    const fetchPage = async (url: string, isStart: boolean): Promise<string | undefined> => {
      if (!isStart && NON_HTML.test(new URL(url).pathname)) { out.skipped++; return undefined }
      if (!first) await sleep(gap)
      first = false
      if (!isStart && expired()) { timedOut = true; return undefined }
      const g = await get(url, signal)
      if (isStart) { const err = startError(g); if (err) throw err }
      // Trang lỗi: giữ nguyên bản cũ (externalId để runner không xoá nguồn con); chưa chắc trang đã mất.
      const fail = (reason: string, incomplete: boolean) => { out.failed.push({ title: url, reason, externalId: url }); if (incomplete) out.complete = false }
      if (g.kind === 'skip') { fail('Chuyển hướng bị chặn', cfg.mode === 'prefix'); return undefined }
      if (g.kind === 'fail') {
        // Trang nội bộ không phải HTML hoặc quá lớn: bỏ qua có chủ ý, không phải lỗi.
        if (g.code === 'WEB_UNSUPPORTED_CONTENT_TYPE' || g.code === 'WEB_FETCH_TOO_LARGE') { out.skipped++; return undefined }
        fail(g.reason, true); return undefined
      }
      if (g.status === 404 || g.status === 410) { if (cfg.mode === 'prefix') gone.push(url); else out.skipped++; return undefined }
      if (g.status >= 500 || g.status === 408 || g.status === 429) { fail(`HTTP ${g.status}`, true); return undefined }
      if (g.status !== 200) { fail(g.status === 0 ? 'Chuyển hướng bị chặn' : `HTTP ${g.status}`, cfg.mode === 'prefix'); return undefined }
      if (g.html === undefined && g.text === undefined) { out.skipped++; return undefined }
      // Sau chuyển hướng cùng host: trang cuối phải còn trong phạm vi và robots cho phép.
      const fin = normalizeUrl(g.url)
      if (fin === null || !inScope(fin) || !ok(fin)) {
        if (isStart) throw new SyncError('Không mở được trang bắt đầu (chuyển hướng ra ngoài phạm vi)', 'temporary')
        out.skipped++
        return undefined
      }
      const conv = g.html !== undefined ? htmlToMarkdown(g.html) : null
      const md = conv ? conv.markdown : g.text!
      const path = new URL(url).pathname
      const item: RemoteItem = { externalId: url, version: sha256(md), title: conv?.title || path, path, url, mime: 'text/markdown', size: Buffer.byteLength(md) }
      pages.set(url, md)
      out.items.push(item)
      return g.html
    }

    if (cfg.mode === 'sitemap') {
      const smUrl = cfg.sitemapUrl ?? `${origin}/sitemap.xml`
      const found: string[] = []
      const seen = new Set<string>()
      const walk = async (url: string, depth: number): Promise<void> => {
        const g = await get(url, signal)
        if (depth === 0) { const err = startError(g); if (err) throw err }
        if (g.kind !== 'ok' || g.status !== 200) { out.failed.push({ title: url, reason: g.kind === 'fail' ? g.reason : g.kind === 'ok' ? `HTTP ${g.status}` : 'chuyển hướng ra ngoài' }); out.complete = false; return }
        const xml = g.text ?? g.html ?? ''
        if (/<sitemapindex/i.test(xml)) {
          if (depth >= 2) { out.complete = false; return }
          for (const c of locs(xml)) await walk(c, depth + 1)
          return
        }
        for (const l of locs(xml)) {
          const n = normalizeUrl(l)
          if (n && !seen.has(n) && inScope(n) && ok(n)) { seen.add(n); found.push(n) }
        }
      }
      await walk(smUrl, 0)
      let todo = found
      if (found.length > maxPages) {
        todo = found.slice(0, maxPages)
        out.complete = false
        out.note = `Có hơn ${maxPages} trang, chỉ lấy ${maxPages}`
      }
      for (const u of todo) { await fetchPage(u, false); if (timedOut) break }
    } else {
      const seen = new Set<string>([start])
      const queue = [start]
      let overflow = false
      for (let i = 0; i < queue.length; i++) {
        const url = queue[i]!
        const html = await fetchPage(url, i === 0)
        if (timedOut) break
        if (html === undefined) continue
        for (const m of html.matchAll(/href\s*=\s*["']([^"'#]+)/gi)) {
          let abs: string
          try { abs = new URL(decodeXml(m[1]!), url).toString() } catch { continue }
          const n = normalizeUrl(abs)
          if (!n || seen.has(n) || !inScope(n) || !ok(n)) continue
          if (seen.size >= maxPages) { overflow = true; continue }
          seen.add(n); queue.push(n)
        }
      }
      if (overflow) { out.complete = false; out.note = `Có hơn ${maxPages} trang, chỉ lấy ${maxPages}` }
    }
    if (timedOut) { out.complete = false; out.note = TIME_NOTE }
    if (gone.length) out.gone = gone
    return out
  }

  async function download(item: RemoteItem): Promise<Downloaded> {
    const md = pages.get(item.externalId)
    if (md === undefined) throw new SyncError('Trang chưa được tải trong lần dò này', 'invalid')
    return { data: Buffer.from(md), mime: 'text/markdown' }
  }

  return { list, download }
}
