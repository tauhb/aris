import { eq } from 'drizzle-orm'
import { countWatchItemsOfRun, insertWatchItem, notify, routinePerson, schema, WATCH_ONLY_TEXT, WATCH_REPORT_PER_RUN, WATCH_TOOL_DENIED_TEXT, WATCH_SUMMARY_MAX, WATCH_TITLE_MAX, type Db } from '@aris/db'
import type { BridgeCall, BridgeResult } from '../computers/bridge-calls.ts'

export const isWatchCall = (tool: string) => tool === 'watch.report'

/**
 * Danh sách cho phép của lượt Theo dõi: đọc connector (connectors.use vẫn qua guard chỉ đọc), báo mục, bỏ lượt. Mọi tool khác (message_user,
 * ask_user, request_secret, bot.message, máy tính, memory…) bị chặn vì mail bị chèn lệnh không được nhắn/hỏi người hay chạm máy.
 */
const WATCH_TOOLS_ALLOWED: ReadonlySet<string> = new Set(['connectors.find', 'connectors.use', 'watch.report', 'routine.skip'])

/** Câu từ chối nếu `tool` bị chặn trong lượt này (lượt Theo dõi, tool ngoài danh sách), không thì null. */
export function watchCallDenied(isWatchRun: (runId: string) => boolean, runId: string | undefined, tool: string): string | null {
  if (!runId || !isWatchRun(runId)) return null
  return WATCH_TOOLS_ALLOWED.has(tool) ? null : WATCH_TOOL_DENIED_TEXT
}

export interface WatchToolsOptions {
  db: Db
  /** Lượt này đang là lượt Theo dõi (Scheduler.isWatchRun). */
  isWatchRun(runId: string): boolean
  now?: () => Date
}

/** Tool watch_report của lượt Theo dõi: chỉ ghi mục cho người của routine, không chạm gì ngoài DB của aris. */
export class WatchTools {
  private now: () => Date
  constructor(private o: WatchToolsOptions) { this.now = o.now ?? (() => new Date()) }

  async handleCall(scope: string, m: BridgeCall | (Omit<BridgeCall, 'tool'> & { tool: string })): Promise<BridgeResult> {
    const res = (ok: boolean, text: string): BridgeResult => ({ type: 'computer.result', callId: m.callId, ok, text })
    try {
      const { db } = this.o
      const runId = m.runId
      if (!runId || !this.o.isWatchRun(runId)) return res(false, WATCH_ONLY_TEXT)
      const [row] = await db.select({
        routineId: schema.routine.id, orgId: schema.routine.orgId, spaceId: schema.routine.spaceId, botId: schema.routine.botId,
        createdBy: schema.routine.createdBy, userId: schema.routine.userId,
      }).from(schema.routineRun).innerJoin(schema.routine, eq(schema.routine.id, schema.routineRun.routineId)).where(eq(schema.routineRun.runId, runId))
      if (!row || `space:${row.spaceId}` !== scope || row.botId !== m.botId) return res(false, WATCH_ONLY_TEXT)
      // Mục thuộc người của routine, không phải chủ bot.
      const userId = routinePerson(row)
      if (!userId) return res(false, WATCH_ONLY_TEXT)
      const a = (m.args ?? {}) as Record<string, unknown>
      const title = typeof a.title === 'string' ? a.title.trim().slice(0, WATCH_TITLE_MAX) : ''
      const summary = typeof a.summary === 'string' ? a.summary.trim().slice(0, WATCH_SUMMARY_MAX) : ''
      if (!title || !summary) return res(false, 'Thiếu tiêu đề hoặc tóm tắt.')
      if (await countWatchItemsOfRun(db, runId) >= WATCH_REPORT_PER_RUN) return res(false, `Đã báo đủ ${WATCH_REPORT_PER_RUN} mục trong lượt này.`)
      const urgent = a.urgent === true
      const item = await insertWatchItem(db, {
        orgId: row.orgId, spaceId: row.spaceId, userId, routineId: row.routineId, botId: row.botId, runId, title, summary, urgent, now: this.now(),
      })
      if (item && urgent) {
        // Mục là nguồn đúng: thông báo lỗi thì chỉ ghi log, vẫn báo đã ghi.
        try {
          await notify(db, { orgId: row.orgId, userIds: [userId], type: 'today.watch_urgent', title, body: summary, link: '/app/today', dedupeKey: `watch:${item.id}` })
        } catch (e) { console.error(`[runtime] watch_report: không gửi được thông báo gấp cho mục ${item.id}: ${e instanceof Error ? e.message : String(e)}`) }
      }
      return res(true, 'Đã ghi mục Theo dõi.')
    } catch (e) {
      return res(false, `[INTERNAL] ${e instanceof Error ? e.message : String(e)}`)
    }
  }
}
