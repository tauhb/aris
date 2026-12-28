import { readChain } from './bot-models.ts'
import { addRunPrompt, readAllRunPrompts, replaceRunPrompt, type StoredPrompt } from './run-prompts.ts'
import type { DecisionSource } from './approvals.ts'
import { createHmac } from 'node:crypto'
import { and, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm'
import { approvalDecision, bot, run, runPrompt, thread } from './schema/app.ts'
import { aad, keyFor, recordDecision, readDecisionNote, setDecisionNote } from './approvals.ts'
import { open } from './crypto.ts'
import { CARD_TTL_MS } from './waiting-cards.ts'
import type { Tx } from './tenant.ts'

/** Đợt gián đoạn đã qua (có trả lời, chuyển sang đỗ kiểu khác, lượt xong): lần sau đếm lại, hạn 24 giờ tính lại. */
export const NO_OUTAGE = { outageSince: null, outageRetryAt: null, outageAttempts: 0, outageChain: null } as const

/** JSON có khoá sắp xếp: thứ tự trường model ghi ra không đổi hash. */
const canonical = (v: unknown): unknown => Array.isArray(v) ? v.map(canonical)
  : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, canonical(x)])) : v

/**
 * Dấu của một thao tác: HMAC-SHA256 bằng khoá space trên {tool, tham số chuẩn hoá, tóm tắt, khoá luật}.
 * HMAC chứ không phải SHA trần, vì tham số đoán được còn tóm tắt trong DB đang được mã hoá.
 * Có tóm tắt nên quyền chỉ dùng được khi thẻ sẽ hiện lại y như thứ người đã thấy.
 */
export async function actionHash(tx: Tx, master: Buffer, p: { spaceId: string; tool: string; args: unknown; summary: string; ruleKey?: string }): Promise<string> {
  const key = await keyFor(tx, master, p.spaceId)
  return createHmac('sha256', key).update(JSON.stringify(['action:v1', p.tool, canonical(p.args), p.summary, p.ruleKey ?? null])).digest('hex')
}

/**
 * Bot gọi lại thao tác đã được duyệt trên thẻ đỗ: tiêu một quyền khớp (run, tool, hash) và ghi quyết định `allow` cho lời gọi mới.
 * Chỉ tiêu được quyền của thẻ ĐÃ ĐỖ (`parked_at`) và còn trong 24 giờ: duyệt nóng để lại `allow` không có `parked_at`
 * mà lệnh có thể đang chạy dở khi runtime chết, nên không bao giờ là quyền chạy lần hai.
 * Hai lời gọi cùng lúc: `FOR UPDATE SKIP LOCKED` cho đúng một bên nhận. Lời gọi đã có quyết định thì ném lỗi, cả transaction hoàn lại và quyền còn nguyên.
 */
export async function claimPermit(tx: Tx, master: Buffer, p: { spaceId: string; botId: string; runId: string; toolCallId: string; tool: string; hash: string; now?: Date }): Promise<boolean> {
  const now = p.now ?? new Date()
  const cutoff = new Date(now.getTime() - CARD_TTL_MS)
  const res = await tx.execute<{ id: string; summary: string; decided_by: string | null; decided_at: Date | null }>(sql`
    UPDATE approval_decision SET applied_at = ${now}
    WHERE id = (SELECT id FROM approval_decision
                WHERE run_id = ${p.runId} AND bot_id = ${p.botId} AND tool = ${p.tool} AND action_hash = ${p.hash}
                  AND verdict = 'allow' AND parked_at IS NOT NULL AND applied_at IS NULL AND decided_at > ${cutoff}
                ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED)
    RETURNING id, summary, decided_by, decided_at`)
  const row = res.rows[0]
  if (!row) return false
  const key = await keyFor(tx, master, p.spaceId)
  const r = await recordDecision(tx, master, {
    spaceId: p.spaceId, botId: p.botId, runId: p.runId, toolCallId: p.toolCallId, tool: p.tool,
    summary: open(key, row.summary, aad(row.id, p.spaceId)), verdict: 'allow', source: 'user', decidedBy: row.decided_by, decidedAt: row.decided_at ? new Date(row.decided_at) : null,
  })
  if (r.existing) throw new Error('lời gọi đã có quyết định, không tiêu quyền')
  // Người gốc và ghi chú đi theo quyền, để kết quả sau khi nối lại còn đủ (ghi chú niêm lại vì AAD theo id).
  const [old] = await tx.select({ decidedFor: approvalDecision.decidedFor }).from(approvalDecision).where(eq(approvalDecision.id, row.id))
  if (old?.decidedFor) await tx.update(approvalDecision).set({ decidedFor: old.decidedFor }).where(eq(approvalDecision.id, r.id))
  const note = await readDecisionNote(tx, master, row.id)
  if (note) await setDecisionNote(tx, master, { id: r.id, note })
  return true
}

