// Ngắt lượt của một thread riêng (chat web, cuộc mật hoặc thread API). Tách từ threads.stop để /v1 dùng chung.
import { ORPCError } from '@orpc/server'
import { and, eq, inArray } from 'drizzle-orm'
import { appendEvent, markRunStopped, privateSessionKey, requestIssueWorkStop, schema, withTenant } from '@aris/db'
import type { IssueWorkReason } from '@aris/contracts/issues'
import { isCurrentDraftThread, lockThreadRuns, openWorkOfThread, ownSealedThread, ownThread, ownWorkThread, type UserCtx } from './send.ts'

export async function stopThread(context: UserCtx, botId: string, apiThreadId: string | null, testThreadId: string | null = null, sealedThreadId?: string, workThreadId?: string): Promise<{ stopped: boolean }> {
  let workId: string | null = null
  const master = context.deps.env.masterKey
  const r = await withTenant(context.deps.appDb, context.tenant, async (tx) => {
    const [b] = await tx.select().from(schema.bot).where(eq(schema.bot.id, botId))
    if (!b) throw new ORPCError('NOT_FOUND')
    let th: typeof schema.thread.$inferSelect
    if (workThreadId !== undefined) {
      th = await ownWorkThread(tx, context, b.id, workThreadId, [sealedThreadId, apiThreadId, testThreadId])
      // Dừng đi qua DB trước (T5): runtime vắng thì vòng quét vẫn đóng việc.
      workId = await openWorkOfThread(context, th.id)
      if (workId) await requestIssueWorkStop(context.deps.systemDb, { workId, reason: 'self_stopped' as IssueWorkReason })
    } else if (sealedThreadId !== undefined) {
      th = await ownSealedThread(tx, context, b.id, sealedThreadId, [apiThreadId, testThreadId])
    } else if (apiThreadId) {
      const [at] = await tx.select().from(schema.thread).where(eq(schema.thread.id, apiThreadId))
      if (at?.kind !== 'api' || at.botId !== b.id || at.userId !== context.user.id) throw new ORPCError('NOT_FOUND')
      th = at
    } else if (testThreadId) {
      const [tt] = await tx.select().from(schema.thread).where(eq(schema.thread.id, testThreadId))
      if (tt?.kind !== 'test' || tt.botId !== b.id || !(await isCurrentDraftThread(context.deps.systemDb, b.id, testThreadId))) throw new ORPCError('NOT_FOUND')
      th = tt
    } else {
      // Dừng đúng phiên của thread người xem, không đụng thread người khác.
      th = await ownThread(tx, context, b.id)
    }
    const session = privateSessionKey(th, b)
    await lockThreadRuns(tx, th.id)
    // Khoá mọi lượt còn mở rồi mới quyết định: runtime đổi trạng thái lượt bất cứ lúc nào (queued → running, đỗ → được duyệt), quyết theo ảnh chụp chưa khoá là sót lượt.
    const R = schema.run
    const open = await tx.select({ id: R.id, status: R.status, trigger: R.trigger, parkedMs: R.parkedMs }).from(R)
      .where(and(eq(R.threadId, th.id), eq(R.botId, b.id), inArray(R.status, ['waiting', 'queued', 'running', 'parked'])))
      .orderBy(R.id).for('no key update')
    const mine = ['user', 'room', 'api', 'test']
    // Mốc của lần Dừng: lượt đang có lúc bấm. Runtime nhận lệnh muộn cũng chỉ dừng chừng này, lượt của tin gửi sau đó không bị huỷ theo.
    // Lượt chờ của chỗ khác chưa từng đỗ (routine, việc giao) không nằm trong mốc; đã đỗ rồi được duyệt thì nằm, vì đó là việc đang làm dở.
    const covered = open.filter((x) => x.status !== 'waiting' || mine.includes(x.trigger) || x.parkedMs > 0)
    // Lượt chưa chạy huỷ ở đây, gồm lượt người xếp sau lượt của chỗ khác (web ↔ Slack/Lark, GĐ 6E1); runtime bỏ lượt đã huỷ khi tới lượt.
    const cancel = covered.filter((x) => x.status === 'queued' || (x.status === 'waiting' && mine.includes(x.trigger))).map((x) => x.id)
    // Còn lại (đang chạy, đỗ, đã duyệt đang chờ) do runtime đóng. Ghi dấu ngay, không đợi runtime: tin gửi liền sau Dừng phải thấy, và lệnh có hỏng thì lượt vẫn không chạy tiếp.
    const left = covered.filter((x) => !cancel.includes(x.id)).map((x) => x.id)
    // Trước mọi sự kiện, vì ghi sự kiện khoá thread.
    await markRunStopped(tx, { threadId: th.id, botId: b.id, runIds: left })
    if (cancel.length) await tx.update(R).set({ status: 'cancelled', endedAt: new Date() }).where(inArray(R.id, cancel))
    for (const id of cancel) await appendEvent(tx, master, { threadId: th.id, runId: id, event: { type: 'run.cancelled', runId: id } })
    return { stopped: covered.length > 0, running: left.length > 0, session, runIds: covered.map((x) => x.id) }
  })
  // Không có lượt active vẫn báo runtime: subagent của lượt đã xong có thể còn chạy. Runtime không trả lời mà cũng không có lượt thì coi như không có gì để dừng.
  if (workId) await context.deps.runtime.internal('issue-work/stop', { workId }).catch((e: Error) => console.error('[issue-work] chưa gọi được runtime (stop):', e.message))
  const live = await context.deps.runtime.cancel(r.session, { stop: true, runIds: r.runIds }).catch((e: unknown) => {
    if (r.running) throw e
    console.error(`stop ${r.session}:`, (e as Error).message)
    return { liveSubagents: 0, failedStale: 0 }
  })
  return { stopped: r.stopped || live.liveSubagents > 0 || live.failedStale > 0 }
}
