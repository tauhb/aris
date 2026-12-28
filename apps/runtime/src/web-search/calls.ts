import { eq } from 'drizzle-orm'
import { schema, type Db } from '@aris/db'
import { runSearchChain, SearchUnavailable, type SearchChainOptions, type SearchNet } from './chain.ts'

/**
 * Tối đa câu tìm đang chạy cùng lúc: mỗi runner (scope, tức một space) và cả runtime. Một lời gọi web_search gửi tới 4 câu,
 * nên mỗi space cho 8 để một lời gọi không chiếm hết khe của các bot khác cùng space.
 */
export const WEB_SEARCH_LIMITS = { perScope: 8, total: 16 }
/** Câu tìm dài hơn thì từ chối ngay, không gọi nguồn nào (Brave nhận khoảng 400 ký tự). */
export const MAX_QUERY_CHARS = 500
const TOO_LONG = `[WEB_SEARCH_UNAVAILABLE] Câu tìm quá dài (tối đa ${MAX_QUERY_CHARS} ký tự); rút gọn rồi gọi lại web_search`
const BUSY = '[WEB_PROVIDER_ERROR] aris đang bận tìm kiếm nhiều câu cùng lúc; đợi một lát rồi gọi lại web_search'
/** Lỗi không phải của chuỗi tìm (DB, scope lạ...): không đưa chi tiết cho model, chỉ ghi log. */
const FAILED = '[WEB_PROVIDER_ERROR] aris không tìm kiếm được lúc này; thử lại sau'
/** Trần số nguồn của một câu: dsh-tool-web luôn gửi maxResults, đây chỉ chặn giá trị lạ. */
const MAX_RESULTS = 20

type Msg = { type: string; [k: string]: unknown }

/**
 * Sổ lời gọi web_search của các runner (tin web.search, web.search.cancel). Mỗi tin là một câu; công ty tra từ scope `space:<id>`.
 * Khoá `${scope}:${callId}`; `conn` là kết nối runner đã gửi. Quá giới hạn thì trả bận ngay; callId trùng lời gọi đang chạy thì bỏ lời gọi sau.
 * Lỗi trả về model: SearchUnavailable giữ nguyên (đã che khoá, chỉ có tên nguồn và lỗi ngắn); lỗi khác chỉ trả câu chung.
 */
export class WebSearchCalls {
  private calls = new Map<string, { ac: AbortController; scope: string; conn: object }>()
  private readonly perScope: number
  private readonly total: number
  private readonly search: typeof runSearchChain
  constructor(private o: {
    db: Db; master: Buffer; net: () => SearchNet; send: (scope: string, m: Msg) => void
    /** Chỉ test: host:port được coi là DeepSeek. */
    deepseekHosts?: string[]
    perScope?: number; total?: number; search?: typeof runSearchChain
  }) {
    this.perScope = o.perScope ?? WEB_SEARCH_LIMITS.perScope
    this.total = o.total ?? WEB_SEARCH_LIMITS.total
    this.search = o.search ?? runSearchChain
  }

  /** Xử lý tin của runner nếu là tin web_search; trả false cho tin khác. */
  handle(scope: string, m: Msg, conn: object): boolean {
    if (m.type === 'web.search.cancel') { this.calls.get(`${scope}:${String(m.callId)}`)?.ac.abort(); return true }
    if (m.type !== 'web.search') return false
    const callId = String(m.callId), key = `${scope}:${callId}`
    if (this.calls.has(key)) { console.error(`[runtime] web.search trùng callId ${callId} của runner ${scope}, bỏ lời gọi sau`); return true }
    const query = String(m.query ?? '')
    if (query.length > MAX_QUERY_CHARS) { this.o.send(scope, { type: 'web.search.result', callId, ok: false, code: 'WEB_SEARCH_UNAVAILABLE', message: TOO_LONG }); return true }
    const inScope = [...this.calls.values()].filter((c) => c.scope === scope).length
    if (inScope >= this.perScope || this.calls.size >= this.total) {
      this.o.send(scope, { type: 'web.search.result', callId, ok: false, code: 'WEB_PROVIDER_ERROR', message: BUSY })
      return true
    }
    const entry = { ac: new AbortController(), scope, conn }
    this.calls.set(key, entry)
    const n = Number(m.maxResults)
    const maxResults = Number.isInteger(n) && n > 0 ? Math.min(n, MAX_RESULTS) : 8
    void this.run(scope, query, maxResults, entry.ac.signal).then(
      (result): Msg => ({ type: 'web.search.result', callId, ok: true, result }),
      (e): Msg => {
        if (e instanceof SearchUnavailable) return { type: 'web.search.result', callId, ok: false, code: 'WEB_SEARCH_UNAVAILABLE', message: e.message }
        console.error(`[runtime] web.search của runner ${scope} lỗi: ${(e as Error)?.name ?? 'Error'}`)
        return { type: 'web.search.result', callId, ok: false, code: 'WEB_PROVIDER_ERROR', message: FAILED }
      },
    ).then((r) => { if (this.calls.get(key) === entry) this.calls.delete(key); this.o.send(scope, r) })
    return true
  }

  private async run(scope: string, query: string, maxResults: number, signal: AbortSignal) {
    const spaceId = /^space:(.+)$/.exec(scope)?.[1]
    if (!spaceId) throw new Error('scope không phải space')
    const orgId = (await this.o.db.select({ orgId: schema.space.orgId }).from(schema.space).where(eq(schema.space.id, spaceId)))[0]?.orgId
    if (!orgId) throw new Error('không thấy space của runner')
    const opts: SearchChainOptions = { db: this.o.db, master: this.o.master, net: this.o.net(), orgId, query, maxResults, ...(this.o.deepseekHosts ? { deepseekHosts: this.o.deepseekHosts } : {}) }
    return this.search(opts, signal)
  }

  /** Runner mất kết nối: huỷ lời gọi của đúng kết nối đó. */
  abortConn(scope: string, conn: object) { for (const c of this.calls.values()) if (c.scope === scope && c.conn === conn) c.ac.abort() }
  abortAll() { for (const c of this.calls.values()) c.ac.abort() }
}
