import type { Message, MessageRating, ProductEventT } from '@aris/contracts'

export interface ThreadState {
  loaded: boolean; messages: Message[]; drafts: Record<string, string>
  activeRunId: string | null; lastSeq: number; error: string | null
  /** Lượt vừa lỗi, để biết thẻ của lượt đó đã báo lỗi thay cho dòng lỗi chung. */
  errorRunId: string | null
  /** Tăng khi memory đổi hoặc xong lượt, để ngăn bot tải lại ghi chú và việc đang làm. */
  memoryTick: number
  /** Quản trị đang xem thread của người khác: không nhắn, không duyệt. */
  readOnly: boolean
  /** Người của thread đang mở (chính mình hoặc người quản trị đang xem). */
  person: { id: string; name: string } | null
  /** NC5: model của lượt đang chạy chưa ra token sau 20 giây; hết khi có chữ, lượt xong hay có tin bot. */
  stuck: { runId: string; model: string; canSwitch: boolean } | null
  /** Id thread đang mở (cho threads.runCosts). */
  threadId: string | null
}
export const emptyThread: ThreadState = { loaded: false, messages: [], drafts: {}, activeRunId: null, lastSeq: 0, error: null, errorRunId: null, memoryTick: 0, readOnly: false, person: null, stuck: null, threadId: null }

export type ThreadAction =
  | { type: 'reset' }
  | { type: 'history'; threadId?: string; messages: Message[]; eventSeq: number; active?: { runId: string; draft: string } | null; readOnly?: boolean; person?: { id: string; name: string } | null }
  | { type: 'older'; messages: Message[] }
  | { type: 'event'; seq: number; event: ProductEventT }
  | { type: 'error'; message: string }
  /** NC20: kết quả chấm điểm của chính mình sau khi RPC xong. */
  | { type: 'local.rating'; messageId: string; rating: MessageRating | null }

const without = (o: Record<string, string>, k: string) => { const { [k]: _, ...rest } = o; return rest }

/** Lượt đỗ chờ model hồi phục không báo kết thúc: dòng trạng thái thay cho "đang làm…". */
export const outageRunOf = (m: Message): string | null => (m.runId && m.blocks.some((b) => b.type === 'card' && (b as { card: { kind?: string; state?: string } }).card.kind === 'model_outage' && (b as { card: { state?: string } }).card.state === 'waiting') ? m.runId : null)
const parkedForOutage = (s: ThreadState, m: Message): ThreadState => {
  const runId = outageRunOf(m)
  return runId ? { ...s, activeRunId: s.activeRunId === runId ? null : s.activeRunId, drafts: without(s.drafts, runId), stuck: null } : s
}

export function threadReducer(s: ThreadState, a: ThreadAction): ThreadState {
  switch (a.type) {
    case 'reset': return emptyThread
    case 'error': return { ...s, error: a.message, errorRunId: null }
    case 'local.rating': return { ...s, messages: s.messages.map((m) => (m.id === a.messageId ? { ...m, rating: a.rating } : m)) }
    case 'history': return {
      ...s, loaded: true, threadId: a.threadId ?? s.threadId, messages: [...a.messages].sort((x, y) => x.seq - y.seq), lastSeq: a.eventSeq, readOnly: !!a.readOnly, person: a.person ?? null, stuck: null,
      // Tải lại giữa lượt: dựng lại bản nháp đầy đủ của run đang chạy, các progress sau mốc này sẽ nối tiếp.
      activeRunId: a.active?.runId ?? null, drafts: a.active?.draft ? { [a.active.runId]: a.active.draft } : {},
    }
    case 'older': {
      const have = new Set(s.messages.map((m) => m.id))
      return { ...s, messages: [...a.messages.filter((m) => !have.has(m.id)), ...s.messages].sort((x, y) => x.seq - y.seq) }
    }
    case 'event': {
      if (a.seq <= s.lastSeq) return s
      const next = { ...s, lastSeq: a.seq }
      const e = a.event
      switch (e.type) {
        case 'thread.message.created': {
          if (next.messages.some((m) => m.id === e.message.id)) return next
          const messages = [...next.messages, e.message].sort((x, y) => x.seq - y.seq)
          const drafts = e.message.role === 'bot' && e.message.runId ? without(next.drafts, e.message.runId) : next.drafts
          // Tin bot, tin system hoặc thẻ model_switch cùng runId đều cho thấy lượt đã qua chỗ kẹt.
          const switched = e.message.blocks.some((b) => b.type === 'card' && (b as { card: { kind?: string } }).card.kind === 'model_switch')
          const clears = e.message.role === 'bot' || ((switched || e.message.role === 'system') && !!next.stuck && e.message.runId === next.stuck.runId)
          return parkedForOutage({ ...next, messages, drafts, ...(clears ? { stuck: null } : {}) }, e.message)
        }
        case 'thread.message.updated':
          return parkedForOutage({ ...next, messages: next.messages.map((m) => (m.id === e.message.id ? { ...e.message, reactions: m.reactions, rating: m.rating } : m)) }, e.message)
        case 'thread.progress':
          return { ...next, activeRunId: e.runId, error: null, stuck: null, drafts: { ...next.drafts, [e.runId]: (next.drafts[e.runId] ?? '') + e.delta } }
        case 'message.reactions':
          return { ...next, messages: next.messages.map((m) => (m.id === e.messageId ? { ...m, reactions: e.reactions } : m)) }
        case 'memory.revised':
        case 'open_work.changed':
          return { ...next, memoryTick: next.memoryTick + 1 }
        case 'run.started':
          return { ...next, activeRunId: e.runId, error: null, stuck: null }
        // NC15b: dòng chi phí của lượt (Task 13 hiển thị), reducer bỏ qua.
        case 'run.cost':
          return next
        // Chỉ có ở thread nhóm.
        case 'group.routed':
          return next
        case 'run.model_stuck':
          return { ...next, stuck: { runId: e.runId, model: e.model, canSwitch: e.canSwitch } }
        case 'run.completed':
        case 'run.cancelled':
          return { ...next, activeRunId: next.activeRunId === e.runId ? null : next.activeRunId, drafts: without(next.drafts, e.runId), stuck: null, memoryTick: next.memoryTick + 1 }
        case 'run.failed':
          return { ...next, activeRunId: next.activeRunId === e.runId ? null : next.activeRunId, drafts: without(next.drafts, e.runId), error: `Bot gặp lỗi: ${e.error}`, errorRunId: e.runId, stuck: null, memoryTick: next.memoryTick + 1 }
      }
    }
  }
}
