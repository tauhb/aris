// Dọn memory hằng đêm (NC7, spec 7): mỗi giờ chọn sổ đã qua 3 giờ sáng theo giờ sổ; bước 1 xoá mục hết hạn (code thuần),
// bước 2 hỏi model phụ của công ty về mục trùng và mâu thuẫn. Lỗi một sổ chỉ ghi log mã lỗi, không chặn sổ khác.
import {
  addSuggestion, companyModelRefs, credentialsForSpace, DEFAULT_TIMEZONE, directlyCallable, dismissedPairs, isExpired, localDay, memoryPolicyOf, readMemory, schema, suggestKey, writeMemory,
  type Db, type MemoryChange, type MemoryScope, type MemoryState,
} from '@aris/db'
import { and, asc, eq, isNull, lte, or, sql } from 'drizzle-orm'
import type { Projector } from '../projector.ts'
import { askModel, type Candidate } from '../memory-review/review.ts'
import { errCode } from '../skills.ts'
import { botWritten, checkSweepOps, parseSweepOps, splitDrops } from './ops.ts'
import { sweepMessages } from './prompt.ts'

export const SWEEP_BATCH = 200
export const SWEEP_HOUR = 3

export interface SweepDeps {
  db: Db; master: Buffer
  changed(spaceId: string, botId?: string): void
  projector?: Pick<Projector, 'memoryRevised'>
  /** Che bí mật trước khi gửi model (redactors.forBot). */
  redactModel(botId: string): Promise<(t: string) => string>
  fetch?: typeof fetch; timeoutMs?: number; deepseekHosts?: string[]; signal?: AbortSignal
  now?: () => Date
  log?: (line: string) => void
}
export type SweepOutcome = { expired: number; removed: number; suggested: number; step2: 'ran' | 'skipped' | 'failed'; why?: string }

/**
 * Chọn và giữ chỗ tối đa `limit` sổ đến lượt (spec 7.1): giờ sổ ≥ 3 giờ sáng, và swept_at null hoặc (cách ≥ 20 giờ và đã sang "đêm" mới,
 * tính ngày của mốc trừ 3 giờ theo giờ sổ). `FOR UPDATE SKIP LOCKED` cho nhiều runtime; đặt swept_at = now ngay trong giao dịch.
 */
export async function claimDue(db: Db, now: Date, limit = SWEEP_BATCH): Promise<Array<{ id: string; tz: string }>> {
  const d = schema.memoryDocument, s = schema.space, up = schema.userProfile
  // Múi giờ Postgres không nhận được (dữ liệu cũ, tên ICU khác tzdata) thì dùng mặc định, không làm hỏng cả lượt.
  const tz = sql<string>`coalesce((SELECT name FROM pg_timezone_names WHERE name = ${up.timezone}), ${DEFAULT_TIMEZONE})`
  const nowTs = sql`${now.toISOString()}::timestamptz`
  const person = sql`coalesce(CASE WHEN ${d.scope} = 'bot' THEN ${d.userId} ELSE ${s.ownerId} END, ${s.ownerId})`
  const local = (x: unknown) => sql`(${x} AT TIME ZONE ${tz})`
  const night = (x: unknown) => sql`(${local(x)} - interval '3 hours')::date`
  return db.transaction(async (tx) => {
    const rows = await tx.select({ id: d.id, tz }).from(d)
      .innerJoin(s, eq(s.id, d.spaceId))
      .leftJoin(up, eq(up.userId, person))
      .where(and(
        sql`extract(hour FROM ${local(nowTs)}) >= ${SWEEP_HOUR}`,
        // Người của sổ không còn trong công ty thì thôi quét.
        sql`EXISTS (SELECT 1 FROM member m WHERE m.organization_id = ${s.orgId} AND m.user_id = ${person})`,
        or(isNull(d.sweptAt), and(lte(d.sweptAt, new Date(now.getTime() - 20 * 3_600_000)), sql`${night(d.sweptAt)} < ${night(nowTs)}`)),
      ))
      .orderBy(sql`${d.sweptAt} ASC NULLS FIRST`, asc(d.id)).limit(limit)
      .for('update', { of: d, skipLocked: true })
    for (const r of rows) await tx.update(d).set({ sweptAt: now }).where(eq(d.id, r.id))
    return rows
  })
}