/**
 * Lượt có thao tác người đã duyệt nóng (chưa từng đỗ): lệnh có thể đang chạy dở khi runtime chết, không rõ đã xong chưa.
 * Không phân biệt được lệnh đã xong từ trước trong lượt, nên nghiêng về báo "không rõ".
 */
export async function hasHotApproval(tx: Tx, runId: string): Promise<boolean> {
  const r = await tx.execute<{ id: string }>(sql`
    SELECT id FROM approval_decision WHERE run_id = ${runId} AND verdict = 'allow' AND source = 'user' AND parked_at IS NULL LIMIT 1`)
  return r.rows.length > 0
}

/**
 * Lượt còn chạy trong space đang đứng ở một thẻ nối lại được (đã đăng lên chat, chưa ai bấm): tắt runner lúc này thì đỗ được.
 * `since`: lúc thẻ còn chờ lâu nhất được hỏi.
 */
export async function runsAwaitingResumableCard(tx: Tx, spaceId: string): Promise<Array<{ runId: string; since: Date }>> {
  const r = await tx.execute<{ run_id: string; since: Date | string }>(sql`
    SELECT d.run_id, min(d.created_at) AS since FROM approval_decision d JOIN run r ON r.id = d.run_id
    WHERE r.space_id = ${spaceId} AND r.status IN ('running', 'queued') AND d.verdict = 'ask' AND d.resumable AND d.parked_at IS NULL AND d.card_message_id IS NOT NULL
    GROUP BY d.run_id`)
  return r.rows.map((x) => ({ runId: x.run_id, since: new Date(x.since) }))
}

/**
 * Lượt mất runtime hoặc runner khi đang chờ duyệt: đỗ lượt thay vì đánh lỗi.
 * Đỗ được khi lượt còn chạy và có ít nhất một thẻ `ask` có thể nối lại và đã đăng lên chat (vừa đỗ), hoặc đã có quyền đã duyệt đỗ trước đó mà chưa dùng.
 * Lượt có tin người nhắn chen chưa giao (`steerParkedRun`) cũng đỗ, để mang tin đó đi tiếp.
 * Không có gì để nối lại, hay người đã bấm Dừng (`markRunStopped`), thì trả false và không đụng gì: nơi gọi kết thúc lượt như cũ.
 */
export async function parkRun(tx: Tx, p: { runId: string; now?: Date }): Promise<boolean> {
  const now = p.now ?? new Date()
  const locked = await tx.execute<{ status: string; end_reason: string | null }>(sql`SELECT status, end_reason FROM run WHERE id = ${p.runId} FOR UPDATE`)
  const status = locked.rows[0]?.status
  if (locked.rows[0]?.end_reason === STOPPED) return false
  if (status !== 'running' && status !== 'queued' && status !== 'waiting') return false
  const fresh = await tx.execute<{ id: string }>(sql`
    UPDATE approval_decision SET parked_at = ${now}
    WHERE run_id = ${p.runId} AND verdict = 'ask' AND resumable AND parked_at IS NULL AND card_message_id IS NOT NULL RETURNING id`)
  if (!fresh.rows.length) {
    const kept = await tx.execute<{ id: string }>(sql`
      SELECT id FROM approval_decision
      WHERE run_id = ${p.runId} AND parked_at IS NOT NULL AND applied_at IS NULL AND verdict IN ('ask', 'allow') LIMIT 1`)
    if (!kept.rows.length && !(await steered(tx, p.runId))) return false
  }
  await tx.execute(sql`UPDATE run SET status = 'parked', park_reason = 'approval', parked_since = COALESCE(parked_since, ${now}),
    outage_since = NULL, outage_retry_at = NULL, outage_attempts = 0, outage_chain = NULL WHERE id = ${p.runId}`)
  return true
}

/** `run.end_reason` của lượt còn mở mà người đã bấm Dừng: còn sau khi runtime chết, để lượt không được gửi, đỗ hay nối lại nữa. */
export const STOPPED = 'stopped'

