// NC19: dọn dữ liệu cũ. Chạy trên systemDb (sự kiện không cho aris_app đụng).
import { and, eq, inArray, isNotNull, isNull, lt, notInArray, sql } from 'drizzle-orm'
import { WORKFLOW_LIMITS } from '@aris/contracts/workflows'
import type { Db } from '../client.ts'
import { routine, routineRun, workflowEvent, workflowRun } from '../schema/app.ts'

const DAY = 24 * 3600_000

const BATCH = 500

/** Xoá theo lô (mỗi lô một câu xoá ngắn): lịch sử 90 ngày có thể hàng chục nghìn lần chạy, một câu xoá cả bảng giữ khoá và WAL quá lâu. */
async function deleteInBatches<T>(batch: number, stop: () => boolean, pick: (n: number) => Promise<T[]>, del: (ids: T[]) => Promise<unknown[]>): Promise<number> {
  let total = 0
  for (;;) {
    if (stop()) return total
    const ids = await pick(batch)
    if (!ids.length) return total
    total += (await del(ids)).length
    if (ids.length < batch) return total
  }
}

/** `shouldStop` kiểm trước mỗi lô (tắt tiến trình): dừng thì phần còn lại để lần dọn sau.
 * Lần chạy gốc đã kết thúc quá 90 ngày (con xoá trước theo lô lá, rồi gốc; bước và thẻ duyệt theo cascade; gốc còn con chưa kết thúc thì giữ); sự kiện đã xử lý quá 7 ngày. Lần chạy chưa kết thúc giữ nguyên.
 * B3: routine_run của routine ẩn kind='workflow' (dấu vết kích hoạt từ lịch) quá 90 ngày cũng dọn, trừ dòng còn queued/running. */
export async function purgeWorkflowData(db: Db, now: Date, o: { batch?: number; shouldStop?: () => boolean } = {}): Promise<{ runs: number; events: number; routineRuns: number }> {
  const batch = o.batch ?? BATCH
  const stop = o.shouldStop ?? (() => false)
  const runCut = new Date(now.getTime() - WORKFLOW_LIMITS.historyDays * DAY), eventCut = new Date(now.getTime() - WORKFLOW_LIMITS.eventDays * DAY)
  const runOld = and(isNull(workflowRun.parentRunId), inArray(workflowRun.status, ['succeeded', 'failed', 'cancelled']), isNotNull(workflowRun.endedAt), lt(workflowRun.endedAt, runCut),
    sql`not exists (select 1 from workflow_run kid where kid.root_run_id = ${workflowRun.id} and kid.status in ('queued','running','waiting'))`)
  const eventOld = and(isNotNull(workflowEvent.dispatchedAt), lt(workflowEvent.dispatchedAt, eventCut))
  // M4: một gốc có tới 500 con (và cháu); xoá gốc kéo cả cây theo cascade trong một giao dịch. Xoá con trước, từng lô lá (con không còn con),
  // để mỗi câu xoá đúng tối đa `batch` dòng lần chạy; hết con mới xoá gốc. Sập giữa chừng: gốc còn lại, lần sau xoá tiếp.
  const kidOld = sql`${workflowRun.rootRunId} in (select r.id from workflow_run r where r.parent_run_id is null and r.status in ('succeeded','failed','cancelled') and r.ended_at is not null and r.ended_at < ${runCut.toISOString()}::timestamptz
      and not exists (select 1 from workflow_run kid where kid.root_run_id = r.id and kid.status in ('queued','running','waiting')))
    and not exists (select 1 from workflow_run leaf where leaf.parent_run_id = ${workflowRun.id})`
  for (;;) {
    const ids = (await db.select({ id: workflowRun.id }).from(workflowRun).where(kidOld).limit(batch)).map((r) => r.id)
    if (!ids.length) break
    if (stop()) return { runs: 0, events: 0, routineRuns: 0 } // chỉ tính lô khi có việc (lô con là lô như mọi lô)
    await db.delete(workflowRun).where(and(inArray(workflowRun.id, ids), kidOld))
  }
  const runs = await deleteInBatches(batch, stop,
    async (n) => (await db.select({ id: workflowRun.id }).from(workflowRun).where(runOld).limit(n)).map((r) => r.id),
    async (ids) => await db.delete(workflowRun).where(and(inArray(workflowRun.id, ids), runOld)).returning({ id: workflowRun.id }))
  const events = await deleteInBatches(batch, stop,
    async (n) => (await db.select({ id: workflowEvent.id }).from(workflowEvent).where(eventOld).limit(n)).map((r) => r.id),
    async (ids) => await db.delete(workflowEvent).where(and(inArray(workflowEvent.id, ids), eventOld)).returning({ id: workflowEvent.id }))
  const wfRoutines = db.select({ id: routine.id }).from(routine).where(eq(routine.kind, 'workflow'))
  const rrOld = and(inArray(routineRun.routineId, wfRoutines), notInArray(routineRun.status, ['queued', 'running']), lt(routineRun.createdAt, runCut))
  const routineRuns = await deleteInBatches(batch, stop,
    async (n) => (await db.select({ id: routineRun.id }).from(routineRun).where(rrOld).limit(n)).map((r) => r.id),
    async (ids) => await db.delete(routineRun).where(and(inArray(routineRun.id, ids), rrOld)).returning({ id: routineRun.id }))
  return { runs, events, routineRuns }
}
