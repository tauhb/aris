// NC20: vòng đời phiên "Cải thiện bot" (bảng bot_improvement) và gom đầu vào (đánh giá, lượt lỗi, lỗ hổng tri thức).
import { and, desc, eq, gte, inArray, sql, notInArray } from 'drizzle-orm'
import { IMPROVE_LIMITS, OPEN_IMPROVE, type ImproveHistoryItem as ImproveHistoryItemZ, type ImproveResult, type ImproveSelection as ImproveSelectionZ } from '@aris/contracts'
import { bot, botImprovement, botRating, message, run, thread } from './schema/app.ts'
import { open, seal } from './crypto.ts'
import { spaceKeyOf } from './memory.ts'
import { ensureBotVersion, type DbLike } from './bot-versions.ts'
import { listGapTopics } from './kb/gaps.ts'
import { channelAnswerAndQuestion, messageAnswerAndQuestion, messageText, ratingAad, ratingHiddenSql, userTextBefore } from './ratings.ts'
import type { Db } from './client.ts'
import { INSIGHT_THREAD_KINDS } from './threads.ts'

type ImproveSelection = typeof ImproveSelectionZ._output
type ImproveHistoryItem = typeof ImproveHistoryItemZ._output
type Status = (typeof OPEN_IMPROVE)[number] | 'applied' | 'discarded' | 'failed' | 'stale'

export class ImproveError extends Error {
  constructor(readonly code: 'OPEN_EXISTS' | 'NOT_FOUND' | 'BAD_STATE' | 'LIMIT', m: string) { super(m) }
}
export type ImproveInputs = {
  down: Array<{ id: string; question: string; answer: string; comment: string | null; surface: string; at: Date }>
  up: Array<{ id: string; question: string; answer: string }>
  failed: Array<{ id: string; question: string; error: string }>
  gaps: Array<{ id: string; title: string; questionCount: number; examples: string[] }>
}
export type ImproveRecord = {
  id: string; orgId: string; spaceId: string; botId: string; status: Status; attempt: number; baseVersion: number; windowDays: number; note: string
  testRunId: string | null; appliedVersion: number | null; error: string | null; costMicros: number; createdBy: string; createdAt: Date; updatedAt: Date
  inputs: ImproveInputs | null; result: ImproveResult | null; selection: ImproveSelection | null
}

export const improveAad = (id: string, field: 'inputs' | 'result' | 'selection', spaceId: string) => `bot_improvement:${id}:${field}:${spaceId}`
const OPEN = [...OPEN_IMPROVE]
const now = sql`now()`

/** Tạo phiên analyzing; base_version = ensureBotVersion. Còn phiên mở → OPEN_EXISTS (bắt lỗi unique của bot_improvement_open_uidx). */
export async function openImprovement(db: Db, master: Buffer, p: { botId: string; by: string }): Promise<{ id: string }> {
  const [b] = await db.select({ orgId: bot.orgId, spaceId: bot.spaceId }).from(bot).where(eq(bot.id, p.botId))
  if (!b) throw new ImproveError('NOT_FOUND', 'Không tìm thấy bot')
  if (await openImprovementOf(db, p.botId)) throw new ImproveError('OPEN_EXISTS', 'Bot đang có một đề xuất cải thiện chưa xong')
  const baseVersion = await ensureBotVersion(db, master, p.botId)
  const id = crypto.randomUUID()
  try {
    await db.insert(botImprovement).values({ id, orgId: b.orgId, spaceId: b.spaceId, botId: p.botId, baseVersion, windowDays: IMPROVE_LIMITS.windowDays, createdBy: p.by })
  } catch (e) {
    const code = (e as { code?: string; cause?: { code?: string } }).code ?? (e as { cause?: { code?: string } }).cause?.code
    if (code === '23505') throw new ImproveError('OPEN_EXISTS', 'Bot đang có một đề xuất cải thiện chưa xong')
    throw e
  }
  return { id }
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) : s)
/** Chuỗi ngắn từ cột run.error (jsonb): trường message nếu có, không thì JSON cắt 300 ký tự. */
function errorText(e: unknown): string {
  if (e && typeof e === 'object' && typeof (e as { message?: unknown }).message === 'string') return clip((e as { message: string }).message, 300)
  if (typeof e === 'string') return clip(e, 300)
  return clip(JSON.stringify(e ?? null), 300)
}