/**
 * Người bấm Dừng ở một phiên: đánh dấu lượt còn mở của phiên đó, ở trạng thái nào cũng vậy (lượt có thể đổi trạng thái ngay sau đó).
 * Không có `runIds` thì chỉ lượt đang chạy và lượt từng đỗ: lượt chờ chưa chạy lần nào là việc chưa bắt đầu của chỗ khác.
 */
export async function markRunStopped(tx: Tx, p: { threadId: string; botId: string; /** Mốc của lần Dừng: chỉ đánh dấu các lượt này. */ runIds?: string[] }): Promise<void> {
  if (p.runIds && !p.runIds.length) return
  await tx.update(run).set({ endReason: STOPPED }).where(and(eq(run.threadId, p.threadId), eq(run.botId, p.botId), isNull(run.endReason), inArray(run.status, ['waiting', 'queued', 'running', 'parked']),
    p.runIds ? inArray(run.id, p.runIds) : sql`(${run.status} in ('running', 'parked') or ${run.parkedMs} > 0)`))
}

export type ParkReason = 'approval' | 'budget' | 'model_outage'
/** Lượt do hệ thống đỗ và vòng quét đánh thức (không chờ người duyệt). */
export const SWEPT_REASONS = ['budget', 'model_outage'] as const
export const sweptPark = (reason: string | null | undefined) => (SWEPT_REASONS as readonly string[]).includes(reason ?? '')
/** Lượt chờ ngân sách quá ngần này thì huỷ. */
export const BUDGET_PARK_TTL_MS = 7 * 24 * 60 * 60_000

/**
 * Lượt hết ngân sách: đỗ cùng lời sẽ gửi tiếp, trong một giao dịch. Còn thẻ duyệt chưa có kết quả thì không đỗ (lượt đi đường chờ duyệt).
 * Hạn tính từ lần đỗ đầu, giữ qua các lần đỗ lại.
 */
export async function parkRunForBudget(tx: Tx, master: Buffer, p: { runId: string; prompt: StoredPrompt; now?: Date }): Promise<{ parked: boolean; expiresAt: Date; /** Người đã bấm Dừng trong lúc đỗ. */ stopped?: true }> {
  const now = p.now ?? new Date()
  const [r] = await tx.select({ endReason: run.endReason, status: run.status, orgId: run.orgId, spaceId: run.spaceId, expiresAt: run.parkExpiresAt }).from(run).where(eq(run.id, p.runId)).for('update')
  const expiresAt = r?.expiresAt ?? new Date(now.getTime() + BUDGET_PARK_TTL_MS)
  const stopped = r?.endReason === STOPPED ? { stopped: true as const } : {}
  if (!r || !['queued', 'waiting', 'running'].includes(r.status)) return { parked: false, expiresAt, ...stopped }
  const open = await tx.execute<{ id: string }>(sql`SELECT id FROM approval_decision WHERE run_id = ${p.runId} AND verdict = 'ask' LIMIT 1`)
  if (open.rows.length) return { parked: false, expiresAt, ...stopped }
  await tx.update(run).set({ status: 'parked', parkReason: 'budget', parkedSince: sql`COALESCE(${run.parkedSince}, ${now.toISOString()}::timestamptz)`, parkExpiresAt: expiresAt, ...NO_OUTAGE }).where(eq(run.id, p.runId))
  await replaceRunPrompt(tx, master, { runId: p.runId, orgId: r.orgId, spaceId: r.spaceId, prompt: p.prompt })
  return { parked: true, expiresAt, ...stopped }
}

/** Mọi model gián đoạn: thử lại sau các khoảng này, khoảng cuối lặp lại; quá hạn kể từ lần đỗ đầu thì thôi. */
export const OUTAGE_DELAYS_MS = [2, 15, 30, 60].map((m) => m * 60_000)
export const OUTAGE_PARK_TTL_MS = 24 * 60 * 60_000

/** Dấu chuỗi model hiện tại của bot: khác lúc đỗ thì thử lại ngay. */
export async function chainSignature(tx: Pick<Tx, 'select'>, botId: string): Promise<string> {
  return JSON.stringify((await readChain(tx, botId)).map((c) => [c.credentialId, c.modelId]))
}

/**
 * Mọi model lỗi tạm thời: đỗ lượt cùng lời sẽ gửi tiếp. `jitter` (0..1) làm lệch giờ tối đa 10% để nhiều lượt không thức cùng lúc.
 * `expired`: đã quá 24 giờ từ lần đỗ đầu nên không đỗ nữa. Còn thẻ duyệt chưa có kết quả thì không đỗ.
 */
