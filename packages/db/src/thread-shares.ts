// NC23a: link chia sẻ chỉ đọc một đoạn hội thoại. Tạo, liệt kê, thu hồi đi qua RLS (chỉ người tạo thấy);
// trang công khai mở theo key bằng systemDb (openShare).
import { randomBytes } from 'node:crypto'
import { and, desc, eq, gt, isNull, or, sql } from 'drizzle-orm'
import type { Db } from './client.ts'
import { orgPolicy, spaceMember, thread, threadShare } from './schema/app.ts'
import type { Tx } from './tenant.ts'

export type ThreadShareRow = typeof threadShare.$inferSelect

const active = (now: Date) => and(isNull(threadShare.revokedAt), or(isNull(threadShare.expiresAt), gt(threadShare.expiresAt, now)))

export async function createShare(tx: Tx, p: { orgId: string; spaceId: string; threadId: string; userId: string; scope: 'session' | 'all'; fromSeq: number; toSeq: number; expiresAt: Date | null }): Promise<{ id: string; key: string }> {
  const key = randomBytes(24).toString('base64url')
  const [row] = await tx.insert(threadShare).values({ orgId: p.orgId, spaceId: p.spaceId, threadId: p.threadId, key, createdBy: p.userId, scope: p.scope, fromSeq: p.fromSeq, toSeq: p.toSeq, expiresAt: p.expiresAt }).returning({ id: threadShare.id, key: threadShare.key })
  return row!
}

/** Link còn hiệu lực của người tạo trên thread, mới nhất trước. */
export async function listShares(tx: Tx, p: { threadId: string; userId: string; now: Date }): Promise<ThreadShareRow[]> {
  return tx.select().from(threadShare)
    .where(and(eq(threadShare.threadId, p.threadId), eq(threadShare.createdBy, p.userId), active(p.now)))
    .orderBy(desc(threadShare.createdAt), desc(threadShare.id))
}

/** Thu hồi link của chính mình; false khi không có hoặc đã thu hồi. */
export async function revokeShare(tx: Tx, p: { id: string; userId: string; now: Date }): Promise<boolean> {
  const rows = await tx.update(threadShare).set({ revokedAt: p.now })
    .where(and(eq(threadShare.id, p.id), eq(threadShare.createdBy, p.userId), isNull(threadShare.revokedAt))).returning({ id: threadShare.id })
  return rows.length > 0
}

export async function countActiveShares(tx: Tx, threadId: string, now: Date): Promise<number> {
  const [r] = await tx.select({ n: sql<number>`count(*)::int` }).from(threadShare).where(and(eq(threadShare.threadId, threadId), active(now)))
  return r?.n ?? 0
}

/** systemDb: tìm link còn hiệu lực, chưa thu hồi, công ty còn bật chia sẻ, người tạo còn trong space, thread còn; tăng view_count. */
export async function openShare(db: Db, key: string, now: Date): Promise<{ share: ThreadShareRow; thread: typeof thread.$inferSelect } | null> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select({ share: threadShare, thread }).from(threadShare)
      .innerJoin(thread, eq(thread.id, threadShare.threadId))
      .where(and(eq(threadShare.key, key), active(now)))
    if (!row) return null
    const [pol] = await tx.select({ chatShare: orgPolicy.chatShare }).from(orgPolicy).where(eq(orgPolicy.orgId, row.share.orgId))
    if (pol && !pol.chatShare) return null
    // Người tạo đã rời space thì link coi như đã thu hồi (họ không còn quyền đọc hội thoại này).
    const [mem] = await tx.select({ u: spaceMember.userId }).from(spaceMember).where(and(eq(spaceMember.spaceId, row.share.spaceId), eq(spaceMember.userId, row.share.createdBy)))
    if (!mem) return null
    const [upd] = await tx.update(threadShare).set({ viewCount: sql`${threadShare.viewCount} + 1` }).where(eq(threadShare.id, row.share.id)).returning()
    return { share: upd!, thread: row.thread }
  })
}
