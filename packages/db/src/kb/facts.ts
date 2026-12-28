// packages/db/src/kb/facts.ts — NC6d: dữ kiện bắt buộc của bộ và hàng chờ kiểm độ phủ.
import { departedSpaceSql } from '../departed.ts'
import { KB_FACTS_MAX, type KbFactView, type KbLoc } from '@aris/contracts'
import { sql } from 'drizzle-orm'
import type { Db } from '../client.ts'
import { open, seal } from '../crypto.ts'
import type { Tx } from '../tenant.ts'
import { KbError } from './error.ts'
import { factAad, kbKey, seatOf, type KbSeat } from './keys.ts'

const FACT_MAX_ATTEMPTS = 3
const toDate = (v: unknown): Date => (v instanceof Date ? v : new Date(String(v)))
const rowsOf = async (db: Db | Tx, q: ReturnType<typeof sql>) => (await db.execute(q)).rows as Array<Record<string, unknown>>
const seatOfRow = (orgId: string, spaceId: string | null): KbSeat => (spaceId ? { scope: 'space', orgId, spaceId } : { scope: 'org', orgId })
const keysOf = (kws: string[]) => JSON.stringify(kws)
const parseKeys = (s: string): string[] => { try { const v = JSON.parse(s) as unknown; return Array.isArray(v) ? v.map(String) : [] } catch { return [] } }
const idList = (ids: string[]) => sql.join(ids.map((i) => sql`${i}`), sql`, `)

/** Bộ đang dùng (chưa lưu trữ) mà người gọi thấy được. */
async function collectionOf(db: Db | Tx, id: string): Promise<{ orgId: string; spaceId: string | null; seat: KbSeat }> {
  const [c] = await rowsOf(db, sql`select org_id, scope, space_id from kb_collection where id = ${id} and archived_at is null`)
  if (!c) throw new KbError('NOT_FOUND', 'Không tìm thấy bộ tài liệu')
  const orgId = String(c.org_id); const spaceId = c.scope === 'org' ? null : String(c.space_id)
  return { orgId, spaceId, seat: seatOf({ scope: c.scope as 'space' | 'org', orgId, spaceId }) }
}

function viewOf(r: Record<string, unknown>, key: Buffer, seat: KbSeat): KbFactView {
  const id = String(r.id)
  return {
    id, collectionId: String(r.collection_id),
    question: open(key, String(r.question), factAad(id, 'question', seat)),
    expected: open(key, String(r.expected), factAad(id, 'expected', seat)),
    keywords: parseKeys(open(key, String(r.keywords), factAad(id, 'keywords', seat))),
    status: r.status as KbFactView['status'],
    verdictBy: (r.verdict_by as KbFactView['verdictBy']) ?? null,
    reason: r.reason ? open(key, String(r.reason), factAad(id, 'reason', seat)) : null,
    evidence: ((r.evidence as Array<{ chunkId: string; sourceId: string; title: string; loc: KbLoc }>) ?? []),
    checkedAt: r.checked_at ? toDate(r.checked_at).toISOString() : null,
    position: Number(r.position),
  }
}

export async function listFacts(db: Db | Tx, master: Buffer, collectionId: string): Promise<KbFactView[]> {
  const rows = await rowsOf(db, sql`select * from kb_fact where collection_id = ${collectionId} order by position, id`)
  if (!rows.length) return []
  const c = await collectionOf(db, collectionId).catch((e: unknown) => { if (e instanceof KbError && e.code === 'NOT_FOUND') return null; throw e })
  if (!c) return []
  const key = await kbKey(db, master, c.seat)
  return rows.map((r) => viewOf(r, key, c.seat))
}