export async function parkRunForOutage(tx: Tx, master: Buffer, p: { runId: string; prompt: StoredPrompt; now?: Date; jitter?: number; /** Giờ sớm nhất nhà cung cấp cho biết sẽ mở lại. */ notBefore?: Date }): Promise<{ parked: boolean; expired?: true; /** Người đã bấm Dừng. */ stopped?: true; retryAt: Date; expiresAt: Date; cardId: string | null }> {
  const now = p.now ?? new Date()
  const [r] = await tx.select({ endReason: run.endReason, status: run.status, orgId: run.orgId, spaceId: run.spaceId, botId: run.botId, since: run.outageSince, attempts: run.outageAttempts, cardId: run.outageCardId })
    .from(run).where(eq(run.id, p.runId)).for('update')
  const since = r?.since ?? now
  const expiresAt = new Date(since.getTime() + OUTAGE_PARK_TTL_MS)
  const delay = OUTAGE_DELAYS_MS[Math.min(r?.attempts ?? 0, OUTAGE_DELAYS_MS.length - 1)]!
  const step = new Date(now.getTime() + Math.round(delay * (1 + (p.jitter ?? Math.random()) * 0.1)))
  // Giờ reset vượt hạn thì vẫn thử theo nấc thường, kẻo lượt nằm chờ tới lúc hết hạn mà không thử lần nào.
  const retryAt = p.notBefore && p.notBefore > step && p.notBefore < expiresAt ? p.notBefore : step
  const out = { retryAt, expiresAt, cardId: r?.cardId ?? null, ...(r?.endReason === STOPPED ? { stopped: true as const } : {}) }
  if (!r || !['queued', 'waiting', 'running'].includes(r.status)) return { parked: false, ...out }
  if (now >= expiresAt) return { parked: false, expired: true, ...out }
  const open = await tx.execute<{ id: string }>(sql`SELECT id FROM approval_decision WHERE run_id = ${p.runId} AND verdict = 'ask' LIMIT 1`)
  if (open.rows.length) return { parked: false, ...out }
  await tx.update(run).set({
    status: 'parked', parkReason: 'model_outage', parkedSince: sql`COALESCE(${run.parkedSince}, ${now.toISOString()}::timestamptz)`,
    outageSince: since, outageRetryAt: retryAt, outageAttempts: r.attempts + 1, outageChain: await chainSignature(tx, r.botId),
  }).where(eq(run.id, p.runId))
  await replaceRunPrompt(tx, master, { runId: p.runId, orgId: r.orgId, spaceId: r.spaceId, prompt: p.prompt })
  return { parked: true, ...out }
}

/** Phần SET khi lượt rời `parked`: cộng khoảng vừa đỗ vào `parked_ms`. */
const unpark = (now: Date) => sql`parked_ms = parked_ms + GREATEST(0, COALESCE(EXTRACT(EPOCH FROM (${now}::timestamptz - parked_since)) * 1000, 0))::bigint, parked_since = NULL`

/**
 * Ghi kết quả cho thẻ đỗ. Điều kiện `verdict = 'ask' AND parked_at IS NOT NULL` nên hai người bấm cùng lúc chỉ một người ghi được.
 * Thẻ duyệt nóng (chưa đỗ) không đi đường này. False nếu thẻ đã có kết quả.
 */
export async function settleParked(tx: Tx, p: { id: string; verdict: 'allow' | 'deny'; source: 'user' | 'timeout' | 'cancelled'; decidedBy: string | null; now?: Date }): Promise<boolean> {
  const now = p.now ?? new Date()
  // Khoá lượt trước, thẻ sau: cùng thứ tự với `dropParkedRuns`, để bấm thẻ và nhắn tin cùng lúc không khoá chéo nhau.
  await tx.execute(sql`SELECT id FROM run WHERE id = (SELECT run_id FROM approval_decision WHERE id = ${p.id}) FOR UPDATE`)
  const r = await tx.execute<{ id: string }>(sql`
    UPDATE approval_decision SET verdict = ${p.verdict}, source = ${p.source}, decided_by = ${p.decidedBy}, decided_at = ${now}
    WHERE id = ${p.id} AND verdict = 'ask' AND parked_at IS NOT NULL RETURNING id`)
  return r.rows.length > 0
}

export type SettleOutcome = 'won' | 'lost' | 'parked' | 'missing'

