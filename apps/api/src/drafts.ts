// NC23a: sửa hoặc chọn một bản của thẻ `drafts` trong chat riêng của chính người gọi.
import { ORPCError } from '@orpc/server'
import { and, eq, sql } from 'drizzle-orm'
import { appendEvent, readMessage, schema, updateMessageBlocks, withTenant, type MessageBlock } from '@aris/db'
import { DRAFT_LIMITS, draftText, type DraftsCard } from '@aris/contracts'
import { ownThread, type UserCtx } from './send.ts'

export async function editDraft(context: UserCtx, input: { botId: string; messageId: string; index: number; subject?: string; body?: string; choose?: boolean }): Promise<{ card: DraftsCard }> {
  const { subject, body } = input
  if (subject === undefined && body === undefined && input.choose !== true) throw new ORPCError('BAD_REQUEST', { message: 'Không có thay đổi nào để lưu' })
  if (body !== undefined && (!body.trim() || body.length > DRAFT_LIMITS.body)) throw new ORPCError('BAD_REQUEST', { message: `Nội dung từ 1 đến ${DRAFT_LIMITS.body} ký tự` })
  if (subject !== undefined && subject.length > DRAFT_LIMITS.subject) throw new ORPCError('BAD_REQUEST', { message: `Tiêu đề tối đa ${DRAFT_LIMITS.subject} ký tự` })
  const master = context.deps.env.masterKey
  return withTenant(context.deps.appDb, context.tenant, async (tx) => {
    const [b] = await tx.select({ id: schema.bot.id, archivedAt: schema.bot.archivedAt }).from(schema.bot).where(eq(schema.bot.id, input.botId))
    if (!b) throw new ORPCError('NOT_FOUND')
    if (b.archivedAt) throw new ORPCError('PRECONDITION_FAILED', { message: 'Bot đang lưu trữ, khôi phục trong Cài đặt → Đã lưu trữ.' })
    const th = await ownThread(tx, context, b.id)
    // Cùng khoá với Projector.appendCard/updateCardIf: các đường ghi thẻ của một tin loại trừ nhau.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'card:' + input.messageId}))`)
    // Khoá tin: hai lần sửa cùng lúc (hai bản khác nhau) không ghi đè lên nhau.
    const [row] = await tx.select({ id: schema.message.id }).from(schema.message).where(and(eq(schema.message.id, input.messageId), eq(schema.message.threadId, th.id), eq(schema.message.role, 'bot'))).for('update')
    if (!row) throw new ORPCError('NOT_FOUND')
    const m = await readMessage(tx, master, row.id)
    const at = m?.blocks.findIndex((x) => x.type === 'card' && x.card.kind === 'drafts') ?? -1
    if (!m || at < 0) throw new ORPCError('NOT_FOUND')
    const old = (m.blocks[at] as Extract<MessageBlock, { type: 'card' }>).card as unknown as DraftsCard
    if (!Number.isInteger(input.index) || input.index < 0 || input.index >= old.variants.length) throw new ORPCError('BAD_REQUEST', { message: 'Không có bản này' })
    if (subject !== undefined && old.type !== 'email') throw new ORPCError('BAD_REQUEST', { message: 'Bài đăng không có tiêu đề' })
    const next: DraftsCard = { ...old, edited: { ...old.edited } }
    if (subject !== undefined || body !== undefined) {
      const cur = draftText(old, input.index)
      next.edited[String(input.index)] = { ...(subject !== undefined || cur.subject !== undefined ? { subject: subject ?? cur.subject } : {}), body: body ?? cur.body } as { subject?: string; body: string }
    }
    if (input.choose === true) next.chosen = input.index
    const blocks = m.blocks.map((x, i) => (i === at ? { type: 'card' as const, card: next as unknown as Record<string, unknown> } : x))
    const updated = await updateMessageBlocks(tx, master, { messageId: m.id, blocks })
    await appendEvent(tx, master, { threadId: th.id, event: { type: 'thread.message.updated', message: updated } })
    return { card: next }
  })
}
