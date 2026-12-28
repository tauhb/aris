// Tự rút gọn khi nhà cung cấp trả 413 (NC2 mục E): chỉ sửa bản yêu cầu gửi đi, không sửa lịch sử session.
// 413 đứng một mình ("HTTP 413", "413: …"), không phải đuôi của số khác như "140,413 tokens".
const TOO_LARGE = /(?<![\d,.])413\b|payload too large|request (body|entity) too large/i
const DROPPED_IMAGE = Object.freeze({ type: 'text', text: '[ảnh đã bỏ để vừa giới hạn]' })
const LONG = 4000
const KEEP = 1000
/** Dòng chân của kết quả đã vào kho (tool-result.js resultFooter): giữ khi rút để model vẫn gọi được read_result. */
const FOOTER = /\n(\[Kết quả đầy đủ: id=[^\n]*\])\s*$/

/** Rút kết quả tool, giữ dòng chân có id kho. */
export function shorten(text) {
  const footer = FOOTER.exec(text)?.[1]
  return `${text.slice(0, KEEP)}\n[đã rút gọn từ ${text.length} ký tự để vừa giới hạn]${footer ? `\n${footer}` : ''}`
}

// dsh gán 413 mã CONTEXT_WINDOW_EXCEEDED (đo ở model-chain.e2e), nhà cung cấp khác có thể trả INVALID_REQUEST; phân biệt bằng nội dung lỗi.
export const isTooLarge = (f) => (f?.code === 'INVALID_REQUEST' || f?.code === 'CONTEXT_WINDOW_EXCEEDED') && TOO_LARGE.test(f.message ?? '')

/** Bước 1 bỏ ảnh (trừ tin người dùng mới nhất); bước 2 cắt kết quả tool dài. Không đổi mảng gốc. */
export function shrinkMessages(messages, step) {
  const lastUser = messages.findLastIndex((m) => m.role === 'user' && m.source?.kind === 'user')
  return messages.map((m, i) => {
    if (!Array.isArray(m.content)) return m
    if (step === 1 && i !== lastUser && m.content.some((b) => b.type === 'image')) {
      return { ...m, content: m.content.map((b) => (b.type === 'image' ? DROPPED_IMAGE : b)) }
    }
    if (step === 2 && m.role === 'tool' && m.content.some((b) => b.type === 'text' && b.text.length > LONG)) {
      return { ...m, content: m.content.map((b) => (b.type === 'text' && b.text.length > LONG ? { ...b, text: shorten(b.text) } : b)) }
    }
    return m
  })
}

const errorOf = (c) => (c.type === 'finish' && c.reason.kind === 'error' ? c.reason.failure : undefined)

/** Gọi `call(options)`; 413 thì gọi lại với bản rút gọn (bước 1, rồi 2), hết bước thì đổi mã để dsh nén rồi chạy lại. */
export async function* withShrink(options, call) {
  let messages = options.messages
  for (let step = 0; ; step++) {
    const buffered = []
    let tooLarge = false
    for await (const chunk of call(step ? { ...options, messages } : options)) {
      const f = errorOf(chunk)
      if (f && isTooLarge(f)) { tooLarge = true; buffered.push(chunk); break }
      if (buffered.length === 0 && !f) { yield chunk; continue }
      buffered.push(chunk)
    }
    if (!tooLarge) { yield* buffered; return }
    if (step === 2) {
      console.warn('[413] rút gọn hai bước vẫn quá lớn, chuyển sang nén')
      yield* buffered.map((c) => (errorOf(c) ? { ...c, reason: { ...c.reason, failure: { ...c.reason.failure, code: 'CONTEXT_WINDOW_EXCEEDED' } } } : c))
      return
    }
    console.warn(`[413] yêu cầu quá lớn, rút gọn bước ${step + 1}`)
    messages = shrinkMessages(messages, step + 1)
  }
}
