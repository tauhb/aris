import { base, checkStatus, httpsText, parseJson, SearchSourceError, str, type SearchNet, type SearchParams, type WebSearchResult } from './net.ts'

/** Brave Search API: GET /res/v1/web/search, khoá ở header X-Subscription-Token. */
export async function search(p: SearchParams, net: SearchNet, signal: AbortSignal): Promise<WebSearchResult> {
  if (!p.key) throw new SearchSourceError('NO_KEY', 'chưa có khoá Brave')
  const count = Math.min(Math.max(p.maxResults, 1), 20)
  const url = `${base(net, 'brave', 'https://api.search.brave.com')}/res/v1/web/search?q=${encodeURIComponent(p.query)}&count=${count}`
  const r = await httpsText(url, { headers: { accept: 'application/json', 'x-subscription-token': p.key } }, net, signal)
  checkStatus(r.status)
  const items = ((parseJson(r.text) as { web?: { results?: unknown } })?.web?.results)
  if (!Array.isArray(items)) throw new SearchSourceError('BAD_RESPONSE', 'phản hồi Brave không có danh sách kết quả')
  const sources = items.flatMap((i: Record<string, unknown>) => {
    const u = str(i?.url)
    return u ? [{ url: u, ...(str(i.title) ? { title: str(i.title)! } : {}), ...(str(i.description) ? { snippet: str(i.description)! } : {}), ...(str(i.age) ? { publishedAt: str(i.age)! } : {}) }] : []
  })
  if (!sources.length) throw new SearchSourceError('EMPTY', 'Brave không có kết quả')
  return { sources: sources.slice(0, p.maxResults), truncated: sources.length > p.maxResults }
}
