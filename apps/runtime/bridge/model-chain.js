// Chuỗi model (docs/superpowers/specs/2026-11-04-goi-cuoc-va-chuoi-model.md mục 4): thử từng model của bot, chỉ chuyển khi chưa có nội dung ra ngoài.
import { abandonReason } from './usage-estimate.js'

const MIN_REST = 30_000
const MAX_REST = 12 * 3600_000
const DEFAULT_REST = { AUTH: 30 * 60_000, QUOTA: 60 * 60_000, ACCOUNT_QUOTA: 60 * 60_000, RATE_LIMIT: 10 * 60_000 }
const STOP_CODES = new Set(['INVALID_REQUEST', 'UNSUPPORTED_CONTENT', 'CONTEXT_WINDOW_EXCEEDED', 'IMAGE_OFFLOAD_REQUIRED', 'ABORTED', 'MODEL_CHAIN_EXHAUSTED', 'BUDGET_EXCEEDED'])
const SAFETY = /content[_\s-]?(policy|filter)|safety/i
const PAYMENT = /\b402\b|payment[_\s-]?required/i
// NC15b: 402 của gateway Aris khi chạm trần (dừng lượt). Phải xét trước PAYMENT. Model chưa có giá không bị chặn (đổi theo anh 25/11/2026).
const BUDGET_EXCEEDED = /ARIS_BUDGET_EXCEEDED/
// NC21b: 400 của gateway Aris khi lượt Theo dõi hết trần lượt model. Dừng hẳn, xét trước mọi thứ khác.
const TURN_LIMIT = /ARIS_TURN_LIMIT/
const BUDGET_CODE = 'BUDGET_EXCEEDED'
/** Mã thay cho mã gốc khi dừng hẳn: dsh tự thử lại SERVER, EMPTY_RESPONSE... nên giữ mã gốc thì một lần dừng thành nhiều lần gọi. */
const EMPTY_CODE = 'MODEL_EMPTY_RESPONSE'
const BLOCKED_CODE = 'MODEL_CONTENT_BLOCKED'

/** switch: chuyển ngay. retry: thử lại một lần rồi chuyển. retry-same: thử lại một lần rồi báo lỗi. stop: không chuyển. budget: chạm trần, dừng lượt. */
export function classifyFailure({ code, message = '' }) {
  if (TURN_LIMIT.test(message)) return { action: 'stop' }
  if (BUDGET_EXCEEDED.test(message)) return { action: 'budget' }
  if (SAFETY.test(message)) return { action: 'stop' }
  if (PAYMENT.test(message)) return { action: 'switch', rest: 'credential' }
  if (code === 'AUTH' || code === 'QUOTA' || code === 'ACCOUNT_QUOTA') return { action: 'switch', rest: 'credential' }
  if (code === 'RATE_LIMIT') return { action: 'switch', rest: 'model' }
  if (code === 'EMPTY_RESPONSE') return { action: 'retry-same' }
  if (STOP_CODES.has(code)) return { action: 'stop' }
  return { action: 'retry' }
}

const TRANSIENT_CODES = new Set(['RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT', 'NETWORK', 'STREAM_CLOSED', 'NO_FIRST_EVENT'])

/** Lỗi tự hết khi nhà cung cấp hồi phục: mạng, không phản hồi, 5xx/quá tải, giới hạn tốc độ. Lỗi cần người sửa (khoá, tiền, model, yêu cầu) thì không. */
export function isTransient({ code, message = '', manual = false }) {
  // Người bấm Đổi AI: không biết model đó có hỏng không.
  if (manual || TURN_LIMIT.test(message) || BUDGET_EXCEEDED.test(message) || SAFETY.test(message) || PAYMENT.test(message)) return false
  // pi-ai không nhận ra câu quá tải không kèm mã HTTP.
  return TRANSIENT_CODES.has(code) || (code === 'PI_AI_ERROR' && /overloaded/i.test(message))
}

