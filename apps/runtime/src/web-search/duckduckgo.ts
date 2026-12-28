import { base, checkStatus, httpsText, SearchSourceError, type SearchNet, type SearchParams, type WebSearchResult, type WebSearchSource } from './net.ts'

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
const decode = (s: string) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
  if (e[0] === '#') { const n = e[1]!.toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); try { return String.fromCodePoint(n) } catch { return m } }
  return ENTITIES[e.toLowerCase()] ?? m
})
const text = (html: string) => decode(html.replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim()

/** Đường dẫn thật: DuckDuckGo bọc qua //duckduckgo.com/l/?uddg=<url mã hoá>; chỉ nhận http(s). */
function target(href: string): string | undefined {
  const raw = decode(href)
  try {
    const u = new URL(raw, 'https://duckduckgo.com')
    const real = u.pathname === '/l/' || u.pathname === '/l' ? u.searchParams.get('uddg') : u.toString()
    if (!real) return undefined
    const t = new URL(real)
    if (t.protocol !== 'http:' && t.protocol !== 'https:') return undefined
    const h = t.hostname.toLowerCase()
    return h === 'duckduckgo.com' || h.endsWith('.duckduckgo.com') ? undefined : t.toString()
  } catch { return undefined }
}

/** DuckDuckGo bản html (không cần khoá): bóc tiêu đề `.result__a`, đoạn trích `.result__snippet`. Trang lạ (chặn bot, đổi khuôn) là BAD_RESPONSE. */
export async function search(p: SearchParams, net: SearchNet, signal: AbortSignal): Promise<WebSearchResult> {
  const url = `${base(net, 'duckduckgo', 'https://html.duckduckgo.com')}/html/?q=${encodeURIComponent(p.query)}`
  const r = await httpsText(url, { headers: { accept: 'text/html', 'accept-language': 'vi,en;q=0.8' }, maxRedirects: 3 }, net, signal)
  checkStatus(r.status)
  const html = r.text
  const anchors = [...html.matchAll(/<a\b[^>]*\bclass="[^"]*\bresult__a\b[^"]*"[^>]*>/gi)]
  if (!anchors.length) {
    if (/class="[^"]*no-results|No results/i.test(html) && /class="[^"]*\bresults\b/.test(html)) throw new SearchSourceError('EMPTY', 'DuckDuckGo không có kết quả')
    throw new SearchSourceError('BAD_RESPONSE', 'trang DuckDuckGo không đúng khuôn (có thể bị chặn)')
  }
  const sources: WebSearchSource[] = []
  for (const [i, a] of anchors.entries()) {
    const start = a.index! + a[0].length
    const end = i + 1 < anchors.length ? anchors[i + 1]!.index! : html.length
    // Khối quảng cáo (result--ad) không phải kết quả tìm.
    if (/\bresult--ad\b/.test(html.slice(i === 0 ? 0 : anchors[i - 1]!.index! + anchors[i - 1]![0].length, a.index!))) continue
    const href = /href="([^"]*)"/i.exec(a[0])?.[1]
    const real = href ? target(href) : undefined
    if (!real) continue
    const close = html.indexOf('</a>', start)
    if (close === -1 || close > end) continue
    const title = text(html.slice(start, close)).slice(0, 300)
    const sn = /<(?:a|div|td)\b[^>]*\bclass="[^"]*\bresult__snippet\b[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div|td)>/i.exec(html.slice(start, end))
    const snippet = sn ? text(sn[1]!) : ''
    sources.push({ url: real, ...(title ? { title } : {}), ...(snippet ? { snippet } : {}) })
  }
  if (!sources.length) throw new SearchSourceError('BAD_RESPONSE', 'trang DuckDuckGo không có đường dẫn đọc được')
  return { sources: sources.slice(0, p.maxResults), truncated: sources.length > p.maxResults }
}
