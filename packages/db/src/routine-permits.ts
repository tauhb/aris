/** Quyền duyệt trước cho routine (GĐ 3 đợt 2). Khoá lưu dạng HMAC gồm routineId, nên không dùng chéo giữa hai routine. */
import { createHmac } from 'node:crypto'
import { and, asc, eq, inArray, isNotNull, isNull } from 'drizzle-orm'
import { open, seal } from './crypto.ts'
import { keyFor } from './approvals.ts'
import { RoutineError } from './routines.ts'
import { routine, routinePermit, routineRun } from './schema/app.ts'
import type { Tx } from './tenant.ts'

export const ROUTINE_PERMIT_MAX = 20
const labelAad = (id: string, spaceId: string) => `routine_permit:${id}:${spaceId}`

export async function permitKeyHash(tx: Tx, master: Buffer, p: { spaceId: string; routineId: string; key: string }): Promise<string> {
  return createHmac('sha256', await keyFor(tx, master, p.spaceId)).update(JSON.stringify([p.routineId, p.key])).digest('hex')
}

/** Routine của một lượt. `live`: còn chạy được quyền; `epochMatches`: chỉ dẫn, lịch chưa đổi kể từ lúc gửi lượt. */
export async function routineOfRun(tx: Tx, runId: string): Promise<{ routineId: string; name: string; botId: string; live: boolean; epochMatches: boolean; epoch: number } | null> {
  const [r] = await tx.select({ routineId: routine.id, name: routine.name, botId: routine.botId, kind: routine.kind, archivedAt: routine.archivedAt, now: routine.permitEpoch, sent: routineRun.permitEpoch })
    .from(routineRun).innerJoin(routine, eq(routine.id, routineRun.routineId)).where(eq(routineRun.runId, runId)).limit(1)
  return r ? { routineId: r.routineId, name: r.name, botId: r.botId, live: r.kind === 'routine' && !r.archivedAt, epochMatches: r.sent !== null && r.sent === r.now, epoch: r.now } : null
}

/** Gọi trong giao dịch ghi kết quả thẻ: quá trần thì ném, cả giao dịch lùi lại. Duyệt lại đúng khoá đang ngưng thì mở lại. */
export async function addRoutinePermit(tx: Tx, master: Buffer, p: { routineId: string; tool: string; permitKey: string; label: string; createdBy: string; /** Epoch của lượt xin quyền: kiểm lại sau khi khoá, kẻo lời sửa chỉ dẫn chen giữa. */ epoch: number }): Promise<void> {
  const [r] = await tx.select({ orgId: routine.orgId, spaceId: routine.spaceId, epoch: routine.permitEpoch, archivedAt: routine.archivedAt }).from(routine).where(eq(routine.id, p.routineId)).for('update')
  if (!r) throw new RoutineError('NOT_FOUND', 'Routine không còn')
  if (r.archivedAt || r.epoch !== p.epoch) throw new RoutineError('ROUTINE_CHANGED', 'Chỉ dẫn hoặc lịch của routine đã đổi: thẻ này chỉ cho phép lần này hoặc từ chối được')
  const rows = await tx.select({ id: routinePermit.id, permitKey: routinePermit.permitKey }).from(routinePermit).where(eq(routinePermit.routineId, p.routineId))
  const same = rows.find((x) => x.permitKey === p.permitKey)
  if (!same && rows.length >= ROUTINE_PERMIT_MAX) throw new RoutineError('LIMIT', `Routine này đã có ${ROUTINE_PERMIT_MAX} quyền, gỡ bớt trước`)
  const id = same?.id ?? crypto.randomUUID()
  const label = seal(await keyFor(tx, master, r.spaceId), p.label, labelAad(id, r.spaceId))
  if (same) await tx.update(routinePermit).set({ label, createdBy: p.createdBy, createdAt: new Date(), suspendedAt: null }).where(eq(routinePermit.id, id))
  else await tx.insert(routinePermit).values({ id, orgId: r.orgId, spaceId: r.spaceId, routineId: p.routineId, tool: p.tool, permitKey: p.permitKey, label, createdBy: p.createdBy })
}

/** Chỉ quyền chưa ngưng; khoá chia sẻ để gỡ hay ngưng chờ lời gọi đang ghi xong. */
export async function findRoutinePermit(tx: Tx, p: { routineId: string; permitKey: string }): Promise<{ id: string; createdBy: string } | null> {
  const [r] = await tx.select({ id: routinePermit.id, createdBy: routinePermit.createdBy }).from(routinePermit)
    .where(and(eq(routinePermit.routineId, p.routineId), eq(routinePermit.permitKey, p.permitKey), isNull(routinePermit.suspendedAt))).for('share')
  return r ?? null
}

export async function touchRoutinePermit(tx: Tx, id: string, now: Date = new Date()): Promise<void> {
  await tx.update(routinePermit).set({ lastUsedAt: now }).where(eq(routinePermit.id, id))
}

export async function listRoutinePermits(tx: Tx, master: Buffer, routineId: string): Promise<Array<{ id: string; tool: string; label: string; createdBy: string; createdAt: Date; suspendedAt: Date | null; lastUsedAt: Date | null }>> {
  const rows = await tx.select().from(routinePermit).where(eq(routinePermit.routineId, routineId)).orderBy(asc(routinePermit.createdAt), asc(routinePermit.id))
  if (!rows.length) return []
  const key = await keyFor(tx, master, rows[0]!.spaceId)
  return rows.map((r) => ({ id: r.id, tool: r.tool, label: open(key, r.label, labelAad(r.id, r.spaceId)), createdBy: r.createdBy, createdAt: r.createdAt, suspendedAt: r.suspendedAt, lastUsedAt: r.lastUsedAt }))
}

export async function removeRoutinePermit(tx: Tx, id: string): Promise<boolean> {
  return (await tx.delete(routinePermit).where(eq(routinePermit.id, id)).returning({ id: routinePermit.id })).length > 0
}

/** `epoch`: bản chỉ dẫn người duyệt đã xem. Đã đổi nữa thì từ chối. */
export async function reapproveRoutinePermits(tx: Tx, p: { routineId: string; epoch: number; ids: string[]; userId: string }): Promise<number> {
  const [r] = await tx.select({ epoch: routine.permitEpoch }).from(routine).where(eq(routine.id, p.routineId)).for('update')
  if (!r || r.epoch !== p.epoch) throw new RoutineError('ROUTINE_CHANGED', 'Chỉ dẫn hoặc lịch vừa đổi: xem lại rồi duyệt')
  if (!p.ids.length) return 0
  return (await tx.update(routinePermit).set({ suspendedAt: null, createdBy: p.userId, createdAt: new Date() })
    .where(and(eq(routinePermit.routineId, p.routineId), inArray(routinePermit.id, p.ids), isNotNull(routinePermit.suspendedAt))).returning({ id: routinePermit.id })).length
}
