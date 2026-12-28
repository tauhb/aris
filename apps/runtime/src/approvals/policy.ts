import { effectiveMode, type Mode, type Rule } from '@aris/db'
import { type Ask, matches } from '../computers/approvals.ts'
import { classify, ownedRuleKey, PATH_TOOLS, summarize, useToolKey, writeOwner, type ConnectorOp } from './classify.ts'
import { riskOf } from './risk.ts'
import { type FloorResult, floorReason as guardReason, shellFloor } from './shell-floor.ts'

export type AutoAnswer = 'allow' | 'ask' | { verdict: 'allow' | 'ask'; reason?: string }
export type Verdict =
  | { verdict: 'allow'; source?: string; reason?: string }
  | { verdict: 'deny'; reason: string; source: string }
  | { verdict: 'ask'; source: string; reason?: string; /** Lưới chặn shell: lệnh nguy hiểm hay không đọc hết. Thẻ không có "Luôn cho phép". */ guard?: 'danger' | 'unreadable' }

export interface DecideCtx {
  /** Quyền duyệt trước của routine khớp đúng lời gọi này; `coversTaint`: dùng được cả khi lượt đã nhiễm (không với shell). */
  permit?: { coversTaint: boolean }
  /** Tool ghi dòng (add_rows, update_row, tool issue): bảng có kích hoạt đang bật; undefined là chưa tra được. */
  tableTriggers?: boolean
  /** update_issue: đổi trạng thái việc nền của chính lượt (GĐ 4). */
  ownWorkStatus?: boolean
  /** createdBy: người đặt luật; ghi trên kết nối riêng chỉ nhận luật Cho phép do chính người sở hữu đặt (R14). */
  mode: Mode; spaceMin: Mode; rules: (Pick<Rule, 'effect' | 'tool' | 'pattern'> & { createdBy?: string })[]; tainted: boolean; tool: string; args: unknown
  /** Nguồn nội dung ngoài làm nhiễm lượt (web, webhook…). */
  taintSource?: string | null
  /** Đổi cài đặt của bot, hoặc lịch trong lượt do bot giao: luôn hỏi. */
  hard?: boolean
  /** Lý do trên thẻ khi `hard` không phải vì đổi cài đặt bot. */
  hardReason?: string
  /** Mức duyệt sàn của lượt do bot khác giao: lấy mức chặt nhất với chế độ của bot. `ask` thì không áp luật Cho phép. */
  floor?: Mode | null
  /** Tool đi tới máy ngoài: chỉ áp Block, taint và mức sàn; chế độ của bot để bộ duyệt 2E lo. */
  external?: boolean
  auto?: (summary: string) => Promise<AutoAnswer>
  /** URL đầy đủ (origin + path + query, bỏ #) đã mở hoặc được duyệt (web_fetch, browser_navigate) trong lượt này. */
  seenUrls?: ReadonlySet<string>
  /** Múi giờ để mô tả lịch trong tóm tắt schedule_*; phải khớp tóm tắt trên thẻ. */
  timezone?: string
  /** use_tool: thao tác trên kết nối đã tra (loại đọc/ghi, nhãn); null là use_tool sẽ không gọi gì. */
  op?: ConnectorOp | null
  /** Tool ghi bảng (NC18): khoá luật `table:<mã bảng>` thay cho bản tóm tắt; luật "Luôn cho phép" theo bảng. */
  ruleKey?: string
  /** publish_app: trang đang công khai và chưa ghim bản, bản mới ra ngoài ngay; undefined là chưa tra được. */
  publicPage?: boolean
}

export const AUTO_TIMEOUT_MS = 10_000
export const BLOCKED = 'Thao tác bị chặn theo chính sách của bot hoặc space.'
/** Lượt bị nhiễm vẫn không hỏi các tool này: chúng chỉ nói với người dùng. */
export const TAINT_FREE = new Set(['ask_user', 'message_user', 'request_secret', 'routine_skip', 'watch_report', 'render_plot', 'draft_variants', 'create_speech', 'pass_to_bot', 'pass', 'publish_app', 'request_public_app', 'propose_bot_restore'])
/** Tool gửi URL ra mạng: lượt bị nhiễm có thể giấu dữ liệu trong URL. */
export const NET_TOOLS = new Set(['web_fetch', 'browser_navigate'])
/** Tool gửi câu tìm kiếm ra mạng: lượt bị nhiễm luôn hỏi vì câu tìm kiếm chở được dữ liệu. */
const SEARCH_TOOLS = new Set(['web_search'])
/** Tool nội bộ nhưng ghi lâu dài: lượt có sàn Hỏi không được ghi hộ mà người không biết. */
const FLOOR_WRITES = new Set(['remember', 'forget_memory', 'forget_topic', 'open_work_update', 'save_skill'])
const WRITE_PATH = new Set(['write_file', 'edit_file', 'attach_file', 'open_path'])
const SECRET_SHELL_REASON = 'Lệnh dùng bí mật luôn cần duyệt'
export const OWNED_WRITE_REASON = 'Thao tác ghi trên kết nối riêng cần chính người sở hữu kết nối duyệt, kể cả ở chế độ Không hỏi hay Tự động'