type DocRow = typeof schema.memoryDocument.$inferSelect
type Book = { spaceId: string; scope: MemoryScope; botId?: string; userId?: string }

/** Hàm đổi sổ ném NOTHING khi xét lại trên sổ hiện tại không còn gì để xoá: huỷ giao dịch, không tạo revision. */
const NOTHING = Symbol('không còn gì để xoá')
async function writeIfAny(d: SweepDeps, p: Book & { source: 'sweep' | 'expire'; notes?: Parameters<typeof writeMemory>[2]['notes']; change: MemoryChange }): Promise<MemoryState | null> {
  try {
    return await d.db.transaction((tx) => writeMemory(tx, d.master, { ...p, by: 'system', keepMeta: true }))
  } catch (e) {
    if (e === NOTHING) return null
    throw e
  }
}

/** Bot ghi usage và che bí mật cho bước 2: bot của sổ riêng; sổ chung thì bot cũ nhất còn hoạt động của space. */
async function botFor(db: Db, doc: DocRow) {
  const b = schema.bot
  const [row] = doc.botId
    ? await db.select().from(b).where(eq(b.id, doc.botId))
    : await db.select().from(b).where(and(eq(b.spaceId, doc.spaceId), isNull(b.archivedAt), isNull(b.deletedAt))).orderBy(asc(b.createdAt)).limit(1)
  return row
}

/** Bước 2 (spec 7.3). Trả số đã xoá, số đề xuất; null khi bỏ qua; 'failed' khi model lỗi hay JSON hỏng. */
async function duplicates(d: SweepDeps, doc: DocRow, book: Book, mem: MemoryState): Promise<{ removed: number; suggested: number; state: MemoryState } | 'skipped' | 'failed'> {
  if (doc.revision === doc.sweptRevision || mem.items.length < 2) return 'skipped'
  const policy = await memoryPolicyOf(d.db, doc.orgId)
  if (!policy.helperModel || !policy.memoryReview) return 'skipped'
  const bot = await botFor(d.db, doc)
  if (!bot) return 'skipped'
  const creds = (await credentialsForSpace(d.db, doc.orgId, doc.spaceId)).filter(directlyCallable)
  if (!companyModelRefs(creds).some((m) => m.ref === policy.helperModel)) return 'skipped'
  const at = policy.helperModel.indexOf('/')
  const cred = creds.find((c) => c.id === policy.helperModel!.slice(0, at))
  if (!cred) return 'skipped'
  const cands = [{ ref: policy.helperModel, cred, model: policy.helperModel.slice(at + 1) }] as Candidate[]
  const redact = await d.redactModel(bot.id)
  const asked = await askModel(d, bot, null, cands, sweepMessages(mem.items.map((i) => ({ ...i, text: redact(i.text) }))), { kind: 'memory_sweep', parse: parseSweepOps })
  if ('why' in asked) return 'failed'
  const { ops } = checkSweepOps(asked.value, mem.items)
  // Cặp người đã bác (hoàn tác dọn đêm, "Giữ cả hai"), xét cả hai chiều: không tự xoá lại.
  const refused = await d.db.transaction((tx) => dismissedPairs(tx, doc.id))
  const remove = new Map<string, string>()
  const notes: Record<string, { reason: string; issue: 'duplicate' | 'conflict'; keep: string }> = {}
  let suggested = 0
  for (const op of ops) {
    const split = splitDrops(op, mem.items)
    for (const id of split.remove) {
      if (refused.has(suggestKey(op.giu, [id])) || refused.has(suggestKey(id, [op.giu]))) continue
      remove.set(id, op.giu); notes[id] = { reason: op.ly_do, issue: op.issue, keep: op.giu }
    }
    if (split.suggest.length && (await d.db.transaction((tx) => addSuggestion(tx, d.master, { documentId: doc.id, keep: op.giu, drop: split.suggest, reason: op.ly_do, issue: op.issue }))) === 'added') suggested++
  }
  if (!remove.size) return { removed: 0, suggested, state: mem }
  // Sổ có thể đã đổi trong lúc chờ model (tới 60 giây): chỉ xoá mục còn đúng như lúc gửi (cùng nội dung, vẫn do bot ghi) và mục giữ vẫn còn nguyên (spec 7.3).
  const sent = new Map(mem.items.map((i) => [i.id, i]))
  let removed = 0
  const state = await writeIfAny(d, {
    ...book, source: 'sweep', notes,
    change: (items) => {
      const now = new Map(items.map((i) => [i.id, i]))
      const same = (id: string) => { const a = sent.get(id), b = now.get(id); return !!a && !!b && a.text === b.text }
      const drop = new Set([...remove].filter(([id, keep]) => same(id) && botWritten(now.get(id)!.by) && same(keep)).map(([id]) => id))
      if (!drop.size) throw NOTHING
      removed = drop.size
      return items.filter((i) => !drop.has(i.id))
    },
  })
  return { removed: state ? removed : 0, suggested, state: state ?? mem }
}

