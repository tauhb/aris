import { and, desc, eq, inArray, isNull, lt, lte, or, sql, type SQL } from 'drizzle-orm'
import { open, seal, unwrapSpaceKey } from './crypto.ts'
import { user } from './schema/auth.ts'
import { approvalDecision, approvalRule, bot, space, spaceKey } from './schema/app.ts'
import type { Db } from './client.ts'
import type { Tx } from './tenant.ts'

export type Mode = 'ask' | 'risky' | 'auto' | 'never'
/** Số lớn hơn là chặt hơn. */
export const MODE_ORDER: Record<Mode, number> = { ask: 3, risky: 2, auto: 1, never: 0 }
export type RuleEffect = 'allow' | 'block'
export interface Rule { id: string; spaceId: string; botId: string | null; effect: RuleEffect; tool: string; pattern: string | null; createdBy: string; createdAt: Date }
export type Delegation = 'never' | 'critical' | 'normal'
export type DecisionVerdict = 'allow' | 'deny' | 'ask'
export type DecisionSource = 'rule' | 'mode' | 'auto' | 'user' | 'taint' | 'shell_guard' | 'timeout' | 'cancelled' | 'permit'
export interface Decision {
  id: string; spaceId: string; botId: string; runId: string; toolCallId: string; tool: string; summary: string
  verdict: DecisionVerdict; source: DecisionSource; reason: string | null; cardMessageId: string | null; decidedBy: string | null
  createdAt: Date; decidedAt: Date | null; appliedAt: Date | null; /** Thẻ từng đỗ: quyền chỉ dùng được một lần. */ parkedAt: Date | null
}

export const aad = (id: string, spaceId: string) => `approval_decision:${id}:${spaceId}`

/** Chế độ thật của bot: mức chặt hơn giữa bot và tối thiểu của space. */
export function effectiveMode(bot: Mode, spaceMin: Mode): Mode {
  return MODE_ORDER[spaceMin] > MODE_ORDER[bot] ? spaceMin : bot
}

/** Luật của bot cộng luật của cả space. */
export async function listRules(tx: Tx, p: { spaceId: string; botId: string }): Promise<Rule[]> {
  const r = approvalRule
  const rows = await tx.select().from(r).where(and(eq(r.spaceId, p.spaceId), or(eq(r.botId, p.botId), isNull(r.botId))))
  return rows.map((x) => ({ id: x.id, spaceId: x.spaceId, botId: x.botId, effect: x.effect as RuleEffect, tool: x.tool, pattern: x.pattern, createdBy: x.createdBy, createdAt: x.createdAt }))
}

export async function keyFor(tx: Tx, master: Buffer, spaceId: string): Promise<Buffer> {
  const [k] = await tx.select().from(spaceKey).where(eq(spaceKey.spaceId, spaceId))
  if (!k) throw new Error(`space ${spaceId} chưa có data key`)
  return unwrapSpaceKey(master, k.wrappedKey, spaceId)
}

/** Ghi quyết định; (runId, toolCallId) đã có thì giữ bản cũ và trả nó trong existing. */
export async function recordDecision(tx: Tx, master: Buffer, d: {
  spaceId: string; botId: string; runId: string; toolCallId: string; tool: string; summary: string
  verdict: DecisionVerdict; source: DecisionSource; reason?: string | null; cardMessageId?: string | null; decidedBy?: string | null; decidedAt?: Date | null
  /** Hash thao tác của thẻ hỏi (parked.ts) và thẻ đó có đỗ được không. */
  actionHash?: string | null; resumable?: boolean
  /** Thẻ chuyển cho người duyệt thay được không; không khai thì không. */
  delegation?: Delegation
  /** `request_approval` có nêu người: ai được bấm, và thẻ đã gửi cho họ chưa. */
  approverIds?: string[] | null; forwardedAt?: Date | null
  /** Khoá quyền routine (đã HMAC) và nhãn, cho nút "Luôn trong routine này". */
  permit?: { key: string; label: string } | null
}): Promise<{ id: string; existing?: Decision }> {
  const [sp] = await tx.select({ orgId: space.orgId }).from(space).where(eq(space.id, d.spaceId))
  if (!sp) throw new Error('không tìm thấy space')
  const key = await keyFor(tx, master, d.spaceId)
  const id = crypto.randomUUID()
  const done = await tx.insert(approvalDecision).values({
    id, orgId: sp.orgId, spaceId: d.spaceId, botId: d.botId, runId: d.runId, toolCallId: d.toolCallId, tool: d.tool,
    summary: seal(key, d.summary, aad(id, d.spaceId)), verdict: d.verdict, source: d.source,
    reason: d.reason == null ? null : seal(key, d.reason, aad(id, d.spaceId)),
    cardMessageId: d.cardMessageId ?? null, decidedBy: d.decidedBy ?? null, decidedAt: d.decidedAt ?? null,
    actionHash: d.actionHash ?? null, resumable: d.resumable ?? false, delegation: d.delegation ?? 'never', approverIds: d.approverIds ?? null, forwardedAt: d.forwardedAt ?? null,
    permitKey: d.permit?.key ?? null, permitLabel: d.permit ? seal(key, d.permit.label, `${aad(id, d.spaceId)}:permit`) : null,
  }).onConflictDoNothing().returning({ id: approvalDecision.id })
  if (done.length) return { id }
  const existing = await readDecision(tx, master, { runId: d.runId, toolCallId: d.toolCallId })
  if (!existing) throw new Error('không ghi được quyết định duyệt')
  return { id: existing.id, existing }
}

