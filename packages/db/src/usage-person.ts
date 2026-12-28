// packages/db/src/usage-person.ts
import { eq } from 'drizzle-orm'
import type { Db } from './client.ts'
import { bot, botMessage, run } from './schema/app.ts'
import type { Tx } from './tenant.ts'

/**
 * Người của dòng sổ: người khởi động lượt (thread riêng: người của thread; nhóm: người nhắn; bot giao việc: người đứng sau việc giao).
 * Lượt lịch việc, lượt không lần ra người hay lời gọi ngoài lượt: chủ bot.
 */
export async function usagePerson(db: Db | Tx, p: { botId: string; runId?: string | null }): Promise<string | null> {
  if (p.runId) {
    const [r] = await db.select({ trigger: run.trigger, userId: run.userId, startedBy: run.startedBy }).from(run).where(eq(run.id, p.runId))
    const person = r?.startedBy ?? r?.userId
    // Lượt người nhắn, lượt API (NC11), việc nền của issue và lượt hẹn lời hứa (GĐ 4) tính cho người khởi động.
    if ((r?.trigger === 'user' || r?.trigger === 'api' || r?.trigger === 'work' || r?.trigger === 'promise_check') && person) return person
    if (r?.trigger === 'bot_message') {
      const [m] = await db.select({ origin: botMessage.originUserId }).from(botMessage).where(eq(botMessage.toRunId, p.runId)).limit(1)
      if (m?.origin) return m.origin
    }
  }
  const [b] = await db.select({ ownerId: bot.ownerId }).from(bot).where(eq(bot.id, p.botId))
  return b?.ownerId ?? null
}
