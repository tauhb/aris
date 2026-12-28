// NC23a: nháp skill từ một tin chat. Chỉ thread của chính người gọi; runtime gọi Model phụ, API không lưu gì.
import { ORPCError } from '@orpc/server'
import { and, eq } from 'drizzle-orm'
import { schema, withTenant } from '@aris/db'
import { RuntimeError } from './runtime-client.ts'
import { ownThread, type UserCtx } from './send.ts'

export async function draftSkillFromMessage(context: UserCtx, botId: string, messageId: string) {
  const { b, th } = await withTenant(context.deps.appDb, context.tenant, async (tx) => {
    const [b] = await tx.select().from(schema.bot).where(eq(schema.bot.id, botId))
    if (!b) throw new ORPCError('NOT_FOUND')
    if (b.archivedAt) throw new ORPCError('PRECONDITION_FAILED', { message: 'Bot đang lưu trữ, khôi phục trong Cài đặt → Đã lưu trữ.' })
    const th = await ownThread(tx, context, b.id)
    const [m] = await tx.select({ id: schema.message.id }).from(schema.message).where(and(eq(schema.message.id, messageId), eq(schema.message.threadId, th.id)))
    if (!m) throw new ORPCError('NOT_FOUND')
    return { b, th }
  })
  try {
    return await context.deps.runtime.skillDraft({ orgId: b.orgId, spaceId: b.spaceId, botId: b.id, threadId: th.id, messageId, userId: context.user.id })
  } catch (e) {
    if (e instanceof RuntimeError && e.code === 'NOT_FOUND') throw new ORPCError('NOT_FOUND')
    throw e
  }
}