/** Quyết định của một lời gọi tool, đã giải mã. */
export async function readDecision(tx: Tx, master: Buffer, p: { runId: string; toolCallId: string }): Promise<Decision | null> {
  const [x] = await tx.select().from(approvalDecision).where(and(eq(approvalDecision.runId, p.runId), eq(approvalDecision.toolCallId, p.toolCallId)))
  if (!x) return null
  const k = await keyFor(tx, master, x.spaceId)
  return {
    id: x.id, spaceId: x.spaceId, botId: x.botId, runId: x.runId, toolCallId: x.toolCallId, tool: x.tool,
    summary: open(k, x.summary, aad(x.id, x.spaceId)), verdict: x.verdict as DecisionVerdict, source: x.source as DecisionSource,
    reason: x.reason == null ? null : open(k, x.reason, aad(x.id, x.spaceId)), cardMessageId: x.cardMessageId, decidedBy: x.decidedBy,
    createdAt: x.createdAt, decidedAt: x.decidedAt, appliedAt: x.appliedAt, parkedAt: x.parkedAt,
  }
}

/** Người sửa nội dung trên thẻ: quyết định phải mang đúng nội dung được duyệt. */
export async function setDecisionSummary(tx: Tx, master: Buffer, p: { id: string; summary: string }): Promise<void> {
  const [x] = await tx.select({ spaceId: approvalDecision.spaceId }).from(approvalDecision).where(eq(approvalDecision.id, p.id))
  if (!x) throw new Error('không tìm thấy quyết định duyệt')
  await tx.update(approvalDecision).set({ summary: seal(await keyFor(tx, master, x.spaceId), p.summary, aad(p.id, x.spaceId)) }).where(eq(approvalDecision.id, p.id))
}

/** Ghi lý do (mã hoá như lúc tạo): thẻ bị huỷ thì lời gọi lặp nhận đúng lý do đó. */
export async function setDecisionReason(tx: Tx, master: Buffer, p: { id: string; reason: string }): Promise<void> {
  const [x] = await tx.select({ spaceId: approvalDecision.spaceId }).from(approvalDecision).where(eq(approvalDecision.id, p.id))
  if (!x) throw new Error('không tìm thấy quyết định duyệt')
  await tx.update(approvalDecision).set({ reason: seal(await keyFor(tx, master, x.spaceId), p.reason, aad(p.id, x.spaceId)) }).where(eq(approvalDecision.id, p.id))
}

/** Đánh dấu đã áp dụng quyết định; false là đã có lời gọi khác áp dụng trước. Gọi cùng transaction với thay đổi. */
export async function claimDecisionApply(tx: Tx, id: string): Promise<boolean> {
  const done = await tx.update(approvalDecision).set({ appliedAt: new Date() }).where(and(eq(approvalDecision.id, id), isNull(approvalDecision.appliedAt))).returning({ id: approvalDecision.id })
  return done.length > 0
}

export interface DecisionRow extends Omit<Decision, 'parkedAt'> { botName: string; botMascot: string; decidedByName: string | null; /** Người được duyệt thay. */ decidedForName: string | null; hasNote: boolean; /** created_at đủ micro giây (UTC) cho cursor. */ cursorAt: string }

const UNREADABLE = 'Không đọc được nội dung'

/**
 * Nhật ký quyết định của một space, mới nhất trước (created_at desc, id desc), đi theo chỉ mục approval_decision_space_time_idx.
 * Luôn lọc space_id (cộng RLS khi gọi trong withTenant). `before.at` là `cursorAt` của dòng cuối trang trước: đủ micro giây,
 * vì Date của JS chỉ giữ mili giây, hai dòng cùng mili giây sẽ trùng hoặc sót.
 * Summary hay reason giải mã lỗi thì hiện "Không đọc được nội dung", các dòng khác vẫn trả.
 */
