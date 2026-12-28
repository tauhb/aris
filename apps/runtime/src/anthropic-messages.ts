// Messages API gốc của Anthropic cho lời gọi Model phụ cần nhanh: lớp tương thích OpenAI từ chối response_format json_object
// và không tắt được suy nghĩ, mà suy nghĩ tính vào max_tokens. Trả lời được đổi về dạng chat completions mà askModel đang đọc.

/** Model nhận `thinking: disabled`. Khớp cả tên (bỏ đuôi ngày) để claude-opus-5-5 không bị nhầm với claude-opus-5. */
const CAN_DISABLE = /^claude-(haiku-4-5|haiku-5-5|opus-4(-\d)?|opus-5|sonnet-4(-\d)?|sonnet-5)$/
/** Model không tắt được suy nghĩ: chừa thêm chỗ, kẻo hết token trước khi có chữ. */
const THINKING_ROOM = 1024

function thinkingOf(model: string, maxTokens: number) {
  const name = model.replace(/-\d{8}$/, '')
  if (CAN_DISABLE.test(name)) return { max_tokens: maxTokens, thinking: { type: 'disabled' } }
  if (name === 'claude-sonnet-5-5') return { max_tokens: maxTokens, thinking: { type: 'between_tools' } }
  return { max_tokens: maxTokens + THINKING_ROOM, output_config: { effort: 'low' } }
}

export function anthropicRequest(p: { baseUrl: string; apiKey: string; model: string; maxTokens: number; messages: unknown[] }) {
  const messages = p.messages as Array<{ role: string; content: string }>
  return {
    url: `${p.baseUrl.replace(/\/$/, '')}/messages`,
    headers: { 'content-type': 'application/json', 'x-api-key': p.apiKey, 'anthropic-version': '2023-06-01' },
    body: {
      model: p.model, ...thinkingOf(p.model, p.maxTokens),
      system: messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n'),
      messages: messages.filter((m) => m.role !== 'system'),
    },
  }
}

interface MessagesReply {
  stop_reason?: string
  content?: Array<{ type: string; text?: string; thinking?: string }>
  usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number }
}

export function anthropicCompletion(j: MessagesReply) {
  const text = (j.content ?? []).flatMap((b) => (b.type === 'text' ? [b.text ?? ''] : [])).join('')
  const u = j.usage
  // Từ chối: chữ đi kèm (nếu có) không phải câu trả lời.
  const refused = j.stop_reason === 'refusal'
  const read = u?.cache_read_input_tokens ?? 0, write = u?.cache_creation_input_tokens ?? 0
  return {
    choices: [{ finish_reason: refused ? 'content_filter' : j.stop_reason === 'max_tokens' ? 'length' : 'stop', message: { content: refused ? '' : text.trim().replace(/^```(?:json)?\s*|\s*```$/g, '') } }],
    // prompt_tokens của chat completions gồm cả phần đệm; input_tokens của Anthropic thì không.
    ...(u ? { usage: { prompt_tokens: (u.input_tokens ?? 0) + read + write, completion_tokens: u.output_tokens ?? 0, prompt_tokens_details: { cached_tokens: read, cache_write_tokens: write } } } : {}),
  }
}
