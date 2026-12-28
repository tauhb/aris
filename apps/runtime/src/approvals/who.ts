import { and, eq } from 'drizzle-orm'
import { delegateOf, peopleBehindRun, recipientsOf, runHasJoiners, schema, type Db, type Tx } from '@aris/db'
import { SETTINGS_TOOL } from '../bot-settings.ts'
import { canControl } from '../computers/teach.ts'
import { isGroupSession, isGuestSession, personThreadOf, type SessionKey } from '../session-key.ts'
import { isApiSession, isRoomSession, isSealedSession, personOfSession, roomSessionOwnedBy } from '../session-thread.ts'

/** Ai bấm được thẻ duyệt. 'control': chủ bot hoặc quản trị space. 'person': người của thread riêng nơi thẻ hiện (không phải phiên nhóm), còn là thành viên space của bot. null: không được bấm. */
export async function canDecide(db: Db | Tx, p: { botId: string; session: SessionKey; userId: string }): Promise<'control' | 'person' | null> {
  // Trò chuyện mật (GĐ 3 đợt 4): chỉ người của cuộc. Không biết loại thread (đã xoá, DB lỗi) thì không ai bấm được.
  const sealed = await isSealedSession(db, p.session).catch(() => null)
  if (sealed === null) return null
  if (sealed) return canDecideAsPerson(db, p)
  // Thread phòng (GĐ 6E3): chỉ chủ phòng hiện tại bấm, kể cả từ web; chủ bot / quản trị space không duyệt thay.
  if (await isRoomSession(db, p.session)) return canDecideAsPerson(db, p)
  // Thread API (NC11): chỉ chủ khoá, tức người của thread, duyệt; chủ bot / quản trị không duyệt thay lượt của người khác.
  if (await isApiSession(db, p.session)) return canDecideAsPerson(db, p)
  if (await canControl(db, p.botId, p.userId)) return 'control'
  if (!personThreadOf(p.session)) return null
  if ((await personOfSession(db, p.session)) !== p.userId) return null
  // Rời space thì thread riêng còn giữ, nhưng thẻ trong đó không còn là việc của người này.
  const [m] = await db.select({ userId: schema.spaceMember.userId }).from(schema.spaceMember)
    .innerJoin(schema.bot, eq(schema.bot.spaceId, schema.spaceMember.spaceId))
    .where(and(eq(schema.bot.id, p.botId), eq(schema.spaceMember.userId, p.userId)))
  return m ? 'person' : null
}

/**
 * Lời trả lời tới từ kênh Slack/Lark (chế độ Thành viên, GĐ 6E1): chỉ người của thread riêng nơi thẻ hiện (chủ bot thì thread của chính mình),
 * còn là thành viên space của bot. Không có đường 'control': chủ bot hay quản trị space không trả lời thay thẻ trong thread người khác qua kênh.
 * Phiên nhóm, phiên khách: không. Vẫn trả 'control'/'person' để giữ luật "luôn cho phép, sửa nội dung cần quyền điều khiển".
 */
export async function canDecideAsPerson(db: Db | Tx, p: { botId: string; session: SessionKey; userId: string }): Promise<'control' | 'person' | null> {
  if (isGroupSession(p.session) || isGuestSession(p.session)) return null
  if ((await personOfSession(db, p.session)) !== p.userId) return null
  // Thread phòng đã thôi dùng (đổi chủ phòng / bot chính) hay người này không còn là chủ phòng: thẻ còn sót không còn là việc của họ.
  if (await isRoomSession(db, p.session) && !(await roomSessionOwnedBy(db, p.session, p.userId))) return null
  const [m] = await db.select({ userId: schema.spaceMember.userId }).from(schema.spaceMember)
    .innerJoin(schema.bot, eq(schema.bot.spaceId, schema.spaceMember.spaceId))
    .where(and(eq(schema.bot.id, p.botId), eq(schema.spaceMember.userId, p.userId)))
  if (!m) return null
  return (await canControl(db, p.botId, p.userId)) ? 'control' : 'person'
}

/**
 * Thẻ duyệt use_tool trên kết nối riêng (không dùng chung qua bot) của `owner` (R14): chỉ chính người đó bấm được, ở thread nào cũng vậy
 * (cả thread nhóm). Chủ bot, quản trị khác người sở hữu thì không. 'control' khi người sở hữu cũng là chủ bot hay quản trị (đặt được "Luôn cho phép"),
 * 'person' khi chỉ là thành viên space của bot; rời space thì không.
 */
export async function canDecideOwned(db: Db, p: { botId: string; owner: string; userId: string }): Promise<'control' | 'person' | null> {
  if (p.userId !== p.owner) return null
  if (await canControl(db, p.botId, p.userId)) return 'control'
  const [m] = await db.select({ userId: schema.spaceMember.userId }).from(schema.spaceMember)
    .innerJoin(schema.bot, eq(schema.bot.spaceId, schema.spaceMember.spaceId))
    .where(and(eq(schema.bot.id, p.botId), eq(schema.spaceMember.userId, p.userId)))
  return m ? 'person' : null
}

/**
 * Người bấm thay ai; null: không có quyền bấm thay. Gọi trong giao dịch ghi kết quả (khoá dòng uỷ quyền), kiểm lại toàn bộ:
 * đã nhận đúng thẻ này để thay người đang là người nhận, uỷ quyền còn, cả hai còn đủ quyền, và người thay không đứng sau chính lượt xin duyệt.
 */
export async function canDecideAsDelegate(tx: Tx, p: { decisionId: string; botId: string; session: SessionKey; userId: string }): Promise<{ forUserId: string } | null> {
  const D = schema.approvalDecision, W = schema.waitingCard
  const [d] = await tx.select({ runId: D.runId, tool: D.tool, messageId: D.cardMessageId, delegation: D.delegation, spaceId: D.spaceId }).from(D).where(and(eq(D.id, p.decisionId), eq(D.botId, p.botId)))
  if (!d?.messageId || d.delegation === 'never') return null
  const [c] = await tx.select({ assignee: W.assigneeUserId }).from(W).where(eq(W.messageId, d.messageId))
  if (!c || !(await recipientsOf(tx, d.messageId)).some((r) => r.userId === p.userId && r.reason === 'delegate' && r.forUserId === c.assignee)) return null
  const del = await delegateOf(tx, { spaceId: d.spaceId, fromUserId: c.assignee, lock: true })
  if (!del || del.toUserId !== p.userId || (d.delegation === 'critical' && !del.includeCritical)) return null
  const [m] = await tx.select({ id: schema.spaceMember.userId }).from(schema.spaceMember).where(and(eq(schema.spaceMember.spaceId, d.spaceId), eq(schema.spaceMember.userId, p.userId)))
  // Quyền của người thay đi theo quyền của người giao lúc này, không theo dòng người nhận.
  const own = await canDecide(tx, { botId: p.botId, session: p.session, userId: c.assignee })
  // Đổi cài đặt bot cần quyền điều khiển: người giao mất quyền thì người thay cũng mất.
  if (!m || !own || (d.tool === SETTINGS_TOOL && own !== 'control')) return null
  // Có người khác chen vào lượt: không biết hết ai đứng sau, không cho đường thay.
  if (await runHasJoiners(tx, d.runId)) return null
  if ((await peopleBehindRun(tx, d.runId)).has(p.userId)) return null
  return { forUserId: c.assignee }
}
