// Fetch giả của Anthropic cho lời gọi Model phụ: lớp tương thích OpenAI từ chối response_format và không tắt được suy nghĩ,
// Messages API gốc trả chữ trong rào ```json.
export const CLAUDE_URL = 'https://api.anthropic.com/v1'
export interface Sent { url: string; headers: Record<string, string>; raw: string; body: any }

export function claudeFetch(text: string, sent: Sent[]): typeof fetch {
  return (async (url: string, init: RequestInit) => {
    const raw = String(init.body), body = JSON.parse(raw)
    sent.push({ url, headers: init.headers as Record<string, string>, raw, body })
    const reply = (status: number, j: unknown) => new Response(JSON.stringify(j), { status, headers: { 'content-type': 'application/json' } })
    if (url.endsWith('/messages')) return reply(200, { stop_reason: 'end_turn', content: [{ type: 'text', text: '```json\n' + text + '\n```' }], usage: { input_tokens: 50, output_tokens: 10 } })
    if (body.response_format) return reply(400, { error: { message: 'response_format không được hỗ trợ' } })
    return reply(200, { choices: [{ finish_reason: 'length', message: { content: '' } }], usage: { prompt_tokens: 50, completion_tokens: body.max_tokens } })
  }) as unknown as typeof fetch
}

/** Model tắt được suy nghĩ giữ nguyên trần; model không tắt được thêm 1024 token. */
export const CLAUDE_CASES = [
  ['claude-haiku-5-5', 0, { thinking: { type: 'disabled' } }],
  ['claude-opus-5-6', 1024, { output_config: { effort: 'low' } }],
] as const
