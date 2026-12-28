import { and, eq } from 'drizzle-orm'
import { schema, STOPPED, type Db } from '@aris/db'
import type { Projector } from './projector.ts'
import { runSessionCols, sessionOfThread } from './session-thread.ts'
import type { SessionKey } from './session-key.ts'
import type { Supervisor } from './supervisor.ts'

/**
 * Lượt đã ghi Dừng mà vẫn `running` qua hai vòng quét: lệnh huỷ chưa tới (API sập, runtime lỗi) thì gửi lại cho đúng lượt đó,
 * nên tin gửi sau lúc Dừng vẫn chạy.
 */
export function staleStops(db: Db, o: {
  supervisor: Pick<Supervisor, 'sessionHolding' | 'holds' | 'cancel'>
  projector: Pick<Projector, 'markCancelRequested' | 'cancelRun'>
}) {
  const stop = async (session: SessionKey, runId: string) => {
    // Đánh dấu thẳng: khoá `<bot>` của chủ cũ không còn gom được lượt này khi bot đã đổi chủ.
    o.projector.markCancelRequested(runId)
    await o.supervisor.cancel(session, { stop: true, runIds: [runId] })
    // Không còn lượt nào trong supervisor để runner báo kết thúc thì đóng luôn ở đây.
    if (!o.supervisor.holds(runId)) await o.projector.cancelRun(runId)
  }
  let seen = new Set<string>()
  return async () => {
    const rows = await db.select({ runId: schema.run.id, ...runSessionCols }).from(schema.run)
      .innerJoin(schema.thread, eq(schema.thread.id, schema.run.threadId)).innerJoin(schema.bot, eq(schema.bot.id, schema.run.botId))
      .where(and(eq(schema.run.endReason, STOPPED), eq(schema.run.status, 'running')))
    const again = rows.filter((r) => seen.has(r.runId))
    seen = new Set(rows.map((r) => r.runId))
    for (const r of again) await stop(o.supervisor.sessionHolding(r.runId) ?? sessionOfThread(r), r.runId).catch((e: Error) => console.error(`[dừng] gửi lại lệnh cho lượt ${r.runId}:`, e.message))
  }
}
