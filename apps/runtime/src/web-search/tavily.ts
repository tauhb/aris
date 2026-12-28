import { base, checkStatus, httpsText, parseJson, SearchSourceError, str, type SearchNet, type SearchParams, type WebSearchResult } from './net.ts'

/** Tavily: POST /search, khoá ở header Authorization Bearer (không đưa vào thân). */
export async function search(p: SearchParams, net: SearchNet, signal: AbortSignal): Promise<WebSearchResult> {
  if (!p.key) throw new SearchSourceError('NO_KEY', 'chưa có khoá Tavily')
  const body = JSON.stringify({ query: p.query, max_results: Math.min(Math.max(p.maxResults, 1), 20) })
  const r = await httpsText(`${base(net, 'tavily', 'https://api.tavily.com')}/search`,
    { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json', authorization: `Bearer ${p.key}` }, body }, net, signal)
  checkStatus(r.status)
  const items = (parseJson(r.text) as { results?: unknown })?.results
  if (!Array.isArray(items)) throw new SearchSourceError('BAD_RESPONSE', 'phản hồi Tavily không có danh sách kết quả')
  const sources = items.flatMap((i: Record<string, unknown>) => {
    const u = str(i?.url)
    return u ? [{ url: u, ...(str(i.title) ? { title: str(i.title)! } : {}), ...(str(i.content) ? { snippet: str(i.content)! } : {}) }] : []
  })
  if (!sources.length) throw new SearchSourceError('EMPTY', 'Tavily không có kết quả')
  return { sources: sources.slice(0, p.maxResults), truncated: sources.length > p.maxResults }
}
