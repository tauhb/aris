// Hoàn tác lượt bot tự nhớ và công tắc của bot (GĐ 5F). Ghi bằng systemDb sau khi kiểm quyền ở đây.
import { ORPCError } from '@orpc/server'
import { and, eq } from 'drizzle-orm'
import { appendEvent, isMemorySavedCard, MemoryError, memoryDocumentOf, memoryPolicyOf, readMemory, readMessage, schema, undoBatch, undoReviewItems, updateMessageBlocks, writeMemory, type Tenant } from '@aris/db'
import type { AppDeps } from './app.ts'
import { memoryChanged } from './memory.ts'
import { versioned } from './bot-versions.ts'

type Ctx = { deps: AppDeps; tenant: Tenant; user: { id: string }; orgId: string }
type BotRow = typeof schema.bot.$inferSelect
const GONE = 'Không còn lần nhớ này để hoàn tác.'

export async function reviewSetting(ctx: Ctx, bot: BotRow) {
  const org = await memoryPolicyOf(ctx.deps.systemDb, bot.orgId)
  return { on: bot.memoryReview, orgOn: org.memoryReview, canChange: bot.ownerId === ctx.user.id }
}

/** Chỉ chủ bot; công ty tắt thì công tắc khoá. */
export async function setReview(ctx: Ctx, bot: BotRow, on: boolean) {
  if (bot.ownerId !== ctx.user.id) throw new ORPCError('FORBIDDEN', { message: 'Chỉ chủ bot đổi được công tắc này.' })
  if (!(await memoryPolicyOf(ctx.deps.systemDb, bot.orgId)).memoryReview) throw new ORPCError('PRECONDITION_FAILED', { message: 'Quản trị đã tắt' })
  const [row] = await ctx.deps.systemDb.update(schema.bot).set({ memoryReview: on })
    .where(and(eq(schema.bot.id, bot.id), eq(schema.bot.ownerId, ctx.user.id), eq(schema.bot.orgId, ctx.orgId))).returning()
  if (!row) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy bot' })
  await versioned(ctx, row.id)
  return reviewSetting(ctx, row)
}

/**
 * Đảo đúng các thao tác của thẻ memory_saved trên ghi chú riêng hiện tại của chủ bot (undoReviewItems), đánh dấu thẻ đã hoàn tác
 * trong cùng giao dịch. Chỉ chủ bot của thẻ, bot còn là của người đó; người khác NOT_FOUND như thẻ không tồn tại.
 */
export async function undoReview(ctx: Ctx, cardId: string): Promise<{ ok: true; changed: number }> {
  const master = ctx.deps.env.masterKey
  const out = await ctx.deps.systemDb.transaction(async (tx) => {
    // Khoá tin chứa thẻ (và kiểm công ty, vai bot): hai lần bấm cùng lúc thì lần sau thấy thẻ đã hoàn tác.
    const [msg] = await tx.select({ orgId: schema.message.orgId, role: schema.message.role }).from(schema.message).where(eq(schema.message.id, cardId)).for('update')
    if (!msg || msg.orgId !== ctx.orgId || msg.role !== 'bot') throw new ORPCError('NOT_FOUND', { message: GONE })
    const m = await readMessage(tx, master, cardId)
    const block = m?.blocks.length === 1 ? m.blocks[0] : undefined
    const card = block?.type === 'card' ? block.card : null
    if (!isMemorySavedCard(card) || card.id !== cardId || card.ownerUserId !== ctx.user.id) throw new ORPCError('NOT_FOUND', { message: GONE })
    const [b] = await tx.select().from(schema.bot).where(eq(schema.bot.id, card.botId))
    // Bot đã đổi chủ hay đã xoá: ghi chú riêng của người gọi không còn đi với bot này.
    if (!b || b.orgId !== ctx.orgId || b.ownerId !== ctx.user.id || b.deletedAt) throw new ORPCError('NOT_FOUND', { message: GONE })
    if (card.undone) return { changed: 0, revision: null as number | null, bot: b }
    const where = { spaceId: b.spaceId, scope: 'bot' as const, botId: b.id, userId: ctx.user.id }
    // NC7: thẻ có lô nhật ký thì đảo đúng lô đó (undoBatch); thẻ cũ giữ cách đảo theo ops.
    let changed = 0
    let saved: { revision: number } | null = null
    if (card.batchId) {
      // Chỉ sổ riêng của chủ bot (documentId), dù lô có chạm sổ khác.
      const doc = await memoryDocumentOf(tx, where)
      if (!doc) throw new ORPCError('NOT_FOUND', { message: GONE })
      try {
        const r = await undoBatch(tx, master, { batchId: card.batchId, by: `user:${ctx.user.id}`, documentId: doc.id })
        changed = r.undone; saved = r.state
      } catch (e) {
        // Lô đã hoàn tác (vd. từ Nhật ký): không đổi gì. Lô đã bị dọn sau 90 ngày: như thẻ không còn.
        if (e instanceof MemoryError && e.code === 'NOT_FOUND') throw new ORPCError('NOT_FOUND', { message: GONE })
        if (!(e instanceof MemoryError && e.code === 'INVALID')) throw e
      }
    } else {
      const next = undoReviewItems((await readMemory(tx, master, where)).items, card.ops, b.id)
      changed = next.changed
      saved = next.changed ? await writeMemory(tx, master, { ...where, by: `user:${ctx.user.id}`, keepMeta: true, change: () => next.items }) : null
    }
    const { threadId, ...message } = await updateMessageBlocks(tx, master, { messageId: cardId, blocks: [{ type: 'card', card: { ...card, undone: true } }] })
    await appendEvent(tx, master, { threadId, event: { type: 'thread.message.updated', message } })
    return { changed, revision: saved?.revision ?? null, bot: b }
  })
  if (out.revision !== null) {
    await memoryChanged(ctx, { scope: 'bot', botId: out.bot.id, userId: ctx.user.id, spaceId: out.bot.spaceId, spaceName: '', canEdit: true }, out.revision)
  }
  return { ok: true, changed: out.changed }
}