/** Lệnh shell có xin bí mật env. Giá trị không phải mảng thì coi như có: chặn thừa còn hơn lọt. */
export function usesSecrets(tool: string, args: unknown): boolean {
  if (tool !== 'shell' || !args || typeof args !== 'object') return false
  const s = (args as { secrets?: unknown }).secrets
  return Array.isArray(s) ? s.length > 0 : s != null
}

/** Đưa (tool, tóm tắt) về dạng việc cần hỏi của 2E để dùng lại `matches`. */
function askFor(tool: string, summary: string): { ask: Ask; kind: string } {
  if (tool === 'shell') return { ask: { kind: 'command', command: summary, cwd: '/' }, kind: 'command' }
  if (PATH_TOOLS.has(tool)) return { ask: { kind: WRITE_PATH.has(tool) ? 'write' : 'read', path: summary }, kind: 'write' }
  if (tool === 'browser_navigate') return { ask: { kind: 'site', origin: summary }, kind: 'site' }
  return { ask: { kind: 'command', command: summary, cwd: '/' }, kind: 'command' }
}

export function urlOf(args: unknown): URL | null {
  const u = args && typeof args === 'object' ? (args as { url?: unknown }).url : undefined
  if (typeof u !== 'string') return null
  try { const x = new URL(u); return x.origin === 'null' ? null : x } catch { return null }
}

/** Khoá so URL: origin + path + query. Bỏ phần # vì trình duyệt không gửi nó đi. */
export function urlKey(u: URL): string {
  return `${u.origin}${u.pathname}${u.search}`
}

/** URL chưa mở đúng y hệt trong lượt có thể mang dữ liệu ra ngoài qua origin, path hoặc query. */
function leaks(args: unknown, seen: ReadonlySet<string> | undefined): boolean {
  const u = urlOf(args)
  return !u || !seen?.has(urlKey(u))
}

export function ruleMatches(r: Pick<Rule, 'tool' | 'pattern'>, tool: string, summary: string): boolean {
  if (r.tool !== '*' && r.tool !== tool) return false
  if (r.pattern == null || r.pattern === '' || r.pattern === summary) return true
  const { ask, kind } = askFor(tool, summary)
  return matches({ kind, pattern: r.pattern }, ask)
}

async function judge(auto: DecideCtx['auto'], summary: string): Promise<Verdict> {
  if (!auto) return { verdict: 'ask', source: 'auto', reason: 'Chưa có approval model' }
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const timeout = new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error('timeout')), AUTO_TIMEOUT_MS) })
    const a = await Promise.race([auto(summary), timeout])
    const r = typeof a === 'string' ? { verdict: a } : a
    return r.verdict === 'allow' ? { verdict: 'allow', source: 'auto', reason: r.reason } : { verdict: 'ask', source: 'auto', reason: r.reason }
  } catch {
    return { verdict: 'ask', source: 'auto', reason: 'Approval model lỗi hoặc quá 10 giây' }
  } finally {
    clearTimeout(timer)
  }
}

