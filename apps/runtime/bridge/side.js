// NC23b Hỏi ngang: gọi model bằng đúng phần đầu của phiên (system, tool, lịch sử) để trúng cache, nhưng không cho chạy tool
// và không ghi gì vào session. Phần thuần ở đây; index.js lo nối với agent và hub.
import { randomUUID } from 'node:crypto'

export const SIDE_PROMPT = 'Đây là câu hỏi ngang của người dùng trong lúc bạn làm việc. Trả lời từ hội thoại tới thời điểm này và từ các câu hỏi ngang trước. Không gọi tool nào. Thiếu thông tin thì nói thiếu. Không bao giờ nói đã làm gì.'
export const SIDE_RETRY = 'Chỉ trả lời bằng chữ, không gọi tool.'
/** Nguồn của tin do hỏi ngang dựng; không bao giờ vào session, chỉ nằm trong yêu cầu gửi model. */
export const SIDE_SOURCE = 'aris-side'
/** Chặn dự phòng: runtime đã cắt theo SIDE_QUESTION_MAX (4000) của contracts, đây chỉ giữ cho yêu cầu không phình nếu tin lạ lọt vào. */
const QUESTION_CAP = 4000
/** Nhịp tối đa báo chữ đang tới. */
export const SIDE_TEXT_MS = 300

/** Số cặp hỏi–đáp trước tối đa đưa vào yêu cầu (lấy các cặp gần nhất). */
const PAIRS_MAX = 20

const blocksOf = (m) => (Array.isArray(m?.content) ? m.content : [])
const callIds = (m) => (m?.role === 'assistant' ? blocksOf(m).filter((b) => b?.type === 'tool-call').map((b) => b.id) : [])

/**
 * Cắt tới ranh giới tool cân: tin assistant đầu tiên có tool_call chưa đủ tool_result (kết quả nằm ở tin sau nó) bị bỏ cùng mọi tin sau nó.
 * Lịch sử đã cân thì trả đúng các tin cũ (cùng tham chiếu từng tin) và đúng toolHistory cũ.
 * toolHistory cắt tương ứng: cập nhật tool (updates) gắn với tin đã bị bỏ thì bỏ theo.
 */
export function balancedSnapshot(messages, toolHistory) {
  let cut = -1
  for (let i = 0; i < messages.length && cut < 0; i++) {
    const ids = callIds(messages[i])
    if (!ids.length) continue
    const answered = new Set()
    for (let j = i + 1; j < messages.length; j++) if (messages[j]?.role === 'tool' && messages[j].toolCallId !== undefined) answered.add(messages[j].toolCallId)
    if (ids.some((id) => !answered.has(id))) cut = i
  }
  if (cut < 0) return { messages: [...messages], toolHistory }
  const kept = messages.slice(0, cut)
  const keptIds = new Set(kept.map((m) => m?.id))
  const updates = toolHistory?.updates
  return {
    messages: kept,
    toolHistory: toolHistory && Array.isArray(updates) ? { ...toolHistory, updates: updates.filter((u) => keptIds.has(u.messageId)) } : toolHistory,
  }
}

const textMessage = (role, text) => ({ id: randomUUID(), role, content: [{ type: 'text', text }], source: { kind: SIDE_SOURCE } })

/** Cặp hỏi–đáp đã xong của cuộc: nhận { question, answer } (chấp nhận cả { q, a }). Cặp thiếu một nửa bị bỏ. */
function pairMessages(pairs) {
  const out = []
  for (const p of Array.isArray(pairs) ? pairs : []) {
    const q = String(p?.question ?? p?.q ?? ''), a = String(p?.answer ?? p?.a ?? '')
    if (!q || !a) continue
    out.push(textMessage('user', q), textMessage('assistant', a))
  }
  return out.slice(-PAIRS_MAX * 2)
}

/**
 * Dựng yêu cầu: cấu hình, tool và các tin của phiên giữ nguyên như lượt chính (phần đầu giống từng byte), rồi các cặp đã xong, rồi câu hỏi.
 * Không đặt maxTokens. retry thêm một tin nhắc không gọi tool ở cuối.
 */
export function sideRequest({ header, snapshot, sessionId, pairs, question, retry, signal, sideCtx }) {
  const messages = [
    ...snapshot.messages,
    ...pairMessages(pairs),
    textMessage('user', `${SIDE_PROMPT}\n\n${String(question ?? '').slice(0, QUESTION_CAP)}`),
    ...(retry ? [textMessage('user', SIDE_RETRY)] : []),
  ]
  return {
    ...header.config,
    messages,
    toolHistory: snapshot.toolHistory,
    ...(header.tools !== undefined ? { tools: header.tools } : {}),
    sessionId,
    purpose: 'side',
    ...(sideCtx !== undefined ? { sideCtx } : {}),
    ...(signal !== undefined ? { signal } : {}),
  }
}

/** Model có route riêng (gói ChatGPT...) thì gọi qua route đó như lượt chính; không thì giữ nguyên. Route nằm trong sideCtx, chụp lúc hỏi. */
export function sideRouted(options) {
  const route = options.sideCtx?.route
  return route ? { ...options, provider: route } : options
}

const BUDGET = /ARIS_BUDGET_EXCEEDED/