/** Gom đầu vào trong cửa sổ (§7.2), cắt theo IMPROVE_LIMITS; 👎 có nhận xét trước, mới trước. Câu hỏi = tin người dùng ngay trước (cùng cách ratingPrefill). */
export async function collectImproveInputs(db: Db, master: Buffer, p: { botId: string; since: Date }): Promise<ImproveInputs> {
  const [b] = await db.select({ orgId: bot.orgId, ownerId: bot.ownerId }).from(bot).where(eq(bot.id, p.botId))
  if (!b) throw new ImproveError('NOT_FOUND', 'Không tìm thấy bot')
  const L = IMPROVE_LIMITS
  const keys = new Map<string, Buffer>()
  const keyOf = async (spaceId: string) => { let k = keys.get(spaceId); if (!k) { k = await spaceKeyOf(db, master, spaceId); keys.set(spaceId, k) } return k }

  // Lấy theo trang để bỏ các đánh giá mất tin gốc mà vẫn đủ `limit` khi còn ứng viên. Chỉ 👎 ưu tiên dòng có nhận xét.
  const rated = async (value: 1 | -1, limit: number, commentFirst: boolean) => {
    const out: Array<{ r: typeof botRating.$inferSelect; answer: string; question: string }> = []
    const order = commentFirst ? [sql`(${botRating.comment} is not null) desc`, desc(botRating.createdAt), desc(botRating.id)] : [desc(botRating.createdAt), desc(botRating.id)]
    for (let offset = 0; out.length < limit; offset += limit) {
      const rows = await db.select().from(botRating).where(and(eq(botRating.botId, p.botId), eq(botRating.value, value), gte(botRating.createdAt, p.since), sql`not ${ratingHiddenSql}`)).orderBy(...order).limit(limit).offset(offset)
      for (const r of rows) {
        if (out.length >= limit) break
        const f = r.messageId ? await messageAnswerAndQuestion(db, master, r.messageId) : r.channelMessageId ? await channelAnswerAndQuestion(db, master, r.channelMessageId) : null
        if (f) out.push({ r, ...f })
      }
      if (rows.length < limit) break
    }
    return out
  }
  const down: ImproveInputs['down'] = []
  for (const x of await rated(-1, L.down, true)) {
    const comment = x.r.comment === null ? null : open(await keyOf(x.r.spaceId), x.r.comment, ratingAad(x.r.id, x.r.spaceId))
    down.push({ id: x.r.id, question: clip(x.question, L.questionChars), answer: clip(x.answer, L.answerChars), comment, surface: x.r.surface, at: x.r.createdAt })
  }
  const up = (await rated(1, L.up, false)).map((x) => ({ id: x.r.id, question: clip(x.question, L.questionChars), answer: clip(x.answer, L.answerChars) }))

  // Lượt lỗi: bỏ lượt dừng vì chạm trần chi phí, lượt thử, và lượt ở thread ngoài chat riêng, nhóm, khách (việc nền, API, phòng, mật: chỉ người của thread đọc được, còn đề xuất thì chủ bot và quản trị space đọc) và chat riêng của chủ cũ (owner_hidden: chủ bot hiện tại không đọc được).
  const runs = await db.select().from(run).where(and(eq(run.botId, p.botId), eq(run.status, 'failed'), gte(run.createdAt, p.since), sql`coalesce(${run.endReason}, '') <> 'budget_exceeded'`, sql`${run.trigger} <> 'test'`,
    sql`not exists (select 1 from ${thread} where ${thread.id} = ${run.threadId} and (${notInArray(thread.kind, [...INSIGHT_THREAD_KINDS, 'channel'])} or (${thread.ownerHidden} and ${thread.userId} is distinct from ${b.ownerId})))`))
    .orderBy(desc(run.createdAt), desc(run.id)).limit(L.failed)
  const failed: ImproveInputs['failed'] = []
  for (const r of runs) {
    // Mốc câu hỏi: tin bot đầu tiên của lượt; chưa có thì tin người dùng cuối cùng trước lúc lượt tạo.
    const [first] = await db.select({ seq: sql<number>`min(${message.seq})::int` }).from(message).where(and(eq(message.runId, r.id), eq(message.role, 'bot')))
    let question = ''
    if (first?.seq != null) question = await userTextBefore(db, master, { threadId: r.threadId, seqBelow: first.seq })
    else {
      const [u] = await db.select().from(message).where(and(eq(message.threadId, r.threadId), eq(message.role, 'user'), sql`${message.createdAt} <= ${r.createdAt}`)).orderBy(sql`${message.seq} desc`).limit(1)
      if (u) question = await messageText(db, master, u)
    }
    failed.push({ id: r.id, question: clip(question, L.questionChars), error: errorText(r.error) })
  }

  const topics = await listGapTopics(db, master, { orgId: b.orgId, botId: p.botId, status: ['open'], since: p.since, limit: L.gaps })
  const gaps = topics.slice(0, L.gaps).map((t) => ({ id: t.id, title: t.title, questionCount: t.questionCount, examples: t.examples.slice(0, 3) }))
  return { down, up, failed, gaps }
}

