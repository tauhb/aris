import type { ModelTurn } from './build.ts'

/**
 * Định dạng session log của dsh (khảo sát 20/11/2026 trên một lượt chạy thật với model giả):
 * mỗi dòng là một JSON `{ type, seq, time, data }`. Ba loại cần dùng:
 * - `assistant/message`: `data.message.content` là mảng khối, khối `{ type: 'text', text }` hoặc
 *   `{ type: 'tool-call', id, name, arguments }` (`arguments` là chuỗi JSON). Một lượt model một sự kiện.
 * - `tool/result`: `data.message.toolCallId` và `data.message.content[].text` (kết quả tool).
 * - `tool/call`: trùng lời gọi đã có trong `assistant/message`, không dùng.
 * `sessionText` nối cả phần giải nén zstd lẫn byte thô nên có dòng rác: dòng không phải JSON bị bỏ qua.
 */
interface Ev { type?: string; data?: { message?: { content?: Array<{ type?: string; text?: string; id?: string; name?: string; arguments?: string }>; toolCallId?: string } } }

export function parseSessionLog(text: string, bot: string): ModelTurn[] {
  const events: Ev[] = []
  for (const line of text.split('\n')) {
    if (!line.startsWith('{"type"')) continue
    try { events.push(JSON.parse(line) as Ev) } catch { /* dòng rác */ }
  }
  const results = new Map<string, string>()
  for (const e of events) {
    if (e.type !== 'tool/result') continue
    const m = e.data?.message
    if (m?.toolCallId) results.set(m.toolCallId, (m.content ?? []).map((c) => c.text ?? '').join(''))
  }
  const turns: ModelTurn[] = []
  for (const e of events) {
    if (e.type !== 'assistant/message') continue
    const blocks = e.data?.message?.content ?? []
    const t = blocks.filter((b) => b.type === 'text').map((b) => b.text ?? '').join('')
    const toolCalls = blocks.filter((b) => b.type === 'tool-call').map((b) => {
      let args: Record<string, unknown> = {}
      try { args = JSON.parse(b.arguments ?? '{}') as Record<string, unknown> } catch { /* tham số hỏng: để rỗng */ }
      const result = b.id ? results.get(b.id) : undefined
      return { name: b.name ?? '', args, ...(result !== undefined ? { result } : {}) }
    })
    if (!t && !toolCalls.length) continue
    turns.push({ bot, ...(t ? { text: t } : {}), toolCalls })
  }
  return turns
}