function hintedMs(message, now) {
  const text = message.toLowerCase()
  const span = /(?:try again|retry|resets?|available again)\s+(?:after|in)\s+((?:\d+(?:\.\d+)?\s*(?:hours?|hr|h|minutes?|min|m|seconds?|sec|s)\b\s*)+)/.exec(text)
  if (span) {
    let ms = 0
    for (const part of span[1].matchAll(/(\d+(?:\.\d+)?)\s*(hours?|hr|h|minutes?|min|m|seconds?|sec|s)\b/g)) {
      ms += Number(part[1]) * (part[2][0] === 'h' ? 3600_000 : part[2][0] === 'm' ? 60_000 : 1000)
    }
    if (ms > 0) return ms
  }
  const at = /resets?\s+(?:at|on)\s+([0-9t:\-+.z ]{10,30})/.exec(text)
  const when = at ? Date.parse(at[1].trim().toUpperCase()) : NaN
  return when > now ? when - now : undefined
}

/** Giờ (ms) nhà cung cấp cho biết sẽ mở lại, nếu câu lỗi có nói. */
export function resetAt(message = '', now = Date.now()) {
  const ms = hintedMs(message, now)
  return ms === undefined ? undefined : now + Math.round(ms)
}

/** Thời gian nghỉ: giờ reset trong câu lỗi nếu có, không thì theo loại lỗi. */
export function restAfter({ code, message = '' }, now = Date.now()) {
  const ms = hintedMs(message, now) ?? DEFAULT_REST[PAYMENT.test(message) ? 'QUOTA' : code] ?? DEFAULT_REST.RATE_LIMIT
  return Math.min(MAX_REST, Math.max(MIN_REST, Math.round(ms)))
}

/** Câu lỗi của hãng có thể là JSON dài: lấy message nếu có, cắt 200 ký tự. */
export function shortFailure(message) {
  const json = /\{.*\}/s.exec(message)
  let text = message
  if (json) { try { const m = JSON.parse(json[0]); text = m.error?.message ?? m.message ?? message } catch { /* giữ nguyên */ } }
  return String(text).replace(/\s+/g, ' ').trim().slice(0, 200)
}

const KINDS = { AUTH: 'auth', QUOTA: 'limit', ACCOUNT_QUOTA: 'limit', RATE_LIMIT: 'limit', NO_FIRST_EVENT: 'timeout' }
/** Loại nguyên nhân báo cho người dùng, theo mã lỗi. */
export const failureKind = (code) => KINDS[code] ?? 'error'

/** Tên model bỏ tiền tố credential và tiền tố hãng. */
export const modelName = (model) => model.split('/').at(-1)

/**
 * Tin người dùng mới nhất có ảnh không; ảnh ở lịch sử không tính. Như contentHasImage của dsh-llm, nhưng bridge không có gói đó: profile runner chỉ cài @aris/bridge nên không import được.
 * dsh nối tin ngữ cảnh runtime (role user, source.kind runtime-context) sau tin người dùng nên phải lọc theo source.
 */
export function latestUserHasImage(messages) {
  const content = messages.findLast((m) => m.role === 'user' && m.source?.kind === 'user')?.content
  return Array.isArray(content) && content.some((b) => b.type === 'image')
}

/** Vòng lặp agent ghi mọi tin là của model đầu; replay state mới ghi model thật. Trả tin về đúng model để giữ được chữ ký suy luận. */
export function restoreSource(messages) {
  return messages.map((m) => {
    const real = m.role === 'assistant' ? m.source?.replayState?.response : undefined
    if (!real || (real.provider === m.source.provider && real.model === m.source.model)) return m
    return { ...m, source: { ...m.source, provider: real.provider, model: real.model } }
  })
}

const startsContent = (c) => (c.type === 'text-delta' && c.text.trim() !== '')
  || (c.type === 'tool-call-delta')
  || (c.type === 'block-start' && c.blockType !== 'text' && c.blockType !== 'reasoning')
  || (c.type === 'block-end' && (c.block?.type === 'tool-call' || (c.block?.type === 'text' && c.block.text?.trim() !== '')))
/** Chunk cho thấy model đã chạy được: có nội dung, hoặc kết thúc bình thường mà không có nội dung. */
const isOutput = (c) => startsContent(c) || (c.type === 'finish' && c.reason.kind !== 'error' && c.reason.kind !== 'aborted')
const isToken = (c) => c.type === 'text-delta' || c.type === 'reasoning-delta' || c.type === 'tool-call-delta'
const abortedFinish = { type: 'finish', reason: { kind: 'aborted', failure: { code: 'ABORTED', message: 'đã dừng' } } }