/**
 * Ghi kết quả cho thẻ nóng. Điều kiện `verdict = 'ask'` nên hai người bấm, hay bấm và hết hạn, chỉ một bên ghi được.
 * 'parked': lượt vừa đỗ, đi đường thẻ đỗ. 'missing': lời gọi không có lượt trong DB nên không có dòng quyết định.
 */
export async function settleLive(tx: Tx, p: { id: string; verdict: 'allow' | 'deny'; source: DecisionSource; decidedBy: string | null; now?: Date }): Promise<SettleOutcome> {
  const now = p.now ?? new Date()
  await tx.execute(sql`SELECT id FROM run WHERE id = (SELECT run_id FROM approval_decision WHERE id = ${p.id}) FOR UPDATE`)
  const r = await tx.execute<{ id: string }>(sql`
    UPDATE approval_decision SET verdict = ${p.verdict}, source = ${p.source}, decided_by = ${p.decidedBy}, decided_at = ${now}
    WHERE id = ${p.id} AND verdict = 'ask' AND parked_at IS NULL RETURNING id`)
  if (r.rows.length) return 'won'
  const left = await tx.execute<{ verdict: string }>(sql`SELECT verdict FROM approval_decision WHERE id = ${p.id}`)
  return !left.rows.length ? 'missing' : left.rows[0]!.verdict === 'ask' ? 'parked' : 'lost'
}

/**
 * Gọi sau `settleParked`, cùng transaction. Khoá dòng `run`, nên với mỗi lượt đúng một lời gọi nhận 'resume' hay 'closed'.
 * - 'pending': còn thẻ đỗ chưa có kết quả, hoặc lượt không còn `parked`.
 * - 'resume': mọi thẻ đã có kết quả và có ít nhất một quyền chưa dùng, hoặc người đã nhắn chen (nơi gọi bỏ thẻ và quyền còn lại, `dropRunApprovals`); lượt chuyển sang `waiting` để nối lại, giờ của lượt tính lại (thời gian chờ người không phải lượt quá giờ).
 * - 'closed': không còn quyền nào (từ chối hết, hết hạn); lượt chuyển sang `cancelled`, nơi gọi kết thúc lượt cho đủ sự kiện.
 */
export async function advanceParkedRun(tx: Tx, runId: string, now: Date = new Date()): Promise<'resume' | 'closed' | 'pending'> {
  const locked = await tx.execute<{ status: string; park_reason: string | null; end_reason: string | null }>(sql`SELECT status, park_reason, end_reason FROM run WHERE id = ${runId} FOR UPDATE`)
  // Đã bấm Dừng: không nối lại, dù thẻ vừa được duyệt.
  if (locked.rows[0]?.status === 'parked' && locked.rows[0].end_reason === STOPPED) {
    await dropRunApprovals(tx, runId, now)
    await tx.execute(sql`UPDATE run SET status = 'cancelled', ended_at = ${now}, ${unpark(now)} WHERE id = ${runId}`)
    return 'closed'
  }
  // Lượt chờ tiền hay chờ model chỉ vòng quét đánh thức.
  if (locked.rows[0]?.status !== 'parked' || sweptPark(locked.rows[0].park_reason)) return 'pending'
  const open = await tx.execute<{ id: string }>(sql`SELECT id FROM approval_decision WHERE run_id = ${runId} AND verdict = 'ask' AND parked_at IS NOT NULL LIMIT 1`)
  const said = await steered(tx, runId)
  if (open.rows.length && !said) return 'pending'
  const permits = await tx.execute<{ id: string }>(sql`SELECT id FROM approval_decision WHERE run_id = ${runId} AND verdict = 'allow' AND parked_at IS NOT NULL AND applied_at IS NULL LIMIT 1`)
  if (permits.rows.length || said) {
    await tx.execute(sql`UPDATE run SET status = 'waiting', started_at = NULL, ${unpark(now)} WHERE id = ${runId}`)
    return 'resume'
  }
  await tx.execute(sql`UPDATE run SET status = 'cancelled', ended_at = ${now}, ${unpark(now)} WHERE id = ${runId}`)
  return 'closed'
}

/**
 * Tin mới hay Dừng ở một phiên: đóng mọi lượt đỗ của phiên trong một transaction. Bỏ cả thẻ đang chờ lẫn quyền đã duyệt mà chưa dùng, nên lượt không thể tự nối lại.
 * `keepSteered`: chừa lượt còn mang tin người nhắn chen chưa giao, tin mới tới sau không được làm mất tin đó.
 * Trả mỗi lượt đã đóng kèm tin của các thẻ còn chờ.
 */
