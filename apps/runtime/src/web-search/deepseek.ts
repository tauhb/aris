import { checkStatus, httpsText, parseJson, SearchSourceError, str, type SearchNet, type SearchParams, type WebSearchResult, type WebSearchSource } from './net.ts'

/** Một lượt model kèm tối đa 5 lần tìm phía máy chủ, lâu hơn các nguồn khác. */
export const DEEPSEEK_TIMEOUT_MS = 45_000

/**
 * DeepSeek tìm bằng công cụ máy chủ web_search_20250305 qua endpoint kiểu Anthropic (khuôn dsh-web-search-deepseek):
 * mỗi lần tìm tốn một lượt model, trả khối web_search_tool_result; đoạn trích lấy từ citations[].cited_text của khối text.
 * Endpoint tìm cố định https://api.deepseek.com/anthropic/v1/messages.
 */
export async function search(p: SearchParams, net: SearchNet, signal: AbortSignal): Promise<WebSearchResult> {
  if (!p.key) throw new SearchSourceError('NO_KEY', 'chưa có khoá DeepSeek')
  // Địa chỉ cố định: credential chỉ cho khoá và quyền dùng, không quyết định nơi gửi khoá. Chỉ test đổi được qua net.baseUrls.
  let origin: string
  try { origin = new URL(net.baseUrls?.deepseek ?? 'https://api.deepseek.com').origin } catch { throw new SearchSourceError('NETWORK', 'địa chỉ DeepSeek không hợp lệ') }
  const body = JSON.stringify({
    model: 'deepseek-v4-flash', max_tokens: 4096,
    messages: [{ role: 'user', content: [{ type: 'text', text: `Perform a web search for the query: ${p.query}` }] }],
    tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: 5 }],
    thinking: { type: 'disabled' },
  })
  const r = await httpsText(`${origin}/anthropic/v1/messages`, {
    method: 'POST', body,
    headers: { 'x-api-key': p.key, authorization: `Bearer ${p.key}`, 'anthropic-version': '2023-06-01', 'content-type': 'application/json', accept: 'application/json' },
  }, { ...net, timeoutMs: DEEPSEEK_TIMEOUT_MS }, signal)
  checkStatus(r.status)
  const blocks = (parseJson(r.text) as { content?: unknown })?.content
  if (!Array.isArray(blocks)) throw new SearchSourceError('BAD_RESPONSE', 'phản hồi DeepSeek không có nội dung')
  const results = blocks.filter((b: { type?: string }) => b?.type === 'web_search_tool_result')
  if (!results.length) throw new SearchSourceError('BAD_RESPONSE', 'DeepSeek không chạy công cụ tìm kiếm')
  const snippets = new Map<string, string>()
  for (const b of blocks as Array<{ type?: string; citations?: Array<{ url?: unknown; cited_text?: unknown }> }>) {
    if (b?.type !== 'text') continue
    for (const c of b.citations ?? []) { const u = str(c?.url), t = str(c?.cited_text); if (u && t && !snippets.has(u)) snippets.set(u, t) }
  }
  const seen = new Set<string>()
  const sources: WebSearchSource[] = []
  for (const b of results as Array<{ content?: unknown }>) {
    if (!Array.isArray(b.content)) continue
    for (const i of b.content as Array<Record<string, unknown>>) {
      const u = str(i?.url)
      if (i?.type !== 'web_search_result' || !u || seen.has(u)) continue
      seen.add(u)
      sources.push({ url: u, ...(str(i.title) ? { title: str(i.title)! } : {}), ...(snippets.get(u) ? { snippet: snippets.get(u)! } : {}), ...(str(i.page_age) ? { publishedAt: str(i.page_age)! } : {}) })
    }
  }
  if (!sources.length) throw new SearchSourceError('EMPTY', 'DeepSeek không có kết quả')
  return { sources: sources.slice(0, p.maxResults), truncated: sources.length > p.maxResults }
}
