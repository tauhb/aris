// NC25: chuỗi gọi (chống vòng vô tận). Luật thuần nằm ở `@aris/contracts/workflow-chain`; đây là phần đọc DB.
import { and, asc, count, eq, isNull } from 'drizzle-orm'
import type { Chain } from '@aris/contracts/workflow-chain'
import { botMessage, routineRun, workflowRun, workflowStepRun } from '../schema/app.ts'
import type { Tx } from '../tenant.ts'

/** Số lần chạy của một chuỗi trong một space (chuỗi không ra khỏi space: chain id trùng ở nơi khác không tính): chỉ lần chạy không có cha (con dùng chung `chain_id` và không tính). */
export async function countWorkflowChainRuns(tx: Tx, chainId: string, scope: { orgId: string; spaceId: string }): Promise<number> {
  const [r] = await tx.select({ n: count() }).from(workflowRun)
    .where(and(eq(workflowRun.chainId, chainId), eq(workflowRun.orgId, scope.orgId), eq(workflowRun.spaceId, scope.spaceId), isNull(workflowRun.parentRunId)))
  return r?.n ?? 0
}

/** Số bậc tối đa khi lần ngược tin giữa các bot (trần hop của bot_message là 4; dư cho tin trả lời), để chắc không lặp vô hạn. */
const BOT_HOPS_MAX = 16

/**
 * Chuỗi của lượt bot: qua bước workflow đang giữ lượt (workflow_step_run.bot_run_id), rồi qua routine_run (routine thường đứng giữa).
 * Không thấy thì lần ngược tin giữa các bot (bot_message.to_run_id → from_run_id): bot do bot khác gọi mang tiếp chuỗi của lượt gốc. Không thấy: null.
 */
export async function chainOfBotRun(tx: Tx, botRunId: string): Promise<Chain | null> {
  const seen = new Set<string>()
  let runId: string | null = botRunId
  for (let i = 0; runId && i <= BOT_HOPS_MAX && !seen.has(runId); i++) {
    seen.add(runId)
    const [s] = await tx.select({ chain: workflowRun.chain }).from(workflowStepRun)
      .innerJoin(workflowRun, eq(workflowRun.id, workflowStepRun.runId)).where(eq(workflowStepRun.botRunId, runId)).limit(1)
    if (s) return s.chain ?? null
    const [r] = await tx.select({ chain: routineRun.chain }).from(routineRun).where(eq(routineRun.runId, runId)).limit(1)
    if (r) return r.chain ?? null
    const [m] = await tx.select({ from: botMessage.fromRunId }).from(botMessage).where(eq(botMessage.toRunId, runId)).orderBy(asc(botMessage.createdAt)).limit(1)
    runId = m?.from ?? null
  }
  return null
}