async function rowOf(db: DbLike, id: string) {
  const [r] = await db.select().from(botImprovement).where(eq(botImprovement.id, id))
  return r ?? null
}

/** Lưu kết quả phân tích: analyzing → ready. Trả false nếu phiên không còn ở analyzing. Xoá selection và lượt chạy thử của lần trước. */
export async function saveImproveAnalysis(db: Db, master: Buffer, p: { id: string; inputs: ImproveInputs; result: ImproveResult; costMicros: number }): Promise<boolean> {
  const r = await rowOf(db, p.id)
  if (!r) return false
  const key = await spaceKeyOf(db, master, r.spaceId)
  const out = await db.update(botImprovement).set({
    status: 'ready', inputs: seal(key, JSON.stringify(p.inputs), improveAad(r.id, 'inputs', r.spaceId)), result: seal(key, JSON.stringify(p.result), improveAad(r.id, 'result', r.spaceId)),
    selection: null, testRunId: null, error: null, costMicros: sql`${botImprovement.costMicros} + ${p.costMicros}`, updatedAt: now,
  }).where(and(eq(botImprovement.id, p.id), eq(botImprovement.status, 'analyzing'))).returning({ id: botImprovement.id })
  return out.length > 0
}

/** analyzing|testing → failed. Phiên ở trạng thái khác không đổi. */
export async function failImprovement(db: Db, p: { id: string; error: string }): Promise<void> {
  await db.update(botImprovement).set({ status: 'failed', error: clip(p.error, 500), updatedAt: now })
    .where(and(eq(botImprovement.id, p.id), inArray(botImprovement.status, ['analyzing', 'testing'])))
}

export async function getImprovement(db: Db, master: Buffer, id: string): Promise<ImproveRecord | null> {
  const r = await rowOf(db, id)
  if (!r) return null
  const key = await spaceKeyOf(db, master, r.spaceId)
  const dec = (f: 'inputs' | 'result' | 'selection', v: string | null) => (v === null ? null : JSON.parse(open(key, v, improveAad(r.id, f, r.spaceId))))
  const inputs = dec('inputs', r.inputs) as (Omit<ImproveInputs, 'down'> & { down: Array<Omit<ImproveInputs['down'][number], 'at'> & { at: string }> }) | null
  return {
    id: r.id, orgId: r.orgId, spaceId: r.spaceId, botId: r.botId, status: r.status as Status, attempt: r.attempt, baseVersion: r.baseVersion, windowDays: r.windowDays, note: r.note,
    testRunId: r.testRunId, appliedVersion: r.appliedVersion, error: r.error, costMicros: r.costMicros, createdBy: r.createdBy, createdAt: r.createdAt, updatedAt: r.updatedAt,
    inputs: inputs && { ...inputs, down: inputs.down.map((d) => ({ ...d, at: new Date(d.at) })) },
    result: dec('result', r.result) as ImproveResult | null, selection: dec('selection', r.selection) as ImproveSelection | null,
  }
}

/** Id phiên đang mở của bot (analyzing|ready|testing|tested), nếu có. */
export async function openImprovementOf(db: DbLike, botId: string): Promise<string | null> {
  const [r] = await db.select({ id: botImprovement.id }).from(botImprovement).where(and(eq(botImprovement.botId, botId), inArray(botImprovement.status, OPEN)))
  return r?.id ?? null
}

/** ready|tested → testing (hoặc → tested khi không có lượt chạy thử); ghi selection. Trạng thái khác → BAD_STATE. */
export async function setImproveTesting(db: Db, master: Buffer, p: { id: string; selection: ImproveSelection; testRunId: string | null }): Promise<void> {
  const r = await rowOf(db, p.id)
  if (!r) throw new ImproveError('NOT_FOUND', 'Không tìm thấy phiên cải thiện')
  const key = await spaceKeyOf(db, master, r.spaceId)
  const out = await db.update(botImprovement).set({
    status: p.testRunId ? 'testing' : 'tested', selection: seal(key, JSON.stringify(p.selection), improveAad(r.id, 'selection', r.spaceId)), testRunId: p.testRunId, updatedAt: now,
  }).where(and(eq(botImprovement.id, p.id), inArray(botImprovement.status, ['ready', 'tested']))).returning({ id: botImprovement.id })
  if (!out.length) throw new ImproveError('BAD_STATE', 'Phiên cải thiện không ở trạng thái cho phép chạy thử')
}

/** testing → tested (không báo lỗi nếu đã qua trạng thái đó). */
export async function settleImproveTest(db: DbLike, p: { id: string }): Promise<void> {
  await db.update(botImprovement).set({ status: 'tested', updatedAt: now }).where(and(eq(botImprovement.id, p.id), eq(botImprovement.status, 'testing')))
}