/** Dọn một sổ: bước 1 (hết hạn) rồi bước 2; xong thì đặt swept_at và swept_revision (bước 2 lỗi thì giữ swept_revision cũ để đêm sau thử lại). */
export async function sweepBook(d: SweepDeps, docId: string, tz: string, now: Date): Promise<SweepOutcome> {
  const [doc] = await d.db.select().from(schema.memoryDocument).where(eq(schema.memoryDocument.id, docId))
  if (!doc) return { expired: 0, removed: 0, suggested: 0, step2: 'skipped', why: 'không còn sổ' }
  const book: Book = { spaceId: doc.spaceId, scope: doc.scope as MemoryScope, ...(doc.scope === 'bot' ? { botId: doc.botId!, userId: doc.userId! } : {}) }
  const notify = async (revision: number) => {
    await d.projector?.memoryRevised({ spaceId: doc.spaceId, scope: book.scope, ...(doc.botId ? { botId: doc.botId } : {}), ...(doc.userId ? { userId: doc.userId } : {}), revision })
    d.changed(doc.spaceId, doc.botId ?? undefined)
  }
  const today = localDay(now, tz)
  let mem = await d.db.transaction((tx) => readMemory(tx, d.master, book))
  const out: SweepOutcome = { expired: 0, removed: 0, suggested: 0, step2: 'skipped' }
  if (mem.items.some((i) => isExpired(i, today))) {
    // Xét lại hạn trên sổ hiện tại trong giao dịch ghi: người vừa gia hạn thì mục còn.
    let n = 0
    const r = await writeIfAny(d, {
      ...book, source: 'expire',
      change: (items) => {
        const keep = items.filter((i) => !isExpired(i, today))
        n = items.length - keep.length
        if (!n) throw NOTHING
        return keep
      },
    })
    if (r) { mem = r; out.expired = n; await notify(mem.revision) }
  }
  const step2 = await duplicates(d, doc, book, mem)
  if (step2 === 'failed') {
    out.step2 = 'failed'
    await d.db.update(schema.memoryDocument).set({ sweptAt: now }).where(eq(schema.memoryDocument.id, doc.id))
    return out
  }
  if (step2 !== 'skipped') {
    out.step2 = 'ran'; out.removed = step2.removed; out.suggested = step2.suggested
    if (step2.removed) { mem = step2.state; await notify(mem.revision) }
  }
  await d.db.update(schema.memoryDocument).set({ sweptAt: now, sweptRevision: mem.revision }).where(eq(schema.memoryDocument.id, doc.id))
  return out
}

/** Hẹn giờ gọi `run` mỗi giờ; gọi khi đang chạy thì chờ lượt đang chạy. */
export class MemorySweep {
  private running: Promise<void> | null = null
  constructor(private d: SweepDeps) {}

  run(o: { now?: Date } = {}): Promise<void> {
    if (this.running) return this.running
    this.running = this.once(o.now ?? this.d.now?.() ?? new Date()).finally(() => { this.running = null })
    return this.running
  }

  async idle(): Promise<void> { await this.running?.catch(() => {}) }

  private async once(now: Date): Promise<void> {
    const due = await claimDue(this.d.db, now)
    for (const b of due) {
      if (this.d.signal?.aborted) return
      try { await sweepBook(this.d, b.id, b.tz, now) } catch (e) { this.log(`sổ ${b.id}: ${errCode(e)}`) }
    }
  }

  private log(line: string) { (this.d.log ?? ((l: string) => console.error(`[dọn memory] ${l}`)))(line) }
}
