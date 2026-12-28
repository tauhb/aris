// NC15b mục 4.4: lời gọi bị cắt giữa chừng (người bấm Dừng, mất kết nối) mà hãng không trả usage vẫn phải có dòng sổ,
// với số token ước tính: vào = số ký tự yêu cầu ÷ 4, ra = số ký tự đã nhận ÷ 4, đánh dấu estimated.

const blockChars = (b) => {
  if (typeof b === 'string') return b.length
  if (!b || typeof b !== 'object') return 0
  if (typeof b.text === 'string') return b.text.length
  const args = b.arguments ?? b.args ?? b.input
  if (args !== undefined) return typeof args === 'string' ? args.length : JSON.stringify(args).length
  return 0
}

/** Số ký tự của yêu cầu gửi đi: chữ trong mọi tin (và lời gọi tool), chỉ dẫn hệ thống, mô tả tool. Ảnh không tính. */
export function requestChars(options) {
  let n = 0
  for (const m of options?.messages ?? []) n += typeof m?.content === 'string' ? m.content.length : (m?.content ?? []).reduce((s, b) => s + blockChars(b), 0)
  for (const k of ['system', 'systemPrompt', 'instructions']) if (typeof options?.[k] === 'string') n += options[k].length
  if (Array.isArray(options?.tools)) { try { n += JSON.stringify(options.tools).length } catch {} }
  return n
}

/** Số ký tự model đã trả trong một chunk (chữ, suy luận, đối số tool). */
export function deltaChars(chunk) {
  if (chunk?.type === 'text-delta' || chunk?.type === 'reasoning-delta') return String(chunk.text ?? '').length
  if (chunk?.type === 'tool-call-delta') return String(chunk.argumentsDelta ?? '').length
  return 0
}

/** Lý do huỷ của lần thử mà lớp chuỗi tự bỏ (model không phản hồi, người bấm Đổi AI): không phải người dùng dừng lượt. */
const ABANDONED = Symbol.for('aris.attempt.abandoned')
export function abandonReason(message) { return Object.assign(new Error(message), { [ABANDONED]: true }) }
const abandoned = (signal) => signal?.aborted === true && signal.reason?.[ABANDONED] === true

const hasTokens = (u) => !!(u && (u.inputTokens || u.outputTokens || u.cacheReadTokens || u.cacheWriteTokens))

/**
 * Bọc stream của một lời gọi model, gọi `done(usage, estimated)` đúng một lần khi stream xong (hoặc không gọi).
 * - Có usage thật: báo usage đó.
 * - Không có usage (hoặc toàn 0) mà lời gọi bị cắt: đã nhận được chữ, hoặc chính người dùng dừng lượt (signal của lượt huỷ): báo ước tính.
 * - Lần thử lớp chuỗi tự bỏ (quá giờ chưa có token đầu, Đổi AI) mà chưa nhận chữ nào: không báo, model chưa trả lời gì.
 * - Lỗi trước khi có chữ (429, 5xx, 402 trần): không báo, vì hãng không tính tiền và thử lại sẽ làm phình sổ.
 */
export async function* tapUsage(options, stream, done) {
  let usage, out = 0, finish
  try {
    for await (const chunk of stream) {
      if (chunk?.type === 'usage') usage = chunk.usage
      else out += deltaChars(chunk)
      if (chunk?.type === 'finish') finish = chunk.reason?.kind
      yield chunk
    }
  } finally {
    try {
      if (hasTokens(usage)) done(usage, false)
      else {
        const userStop = (finish === 'aborted' || options?.signal?.aborted === true) && !abandoned(options?.signal)
        if (out > 0 || userStop) {
          const inputTokens = Math.ceil(requestChars(options) / 4), outputTokens = Math.ceil(out / 4)
          if (inputTokens || outputTokens) done({ inputTokens, outputTokens, cacheReadTokens: 0, cacheWriteTokens: 0 }, true)
        }
      }
    } catch (error) { console.error('[usage]', error?.message) }
  }
}
