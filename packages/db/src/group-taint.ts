import { and, eq, gt, isNotNull, lte, ne } from 'drizzle-orm'
import { effectiveMode, type Mode } from './approvals.ts'
import { bot, message, run } from './schema/app.ts'
import type { Tx } from './tenant.ts'

/**
 * Bot đọc phần mới của thread nhóm thì nhận nhiễm và mức duyệt sàn của các bot đã viết phần đó, như lượt kết quả ở message_bot.
 * Chỉ tính tin của bot: tin của người cũng mang runId của lượt đang chạy (router gắn vào), nhưng nội dung đó do người gõ, không phải đường rò.
 * Tin của chính bot đọc bỏ qua: nó đã nằm trong session của bot và lượt đó đã tự chịu mức của nó.
 * Chỉ đọc các cột không mã hoá, không mở nội dung tin.
 */
export async function groupInherit(tx: Tx, p: { threadId: string; afterSeq: number; uptoSeq?: number; readerBotId: string }): Promise<{ tainted: boolean; taintSource: string | null; floor: Mode }> {
  const [reader] = await tx.select({ ownerId: bot.ownerId }).from(bot).where(eq(bot.id, p.readerBotId))
  const rows = await tx.select({ tainted: run.tainted, source: run.taintSource, floor: run.approvalFloor, mode: bot.approvalMode, ownerId: bot.ownerId, seq: message.seq })
    .from(message).innerJoin(run, eq(run.id, message.runId)).innerJoin(bot, eq(bot.id, run.botId))
    .where(and(eq(message.threadId, p.threadId), eq(message.role, 'bot'), gt(message.seq, p.afterSeq), ...(p.uptoSeq !== undefined ? [lte(message.seq, p.uptoSeq)] : []), isNotNull(message.runId), ne(run.botId, p.readerBotId)))
    .orderBy(message.seq)
  // Nguồn nhiễm là của tin nhiễm đầu tiên theo seq.
  const dirty = rows.find((r) => r.tainted)
  // Sàn lấy chặt nhất qua mọi bot đã viết; bot khác chủ thì sàn luôn là hỏi.
  const floor = rows.reduce<Mode>((m, r) => {
    const own = effectiveMode(m, effectiveMode((r.floor ?? 'never') as Mode, r.mode as Mode))
    return r.ownerId !== reader?.ownerId ? effectiveMode(own, 'ask') : own
  }, 'never')
  return { tainted: !!dirty, taintSource: dirty?.source ?? null, floor }
}