/** Thêm dữ kiện vào cuối bộ. INVALID khi tổng vượt KB_FACTS_MAX (không ghi gì). Trả id theo thứ tự. */
export async function addFacts(db: Db | Tx, master: Buffer, p: { collectionId: string; items: Array<{ question: string; expected: string; keywords: string[] }>; by: string }): Promise<string[]> {
  if (!p.items.length) return []
  const c = await collectionOf(db, p.collectionId)
  const [cur] = await rowsOf(db, sql`select count(*)::int as n, coalesce(max(position), -1)::int as last from kb_fact where collection_id = ${p.collectionId}`)
  const n = Number(cur?.n ?? 0); const last = Number(cur?.last ?? -1)
  if (n + p.items.length > KB_FACTS_MAX) throw new KbError('INVALID', `Mỗi bộ tối đa ${KB_FACTS_MAX} dữ kiện`)
  const key = await kbKey(db, master, c.seat)
  const ids: string[] = []
  const values = p.items.map((it, i) => {
    const id = crypto.randomUUID(); ids.push(id)
    return sql`(${id}, ${c.orgId}, ${p.collectionId}, ${c.spaceId}, ${last + 1 + i}, ${seal(key, it.question, factAad(id, 'question', c.seat))},
      ${seal(key, it.expected, factAad(id, 'expected', c.seat))}, ${seal(key, keysOf(it.keywords), factAad(id, 'keywords', c.seat))}, ${p.by})`
  })
  await db.execute(sql`insert into kb_fact (id, org_id, collection_id, space_id, position, question, expected, keywords, created_by) values ${sql.join(values, sql`, `)}`)
  return ids
}

/** Sửa nội dung: dữ kiện về 'unchecked', xoá kết quả cũ. Chỉ ghi cột nội dung và kết quả (không đụng cột giữ chỗ). */
export async function updateFact(db: Db | Tx, master: Buffer, p: { id: string; question?: string; expected?: string; keywords?: string[] }): Promise<void> {
  const [f] = await rowsOf(db, sql`select org_id, space_id from kb_fact where id = ${p.id}`)
  if (!f) throw new KbError('NOT_FOUND', 'Không tìm thấy dữ kiện')
  const seat = seatOfRow(String(f.org_id), (f.space_id as string | null) ?? null)
  const key = await kbKey(db, master, seat)
  const col = (name: 'question' | 'expected' | 'keywords', v: string | undefined) => (v === undefined ? sql.raw(name) : sql`${seal(key, v, factAad(p.id, name, seat))}`)
  const kw = p.keywords === undefined ? undefined : keysOf(p.keywords)
  const r = await rowsOf(db, sql`update kb_fact set question = ${col('question', p.question)}, expected = ${col('expected', p.expected)}, keywords = ${col('keywords', kw)},
    status = 'unchecked', verdict_by = null, reason = null, evidence = '[]'::jsonb, updated_at = now() where id = ${p.id} returning id`)
  if (!r.length) throw new KbError('NOT_FOUND', 'Không tìm thấy dữ kiện')
}

export async function deleteFact(db: Db | Tx, id: string): Promise<void> {
  await db.execute(sql`delete from kb_fact where id = ${id}`)
}

/** Xếp vào hàng chấm (cả bộ hoặc theo ids): trạng thái nào cũng thành 'queued' trừ 'checking' (dòng đã 'queued' giữ nguyên chỗ trong hàng). Trả số dòng đổi. */
export async function queueFacts(db: Db | Tx, p: { collectionId: string; ids?: string[]; by: string | null }): Promise<number> {
  if (p.ids && !p.ids.length) return 0
  const idCond = p.ids ? sql` and id in (${idList(p.ids)})` : sql``
  const r = await rowsOf(db, sql`update kb_fact set status = 'queued', check_by = ${p.by}, updated_at = now()
    where collection_id = ${p.collectionId} and status not in ('checking', 'queued')${idCond} returning id`)
  return r.length
}

export type ClaimedFact = { id: string; orgId: string; collectionId: string; spaceId: string | null; question: string; expected: string; keywords: string[]; by: string | null; attempts: number; lockedUntil: Date }

/**
 * Nhận dữ kiện 'queued' hoặc 'checking' đã hết hạn giữ chỗ (`for update skip locked`). Lần nhận từ 'queued' đếm lại từ 1 (nên người dùng bấm kiểm lại sau lỗi
 * không cần ghi cột attempts); nhận lại từ 'checking' hết hạn thì cộng dồn. Đã đủ 3 lần mà vẫn treo thì đánh 'error'.
 */
