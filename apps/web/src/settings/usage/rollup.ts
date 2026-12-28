import type { Rpc } from '../../lib/rpc.ts'

export type Report = Awaited<ReturnType<Rpc['usage']['report']>>
export type Row = Report['rows'][number]
export type Grain = 'day' | 'week' | 'month'
export type Dim = 'bot' | 'model' | 'kind'
export type Metric = 'cost' | 'token' | 'input' | 'output' | 'cache'
export interface Filters { bot?: string; model?: string; kind?: string; period?: string }
export interface Totals { input: number; output: number; cacheRead: number; cacheWrite: number; calls: number; token: number; cost: number; unpriced: number; estimated: number }

/** Từ ngày này sổ mới ghi đủ lời gọi nền; trước đó chỉ có lượt chính. */
export const MEASURED_SINCE = '2026-11-04'
export const KINDS: Record<string, { label: string; hint: string }> = {
  handoff: { label: 'Ghi chú bàn giao', hint: 'Tóm tắt phiên cũ khi sang phiên mới' },
  turn: { label: 'Lượt chính', hint: 'Bot trả lời trong chat' },
  subagent: { label: 'Subagent', hint: 'Bot con làm việc được giao' },
  compaction: { label: 'Nén hội thoại', hint: 'Tóm lại khi hội thoại quá dài' },
  approval: { label: 'Duyệt tự động', hint: 'Model xét lệnh trước khi chạy' },
  vision: { label: 'Đọc ảnh', hint: 'Đọc ảnh chụp màn hình máy' },
  teach_draft: { label: 'Soạn nháp skill', hint: 'Viết skill từ thao tác được dạy' },
  guest_brief: { label: 'Tóm tắt chuyển người', hint: 'Tóm tắt hội thoại khách cho người trực' },
  bot_test_grade: { label: 'Chấm câu thử', hint: 'Model phụ chấm câu trả lời của bộ câu thử bot' },
  memory_review: { label: 'Tự nhớ', hint: 'Rà lượt chat để nhớ điều chủ bot nói' },
  memory_sweep: { label: 'Dọn memory', hint: 'Dọn mục trùng và mâu thuẫn mỗi đêm' },
  proactive: { label: 'Trợ lý chủ động', hint: 'Rà việc đêm để đề xuất cho bạn' },
  kb_draft: { label: 'Nháp FAQ', hint: 'Model phụ soạn nháp câu hỏi thường gặp từ lỗ hổng tri thức' },
  kb_fact: { label: 'Kiểm độ phủ', hint: 'Model phụ kiểm dữ kiện bắt buộc có trong Kho không' },
  kb_rerank: { label: 'Xếp hạng lại Kho', hint: 'Model phụ xếp lại kết quả tìm Kho theo mức liên quan' },
  kb_librarian: { label: 'Thủ thư', hint: 'Chưng cất trang wiki, mỗi đêm' },
  workflow_classify: { label: 'Workflow phân loại', hint: 'Model phụ phân loại nội dung trong bước AI của workflow' },
  skill_draft: { label: 'Nháp skill', hint: 'Model phụ soạn nháp skill từ một tin chat' },
  suggest: { label: 'Gợi ý', hint: 'Model phụ gợi ý câu hỏi tiếp theo sau câu trả lời' },
  promise: { label: 'Lời hứa', hint: 'Model phụ xét bot có hứa làm việc sau lượt không' },
  side: { label: 'Hỏi ngang', hint: 'Câu hỏi ngang trong lúc bot đang làm việc' },
  bot_improve: { label: 'Cải thiện bot', hint: 'Model phụ phân tích đánh giá và đề xuất sửa bot' },
  group_route: { label: 'Chọn bot trong nhóm', hint: 'Model phụ chọn bot trả lời tin không gọi ai' },
  embedding: { label: 'Embedding Kho', hint: 'Nạp và tìm tài liệu trong Kho kiến thức' },
}

