/** GĐ 3 đợt 2: người duyệt thay theo space. Ghi bằng hệ thống sau khi API đã kiểm quyền. */
import { and, eq, inArray, isNull } from 'drizzle-orm'
import { approvalDelegate, waitingCard, waitingCardRecipient } from './schema/app.ts'
import type { Tx } from './tenant.ts'

export interface ApprovalDelegate { id: string; orgId: string; spaceId: string; fromUserId: string; toUserId: string; awayFrom: string | null; awayUntil: string | null; onReminder: boolean; includeCritical: boolean }

const toDelegate = (r: typeof approvalDelegate.$inferSelect): ApprovalDelegate => ({
  id: r.id, orgId: r.orgId, spaceId: r.spaceId, fromUserId: r.fromUserId, toUserId: r.toUserId,
  awayFrom: r.awayFrom, awayUntil: r.awayUntil, onReminder: r.onReminder, includeCritical: r.includeCritical,
})

const active = (p: { spaceId: string; fromUserId: string }) =>
  and(eq(approvalDelegate.spaceId, p.spaceId), eq(approvalDelegate.fromUserId, p.fromUserId), isNull(approvalDelegate.revokedAt))

/** `lock`: giữ dòng tới hết giao dịch, để gỡ uỷ quyền và bấm thay không chen nhau. */
export async function delegateOf(tx: Tx, p: { spaceId: string; fromUserId: string; lock?: boolean }): Promise<ApprovalDelegate | null> {
  const q = tx.select().from(approvalDelegate).where(active(p))
  const [r] = await (p.lock ? q.for('share') : q)
  return r ? toDelegate(r) : null
}

/** Đang vắng theo ngày ở múi giờ của người giao, tính cả hai đầu. */
export function isAway(d: ApprovalDelegate, now: Date, timezone: string): boolean {
  if (!d.awayFrom || !d.awayUntil) return false
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)
  return d.awayFrom <= today && today <= d.awayUntil
}

/** Gỡ uỷ quyền đang có, cùng chỗ nhận thẻ đã chuyển theo nó. False nếu không có gì để gỡ. */
export async function revokeDelegate(tx: Tx, p: { spaceId: string; fromUserId: string }): Promise<boolean> {
  const gone = await tx.update(approvalDelegate).set({ revokedAt: new Date() }).where(active(p)).returning({ id: approvalDelegate.id })
  await tx.delete(waitingCardRecipient).where(and(
    eq(waitingCardRecipient.spaceId, p.spaceId), eq(waitingCardRecipient.reason, 'delegate'), eq(waitingCardRecipient.forUserId, p.fromUserId),
    inArray(waitingCardRecipient.messageId, tx.select({ id: waitingCard.messageId }).from(waitingCard).where(isNull(waitingCard.closedAt)))))
  return gone.length > 0
}

/** Mỗi người mỗi space chỉ một uỷ quyền đang dùng: thu hồi dòng cũ rồi thêm dòng mới. */
export async function setDelegate(tx: Tx, p: Omit<ApprovalDelegate, 'id'>): Promise<ApprovalDelegate> {
  await revokeDelegate(tx, p)
  const [r] = await tx.insert(approvalDelegate).values(p).returning()
  return toDelegate(r!)
}
