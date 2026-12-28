// Dòng tìm kiếm trong chat (GĐ 5B): bridge báo một lời gọi web_search đã xong (ở tools/post-execute), runtime đăng thẻ `search`.
// Thẻ chỉ để người xem; model không đọc lại thẻ, danh sách tool không đổi.
import { schema, type Db } from '@aris/db'
import { eq } from 'drizzle-orm'
import type { BridgeCall, BridgeResult } from '../computers/bridge-calls.ts'
import { HandError } from '../computers/hub.ts'
import type { Projector } from '../projector.ts'

export type SearchCardCall = Omit<BridgeCall, 'tool'> & { tool: 'search.card' }
export const isSearchCardCall = (tool: string): tool is SearchCardCall['tool'] => tool === 'search.card'

/** Trần của thẻ: dsh gửi tối đa 4 câu, mỗi câu runtime nhận tối đa 500 ký tự; kết quả lưu tối đa 20. */
export const SEARCH_CARD_LIMITS = { queries: 4, query: 500, results: 20, title: 300, url: 2000 } as const
/** Tên nguồn hợp lệ: chỉ nhận đúng nhãn chuỗi tìm kiếm của aris ghi ở dòng "Nguồn: X". */
const LABELS = ['Brave', 'Tavily', 'DeepSeek', 'DuckDuckGo']

export interface SearchCard { kind: 'search'; id: string; queries: string[]; source: string; resultCount: number; results: Array<{ title: string; url: string }> }

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s)
const httpUrl = (u: string) => { try { const p = new URL(u).protocol; return p === 'http:' || p === 'https:' } catch { return false } }

/**
 * Dựng thẻ từ tham số và giá trị kết quả web_search (`{ content?, sources: [{ url, title? }] }`). Không có câu nào thì trả null (không đăng).
 * Nguồn lấy từ các dòng "Nguồn: X" trong content (nhiều câu thì nối các nguồn khác nhau). Mọi chuỗi đi qua `redact`.
 */
export function searchCardOf(args: Record<string, unknown>, redact: (t: string) => string): SearchCard | null {
  const queries = (Array.isArray(args.queries) ? args.queries : []).filter((q): q is string => typeof q === 'string' && !!q.trim())
    .slice(0, SEARCH_CARD_LIMITS.queries).map((q) => cut(redact(q.trim()), SEARCH_CARD_LIMITS.query))
  if (!queries.length) return null
  const content = typeof args.content === 'string' ? args.content : ''
  const found = [...content.matchAll(/^Nguồn: (.+)$/gm)].map((m) => m[1]!.trim()).filter((l) => LABELS.includes(l))
  const sources = (Array.isArray(args.sources) ? args.sources : []).filter((s): s is { url: string; title?: unknown } => !!s && typeof s === 'object' && typeof (s as { url?: unknown }).url === 'string')
  // Chỉ giữ đường dẫn http/https (mọi nơi hiện thẻ đều an toàn); resultCount vẫn đếm đủ. Che bí mật trước rồi mới cắt, kẻo cắt làm vỡ chuỗi cần che.
  const results = sources.filter((s) => httpUrl(s.url)).slice(0, SEARCH_CARD_LIMITS.results).map((s) => {
    const url = cut(redact(s.url), SEARCH_CARD_LIMITS.url)
    const title = typeof s.title === 'string' && s.title.trim() ? cut(redact(s.title.trim()), SEARCH_CARD_LIMITS.title) : url
    return { title, url }
  })
  return { kind: 'search', id: crypto.randomUUID(), queries, source: [...new Set(found)].join(', '), resultCount: sources.length, results }
}

/** Bridge-call `search.card`: bot phải thuộc runner gọi; đăng thẻ vào thread của phiên. Lỗi không ảnh hưởng kết quả tool đã trả model. */
export async function handleSearchCardCall(d: { db: Db; projector: Pick<Projector, 'postCard'>; redact: (botId: string) => Promise<(t: string) => string> },
  scope: string, m: SearchCardCall): Promise<BridgeResult> {
  try {
    const [b] = await d.db.select({ spaceId: schema.bot.spaceId }).from(schema.bot).where(eq(schema.bot.id, m.botId))
    if (!b || `space:${b.spaceId}` !== scope) throw new HandError('DENIED', 'bot không thuộc runner này')
    const card = searchCardOf(m.args ?? {}, await d.redact(m.botId))
    if (!card) return { type: 'computer.result', callId: m.callId, ok: false, text: '[BAD_PARAMS] không có câu tìm' }
    await d.projector.postCard(m.session ?? m.botId, m.runId, card as unknown as Record<string, unknown>)
    return { type: 'computer.result', callId: m.callId, ok: true, text: 'ok' }
  } catch (e) {
    const code = e instanceof HandError ? e.code : 'INTERNAL'
    return { type: 'computer.result', callId: m.callId, ok: false, text: `[${code}] ${(e as Error).message}` }
  }
}
