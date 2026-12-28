import { eq } from 'drizzle-orm'
import { readSearchConfig, schema, recordSearchError, type Db, type SearchSource } from '@aris/db'
import * as brave from './brave.ts'
import * as deepseek from './deepseek.ts'
import * as duckduckgo from './duckduckgo.ts'
import { maskKeys, SearchSourceError, type SearchNet, type SearchParams, type WebSearchResult } from './net.ts'
import * as tavily from './tavily.ts'

export type { SearchNet, WebSearchResult, WebSearchSource } from './net.ts'
export { SEARCH_NET, SearchSourceError } from './net.ts'

const LABEL: Record<SearchSource, string> = { brave: 'Brave', tavily: 'Tavily', deepseek: 'DeepSeek', duckduckgo: 'DuckDuckGo' }
const IMPL: Record<SearchSource, (p: SearchParams, net: SearchNet, signal: AbortSignal) => Promise<WebSearchResult>> = { brave: brave.search, tavily: tavily.search, deepseek: deepseek.search, duckduckgo: duckduckgo.search }

/** Không nguồn nào trả được kết quả; message mở đầu bằng [WEB_SEARCH_UNAVAILABLE] để model đọc như các lỗi web khác. */
export class SearchUnavailable extends Error {
  constructor(message: string) { super(message); this.name = 'SearchUnavailable' }
}

/** Hạn chung của cả chuỗi (ms): dsh cắt tool web_search ở 60 s, chừa ~10 s cho DB và đường bridge để model nhận lỗi rõ trước đó. */
export const SEARCH_CHAIN_BUDGET_MS = 50_000
/** Còn ít hơn mức này thì không thử nguồn tiếp (nguồn chưa kịp trả gì). */
const MIN_SOURCE_MS = 1_000

export interface SearchChainOptions { db: Db; master: Buffer; net: SearchNet; orgId: string; query: string; maxResults: number; /** Chỉ test: host:port được coi là DeepSeek. */ deepseekHosts?: string[] }

/**
 * Thử lần lượt các nguồn theo chuỗi của công ty (bỏ nguồn tắt hoặc thiếu khoá). Nguồn lỗi thì ghi lỗi ngắn (không khoá) rồi sang nguồn sau;
 * thành công thì xoá lỗi của nguồn đó. Mọi chuỗi trả ra đều đã che khoá.
 */
export async function runSearchChain(o: SearchChainOptions, signal: AbortSignal): Promise<WebSearchResult> {
  const started = Date.now()
  const cfg = await readSearchConfig(o.db, o.master, o.orgId, o.deepseekHosts ?? [])
  const keys = [cfg.braveKey, cfg.tavilyKey, cfg.deepseek?.apiKey]
  const mask = (s: string) => maskKeys(s, keys)
  const params = (s: SearchSource): SearchParams | null => {
    if (s === 'brave') return cfg.braveKey ? { query: o.query, maxResults: o.maxResults, key: cfg.braveKey } : null
    if (s === 'tavily') return cfg.tavilyKey ? { query: o.query, maxResults: o.maxResults, key: cfg.tavilyKey } : null
    if (s === 'deepseek') return cfg.deepseek ? { query: o.query, maxResults: o.maxResults, key: cfg.deepseek.apiKey } : null
    return { query: o.query, maxResults: o.maxResults }
  }
  const stored = (await o.db.select({ e: schema.organization.searchErrors }).from(schema.organization).where(eq(schema.organization.id, o.orgId)))[0]?.e ?? {}
  const failures: string[] = []
  // Hạn chung tính từ lúc bắt đầu (kể cả đọc cấu hình). Nguồn bị hạn chung cắt thì đi nhánh lỗi thường (ghi lỗi, sang nguồn sau);
  // chỉ signal của người gọi mới là "đã bị huỷ". budgetMs chỉ test đặt qua net.
  const budget = o.net.budgetMs ?? SEARCH_CHAIN_BUDGET_MS
  const deadlineAt = started + budget
  const minLeft = Math.min(MIN_SOURCE_MS, budget / 5)
  let outOfTime = false
  for (const entry of cfg.chain) {
    if (!entry.enabled) continue
    const p = params(entry.source)
    if (!p) continue
    if (signal.aborted) throw new SearchUnavailable('[WEB_SEARCH_UNAVAILABLE] Tìm kiếm đã bị huỷ')
    const remaining = deadlineAt - Date.now()
    if (outOfTime || remaining < minLeft) { outOfTime = true; failures.push(`${LABEL[entry.source]}: chưa thử vì hết thời gian`); continue }
    try {
      const r = await IMPL[entry.source](p, { ...o.net, capMs: remaining }, signal)
      if (stored[entry.source]) await recordSearchError(o.db, o.orgId, entry.source, null).catch(() => {})
      const clean = (v: string | undefined) => (v === undefined ? undefined : mask(v))
      return {
        content: `Nguồn: ${LABEL[entry.source]}`,
        sources: r.sources.map((s) => ({ url: mask(s.url), ...(s.title !== undefined ? { title: clean(s.title) } : {}), ...(s.snippet !== undefined ? { snippet: clean(s.snippet) } : {}), ...(s.publishedAt !== undefined ? { publishedAt: clean(s.publishedAt) } : {}) })),
        truncated: r.truncated,
      }
    } catch (e) {
      if (signal.aborted) throw new SearchUnavailable('[WEB_SEARCH_UNAVAILABLE] Tìm kiếm đã bị huỷ')
      const msg = mask(e instanceof SearchSourceError ? e.message : 'lỗi không rõ').slice(0, 200)
      failures.push(`${LABEL[entry.source]}: ${msg}`)
      // Không có kết quả là việc bình thường, không phải nguồn hỏng; thông báo y hệt lần đã lưu thì không ghi lại (tránh khoá hàng công ty).
      const empty = e instanceof SearchSourceError && e.code === 'EMPTY'
      if (!empty && stored[entry.source]?.message !== msg.slice(0, 300)) await recordSearchError(o.db, o.orgId, entry.source, msg).catch(() => {})
    }
  }
  throw new SearchUnavailable(`[WEB_SEARCH_UNAVAILABLE] Không tìm được: ${failures.length ? failures.join('; ') : 'không có nguồn nào được bật hoặc đủ khoá'}`)
}