/** Chạm trần: chỉ đổi mã lỗi thành BUDGET_EXCEEDED (dsh không thử lại). Cố ý không báo budget.stop: hỏi ngang không thuộc lượt nào, không được dừng hay ghi vào lượt chính. */
export async function* sideBudgetTap(stream) {
  for await (const chunk of stream) {
    const f = chunk?.type === 'finish' && chunk.reason?.kind === 'error' ? chunk.reason.failure : undefined
    if (f && BUDGET.test(String(f.message ?? ''))) yield { ...chunk, reason: { ...chunk.reason, failure: { ...f, code: 'BUDGET_EXCEEDED' } } }
    else yield chunk
  }
}

/**
 * Tin usage của một lời gọi hỏi ngang. Không có runId (không thuộc lượt nào), mang userId của người hỏi để tính tiền đúng người.
 * Mọi thứ lấy từ sideCtx chụp lúc hỏi, không tra phiên: phiên đổi hay đóng giữa chừng vẫn ghi được. Không có token thì undefined.
 */
export function sideUsageMessage({ options, usage, estimated }) {
  if (!usage || !(usage.inputTokens || usage.outputTokens || usage.cacheReadTokens || usage.cacheWriteTokens)) return undefined
  const c = options.sideCtx
  const plan = c.plans?.[String(options.model ?? '').split('/')[0]]
  return {
    type: 'usage', botId: c.owner, kind: 'side', model: options.model,
    ...(c.userId ? { userId: c.userId } : {}),
    ...(plan ? { billing: 'plan' } : {}),
    ...(estimated ? { estimated: true } : {}),
    usage: { inputTokens: usage.inputTokens ?? 0, outputTokens: usage.outputTokens ?? 0, cacheReadTokens: usage.cacheReadTokens ?? 0, cacheWriteTokens: usage.cacheWriteTokens ?? 0 },
  }
}

/** Một lần gọi: gom chữ, nhận biết tool_call, usage và lý do kết thúc. */
async function attempt(stream, request, onText, signal, throttle) {
  let text = '', usage, finish, tool = false
  const aborted = () => signal?.aborted === true || request.signal?.aborted === true
  try {
    for await (const chunk of stream(request)) {
      if (chunk?.type === 'text-delta') {
        text += String(chunk.text ?? '')
        const now = Date.now()
        if (onText && now - throttle.last >= SIDE_TEXT_MS) { throttle.last = now; throttle.sent = text; onText(text) }
      } else if (chunk?.type === 'block-start' && chunk.blockType === 'tool-call') tool = true
      else if (chunk?.type === 'tool-call-delta' || (chunk?.type === 'block-end' && chunk.block?.type === 'tool-call')) tool = true
      else if (chunk?.type === 'usage') usage = chunk.usage
      else if (chunk?.type === 'finish') finish = chunk.reason
    }
  } catch (error) {
    if (aborted()) return { kind: 'cancelled', text }
    return { kind: 'failed', text, message: String(error?.message ?? error) }
  }
  if (aborted() || finish?.kind === 'aborted') return { kind: 'cancelled', text }
  if (finish?.kind === 'error') {
    const f = finish.failure
    return { kind: f?.code === 'BUDGET_EXCEEDED' || BUDGET.test(String(f?.message ?? '')) ? 'budget' : 'failed', text, message: String(f?.message ?? 'lỗi model') }
  }
  if (tool || finish?.kind === 'tool-calls') return { kind: 'tool', text }
  if (finish?.kind === 'max-tokens') return { kind: 'cut', text, usage }
  return { kind: 'done', text, usage }
}

/**
 * Chạy một câu. `stream(request)` trả luồng chunk của dsh. `request` là yêu cầu đã dựng, hoặc hàm (retry) => yêu cầu.
 * Model trả tool_call thì gọi lại đúng một lần có nhắc SIDE_RETRY; lần hai vẫn tool_call thì { error: 'tool' }.
 * onText(chữ đã gom) gọi tối đa mỗi SIDE_TEXT_MS.
 */
export async function answerSide({ stream, request, onText, signal }) {
  const build = typeof request === 'function' ? request : (retry) => (retry ? { ...request, messages: [...request.messages, textMessage('user', SIDE_RETRY)] } : request)
  // Nhịp 300 ms dùng chung các lần thử; lần phát cuối luôn mang đủ chữ.
  const throttle = { last: 0, sent: '' }
  const flush = (text) => { if (onText && text && text !== throttle.sent) { throttle.sent = text; onText(text) } }
  let partial = ''
  for (let n = 0; n < 2; n++) {
    const req = build(n === 1)
    const r = await attempt(stream, req, onText, signal, throttle)
    if (r.kind === 'tool') { if (r.text.trim()) partial = r.text.trim(); if (n === 0) continue; return { error: 'tool', partial } }
    flush(r.text)
    if (r.kind === 'done') {
      const text = r.text.trim()
      if (!text) return { error: 'failed', partial: '', message: 'model không trả lời' }
      return { text, ...(r.usage ? { usage: r.usage } : {}), ...(req.model ? { model: req.model } : {}) }
    }
    return { error: r.kind, partial: r.text, ...(r.message ? { message: r.message } : {}) }
  }
  return { error: 'tool', partial }
}