export async function dropParkedRuns(tx: Tx, p: { threadId: string; botId: string; reasons: ParkReason[]; keepSteered?: boolean; keep?: ReadonlySet<string>; now?: Date }): Promise<Array<{ runId: string; cards: string[] }>> {
  const now = p.now ?? new Date()
  const runs = await tx.execute<{ id: string }>(sql`SELECT id FROM run WHERE thread_id = ${p.threadId} AND bot_id = ${p.botId} AND status = 'parked' AND COALESCE(park_reason, 'approval') IN ${p.reasons} ORDER BY id FOR UPDATE`)
  const out: Array<{ runId: string; cards: string[] }> = []
  for (const { id } of runs.rows) {
    if (p.keep?.has(id) || (p.keepSteered && await steered(tx, id))) continue
    const cards = await dropRunApprovals(tx, id, now)
    await tx.execute(sql`UPDATE run SET status = 'cancelled', ended_at = ${now}, end_reason = CASE WHEN park_reason = 'budget' THEN 'budget_exceeded' ELSE end_reason END, ${unpark(now)} WHERE id = ${id}`)
    out.push({ runId: id, cards })
  }
  return out
}

/** Bỏ thẻ đỗ đang chờ và quyền đã duyệt mà chưa dùng của một lượt. Trả tin của các thẻ còn chờ. */
export async function dropRunApprovals(tx: Tx, runId: string, now: Date = new Date()): Promise<string[]> {
  const cards = await tx.execute<{ card_message_id: string | null }>(sql`
    UPDATE approval_decision SET verdict = 'deny', source = 'cancelled', decided_by = NULL, decided_at = ${now}
    WHERE run_id = ${runId} AND verdict = 'ask' AND parked_at IS NOT NULL RETURNING card_message_id`)
  await tx.execute(sql`
    UPDATE approval_decision SET verdict = 'deny', source = 'cancelled', reported_at = NULL
    WHERE run_id = ${runId} AND verdict = 'allow' AND parked_at IS NOT NULL AND applied_at IS NULL`)
  return cards.rows.flatMap((c) => (c.card_message_id ? [c.card_message_id] : []))
}

/** Lượt từng đỗ chờ duyệt còn lời người nhắn chen chưa giao. Lời của lượt này trong `run_prompt` chỉ bị xoá khi bot đã đọc, nên còn dòng nào là tin đó chưa tới bot. */
export async function steered(tx: Tx, runId: string): Promise<boolean> {
  const r = await tx.execute<{ x: number }>(sql`
    SELECT 1 AS x FROM run WHERE id = ${runId} AND COALESCE(park_reason, 'approval') = 'approval' AND EXISTS (SELECT 1 FROM run_prompt WHERE run_id = ${runId}) AND EXISTS (SELECT 1 FROM approval_decision WHERE run_id = ${runId} AND parked_at IS NOT NULL)`)
  return r.rows.length > 0
}

/**
 * Người nhắn chen vào lượt từng đỗ chờ duyệt: như tin mới ở phiên có lượt đỗ (`dropParkedRuns`), nhưng tin đã gắn với chính lượt này
 * nên lượt sống tiếp để mang tin. Trong một giao dịch: bỏ thẻ và quyền chưa dùng, giữ tin trong `run_prompt` để runtime chết lúc nào tin cũng còn.
 * `lost`: runner của lượt đang mất, nên thẻ còn chờ trong runner đó cũng bị đóng. Runner còn tốt thì chỉ nhận lượt `running` còn quyền chưa dùng.
 * null: lượt không có gì để nối lại, đã bị Dừng hay đã kết thúc; không đụng gì. Trả tin của các thẻ vừa đóng id của lời đã lưu, và lượt có đang chạy trong runner không.
 */
