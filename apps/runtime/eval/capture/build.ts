import { Pseudonyms, redactForCapture, type RedactCounts, type ReplayFile } from '@aris/evals'

export interface ModelTurn { bot: string; text?: string; toolCalls: Array<{ name: string; args: Record<string, unknown>; result?: string }> }

/** Tool có kết quả tái lập được khi phát lại (spec mục 5.4). Thêm tool vào đây chỉ khi bộ chạy mô phỏng được nó. */
export const SAFE_TOOLS: ReadonlySet<string> = new Set(['message_bot', 'list_bots', 'read_memory', 'write_memory', 'read_file', 'list_files'])

export interface BuildInput {
  name: string
  messages: Array<{ who: string; kind: 'khach' | 'nguoi'; text: string }>
  turns: ModelTurn[]
  bots: string[]
  people: Array<{ name: string; kind: 'khach' | 'nguoi' }>
  /** `--names "Tên thật=Mã"`: tên chỉ xuất hiện trong văn bản tự do. */
  extraNames: Record<string, string>
  redactSecrets(t: string): string
}

export function buildReplay(i: BuildInput): { replay: ReplayFile; counts: RedactCounts } | { refused: string } {
  const bad = [...new Set(i.turns.flatMap((t) => t.toolCalls.map((c) => c.name)).filter((n) => !SAFE_TOOLS.has(n)))]
  if (bad.length) return { refused: `thread dùng tool không phát lại được: ${bad.join(', ')}` }
  if (i.turns.some((t) => t.toolCalls.length > 1)) return { refused: 'một lượt model có nhiều lời gọi tool, phát lại v1 chưa hỗ trợ' }

  const pseudo = new Pseudonyms()
  for (const b of i.bots) pseudo.add(b, 'bot')
  for (const p of i.people) pseudo.add(p.name, p.kind)
  for (const [real, code] of Object.entries(i.extraNames)) pseudo.add(real, code.startsWith('Khách') ? 'khach' : 'nguoi')
  const total: RedactCounts = { secrets: 0, pii: 0, names: 0 }
  const red = (t: string) => {
    const r = redactForCapture(t, { redactSecrets: i.redactSecrets, pseudo })
    total.secrets += r.counts.secrets; total.pii += r.counts.pii; total.names += r.counts.names
    return r.text
  }
  const deep = (v: unknown): unknown => typeof v === 'string' ? red(v) : Array.isArray(v) ? v.map(deep) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deep(x)])) : v
  const botCode = (b: string) => pseudo.add(b, 'bot')

  const turns: ReplayFile['turns'] = []
  // Tin người dùng đi trước, lượt model theo thứ tự (v1: phát lại chỉ giữ thứ tự tương đối từng bot, không xen kẽ theo thời gian).
  for (const m of i.messages) turns.push({ say: { who: pseudo.add(m.who, m.kind), text: red(m.text) } })
  for (const t of i.turns) {
    const call = t.toolCalls[0]
    turns.push({ model: { bot: botCode(t.bot), ...(t.text ? { text: red(t.text) } : {}), ...(call ? { toolCalls: [{ name: call.name, args: deep(call.args) as Record<string, unknown> }] } : {}) } })
  }
  return { replay: { version: 1, name: i.name, turns, expect: [{ maxRuns: Math.max(2, i.turns.length + 2) }] }, counts: total }
}