/** Quyết định cho một lần gọi tool. Block đứng trước mọi luật khác vì từ chối luôn an toàn hơn hỏi. */
export async function decide(ctx: DecideCtx): Promise<Verdict> {
  const kind = classify(ctx.tool, ctx.op)
  const summary = summarize(ctx.tool, ctx.args, ctx.timezone, ctx.op)
  // use_tool so luật theo tên thao tác, không theo tham số trên thẻ.
  const key = ctx.tool === 'use_tool' ? useToolKey(ctx.args, ctx.op) : ctx.ruleKey ?? summary
  // Ghi trên kết nối riêng (R14): luật Chặn của ai cũng áp (dạng thường hay dạng gắn người); luật Cho phép chỉ dạng gắn người, do chính người sở hữu đặt.
  const owner = writeOwner(ctx.tool, ctx.op)
  const owned = owner ? ownedRuleKey(key, owner) : null
  const hit = ctx.rules.filter((r) => ruleMatches(r, ctx.tool, key) || (owned !== null && ruleMatches(r, ctx.tool, owned)))
  if (hit.some((r) => r.effect === 'block')) return { verdict: 'deny', reason: BLOCKED, source: 'rule' }
  // render_plot đọc tệp số liệu như read_file: luật Chặn read_file theo đường dẫn cũng chặn nó, không có đường vòng.
  const plotFile = ctx.tool === 'render_plot' ? (ctx.args as { file?: unknown } | null)?.file : undefined
  if (typeof plotFile === 'string' && ctx.rules.some((r) => r.effect === 'block' && ruleMatches(r, 'read_file', summarize('read_file', { path: plotFile })))) {
    return { verdict: 'deny', reason: BLOCKED, source: 'rule' }
  }
  // Lưới chặn shell (NC3): ngay sau luật Chặn, trước mọi đường cho qua (luật Cho phép, chế độ, approval model, máy ngoài).
  if (ctx.tool === 'shell') {
    const { command: cmd, cwd } = (ctx.args ?? {}) as { command?: unknown; cwd?: unknown }
    // cwd thiếu thì lưới coi thư mục làm việc là home, như mô tả tool shell.
    const f: FloorResult = typeof cmd === 'string' ? shellFloor(cmd, typeof cwd === 'string' ? cwd : undefined) : { kind: 'unreadable' }
    if (f.kind !== 'clean') return { verdict: 'ask', source: 'shell_guard', reason: guardReason(f), guard: f.kind }
  }
  const allowed = owned !== null
    ? ctx.rules.some((r) => r.effect === 'allow' && r.createdBy === owner && ruleMatches(r, ctx.tool, owned))
    : hit.some((r) => r.effect === 'allow')
  // use_tool không gọi được gì (chưa nối...): không có gì để duyệt, và thẻ duyệt không được đứng trước thẻ Nối. use_tool không bao giờ chạy lời gọi này.
  if (ctx.tool === 'use_tool' && ctx.op?.callable === false) return { verdict: 'allow' }
  // Quyền routine: sau luật Chặn và lưới shell, không vượt tool cứng, bí mật, sàn Hỏi của lượt hay máy ngoài.
  if (ctx.permit && !ctx.hard && !usesSecrets(ctx.tool, ctx.args) && ctx.floor !== 'ask' && !ctx.external && (!ctx.tainted || ctx.permit.coversTaint)) return { verdict: 'allow', source: 'permit' }
  if (ctx.tainted && (SEARCH_TOOLS.has(ctx.tool) || (NET_TOOLS.has(ctx.tool) && leaks(ctx.args, ctx.seenUrls)))) {
    return { verdict: 'ask', source: 'taint', reason: `Lượt này đã đọc nội dung từ ${ctx.taintSource || 'bên ngoài'}; địa chỉ hoặc câu tìm kiếm mới có thể mang dữ liệu ra ngoài` }
  }
  const ownStatus = ctx.tool === 'update_issue' && !!ctx.ownWorkStatus && ctx.tableTriggers === false
  if (ctx.tainted && !ownStatus && kind !== 'read' && (!TAINT_FREE.has(ctx.tool) || ctx.publicPage)) return { verdict: 'ask', source: 'taint', reason: `Lượt này đã đọc nội dung từ ${ctx.taintSource || 'bên ngoài'}` }
  if (ctx.hard) return { verdict: 'ask', source: 'mode', reason: ctx.hardReason ?? 'Đổi cài đặt bot luôn cần duyệt' }
  // Bất kể chế độ, luật Cho phép hay máy ngoài: đúng như mô tả tool "Lệnh có secrets luôn qua duyệt".
  if (usesSecrets(ctx.tool, ctx.args)) return { verdict: 'ask', source: 'mode', reason: SECRET_SHELL_REASON }
  if (ctx.floor === 'ask' && FLOOR_WRITES.has(ctx.tool)) return { verdict: 'ask', source: 'mode' }
  if (kind !== 'write' || (ctx.external && (!ctx.floor || ctx.floor === 'never'))) return { verdict: 'allow' }
  if (ctx.floor !== 'ask' && allowed) return { verdict: 'allow', source: 'rule' }
  const mode = ctx.external ? ctx.floor! : effectiveMode(effectiveMode(ctx.mode, ctx.spaceMin), ctx.floor ?? 'never')
  // Chế độ của bot, của space hay sàn kế thừa do người khác đặt: không cho ghi thay người sở hữu kết nối riêng, approval model cũng không.
  if (owner) return mode === 'ask' ? { verdict: 'ask', source: 'mode' } : { verdict: 'ask', source: 'mode', reason: OWNED_WRITE_REASON }
  if (mode === 'never') return { verdict: 'allow', source: 'mode' }
  if (mode === 'auto') return judge(ctx.auto, summary)
  // "Chỉ việc rủi ro": mọi lớp chặn phía trên đã chạy, còn lại xem nhãn của lời gọi.
  if (mode === 'risky') {
    const r = riskOf(ctx.tool, ctx.args, { op: ctx.op, tableTriggers: ctx.tableTriggers, ownWorkStatus: ctx.ownWorkStatus, publicPage: ctx.publicPage })
    return r.risk === 'risky' ? { verdict: 'ask', source: 'mode', reason: r.reason } : { verdict: 'allow', source: 'mode' }
  }
  return { verdict: 'ask', source: 'mode' }
}

const MODE_LABEL: Record<Mode, string> = { ask: 'Hỏi', risky: 'Chỉ việc rủi ro', auto: 'Tự động', never: 'Không hỏi' }
/** Câu giải thích khi mức sàn của lượt do bot khác giao chặt hơn chế độ của bot; null nếu sàn không phải nguyên nhân. */
export function floorReason(p: { mode: Mode; spaceMin: Mode; floor: Mode | null | undefined; from: string; bot: string }): string | null {
  if (!p.floor) return null
  const own = effectiveMode(p.mode, p.spaceMin)
  if (effectiveMode(own, p.floor) === own) return null
  return `Việc do ${p.from} giao, ${p.bot} đang ở chế độ ${MODE_LABEL[own]} nhưng việc này chạy theo chế độ ${MODE_LABEL[p.floor]} nên thao tác này cần bạn duyệt`
}