/** NC6: dòng bot_id 'kb:<id bộ>' là embedding của Kho (nạp, bù vector, tìm); 'kb:try' là Thử tìm, 'kb:gap' là nháp FAQ, 'kb:fact' là kiểm độ phủ; 'bot:improve' là Cải thiện bot (NC20), 'bot:group-route' là router nhóm (GĐ 2). Không phải dòng Kho thì null. */
export function kbLabel(r: Pick<Report, 'kb'>, botId: string): { name: string; sub: string | null } | null {
  if (botId === 'bot:improve') return { name: 'Cải thiện bot', sub: null }
  if (botId === 'bot:skill-draft') return { name: 'Nháp skill', sub: null }
  if (botId === 'bot:suggest') return { name: 'Gợi ý', sub: null }
  if (botId === 'bot:promise') return { name: 'Lời hứa', sub: null }
  if (botId === 'bot:group-route') return { name: 'Chọn bot trong nhóm', sub: null }
  if (!botId.startsWith('kb:')) return null
  if (botId === 'kb:try') return { name: 'Kho kiến thức', sub: 'Thử tìm' }
  if (botId === 'kb:gap') return { name: 'Kho kiến thức', sub: 'Nháp FAQ' }
  if (botId === 'kb:fact') return { name: 'Kho kiến thức', sub: 'Kiểm độ phủ' }
  const c = r.kb?.find((x) => x.id === botId.slice(3))
  return { name: c?.org ? 'Kho kiến thức công ty' : 'Kho kiến thức', sub: c?.name ?? '' }
}
/** Dòng giọng (GĐ 6B) đếm theo ký tự hoặc giây, không quy ra token: hiện ở thẻ riêng, không vào bảng token. */
export const VOICE_KINDS: Array<{ kind: string; label: string; unit: 'ký tự' | 'giây' }> = [
  { kind: 'tts_read', label: 'Đọc to', unit: 'ký tự' },
  { kind: 'tts_create', label: 'Tạo giọng nói', unit: 'ký tự' },
  { kind: 'stt', label: 'Nhận giọng', unit: 'giây' },
]
export const isVoiceRow = (r: Pick<Row, 'kind'>) => VOICE_KINDS.some((k) => k.kind === r.kind)
/** Tổng đơn vị theo loại giọng. */
export function voiceTotals(rows: Row[]): Array<{ kind: string; label: string; unit: string; units: number; calls: number }> {
  return VOICE_KINDS.map((k) => {
    const rs = rows.filter((r) => r.kind === k.kind)
    return { ...k, units: rs.reduce((n, r) => n + (r.units ?? 0), 0), calls: rs.reduce((n, r) => n + r.calls, 0) }
  })
}

const D = (s: string) => new Date(`${s}T00:00:00Z`)
const S = (d: Date) => d.toISOString().slice(0, 10)
const addDays = (s: string, n: number) => { const d = D(s); d.setUTCDate(d.getUTCDate() + n); return S(d) }
const addMonths = (s: string, n: number) => { const d = D(s); d.setUTCMonth(d.getUTCMonth() + n); return S(d) }
const startOf = (grain: Grain, s: string) => grain === 'day' ? s : grain === 'week' ? addDays(s, -((D(s).getUTCDay() + 6) % 7)) : `${s.slice(0, 7)}-01`
export const lastDayOf = (grain: Grain, p: string) => grain === 'day' ? p : grain === 'week' ? addDays(p, 6) : addDays(addMonths(p, 1), -1)
export const bucketContains = (grain: Grain, p: string, day: string) => day >= p && day <= lastDayOf(grain, p)

