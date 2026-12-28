import type { GroupRouteT, Message, MessageRating, ProductEventT } from '@aris/contracts'
import { outageRunOf, emptyThread, threadReducer, type ThreadState } from './reducer.ts'

export interface GroupThreadState extends ThreadState {
  /** Lượt → bot, từ history.runBots, history.active và run.started. */
  runBots: Record<string, string>
  /** Lượt đang chạy hoặc xếp hàng → bot. */
  running: Record<string, string>
  /** Lỗi theo lượt, hiện ở cuối luồng kèm tên bot. */
  failures: Array<{ runId: string; botId: string | null; error: string }>
  people: Record<string, string>
  /** Bot đã xoá hẳn có tin trong luồng (từ history.deletedBots). */
  deletedBots: string[]
  /** NC5: lượt đang chờ model quá lâu, theo lượt vì một nhóm có nhiều bot chạy cùng lúc (`stuck` của chat riêng chỉ giữ một). */
  stuckRuns: Record<string, { model: string; canSwitch: boolean }>
  /** GĐ 2: tin của người → ai được chọn trả lời. */
  routes: Record<string, GroupRouteT>
  /** Lượt đã chọn im lặng. */
  skippedRuns: string[]
}
export const emptyGroup: GroupThreadState = { ...emptyThread, runBots: {}, running: {}, failures: [], people: {}, deletedBots: [], stuckRuns: {}, routes: {}, skippedRuns: [] }

export type GroupAction =
  | { type: 'reset' }
  | { type: 'history'; messages: Message[]; eventSeq: number; runBots: Record<string, string>; active: Array<{ runId: string; botId: string; draft: string }>; people: Record<string, string>; deletedBots?: string[]; routes?: GroupRouteT[]; skippedRuns?: string[] }
  | { type: 'older'; messages: Message[]; runBots: Record<string, string>; people: Record<string, string>; deletedBots?: string[]; routes?: GroupRouteT[]; skippedRuns?: string[] }
  | { type: 'event'; seq: number; event: ProductEventT }
  /** Tên người tải thêm khi tin trực tiếp đến từ người chưa có trong people. */
  | { type: 'people'; people: Record<string, string> }
  | { type: 'error'; message: string }
  | { type: 'local.rating'; messageId: string; rating: MessageRating | null }

const drop = <T,>(o: Record<string, T>, k: string) => { const { [k]: _, ...rest } = o; return rest }
const routesOf = (rows: GroupRouteT[] = []) => Object.fromEntries(rows.map((r) => [r.messageId, r]))

export function groupReducer(s: GroupThreadState, a: GroupAction): GroupThreadState {
  switch (a.type) {
    case 'reset': return emptyGroup
    case 'error': return { ...s, error: a.message, errorRunId: null }
    case 'local.rating': return { ...s, ...threadReducer(s, a) }
    case 'people': return { ...s, people: { ...s.people, ...a.people } }
    case 'history': {
      const base = threadReducer(s, { type: 'history', messages: a.messages, eventSeq: a.eventSeq, active: null })
      const running = Object.fromEntries(a.active.map((x) => [x.runId, x.botId]))
      const drafts = Object.fromEntries(a.active.filter((x) => x.draft).map((x) => [x.runId, x.draft]))
      return { ...s, ...base, drafts, activeRunId: a.active[0]?.runId ?? null, runBots: { ...a.runBots, ...running }, running, failures: [], people: a.people, deletedBots: [...new Set(a.deletedBots ?? [])], stuckRuns: {}, routes: routesOf(a.routes), skippedRuns: a.skippedRuns ?? [] }
    }
    case 'older': {
      const base = threadReducer(s, { type: 'older', messages: a.messages })
      return { ...s, ...base, runBots: { ...a.runBots, ...s.runBots }, people: { ...a.people, ...s.people }, deletedBots: [...new Set([...s.deletedBots, ...(a.deletedBots ?? [])])],
        // Dòng đã có trong state mới hơn trang cũ nên thắng.
        routes: { ...routesOf(a.routes), ...s.routes }, skippedRuns: [...new Set([...s.skippedRuns, ...(a.skippedRuns ?? [])])] }
    }
    case 'event': {
      if (a.seq <= s.lastSeq) return s
      const e = a.event
      const base: GroupThreadState = { ...s, ...threadReducer(s, a) }
      // Dòng kẹt của chat riêng (`stuck`) không dùng ở nhóm: tiến triển của bot khác sẽ xoá nhầm. Chỉ `stuckRuns`.
      const clearStuck = (runId: string | null | undefined): GroupThreadState => (runId && base.stuckRuns[runId] ? { ...base, stuckRuns: drop(base.stuckRuns, runId) } : base)
      switch (e.type) {
        case 'run.model_stuck':
          return { ...base, stuckRuns: { ...base.stuckRuns, [e.runId]: { model: e.model, canSwitch: e.canSwitch } } }
        case 'thread.progress': return clearStuck(e.runId)
        case 'thread.message.updated':
        case 'thread.message.created': {
          const parked = outageRunOf(e.message)
          if (parked) { const running = drop(base.running, parked); return { ...clearStuck(parked), running, activeRunId: Object.keys(running)[0] ?? null } }
          if (e.type === 'thread.message.updated') return base
          // Tin bot, tin system hoặc thẻ đổi model của chính lượt đó cho thấy lượt đã qua chỗ kẹt.
          const m = e.message
          return m.role === 'bot' || m.role === 'system' ? clearStuck(m.runId) : base
        }
        case 'run.started': {
          const botId = e.botId ?? s.runBots[e.runId]
          // Lượt đã pass có thể mở lại do lái muộn và trả lời thật: chưa còn là im lặng.
          const started = { ...clearStuck(e.runId), skippedRuns: base.skippedRuns.filter((id) => id !== e.runId) }
          if (!botId) return started
          return { ...started, runBots: { ...base.runBots, [e.runId]: botId }, running: { ...base.running, [e.runId]: botId }, failures: base.failures.filter((f) => f.botId !== null && f.botId !== botId) }
        }
        case 'group.routed': return { ...base, routes: { ...base.routes, [e.route.messageId]: e.route } }
        case 'run.completed':
        case 'run.cancelled': {
          const running = drop(base.running, e.runId)
          return { ...clearStuck(e.runId), running, activeRunId: Object.keys(running)[0] ?? null,
            skippedRuns: e.type === 'run.completed' && e.skipped ? [...base.skippedRuns, e.runId] : base.skippedRuns }
        }
        case 'run.failed': {
          const running = drop(base.running, e.runId)
          // Dòng lỗi chung của chat riêng không dùng ở nhóm: lỗi gắn theo bot.
          const botId = s.runBots[e.runId] ?? null
          // Mỗi bot một dòng lỗi: lỗi mới thay lỗi cũ của cùng bot; cùng lượt báo lại thì không lặp.
          const kept = base.failures.filter((f) => f.runId !== e.runId && (botId === null || f.botId !== botId))
          return { ...clearStuck(e.runId), running, activeRunId: Object.keys(running)[0] ?? null, error: null, errorRunId: null,
            failures: [...kept, { runId: e.runId, botId, error: e.error }] }
        }
        default: return base
      }
    }
  }
}
