import type { BridgeMessage } from '../../projector.ts'
import { agentErrors, clip, waitText } from '../driver.ts'

const TOOL_ITEMS = new Set(['commandExecution', 'fileChange', 'mcpToolCall', 'webSearch', 'dynamicToolCall'])
const SHELLS = /^(?:\/[\w./-]*\/)?(?:zsh|bash|sh)$/

const ERRORS = agentErrors('Codex')
const RATE_LIMIT = 'Gói ChatGPT trên máy này đã hết lượt.'

/** Lệnh để hiện cho người: bỏ vỏ `/bin/zsh -lc "..."` khi chắc chắn bóc đúng, còn lại giữ nguyên văn. */
export function displayCommand(i: { command?: unknown; proposedExecpolicyAmendment?: unknown }): string {
  const raw = String(i.command ?? '')
  const argv = i.proposedExecpolicyAmendment
  if (Array.isArray(argv) && argv.length === 3 && SHELLS.test(String(argv[0])) && (argv[1] === '-lc' || argv[1] === '-c')) return String(argv[2])
  const m = /^(\S+) -l?c (["'])(.*)\2$/s.exec(raw)
  if (!m || !SHELLS.test(m[1]!) || m[3]!.includes('\\') || m[3]!.includes(m[2]!)) return raw
  return m[3]!
}

/** Lời báo khi lượt lỗi. Hết hạn mức thì nói khi nào dùng lại được, nếu biết. */
export function failureOf(error: { message?: unknown; codexErrorInfo?: unknown } | null | undefined, limit?: { resetsAt?: number | null; now?: number }): string {
  const info = error?.codexErrorInfo
  if (info === 'usageLimitExceeded' || info === 'rateLimitExceeded') {
    const when = limit?.resetsAt ? waitText(limit.resetsAt, limit.now ?? Date.now()) : ''
    return `${RATE_LIMIT}${when} Bot chạy bằng Codex không tự chuyển model.`
  }
  if (info === 'unauthorized') return ERRORS.auth_required
  return typeof error?.message === 'string' && error.message ? error.message : 'Codex báo lỗi nhưng không nói lý do.'
}

function stepOf(item: Record<string, any>): string | null {
  switch (item.type) {
    case 'commandExecution':
      if (item.status === 'declined') return null
      return `${item.status === 'failed' ? 'Lệnh lỗi' : 'Đã chạy'}: ${displayCommand(item)}`
    case 'fileChange': {
      if (item.status === 'declined') return null
      const paths = (item.changes ?? []).map((c: { path?: unknown }) => String(c.path ?? '')).filter(Boolean).join(', ')
      return `${item.status === 'failed' ? 'Không sửa được' : 'Đã sửa'} ${paths}`
    }
    case 'mcpToolCall': return `Đã dùng ${item.server}.${item.tool}`
    case 'dynamicToolCall': return `Đã dùng ${item.tool}`
    case 'webSearch': return item.query ? `Đã tìm: ${item.query}` : 'Đã tìm trên web'
    default: return null
  }
}

/** Dịch sự kiện của một lượt Codex sang đúng các tin Projector đang nhận từ runner. */
export class TurnTranslator {
  private phases = new Map<string, unknown>()
  private done = new Set<string>()
  /** Lần hết hạn mức gần nhất Codex báo, để lời lỗi nói được khi nào dùng lại. */
  private resetsAt: number | null = null

  constructor(private c: { botId: string; runId: string; model: string }) {}

  private base() { return { botId: this.c.botId, runId: this.c.runId } }
  private durable(eventType: string, data: unknown): BridgeMessage { return { type: 'event.durable', ...this.base(), eventType, data } }

  handle(method: string, p: any): BridgeMessage[] {
    switch (method) {
      case 'turn/started': return [this.durable('turn/start', {})]
      case 'item/started': return this.started(p?.item ?? {})
      case 'item/completed': return this.completed(p?.item ?? {})
      case 'item/agentMessage/delta': {
        const phase = this.phases.get(p?.itemId)
        if (phase === 'commentary' || typeof p?.delta !== 'string') return []
        return [{ type: 'stream.chunk', ...this.base(), text: p.delta }]
      }
      case 'thread/tokenUsage/updated': {
        const last = p?.tokenUsage?.last
        if (!last) return []
        const cached = Number(last.cachedInputTokens ?? 0)
        return [{
          type: 'usage', ...this.base(), kind: 'turn', model: this.c.model, billing: 'plan',
          usage: { inputTokens: Math.max(0, Number(last.inputTokens ?? 0) - cached), outputTokens: Number(last.outputTokens ?? 0), cacheReadTokens: cached, cacheWriteTokens: Number(last.cacheWriteInputTokens ?? 0) },
        }]
      }
      case 'account/rateLimits/updated': {
        const l = p?.rateLimits
        const full = [l?.primary, l?.secondary].filter((w) => w && w.usedPercent >= 100).map((w) => Number(w.resetsAt ?? 0))
        this.resetsAt = full.length ? Math.max(...full) : null
        return []
      }
      case 'turn/completed': return [this.end(p?.turn ?? {})]
      default: return []
    }
  }

  private started(item: Record<string, any>): BridgeMessage[] {
    if (item.type === 'agentMessage') { this.phases.set(item.id, item.phase); return [] }
    return TOOL_ITEMS.has(item.type) ? [this.durable('tool/call', { toolCallId: item.id })] : []
  }

  private completed(item: Record<string, any>): BridgeMessage[] {
    if (item.type !== 'agentMessage' && !TOOL_ITEMS.has(item.type)) return []
    if (this.done.has(item.id)) return []
    this.done.add(item.id)
    if (item.type === 'agentMessage') {
      const text = String(item.text ?? '')
      if (!text) return []
      if (item.phase === 'commentary') return [{ type: 'agent.step', ...this.base(), text: clip(text) }]
      return [this.durable('assistant/message', { message: { content: [{ type: 'text', text }] } })]
    }
    const out: BridgeMessage[] = []
    const step = stepOf(item)
    if (step) out.push({ type: 'agent.step', ...this.base(), text: clip(step) })
    out.push(this.durable('tool/result', { message: { toolCallId: item.id, isError: item.status === 'failed' } }))
    return out
  }

  private end(turn: Record<string, any>): BridgeMessage {
    if (turn.status === 'completed') return this.durable('turn/end', { reason: { kind: 'completed' } })
    if (turn.status === 'interrupted') return this.durable('turn/end', { reason: { kind: 'cancelled' } })
    return this.durable('turn/end', { reason: { kind: 'error', message: failureOf(turn.error, { resetsAt: this.resetsAt }) } })
  }
}
