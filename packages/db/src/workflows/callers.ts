// NC25b: ai được gọi workflow (workflow khác, bot) và đồng ý của người chat khi bot gọi (R1). Mọi hàm chạy trong transaction của người gọi.
import { and, eq, isNull, sql } from 'drizzle-orm'
import { CallersZ, type Callers } from '@aris/contracts/workflows'
import { bot, workflow, workflowUserConsent } from '../schema/app.ts'
import type { Tx } from '../tenant.ts'
import { parseConsent, type Consent, type ConsentItem } from './consent.ts'
import { WorkflowError } from './seal.ts'

/** Đọc `workflow.callers`; thiếu hoặc hỏng thì mặc định (workflow khác gọi được, không bot nào). */
export function parseCallers(v: unknown): Callers {
  const r = CallersZ.safeParse(v ?? {})
  return r.success ? r.data : CallersZ.parse({})
}

/** Bot được gọi workflow này không (workflow đã có trong danh sách của chủ). Không có thì null; `auto`: chủ cho tự gọi, bỏ thẻ của lời gọi (R2). */
export async function callableByBot(tx: Tx, p: { workflowId: string; botId: string }): Promise<{ auto: boolean } | null> {
  const [w] = await tx.select({ callers: workflow.callers }).from(workflow).where(eq(workflow.id, p.workflowId))
  if (!w) return null
  const hit = parseCallers(w.callers).bots.find((b) => b.botId === p.botId)
  if (!hit) return null
  // Bot đã lưu trữ hay xoá mềm thì không gọi được dù còn nằm trong danh sách.
  const [b] = await tx.select({ id: bot.id }).from(bot).where(and(eq(bot.id, p.botId), isNull(bot.archivedAt), isNull(bot.deletedAt)))
  return b ? { auto: hit.auto } : null
}

/** Đồng ý của riêng người này với workflow (dùng khi bot gọi). Chưa có thì null. */
export async function userConsent(tx: Tx, p: { workflowId: string; userId: string }): Promise<Consent | null> {
  const [r] = await tx.select().from(workflowUserConsent).where(and(eq(workflowUserConsent.workflowId, p.workflowId), eq(workflowUserConsent.userId, p.userId)))
  return r ? parseConsent({ userId: r.userId, items: r.items }) : null
}

/** Ghi thêm các mục đồng ý (hợp với mục đã có, trùng (khoá, chữ ký) thì giữ một). Workflow phải thấy được qua RLS của người gọi. */
export async function saveUserConsent(tx: Tx, p: { workflowId: string; userId: string; items: ConsentItem[]; now?: Date }): Promise<Consent> {
  const [w] = await tx.select({ orgId: workflow.orgId, spaceId: workflow.spaceId }).from(workflow).where(eq(workflow.id, p.workflowId))
  if (!w) throw new WorkflowError('NOT_FOUND', 'Không tìm thấy quy trình')
  const have = (await userConsent(tx, p))?.items ?? []
  const items = [...have]
  for (const i of p.items) if (!items.some((x) => x.key === i.key && x.sig === i.sig)) items.push({ key: i.key, sig: i.sig })
  const updatedAt = p.now ?? new Date()
  await tx.insert(workflowUserConsent).values({ workflowId: p.workflowId, userId: p.userId, orgId: w.orgId, spaceId: w.spaceId, items, updatedAt })
    .onConflictDoUpdate({ target: [workflowUserConsent.workflowId, workflowUserConsent.userId], set: { items, updatedAt } })
  return { userId: p.userId, items }
}

/**
 * Gỡ bot khỏi `callers.bots` của mọi workflow (jsonb không có khoá ngoại). Dùng khi xoá mềm bot (`purgeBot`, db hệ thống);
 * trigger `bot_drop_callers` làm cùng việc cho xoá thật (cascade). Một câu SQL, cùng giao dịch với người gọi.
 */
export async function dropBotFromCallers(tx: Tx, botId: string): Promise<void> {
  await tx.execute(sql`select aris_drop_bot_from_callers(${botId})`)
}