export async function steerParkedRun(tx: Tx, master: Buffer, p: { runId: string; prompt: StoredPrompt; lost: boolean; now?: Date }): Promise<{ cards: string[]; savedId: string; running: boolean } | null> {
  const now = p.now ?? new Date()
  const [r] = await tx.select({ status: run.status, reason: run.parkReason, endReason: run.endReason, orgId: run.orgId, spaceId: run.spaceId }).from(run).where(eq(run.id, p.runId)).for('update')
  if (!r || sweptPark(r.reason) || r.endReason === STOPPED) return null
  const live = r.status === 'running'
  if (!live && !['parked', 'waiting', 'queued'].includes(r.status)) return null
  const held = await tx.execute<{ id: string }>(live
    ? sql`SELECT id FROM approval_decision WHERE run_id = ${p.runId} AND ((${p.lost} AND verdict = 'ask' AND resumable AND card_message_id IS NOT NULL) OR (verdict = 'allow' AND parked_at IS NOT NULL AND applied_at IS NULL)) LIMIT 1`
    : sql`SELECT id FROM approval_decision WHERE run_id = ${p.runId} AND parked_at IS NOT NULL LIMIT 1`)
  if (!held.rows.length && !(await steered(tx, p.runId))) return null
  // Thẻ còn chờ trong runner đang mất: đóng như thẻ đỗ, vì lượt sẽ không quay lại nó.
  if (live && p.lost) await tx.execute(sql`UPDATE approval_decision SET parked_at = ${now} WHERE run_id = ${p.runId} AND verdict = 'ask' AND resumable AND parked_at IS NULL AND card_message_id IS NOT NULL`)
  const cards = await dropRunApprovals(tx, p.runId, now)
  const savedId = await addRunPrompt(tx, master, { runId: p.runId, orgId: r.orgId, spaceId: r.spaceId, prompt: p.prompt })
  return { cards, savedId, running: live }
}

/** Tin người nhắn chen mà lượt từng đỗ đang mang, kèm tên tool của thao tác không được chạy. Đọc được nhiều lần cho tới khi lượt chạy. null: không có. */
export async function steeredPrompt(tx: Tx, master: Buffer, runId: string): Promise<{ prompt: StoredPrompt; savedIds: string[]; denied: string[] } | null> {
  if (!(await steered(tx, runId))) return null
  const ids = await tx.select({ id: runPrompt.id }).from(runPrompt).where(eq(runPrompt.runId, runId))
  const prompt = await readAllRunPrompts(tx, master, runId)
  if (!prompt) return null
  const d = await tx.execute<{ tool: string }>(sql`
    SELECT DISTINCT tool FROM approval_decision WHERE run_id = ${runId} AND parked_at IS NOT NULL AND verdict = 'deny' AND reported_at IS NULL`)
  return { prompt, savedIds: ids.map((x) => x.id), denied: d.rows.map((x) => x.tool) }
}

/**
 * Điều kiện cho các đường gửi lại lời giao gốc lúc khởi động (việc giao, nhóm, routine, workflow): bỏ lượt từng đỗ.
 * Lượt đó đã chạy một phần và do `resumableRuns` nối lại; gửi lại lời giao gốc là làm việc lần hai.
 */
export const neverParked = () => sql`coalesce(${run.parkReason}, 'approval') = 'approval' and not exists (select 1 from approval_decision d where d.run_id = ${run.id} and d.parked_at is not null)`

/** Lượt từng đỗ có quyền đã duyệt chưa dùng và không còn thẻ chờ, hay còn lời người nhắn chen chưa giao (`steerParkedRun`): cần mở lại (runtime hay runner chết sau khi người duyệt, trước khi bot gọi lại; `queued` là lượt tiếp nối đã rời hàng mà chưa chạy). */
export async function resumableRuns(tx: Tx): Promise<string[]> {
  const r = await tx.execute<{ id: string }>(sql`
    SELECT r.id FROM run r
    WHERE r.status IN ('parked', 'waiting', 'queued') AND COALESCE(r.park_reason, 'approval') = 'approval'
      AND ((EXISTS (SELECT 1 FROM approval_decision d WHERE d.run_id = r.id AND d.verdict = 'allow' AND d.parked_at IS NOT NULL AND d.applied_at IS NULL)
          AND NOT EXISTS (SELECT 1 FROM approval_decision d WHERE d.run_id = r.id AND d.verdict = 'ask' AND d.parked_at IS NOT NULL))
        OR (EXISTS (SELECT 1 FROM run_prompt p WHERE p.run_id = r.id) AND EXISTS (SELECT 1 FROM approval_decision d WHERE d.run_id = r.id AND d.parked_at IS NOT NULL)))`)
  return r.rows.map((x) => x.id)
}