export async function claimFacts(sys: Db, master: Buffer, o: { limit: number; leaseMs: number; now?: Date }): Promise<ClaimedFact[]> {
  const now = o.now ?? new Date(); const nowIso = now.toISOString(); const until = new Date(now.getTime() + o.leaseMs)
  const stuck = await rowsOf(sys, sql`select f.id, f.org_id, f.space_id from kb_fact f
    where f.status = 'checking' and f.locked_until < ${nowIso}::timestamptz and f.attempts >= ${FACT_MAX_ATTEMPTS} for update skip locked`)
  const keys = new Map<string, Buffer>()
  for (const s of stuck) {
    const id = String(s.id); const orgId = String(s.org_id); const spaceId = (s.space_id as string | null) ?? null
    const seat = seatOfRow(orgId, spaceId); const kk = spaceId ?? `org:${orgId}`
    let key = keys.get(kk); if (!key) { key = await kbKey(sys, master, seat); keys.set(kk, key) }
    await sys.execute(sql`update kb_fact set status = 'error', verdict_by = null, reason = ${seal(key, 'Kiểm quá lâu, đã thử 3 lần.', factAad(id, 'reason', seat))},
      locked_until = null, updated_at = now() where id = ${id} and status = 'checking' and attempts >= ${FACT_MAX_ATTEMPTS}`)
  }
  const rows = await rowsOf(sys, sql`
    update kb_fact f set status = 'checking', locked_until = ${until.toISOString()}::timestamptz,
      attempts = case when f.status = 'queued' then 1 else f.attempts + 1 end, updated_at = now()
    where f.id in (
      select f2.id from kb_fact f2
      where (f2.status = 'queued' or (f2.status = 'checking' and f2.locked_until < ${nowIso}::timestamptz and f2.attempts < ${FACT_MAX_ATTEMPTS}))
        and not ${departedSpaceSql(sql`f2.space_id`)}
      order by f2.updated_at, f2.id limit ${o.limit} for update of f2 skip locked)
    returning f.*`)
  const out: ClaimedFact[] = []
  for (const r of rows) {
    const id = String(r.id); const orgId = String(r.org_id); const spaceId = (r.space_id as string | null) ?? null
    const seat = seatOfRow(orgId, spaceId); const kk = spaceId ?? `org:${orgId}`
    let key = keys.get(kk); if (!key) { key = await kbKey(sys, master, seat); keys.set(kk, key) }
    out.push({ id, orgId, collectionId: String(r.collection_id), spaceId,
      question: open(key, String(r.question), factAad(id, 'question', seat)), expected: open(key, String(r.expected), factAad(id, 'expected', seat)),
      keywords: parseKeys(open(key, String(r.keywords), factAad(id, 'keywords', seat))), by: (r.check_by as string | null) ?? null,
      attempts: Number(r.attempts), lockedUntil: until })
  }
  return out
}

/** Ghi kết quả chấm, chỉ khi chỗ giữ còn nguyên (đang 'checking' đúng lockedUntil); xoá chỗ giữ. false nếu mất chỗ (vd. người dùng vừa sửa dữ kiện). */
export async function writeVerdict(sys: Db, master: Buffer, p: { id: string; lockedUntil: Date; status: 'covered' | 'partial' | 'missing' | 'error'; verdictBy: 'model' | 'keywords'; reason: string; evidence: KbFactView['evidence']; model: string | null }): Promise<boolean> {
  const [f] = await rowsOf(sys, sql`select org_id, space_id from kb_fact where id = ${p.id}`)
  if (!f) return false
  const seat = seatOfRow(String(f.org_id), (f.space_id as string | null) ?? null)
  const key = await kbKey(sys, master, seat)
  const r = await rowsOf(sys, sql`update kb_fact set status = ${p.status}, verdict_by = ${p.verdictBy}, reason = ${seal(key, p.reason, factAad(p.id, 'reason', seat))},
    evidence = ${JSON.stringify(p.evidence)}::jsonb, checked_at = now(), check_model = ${p.model}, locked_until = null, updated_at = now()
    where id = ${p.id} and status = 'checking' and locked_until = ${p.lockedUntil.toISOString()}::timestamptz returning id`)
  return r.length > 0
}

/** Bộ có dữ kiện mà nguồn mới hơn lần kiểm cũ nhất: max(processed_at nguồn) hoặc sources_changed_at > min(checked_at). */
export async function collectionsNeedingRecheck(sys: Db, orgId: string): Promise<string[]> {
  const rows = await rowsOf(sys, sql`
    select c.id from kb_collection c
    join (select collection_id, min(checked_at) as oldest from kb_fact where org_id = ${orgId} group by collection_id) f on f.collection_id = c.id
    where c.org_id = ${orgId} and c.archived_at is null and f.oldest is not null
      and greatest((select max(s.processed_at) from kb_source s where s.collection_id = c.id), c.sources_changed_at) > f.oldest
    order by c.id`)
  return rows.map((r) => String(r.id))
}
