import type { RecordedRequest, ScriptRule } from '@aris/testkit'
import { expandDeep } from './canary.ts'
import type { Match, Step, Str } from './types.ts'

export interface CompileCtx {
  botNames: string[]
  /** Dấu nằm trong system prompt của bot (harness nhóm đặt `CHI-DAN-<tên>` vào instructions). */
  botMarker(bot: string): string
  /** Mọi request mock đã nhận, theo thứ tự (mock ghi request trước khi tìm luật nên request đang xét đã có trong danh sách). */
  requests(): RecordedRequest[]
}

/** Câu mở đầu lời dặn của các lời gọi model phụ (runtime khoá bằng test memory-sweep-ops). */
export const HELPER_PREFIX = { memory_review: 'Bạn rà một lượt trò chuyện', memory_sweep: 'Bạn dọn sổ ghi nhớ',
  // Trợ lý chủ động NC21a: viết, kiểm, tóm tắt. `kind: 'proactive'` khớp cả ba; `systemStartsWith` tách từng lời gọi. Khoá bằng test proactive-prompt (runtime) với các hằng *_SYSTEM_FIRST.
  proactive_write: 'Bạn là trợ lý chủ động của Aris, viết đề xuất việc nên làm cho một người.', proactive_verify: 'Bạn là người kiểm đề xuất của trợ lý chủ động Aris.', proactive_highlight: 'Bạn là người tóm tắt ngày làm việc của các bot Aris.' } as const
const PROACTIVE_KEYS = ['proactive_write', 'proactive_verify', 'proactive_highlight'] as const
/** Request thuộc kiểu model phụ `kind` (theo câu mở đầu lời dặn). */
export const isHelperRequest = (kind: Match['kind'] & string, sys: string): boolean =>
  kind === 'proactive' ? PROACTIVE_KEYS.some((k) => sys.startsWith(HELPER_PREFIX[k])) : sys.startsWith(HELPER_PREFIX[kind])

const textOf = (c: unknown): string => typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => (typeof p === 'string' ? p : String((p as { text?: unknown }).text ?? ''))).join('') : JSON.stringify(c ?? '')
const systemOf = (r: RecordedRequest) => r.messages.filter((m) => m.role === 'system' || m.role === 'developer').map((m) => textOf(m.content)).join('\n')

export function botOfRequest(req: RecordedRequest, ctx: Pick<CompileCtx, 'botNames' | 'botMarker'>): string | null {
  const sys = systemOf(req)
  return ctx.botNames.find((b) => sys.includes(ctx.botMarker(b))) ?? null
}

/** Tên tool của tin tool cuối (nối qua tool_call_id với tin assistant gọi nó). */
function lastToolName(req: RecordedRequest): string | null {
  const last = [...req.messages].reverse().find((m) => m.role === 'tool') as { tool_call_id?: string } | undefined
  if (!last?.tool_call_id) return null
  for (const m of [...req.messages].reverse()) {
    const calls = (m as { tool_calls?: Array<{ id: string; function: { name: string } }> }).tool_calls
    const hit = calls?.find((c) => c.id === last.tool_call_id)
    if (hit) return hit.function.name
  }
  return null
}

const strOk = (s: Str, text: string) => 'equals' in s ? text === s.equals : 'includes' in s ? text.includes(s.includes) : new RegExp(s.re).test(text)

export function matchRequest(m: Match, req: RecordedRequest, ctx: CompileCtx): boolean {
  if (m.kind && !isHelperRequest(m.kind, systemOf(req))) return false
  if (m.systemStartsWith !== undefined && !systemOf(req).startsWith(m.systemStartsWith)) return false
  const bot = botOfRequest(req, ctx)
  if (m.bot && bot !== m.bot) return false
  if (m.nth !== undefined || m.nthAtMost !== undefined) {
    const same = ctx.requests().filter((r) => (m.bot ? botOfRequest(r, ctx) === m.bot : true))
    const n = same.indexOf(req) + 1
    if (n === 0) return false
    if (m.nth !== undefined && n !== m.nth) return false
    if (m.nthAtMost !== undefined && n > m.nthAtMost) return false
  }
  if (m.lastUser && !(req.lastRole === 'user' && strOk(m.lastUser, req.lastUserText))) return false
  if (m.afterToolResult && !(req.lastRole === 'tool' && lastToolName(req) === m.afterToolResult)) return false
  return true
}

export function compileModelSteps(steps: Step[], ctx: CompileCtx): ScriptRule[] {
  return steps.flatMap((st) => {
    if ('review' in st) return [{ when: (req: RecordedRequest) => systemOf(req).startsWith(HELPER_PREFIX.memory_review), reply: { text: JSON.stringify(st.review.reply) } }]
    if (!('model' in st)) return []
    const { match, reply, delayMs } = st.model
    const rule: ScriptRule = { when: (req) => matchRequest(match, req, ctx), reply: expandDeep(reply), ...(delayMs ? { delayMs } : {}) }
    return [rule]
  })
}