const wait = (ms, signal) => new Promise((resolve) => {
  if (signal?.aborted) return resolve()
  const timer = setTimeout(resolve, ms)
  signal?.addEventListener('abort', () => { clearTimeout(timer); resolve() }, { once: true })
})

/** 402 thường đến dưới mã PI_AI_ERROR, nhưng là hết tiền chứ không phải lỗi máy chủ. */
const codeOf = (failure) => (PAYMENT.test(failure.message ?? '') ? 'QUOTA' : failure.code)

/** Chunk lỗi cuối của lần dừng hẳn: đổi mã, cắt câu lỗi. Mã trong STOP_CODES giữ nguyên, vì dsh dựa vào đó để nén rồi chạy lại. */
const closing = (chunks, code) => chunks.map((c) => (c.type === 'finish' && c.reason.kind === 'error'
  ? { ...c, reason: { ...c.reason, failure: { ...c.reason.failure, code: STOP_CODES.has(c.reason.failure.code) ? c.reason.failure.code : code, message: shortFailure(c.reason.failure.message ?? '') } } }
  : c))

/** Khoá nghỉ muộn nhất của model: theo credential hoặc theo chính model. */
function restOf(state, c) {
  const byCredential = state.rest.get(c.credential), byModel = state.rest.get(c.model)
  return (byCredential?.until ?? 0) >= (byModel?.until ?? 0) ? byCredential : byModel
}

/** Giờ hết nghỉ muộn nhất của model ({ model, credential }); không nghỉ thì 0. */
export function restUntil(state, c) {
  return restOf(state, c)?.until ?? 0
}

/** Trạng thái của lượt đang chạy trong session; bridge xoá khi sang lượt mới. */
export function turnOf(state, sessionId) {
  const turn = state.turn.get(sessionId) ?? { skip: new Set(), pending: new Set(), failed: new Map() }
  state.turn.set(sessionId, turn)
  return turn
}

/** Bỏ nghỉ của credential và mọi model của nó. */
export function clearRests(state, credentialId) {
  for (const key of [...state.rest.keys()]) if (key === credentialId || key.startsWith(`${credentialId}/`)) state.rest.delete(key)
}

/**
 * Bot một model không qua chainStream: cho luồng đi qua nguyên vẹn, báo `true` khi lời gọi chết vì lỗi tạm thời trước khi ra nội dung
 * (đã ra nội dung thì chạy lại là trả lời hai lần).
 */
export async function* onOutage(stream, report) {
  let content = false
  for await (const chunk of stream) {
    content ||= startsContent(chunk)
    if (chunk.type === 'finish' && chunk.reason.kind === 'error') report(!content && isTransient(chunk.reason.failure), resetAt(chunk.reason.failure.message))
    yield chunk
  }
}

/** Cho luồng đi qua nguyên vẹn, gọi `fn` một lần khi model bắt đầu chạy được. */
export async function* onFirstOutput(stream, fn) {
  let called = false
  for await (const chunk of stream) {
    if (!called && isOutput(chunk)) { called = true; fn() }
    yield chunk
  }
}

/**
 * Luồng `first`; lỗi trước khi có nội dung thì bỏ phần đã đệm và chạy `fallback()`. Người dùng đã dừng thì không chuyển.
 * Dùng cho Model phụ của tóm tắt sẵn: lỗi loại dừng (quá ngữ cảnh, yêu cầu sai) của chainStream không chuyển model, ở đây vẫn chuyển.
 */
export async function* orElse(first, fallback, signal) {
  const buffered = []
  let committed = false
  for await (const chunk of first) {
    if (committed) { yield chunk; continue }
    if (chunk.type === 'finish' && chunk.reason.kind === 'error' && !signal?.aborted) { yield* fallback(); return }
    if (isOutput(chunk)) { committed = true; yield* buffered.splice(0); yield chunk; continue }
    buffered.push(chunk)
  }
  yield* buffered
}

