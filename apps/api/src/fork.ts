// NC23a: rẽ nhánh hội thoại từ một câu trả lời của bot (web, chat riêng). Runtime lo ghi chú bàn giao và phiên mới.
import { ORPCError } from '@orpc/server'
import { and, eq } from 'drizzle-orm'
import { privateSessionKey, schema, withTenant } from '@aris/db'
import { RuntimeError } from './runtime-client.ts'
import { ownThread, type UserCtx } from './send.ts'

export async function forkThread(context: UserCtx, botId: string, messageId: string): Promise<{ ok: true }> {
  const { b, th } = await withTenant(context.deps.appDb, context.tenant, async (tx) => {
    const [b] = await tx.select().from(schema.bot).where(eq(schema.bot.id, botId))
    if (!b) throw new ORPCError('NOT_FOUND')
    if (b.archivedAt) throw new ORPCError('PRECONDITION_FAILED', { message: 'Bot đang lưu trữ, khôi phục trong Cài đặt → Đã lưu trữ.' })
    if (b.engine === 'agent') throw new ORPCError('FORBIDDEN', { message: 'Bot chạy bằng CLI chưa rẽ nhánh được.' })
    const th = await ownThread(tx, context, b.id)
    const [m] = await tx.select({ role: schema.message.role }).from(schema.message).where(and(eq(schema.message.id, messageId), eq(schema.message.threadId, th.id)))
    if (m?.role !== 'bot') throw new ORPCError('NOT_FOUND')
    return { b, th }
  })
  try { await context.deps.runtime.fork(privateSessionKey(th, b), { messageId }) } catch (e) {
    if (e instanceof RuntimeError && e.code === 'BUSY') throw new ORPCError('CONFLICT', { message: 'Bot đang làm. Dừng hoặc chờ xong rồi rẽ nhánh' })
    if (e instanceof RuntimeError && e.code === 'NOT_FOUND') throw new ORPCError('NOT_FOUND')
    throw e
  }
  return { ok: true }
}