export const todayIn = (timezone: string, now = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(now)

export function windowOf(grain: Grain, today: string, stepsBack: number): { from: string; to: string; periods: string[] } {
  const n = grain === 'day' ? 30 : 12
  const end = startOf(grain, today)
  const at = (i: number) => grain === 'month' ? addMonths(end, -i) : addDays(end, -i * (grain === 'day' ? 1 : 7))
  const periods = Array.from({ length: n }, (_, i) => at(stepsBack * n + n - 1 - i))
  return { from: periods[0], to: periods[n - 1], periods }
}

const dm = (s: string) => `${s.slice(8, 10)}/${s.slice(5, 7)}`
export const axisLabel = (grain: Grain, p: string) => grain === 'month' ? `T${Number(p.slice(5, 7))}` : dm(p)
export const periodLabel = (grain: Grain, p: string) => grain === 'month' ? `Tháng ${Number(p.slice(5, 7))}/${p.slice(0, 4)}` : grain === 'week' ? `Tuần ${dm(p)} – ${dm(addDays(p, 6))}` : dm(p)
export function rangeLabel(grain: Grain, periods: string[], today: string) {
  const first = periods[0], end = lastDayOf(grain, periods[periods.length - 1]), last = end > today ? today : end
  return first.slice(0, 4) === last.slice(0, 4) ? `${dm(first)} – ${dm(last)}/${last.slice(0, 4)}` : `${dm(first)}/${first.slice(0, 4)} – ${dm(last)}/${last.slice(0, 4)}`
}

export function modelParts(model: string): { credId: string | null; id: string } {
  const i = model.indexOf('/')
  return i < 0 ? { credId: null, id: model } : { credId: model.slice(0, i), id: model.slice(i + 1) }
}

export const keyOf = (r: Row, dim: Dim) => dim === 'bot' ? r.botId : dim === 'model' ? r.model : r.kind

export function applyFilters(rows: Row[], f: Filters, ignore?: keyof Filters): Row[] {
  return rows.filter((r) => (ignore === 'bot' || !f.bot || r.botId === f.bot)
    && (ignore === 'model' || !f.model || r.model === f.model)
    && (ignore === 'kind' || !f.kind || r.kind === f.kind)
    && (ignore === 'period' || !f.period || r.period === f.period))
}

export function totals(rows: Row[]): Totals {
  const t: Totals = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, calls: 0, token: 0, cost: 0, unpriced: 0, estimated: 0 }
  for (const r of rows) {
    t.input += r.inputTokens; t.output += r.outputTokens; t.cacheRead += r.cacheReadTokens; t.cacheWrite += r.cacheWriteTokens
    t.calls += r.calls; t.token += r.inputTokens + r.outputTokens
    t.cost += r.costUsd; t.unpriced += r.unpricedCalls; t.estimated += r.estimatedCalls
  }
  return t
}

export function groupBy(rows: Row[], dim: Dim): Array<{ key: string; total: Totals }> {
  const m = new Map<string, Row[]>()
  for (const r of rows) { const k = keyOf(r, dim); m.set(k, [...(m.get(k) ?? []), r]) }
  return [...m].map(([key, rs]) => ({ key, total: totals(rs) })).sort((a, b) => b.total.token - a.total.token)
}

export function series(rows: Row[], periods: string[]): Array<{ period: string; total: Totals }> {
  return periods.map((period) => ({ period, total: totals(rows.filter((r) => r.period === period)) }))
}

export const metricValue = (t: Totals, m: Metric) => m === 'cost' ? t.cost : m === 'token' ? t.token : m === 'input' ? t.input : m === 'output' ? t.output : t.cacheRead
export const cacheShare = (t: Totals) => t.input + t.cacheRead ? t.cacheRead / (t.input + t.cacheRead) : null

export function finding(rows: Row[], f: Filters, labelOf: (dim: Dim, key: string) => string): string {
  const t = totals(rows)
  if (!t.token) return ''
  const dim: Dim = !f.bot ? 'bot' : !f.kind ? 'kind' : 'model'
  const top = groupBy(rows, dim)[0]
  const pct = Math.round(top.total.token / t.token * 100)
  const lead = pct === 100 ? '' : dim === 'bot'
    ? `${labelOf(dim, top.key)} dùng nhiều nhất, ${pct}% token trong khoảng này.`
    : `${labelOf('bot', f.bot!)}: ${labelOf(dim, top.key)} chiếm ${pct}% token trong khoảng này.`
  const share = cacheShare(t)
  return [lead, share === null ? '' : `${Math.round(share * 100)}% đầu vào được đọc lại từ cache.`].filter(Boolean).join(' ')
}