/** Tên tool của các quyết định đỗ chưa báo cho bot: đã duyệt (quyền chưa dùng, luôn kể lại vì lượt tiếp nối trước có thể đã chết trước khi bot gọi) và không được duyệt (báo một lần). `reported_at` đặt khi báo. */
export async function takeParkedOutcome(tx: Tx, runId: string, now: Date = new Date()): Promise<{ allowed: string[]; denied: string[] }> {
  const r = await tx.execute<{ tool: string; verdict: string }>(sql`
    UPDATE approval_decision SET reported_at = ${now}
    WHERE run_id = ${runId} AND parked_at IS NOT NULL AND ((verdict = 'allow' AND applied_at IS NULL) OR (verdict = 'deny' AND reported_at IS NULL))
    RETURNING tool, verdict`)
  const uniq = (v: string) => [...new Set(r.rows.filter((x) => x.verdict === v).map((x) => x.tool))]
  return { allowed: uniq('allow'), denied: uniq('deny') }
}

/** Quyết định từ chối của thẻ đỗ mà lượt đã bị đóng, bot chưa được báo: nạp lại ghi chú sau khi khởi động. */
export async function unreportedDenials(tx: Tx): Promise<Array<{ runId: string; tool: string }>> {
  const r = await tx.execute<{ run_id: string; tool: string }>(sql`
    SELECT d.run_id, d.tool FROM approval_decision d JOIN run r ON r.id = d.run_id
    WHERE d.verdict = 'deny' AND d.parked_at IS NOT NULL AND d.reported_at IS NULL AND r.status = 'cancelled'`)
  return r.rows.map((x) => ({ runId: x.run_id, tool: x.tool }))
}

/** Đánh dấu đã báo cho bot các quyết định từ chối của lượt đã đóng. */
export async function markDenialsReported(tx: Tx, runId: string, now: Date = new Date()): Promise<void> {
  await tx.execute(sql`UPDATE approval_decision SET reported_at = ${now} WHERE run_id = ${runId} AND verdict = 'deny' AND parked_at IS NOT NULL AND reported_at IS NULL`)
}

/** Thẻ đỗ đang chờ người, đủ để dựng lại người được duyệt và phiên của lượt. Tóm tắt đã giải mã. */
export interface ParkedDecision {
  id: string; runId: string; botId: string; spaceId: string; orgId: string; tool: string; summary: string; cardMessageId: string | null
  /** Cột dựng khoá phiên (sessionOfThread). */
  threadId: string; threadKind: string; threadUserId: string | null; ownerId: string; runStatus: string
}

/** Đọc thẻ đỗ chưa có kết quả; null nếu không có hoặc đã có người bấm. */
export async function parkedDecision(tx: Tx, master: Buffer, id: string): Promise<ParkedDecision | null> {
  const [r] = await tx.select({
    id: approvalDecision.id, runId: approvalDecision.runId, botId: approvalDecision.botId, spaceId: approvalDecision.spaceId, orgId: approvalDecision.orgId,
    tool: approvalDecision.tool, summary: approvalDecision.summary, cardMessageId: approvalDecision.cardMessageId,
    threadId: run.threadId, threadKind: thread.kind, threadUserId: thread.userId, ownerId: bot.ownerId, runStatus: run.status,
  }).from(approvalDecision).innerJoin(run, eq(run.id, approvalDecision.runId)).innerJoin(thread, eq(thread.id, run.threadId)).innerJoin(bot, eq(bot.id, approvalDecision.botId))
    .where(and(eq(approvalDecision.id, id), eq(approvalDecision.verdict, 'ask'), isNotNull(approvalDecision.parkedAt)))
  if (!r) return null
  const key = await keyFor(tx, master, r.spaceId)
  return { ...r, summary: open(key, r.summary, aad(r.id, r.spaceId)) }
}

/**
 * Lời gọi gốc của thẻ đỗ được phát lại sau khi duyệt: đổi quyền thành quyết định duyệt thường của chính lời gọi đó, một lần.
 * Sau đó không lời gọi nào khác dùng được quyền này, và mất runtime giữa chừng thì lượt báo "không rõ" như duyệt nóng. False nếu quyền đã dùng hoặc quá 24 giờ.
 */
export async function claimOwnPermit(tx: Tx, id: string, now: Date = new Date()): Promise<boolean> {
  const r = await tx.execute<{ id: string }>(sql`
    UPDATE approval_decision SET parked_at = NULL, action_hash = NULL
    WHERE id = ${id} AND verdict = 'allow' AND parked_at IS NOT NULL AND applied_at IS NULL AND decided_at > ${new Date(now.getTime() - CARD_TTL_MS)} RETURNING id`)
  return r.rows.length > 0
}
