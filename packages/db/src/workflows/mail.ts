// NC25b: nền của kích hoạt Email tới: con trỏ quét, thư đã xử lý, thư do workflow gửi. Ghi qua db hệ thống (runtime).
import { and, desc, eq, gte, inArray, lt, or, sql } from 'drizzle-orm'
import type { Chain } from '@aris/contracts/workflow-chain'
import type { Db } from '../client.ts'
import { workflowMailCursor, workflowMailSeen, workflowMailSent, workflowRun, workflowStepRun } from '../schema/app.ts'
import type { Tx } from '../tenant.ts'

export type MailCursor = typeof workflowMailCursor.$inferSelect
const DAY = 24 * 3600_000

/**
 * Đặt con trỏ từ lúc `since` (bật workflow, hoặc đổi người bật). Làm mới cả lỗi và chuỗi lùi.
 * `startedAt`: mốc `workflow.mail_since` mà con trỏ này tính từ (mặc định `since`); runtime so để biết khi nào phải đặt lại.
 */
export async function setMailCursor(tx: Tx, p: { workflowId: string; orgId: string; spaceId: string; connectionId: string | null; since: Date; startedAt?: Date }): Promise<void> {
  const fresh = { connectionId: p.connectionId, startedAt: p.startedAt ?? p.since, since: p.since, lastScanAt: null, error: null, failCount: 0, retryAt: null, errorNotified: false, updatedAt: new Date() }
  await tx.insert(workflowMailCursor).values({ workflowId: p.workflowId, orgId: p.orgId, spaceId: p.spaceId, ...fresh })
    .onConflictDoUpdate({ target: workflowMailCursor.workflowId, set: fresh })
}

export async function mailCursor(tx: Tx, workflowId: string): Promise<MailCursor | null> {
  const [r] = await tx.select().from(workflowMailCursor).where(eq(workflowMailCursor.workflowId, workflowId))
  return r ?? null
}

/** Đã xử lý thư tới `at`: mốc chỉ tiến (hai lượt quét chồng nhau không kéo lùi). */
export async function advanceMailCursor(tx: Tx, p: { workflowId: string; at: Date; now: Date }): Promise<void> {
  await tx.update(workflowMailCursor).set({ since: sql`greatest(${workflowMailCursor.since}, ${p.at.toISOString()}::timestamptz)`, updatedAt: p.now })
    .where(eq(workflowMailCursor.workflowId, p.workflowId))
}

/** Lượt quét xong không lỗi: xoá lỗi và chuỗi lùi, ghi kết nối đã dùng. */
export async function mailScanOk(tx: Tx, p: { workflowId: string; connectionId: string; now: Date }): Promise<void> {
  await tx.update(workflowMailCursor).set({ connectionId: p.connectionId, lastScanAt: p.now, error: null, failCount: 0, retryAt: null, errorNotified: false, updatedAt: p.now })
    .where(eq(workflowMailCursor.workflowId, p.workflowId))
}

/** Lượt quét lỗi: giữ mốc, tăng chuỗi lỗi, chưa quét lại trước `retryAt`. `error` không chứa nội dung thư. */
export async function mailScanFailed(tx: Tx, p: { workflowId: string; error: string; retryAt: Date; notified: boolean; now: Date }): Promise<void> {
  await tx.update(workflowMailCursor).set({ lastScanAt: p.now, error: p.error.slice(0, 500), failCount: sql`${workflowMailCursor.failCount} + 1`, retryAt: p.retryAt, errorNotified: p.notified, updatedAt: p.now })
    .where(eq(workflowMailCursor.workflowId, p.workflowId))
}

/** Trong `ids`, các thư đã xử lý cho workflow này. */
export async function seenMail(tx: Tx | Db, workflowId: string, ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set()
  const r = await tx.select({ id: workflowMailSeen.messageId }).from(workflowMailSeen).where(and(eq(workflowMailSeen.workflowId, workflowId), inArray(workflowMailSeen.messageId, ids)))
  return new Set(r.map((x) => x.id))
}

/** Số thư của người gửi `sender` (băm) đã tạo lần chạy cho workflow này từ `since`. */
export async function mailRunsBySender(tx: Tx, p: { workflowId: string; sender: string; since: Date }): Promise<number> {
  const [r] = await tx.select({ n: sql<number>`count(*)::int` }).from(workflowMailSeen)
    .where(and(eq(workflowMailSeen.workflowId, p.workflowId), eq(workflowMailSeen.sender, p.sender), gte(workflowMailSeen.seenAt, p.since)))
  return r?.n ?? 0
}

export async function dropMailCursor(tx: Tx, workflowId: string): Promise<void> {
  await tx.delete(workflowMailCursor).where(eq(workflowMailCursor.workflowId, workflowId))
}

/**
 * Đánh dấu đã xử lý thư; false nếu thư này đã có (chống trùng, gọi trong cùng giao dịch tạo lần chạy).
 * `sender`: băm người gửi, chỉ ghi khi thư tạo lần chạy (đếm trần theo người gửi, `mailRunsBySender`).
 */