export async function listDecisions(tx: Tx, master: Buffer, p: { spaceId: string; botIds?: string[]; verdict?: DecisionVerdict; before?: { at: Date | string; id: string }; limit: number }): Promise<DecisionRow[]> {
  const d = approvalDecision
  const where: SQL[] = [eq(d.spaceId, p.spaceId)]
  if (p.botIds) where.push(p.botIds.length ? inArray(d.botId, p.botIds) : sql`false`)
  if (p.verdict) where.push(eq(d.verdict, p.verdict))
  if (p.before) {
    const b = typeof p.before.at === 'string' ? p.before.at : p.before.at.toISOString()
    // Điều kiện đơn trên created_at để chỉ mục (space_id, created_at desc) thu hẹp vùng quét; so hàng là khoá phân trang.
    where.push(lte(d.createdAt, sql`${b}::timestamptz`))
    where.push(sql`(${d.createdAt}, ${d.id}) < (${b}::timestamptz, ${p.before.id})`)
  }
  const rows = await tx.select({
    x: d, botName: bot.name, botMascot: bot.mascot, decidedByName: user.name,
    decidedForName: sql<string | null>`(select u.name from "user" u where u.id = ${d.decidedFor})`,
    cursorAt: sql<string>`to_char(${d.createdAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
  })
    .from(d).innerJoin(bot, eq(bot.id, d.botId)).leftJoin(user, eq(user.id, d.decidedBy))
    .where(and(...where)).orderBy(desc(d.createdAt), desc(d.id)).limit(p.limit)
  if (!rows.length) return []
  const k = await keyFor(tx, master, p.spaceId)
  const read = (text: string, x: { id: string; spaceId: string }) => {
    try { return open(k, text, aad(x.id, x.spaceId)) } catch { return UNREADABLE }
  }
  return rows.map(({ x, botName, botMascot, decidedByName, decidedForName, cursorAt }) => ({
    decidedForName: decidedForName ?? null, hasNote: x.note !== null,
    id: x.id, spaceId: x.spaceId, botId: x.botId, runId: x.runId, toolCallId: x.toolCallId, tool: x.tool, summary: read(x.summary, x),
    verdict: x.verdict as DecisionVerdict, source: x.source as DecisionSource, reason: x.reason == null ? null : read(x.reason, x), cardMessageId: x.cardMessageId, decidedBy: x.decidedBy,
    createdAt: x.createdAt, decidedAt: x.decidedAt, appliedAt: x.appliedAt, botName, botMascot, decidedByName: decidedByName ?? null, cursorAt,
  }))
}

/** Xoá quyết định cũ hơn mốc (runtime gọi mỗi giờ, giữ 90 ngày). Trả số dòng đã xoá. */
export async function pruneDecisions(db: Db, olderThan: Date): Promise<number> {
  const r = await db.delete(approvalDecision).where(lt(approvalDecision.createdAt, olderThan))
  return r.rowCount ?? 0
}

const noteAad = (id: string, spaceId: string) => `${aad(id, spaceId)}:note`

/** Ghi chú của người duyệt thẻ `request_approval`, mã hoá như tóm tắt. */
export async function setDecisionNote(tx: Tx, master: Buffer, p: { id: string; note: string }): Promise<void> {
  const [x] = await tx.select({ spaceId: approvalDecision.spaceId }).from(approvalDecision).where(eq(approvalDecision.id, p.id))
  if (!x) throw new Error('không tìm thấy quyết định duyệt')
  await tx.update(approvalDecision).set({ note: seal(await keyFor(tx, master, x.spaceId), p.note, noteAad(p.id, x.spaceId)) }).where(eq(approvalDecision.id, p.id))
}

export async function readDecisionNote(tx: Tx, master: Buffer, id: string): Promise<string | null> {
  const [x] = await tx.select({ spaceId: approvalDecision.spaceId, note: approvalDecision.note }).from(approvalDecision).where(eq(approvalDecision.id, id))
  return x?.note ? open(await keyFor(tx, master, x.spaceId), x.note, noteAad(id, x.spaceId)) : null
}

export async function readDecisionPermit(tx: Tx, master: Buffer, id: string): Promise<{ key: string; label: string; runId: string | null; tool: string } | null> {
  const [x] = await tx.select().from(approvalDecision).where(eq(approvalDecision.id, id))
  if (!x?.permitKey || !x.permitLabel) return null
  return { key: x.permitKey, label: open(await keyFor(tx, master, x.spaceId), x.permitLabel, `${aad(id, x.spaceId)}:permit`), runId: x.runId, tool: x.tool }
}