/** ready|tested → analyzing, attempt + 1, ghi note. Đã đủ số lần → LIMIT; trạng thái khác → BAD_STATE. */
export async function retryImprovement(db: DbLike, p: { id: string; note: string }): Promise<void> {
  const out = await db.update(botImprovement).set({ status: 'analyzing', attempt: sql`${botImprovement.attempt} + 1`, note: p.note, error: null, updatedAt: now })
    .where(and(eq(botImprovement.id, p.id), inArray(botImprovement.status, ['ready', 'tested']), sql`${botImprovement.attempt} < ${IMPROVE_LIMITS.maxAttempts}`)).returning({ id: botImprovement.id })
  if (out.length) return
  const r = await rowOf(db, p.id)
  if (!r) throw new ImproveError('NOT_FOUND', 'Không tìm thấy phiên cải thiện')
  if (r.status !== 'ready' && r.status !== 'tested') throw new ImproveError('BAD_STATE', 'Phiên cải thiện không ở trạng thái cho phép thử lại')
  throw new ImproveError('LIMIT', `Đã thử lại tối đa ${IMPROVE_LIMITS.maxAttempts} lần`)
}

/** Phiên mở (testing|tested) của bot → applied, ghi phiên bản đã áp dụng. Trả id phiên, hoặc null nếu không có. */
export async function markImproveApplied(tx: DbLike, p: { botId: string; version: number }): Promise<string | null> {
  const [r] = await tx.update(botImprovement).set({ status: 'applied', appliedVersion: p.version, updatedAt: now })
    .where(and(eq(botImprovement.botId, p.botId), inArray(botImprovement.status, ['testing', 'tested']))).returning({ id: botImprovement.id })
  return r?.id ?? null
}

/** Phiên mở → discarded. Phiên đã đóng → BAD_STATE. */
export async function discardImprovement(db: DbLike, p: { id: string }): Promise<void> {
  const out = await db.update(botImprovement).set({ status: 'discarded', updatedAt: now }).where(and(eq(botImprovement.id, p.id), inArray(botImprovement.status, OPEN))).returning({ id: botImprovement.id })
  if (out.length) return
  if (!await rowOf(db, p.id)) throw new ImproveError('NOT_FOUND', 'Không tìm thấy phiên cải thiện')
  throw new ImproveError('BAD_STATE', 'Phiên cải thiện đã đóng')
}

/** Phiên mở mà có bot_version version > base_version, source <> 'drift' → stale. Trả true nếu vừa đánh stale. */
export async function staleIfChanged(db: DbLike, p: { id: string }): Promise<boolean> {
  const out = await db.update(botImprovement).set({ status: 'stale', updatedAt: now }).where(and(
    eq(botImprovement.id, p.id), inArray(botImprovement.status, OPEN),
    sql`exists (select 1 from bot_version v where v.bot_id = ${botImprovement.botId} and v.version > ${botImprovement.baseVersion} and v.source <> 'drift')`,
  )).returning({ id: botImprovement.id })
  return out.length > 0
}

/** Phiên analyzing không động tới từ trước `olderThan` (runtime chết giữa chừng) → failed 'Bị ngắt'. Trả số phiên. */
export async function recoverImprovements(db: DbLike, p: { olderThan: Date }): Promise<number> {
  const out = await db.update(botImprovement).set({ status: 'failed', error: 'Bị ngắt', updatedAt: now })
    .where(and(eq(botImprovement.status, 'analyzing'), sql`${botImprovement.updatedAt} < ${p.olderThan.toISOString()}::timestamptz`)).returning({ id: botImprovement.id })
  return out.length
}

/** Lịch sử phiên của bot, mới nhất trước. changeCount = số phần đã chọn, không thì số thay đổi đề xuất, không thì 0. */
export async function listImprovements(db: DbLike, master: Buffer, p: { botId: string; limit?: number }): Promise<ImproveHistoryItem[]> {
  const limit = Math.min(Math.max(p.limit ?? 20, 1), 50)
  const rows = await db.select().from(botImprovement).where(eq(botImprovement.botId, p.botId)).orderBy(desc(botImprovement.createdAt), desc(botImprovement.id)).limit(limit)
  const out: ImproveHistoryItem[] = []
  for (const r of rows) {
    let changeCount = 0
    if (r.selection !== null || r.result !== null) {
      const key = await spaceKeyOf(db, master, r.spaceId)
      if (r.selection !== null) changeCount = (JSON.parse(open(key, r.selection, improveAad(r.id, 'selection', r.spaceId))) as unknown[]).length
      else changeCount = (JSON.parse(open(key, r.result!, improveAad(r.id, 'result', r.spaceId))) as ImproveResult).changes.length
    }
    out.push({ id: r.id, status: r.status as Status, createdAt: r.createdAt, by: r.createdBy, appliedVersion: r.appliedVersion, changeCount })
  }
  return out
}