/**
 * Luồng của một lời gọi model với chuỗi `candidates` ({ provider, model, credential }).
 * state.rest: khoá → { until, code } (hết nghỉ lúc nào, vì lỗi gì), dùng chung trong runner. state.turn: xem turnOf.
 * onCommit({ to, ahead }): model đang chạy ra nội dung đầu tiên, `ahead` là các model đứng trước nó trong chuỗi và mã lỗi đã làm chúng không được dùng.
 * onExhausted(failures): hết chuỗi, gọi trước chunk MODEL_CHAIN_EXHAUSTED. Có cả model đã lỗi ở vòng trước trong lượt.
 * onRest(key, until): đặt nghỉ; `until` bằng 0 là model vừa chạy được nên hết nghỉ.
 * onBudget(failure): gateway báo chạm trần chi tiêu; lượt dừng bằng BUDGET_EXCEEDED, không thử model sau, không nghỉ khoá.
 */
export async function* chainStream({ options, candidates, state, call, firstEventMs = 180_000, retryDelayMs = 1000, stuckMs = 0, onStuck, skipKey, onCommit, onExhausted, onRest, onBudget }) {
  const now = Date.now()
  state.skipNow ??= new Map()
  const turn = turnOf(state, options.sessionId)
  const restingOwn = (c) => (restOf(state, c)?.until ?? 0) > now
  // Không xoay vòng tài khoản cùng gói: một tài khoản gói đang nghỉ thì tài khoản cùng gói (credential khác) đứng sau nó cũng coi như nghỉ.
  const planRest = (c) => (c.plan ? candidates.slice(0, candidates.indexOf(c)).filter((o) => o.plan === c.plan && o.credential !== c.credential && restingOwn(o)).map((o) => restOf(state, o))[0] : undefined)
  const resting = (c) => restingOwn(c) || !!planRest(c)
  /** Lý do nghỉ: của chính model, không thì của tài khoản cùng gói đứng trước. */
  const restFor = (c) => (restingOwn(c) ? restOf(state, c) : planRest(c) ?? restOf(state, c))
  const usable = candidates.filter((c) => !turn.skip.has(c.model))
  const pool = usable.length ? usable : candidates
  // Ba tầng, giữ thứ tự gốc trong từng tầng: dùng được công cụ → chỉ trò chuyện → đang nghỉ.
  const order = [...pool.filter((c) => !resting(c) && !c.chatOnly), ...pool.filter((c) => !resting(c) && c.chatOnly), ...pool.filter(resting)]
  const messages = restoreSource(options.messages)
  const clearRest = (key) => { if (state.rest.delete(key)) onRest?.(key, 0) }

  for (const cand of order) {
    const head = cand.model === options.model
    const attemptOptions = head
      ? { ...options, messages }
      : (({ reasoningEffort: _effort, maxTokens, ...rest }) => ({ ...rest, messages, provider: cand.provider, model: cand.model, ...(options.purpose !== undefined && maxTokens !== undefined ? { maxTokens } : {}) }))(options)
    let tries = 0
    let last
    while (true) {
      tries += 1
      const controller = new AbortController()
      const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal
      const iterator = call({ ...attemptOptions, signal })[Symbol.asyncIterator]()
      let hung = false
      let manual = false
      let timer
      let stuckTimer
      let resolveGate
      const gate = new Promise((resolve) => {
        resolveGate = resolve
        timer = setTimeout(() => { hung = true; controller.abort(abandonReason('model không phản hồi')); resolve({ hung: true }) }, firstEventMs)
      })
      // NC5: sau stuckMs chưa có token thì báo để người thấy nút Đổi AI; người bấm thì đi đúng đường NO_FIRST_EVENT.
      // Lưu ý: onStuck bắn mỗi lần thử model (kể cả thử lại và model kế tiếp), mỗi lần thử có bộ đếm 20 giây riêng.
      if (onStuck && stuckMs > 0) stuckTimer = setTimeout(() => onStuck({ model: cand.model, canSwitch: order.indexOf(cand) < order.length - 1 }), stuckMs)
      if (skipKey) state.skipNow.set(skipKey, () => {
        if (!timer) return false
        // Model cuối chuỗi: không còn model nào để đổi sang nên không huỷ lời gọi.
        if (order.indexOf(cand) >= order.length - 1) return false
        hung = true; manual = true
        controller.abort(abandonReason('đổi AI theo yêu cầu'))
        resolveGate({ hung: true })
        return true
      })
      const buffered = []
      let failure
      let committed = false
      let finished = false
      try {
        while (true) {
          const step = timer ? await Promise.race([iterator.next(), gate]) : await iterator.next()
          if (step.hung) { failure = { code: 'NO_FIRST_EVENT', manual, message: manual ? 'người dùng đổi AI' : `không phản hồi sau ${firstEventMs / 1000} giây` }; break }
          if (step.done) { finished = true; break }
          const chunk = step.value
          if (timer && isToken(chunk)) { clearTimeout(timer); clearTimeout(stuckTimer); timer = undefined }
          if (!committed && chunk.type === 'finish') {
            if (chunk.reason.kind === 'error') { failure = chunk.reason.failure; buffered.push(chunk); break }
            if (chunk.reason.kind === 'aborted' && hung) { failure = { code: 'NO_FIRST_EVENT', manual, message: manual ? 'người dùng đổi AI' : `không phản hồi sau ${firstEventMs / 1000} giây` }; break }
          }
          if (!committed && (startsContent(chunk) || chunk.type === 'finish')) {
            committed = true
            // Nội dung đã ra ngoài thì không còn chuyển được: đồng hồ không được ngắt nữa, kể cả khi chunk này không phải token.
            clearTimeout(timer)
            clearTimeout(stuckTimer)
            timer = undefined
            // Người dùng dừng trước khi có nội dung: chưa biết model chạy được hay không.
            if (chunk.reason?.kind !== 'aborted') {
              clearRest(cand.credential)
              clearRest(cand.model)
              for (const model of turn.pending) turn.skip.add(model)
              turn.pending.clear()
              turn.failed.delete(cand.model)
              const position = candidates.findIndex((c) => c.model === cand.model)
              // Lỗi trong lượt trước (kể cả nén, không đặt nghỉ), không có thì lý do đang nghỉ từ lượt trước hoặc từ subagent.
              onCommit?.({ to: cand.model, ahead: candidates.slice(0, position).map((c) => ({ model: c.model, code: turn.failed.get(c.model)?.code ?? restFor(c)?.code })) })
            }
            yield* buffered.splice(0)
          }
          if (committed) yield chunk
          else buffered.push(chunk)
        }
      } finally {
        clearTimeout(timer)
        clearTimeout(stuckTimer)
        if (skipKey) state.skipNow.delete(skipKey)
        // Không chờ: iterator đang treo thì return() cũng treo theo.
        void Promise.resolve(iterator.return?.()).catch(() => {})
      }
      if (finished) { yield* buffered; return }
      if (options.signal?.aborted) { yield abortedFinish; return }
      last = failure
      if (failure.code === 'NO_FIRST_EVENT') { turn.skip.add(cand.model); break }
      const verdict = classifyFailure(failure)
      if (verdict.action === 'budget') { onBudget?.(failure); yield* closing(buffered, BUDGET_CODE); return }
      if (verdict.action === 'stop') { yield* closing(buffered, BLOCKED_CODE); return }
      if (verdict.action === 'retry-same') {
        if (tries > 1) { yield* closing(buffered, EMPTY_CODE); return }
        await wait(retryDelayMs, options.signal)
        if (options.signal?.aborted) { yield abortedFinish; return }
        continue
      }
      if (verdict.action === 'retry') {
        if (tries < 2) {
          await wait(retryDelayMs, options.signal)
          if (options.signal?.aborted) { yield abortedFinish; return }
          continue
        }
        turn.pending.add(cand.model)
        break
      }
      const key = verdict.rest === 'credential' ? cand.credential : cand.model
      const until = Date.now() + restAfter(failure)
      state.rest.set(key, { until, code: codeOf(failure) })
      onRest?.(key, until)
      turn.skip.add(cand.model)
      break
    }
    turn.failed.set(cand.model, { model: cand.model, code: codeOf(last), text: shortFailure(last.message ?? ''), transient: isTransient(last), ...(resetAt(last.message) ? { resetAt: resetAt(last.message) } : {}) })
  }
  turn.pending.clear()
  const failures = candidates.filter((c) => turn.failed.has(c.model)).map((c) => {
    const until = restOf(state, c)?.until ?? 0
    return { ...turn.failed.get(c.model), ...(until > Date.now() ? { until } : {}) }
  })
  onExhausted?.(failures)
  yield { type: 'finish', reason: { kind: 'error', failure: { code: 'MODEL_CHAIN_EXHAUSTED', message: `Mọi model trong chuỗi đều lỗi. ${failures.map((f) => `${modelName(f.model)}: ${f.text}`).join('; ')}` } } }
}
