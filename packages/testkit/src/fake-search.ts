import { json, startHttps } from './tls.ts'

export type SearchCall = { method: string; path: string; query: string; headers: Record<string, string | string[] | undefined>; body: string }
export type SearchSide = { calls: SearchCall[]; /** Mã lỗi trả cho mọi lời gọi từ nay (null: hết lỗi). */ fail(status: number | null): void }

export type FakeSearch = {
  url: string; port: number; ca: string
  brave: SearchSide; tavily: SearchSide; deepseek: SearchSide
  /** Trang mẫu theo khuôn html.duckduckgo.com/html; cũng trả ở GET/POST /html. */
  duckduckgoHtml: string
  close(): Promise<void>
}

const RESULTS = [
  { title: 'Giá vàng hôm nay', url: 'https://example.vn/gia-vang', snippet: 'Giá vàng SJC hôm nay tăng nhẹ.' },
  { title: 'Tỷ giá USD', url: 'https://example.vn/ty-gia', snippet: 'Tỷ giá USD ngân hàng đi ngang.' },
]

/** Trang kết quả gọn như html.duckduckgo.com/html: liên kết `.result__a` qua trang chuyển `//duckduckgo.com/l/?uddg=<url mã hoá>`, mô tả ở `.result__snippet`. */
export const DUCKDUCKGO_HTML = `<!DOCTYPE html><html><head><title>test at DuckDuckGo</title></head><body>
<div class="serp__results"><div class="results">
${RESULTS.map((r) => `<div class="result results_links results_links_deep web-result">
<div class="links_main links_deep result__body">
<h2 class="result__title"><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=${encodeURIComponent(r.url)}&amp;rut=abc123">${r.title}</a></h2>
<div class="result__extras"><div class="result__extras__url"><a class="result__url" href="//duckduckgo.com/l/?uddg=${encodeURIComponent(r.url)}&amp;rut=abc123">${new URL(r.url).host}${new URL(r.url).pathname}</a></div></div>
<a class="result__snippet" href="//duckduckgo.com/l/?uddg=${encodeURIComponent(r.url)}&amp;rut=abc123">${r.snippet}</a>
<div class="clear"></div></div></div>`).join('\n')}
</div></div></body></html>`

/**
 * Máy chủ tìm kiếm giả (https tự ký, host api.test.vn):
 * - Brave:    GET  /res/v1/web/search?q=   header X-Subscription-Token → { web: { results: [{ title, url, description }] } }
 * - Tavily:   POST /search                 thân { api_key, query } hoặc Authorization: Bearer → { results: [{ title, url, content }] }
 * - DeepSeek: POST /anthropic/v1/messages  khuôn `dsh-web-search-deepseek`: công cụ web_search_20250305, trả khối web_search_tool_result
 *             (url, title, page_age) và khối text kèm citations[].cited_text (nguồn của đoạn trích).
 * Thiếu khoá thì 401; `fail(status)` ép trả mã lỗi.
 */
export async function startFakeSearch(): Promise<FakeSearch> {
  const side = (): SearchSide & { status: number | null } => { const s = { calls: [] as SearchCall[], status: null as number | null, fail(n: number | null) { s.status = n } }; return s }
  const brave = side(), tavily = side(), deepseek = side()
  const srv = await startHttps(() => (req, res, body) => {
    const u = new URL(req.url ?? '/', 'https://x')
    const rec = (s: SearchSide) => s.calls.push({ method: req.method ?? 'GET', path: u.pathname, query: u.search.slice(1), headers: req.headers, body })
    const failed = (s: { status: number | null }) => {
      if (s.status === null) return false
      json(res, s.status, { error: { message: `lỗi giả ${s.status}` } })
      return true
    }
    if (u.pathname === '/res/v1/web/search' && req.method === 'GET') {
      rec(brave)
      if (failed(brave)) return
      if (!req.headers['x-subscription-token']) return json(res, 401, { error: 'thiếu khoá' })
      return json(res, 200, { type: 'search', web: { results: RESULTS.map((r) => ({ title: r.title, url: r.url, description: r.snippet })) } })
    }
    if (u.pathname === '/search' && req.method === 'POST') {
      rec(tavily)
      if (failed(tavily)) return
      let b: { api_key?: string; query?: string } = {}
      try { b = JSON.parse(body) } catch { return json(res, 400, { error: 'thân không phải JSON' }) }
      const bearer = /^Bearer (.+)$/.exec(String(req.headers.authorization ?? ''))
      if (!b.api_key && !bearer) return json(res, 401, { detail: { error: 'thiếu khoá' } })
      return json(res, 200, { query: b.query ?? '', results: RESULTS.map((r, i) => ({ title: r.title, url: r.url, content: r.snippet, score: 0.9 - i / 10 })) })
    }
    if (u.pathname === '/anthropic/v1/messages' && req.method === 'POST') {
      rec(deepseek)
      if (failed(deepseek)) return
      if (!req.headers['x-api-key'] && !req.headers.authorization) return json(res, 401, { error: { message: 'thiếu khoá' } })
      return json(res, 200, {
        id: 'msg_fake', type: 'message', role: 'assistant', model: 'deepseek-v4-flash', stop_reason: 'end_turn',
        content: [
          { type: 'server_tool_use', id: 'srvtoolu_1', name: 'web_search', input: { query: 'fake' } },
          { type: 'web_search_tool_result', tool_use_id: 'srvtoolu_1', content: [
            ...RESULTS.map((r) => ({ type: 'web_search_result', url: r.url, title: r.title, page_age: '1 ngày trước', encrypted_content: 'x' })),
            // Cùng url lặp lại ở lượt tìm thứ hai: bên dùng phải bỏ trùng.
            { type: 'web_search_result', url: RESULTS[0]!.url, title: RESULTS[0]!.title, encrypted_content: 'x' },
          ] },
          { type: 'text', text: RESULTS.map((r) => r.snippet).join(' '), citations: RESULTS.map((r) => ({ type: 'web_search_result_location', url: r.url, title: r.title, cited_text: r.snippet })) },
        ],
        usage: { input_tokens: 10, output_tokens: 20 },
      })
    }
    if (u.pathname === '/html' || u.pathname === '/html/') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return void res.end(DUCKDUCKGO_HTML) }
    json(res, 404, { error: 'không có' })
  })
  return { url: srv.url, port: srv.port, ca: srv.ca, brave, tavily, deepseek, duckduckgoHtml: DUCKDUCKGO_HTML, close: srv.close }
}