export async function markMailSeen(tx: Tx, p: { workflowId: string; messageId: string; orgId: string; spaceId: string; sender?: string; now?: Date }): Promise<boolean> {
  const r = await tx.insert(workflowMailSeen).values({ workflowId: p.workflowId, messageId: p.messageId, orgId: p.orgId, spaceId: p.spaceId, sender: p.sender ?? null, seenAt: p.now ?? new Date() })
    .onConflictDoNothing().returning({ id: workflowMailSeen.messageId })
  return r.length > 0
}

/** Hộp thư giả định cho thư gửi qua mailer hệ thống: mã thư là Message-ID (RFC 5322) do Aris đặt. */
export const MAILER_BOX = 'mailer'

/**
 * Ghi thư do một bước workflow gửi; ghi lại cùng mã thư thì giữ bản đầu. Riêng 'wait' kèm `stepRunId` thì trỏ sang dòng bước mới
 * (Chạy lại bước Chờ email trả lời đợi tiếp luồng cũ dưới dòng mới).
 */
export async function recordMailSent(tx: Tx, p: { connectionId: string; messageId: string; threadId: string; runId: string; stepRunId?: string; orgId: string; spaceId: string; kind?: 'wait' | 'send'; now?: Date }): Promise<void> {
  const q = tx.insert(workflowMailSent).values({ connectionId: p.connectionId, messageId: p.messageId, threadId: p.threadId, runId: p.runId, stepRunId: p.stepRunId ?? null, orgId: p.orgId, spaceId: p.spaceId, kind: p.kind ?? 'send', sentAt: p.now ?? new Date() })
  if (p.kind === 'wait' && p.stepRunId) await q.onConflictDoUpdate({ target: [workflowMailSent.orgId, workflowMailSent.connectionId, workflowMailSent.messageId], set: { stepRunId: p.stepRunId }, where: eq(workflowMailSent.kind, 'wait') })
  else await q.onConflictDoNothing()
}

/**
 * Nguồn gốc một thư tới so với thư workflow đã gửi (spec mục 14, mục 10):
 * - `skip`: chính thư do workflow gửi: mã thư (Gmail) hay Message-ID (mailer) đã ghi ở bất kỳ hộp thư nào của tổ chức; hoặc thư trong luồng
 *   mà một bước Gửi email và chờ trả lời còn đang đợi (đúng dòng bước đã ghi cho luồng đó; trả lời đó thuộc về bước kia).
 * - không bỏ mà là trả lời trong luồng do workflow gửi từ CHÍNH hộp thư này (luồng Gmail), hoặc In-Reply-To/References trỏ tới Message-ID mailer:
 *   `chain` là chuỗi của lần chạy đã gửi (gần nhất), để lần chạy mới nối chuỗi và chặn vòng giữ được vòng lặp. Thư qua lại giữa hai hộp Gmail
 *   khác nhau không mang chuỗi (mã thư, mã luồng khác nhau theo hộp thư).
 */
export async function mailOrigin(tx: Tx, p: { orgId: string; connectionId: string; messageId: string; threadId?: string | null; rfcId?: string | null; refs?: string[] }): Promise<{ skip: boolean; chain: Chain | null }> {
  const S = workflowMailSent
  const ids = p.rfcId ? [p.messageId, p.rfcId] : [p.messageId]
  const [mine] = await tx.select({ id: S.messageId }).from(S).where(and(eq(S.orgId, p.orgId), inArray(S.messageId, ids))).limit(1)
  if (mine) return { skip: true, chain: null }
  const related = []
  if (p.threadId) related.push(and(eq(S.connectionId, p.connectionId), eq(S.threadId, p.threadId)))
  const refs = (p.refs ?? []).filter(Boolean).slice(0, 50)
  if (refs.length) related.push(and(eq(S.connectionId, MAILER_BOX), inArray(S.messageId, refs)))
  if (!related.length) return { skip: false, chain: null }
  const rows = await tx.select({ kind: S.kind, stepRunId: S.stepRunId, chain: workflowRun.chain }).from(S).innerJoin(workflowRun, eq(workflowRun.id, S.runId))
    .where(and(eq(S.orgId, p.orgId), or(...related))).orderBy(desc(S.sentAt)).limit(20)
  if (!rows.length) return { skip: false, chain: null }
  const waits = [...new Set(rows.filter((r) => r.kind === 'wait' && r.stepRunId).map((r) => r.stepRunId!))]
  if (waits.length) {
    const [w] = await tx.select({ id: workflowStepRun.id }).from(workflowStepRun)
      .where(and(inArray(workflowStepRun.id, waits), eq(workflowStepRun.status, 'waiting'), eq(workflowStepRun.waitReason, 'email'))).limit(1)
    if (w) return { skip: true, chain: null }
  }
  return { skip: false, chain: rows[0]!.chain ?? null }
}

/** Dọn: thư đã xử lý và thư đã gửi quá 30 ngày. Trả số dòng đã xoá. */
export async function purgeMail(db: Db, now: Date): Promise<{ seen: number; sent: number }> {
  const cutoff = new Date(now.getTime() - 30 * DAY)
  const seen = (await db.delete(workflowMailSeen).where(lt(workflowMailSeen.seenAt, cutoff)).returning({ id: workflowMailSeen.messageId })).length
  const sent = (await db.delete(workflowMailSent).where(lt(workflowMailSent.sentAt, cutoff)).returning({ id: workflowMailSent.messageId })).length
  return { seen, sent }
}
