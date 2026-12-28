// packages/db/src/kb/gaps.ts — NC6d: lỗ hổng tri thức (gom chủ đề, nháp FAQ, hàm đọc cho NC20).
import { departedSpaceSql } from '../departed.ts'
import { KB_GAP_SETTLE_MS, KB_MIN_SIMILARITY, type KbDraftState, type KbGapQuestion, type KbGapStatus, type KbGapTopic } from '@aris/contracts'
import { sql } from 'drizzle-orm'
import type { Db } from '../client.ts'
import { open, seal } from '../crypto.ts'
import { spaceKeyOf } from '../memory.ts'
import { INSIGHT_THREAD_KINDS } from '../threads.ts'
import type { Tx } from '../tenant.ts'
import { KbError } from './error.ts'
import { queryAad } from './keys.ts'

const TITLE_MAX = 120
/** Loại thread có câu tìm thành lỗ hổng (chủ đề thì cả người quản lý đọc): loại việc nền được đọc, thêm thread khách. Loại mới không tự vào. */
const GAP_THREAD_KINDS = [...INSIGHT_THREAD_KINDS, 'channel']
const DRAFT_MAX_ATTEMPTS = 3
const topicAad = (id: string, field: 'title' | 'draft_title' | 'draft_body' | 'draft_note', spaceId: string) => `kb_gap_topic:${id}:${field}:${spaceId}`
const toDate = (v: unknown): Date => (v instanceof Date ? v : new Date(String(v)))
const parseVec = (v: unknown): number[] | null => (typeof v === 'string' && v.length > 2 ? v.slice(1, -1).split(',').map(Number) : null)
const vecText = (v: number[]) => `[${v.join(',')}]`
const normalize = (v: number[]): number[] => { const n = Math.hypot(...v); return n > 0 ? v.map((x) => x / n) : v }
// Drizzle trải mảng JS thành (a, b): dựng mảng Postgres bằng array[...] cho chắc.
const textArr = (a: string[]) => (a.length ? sql`array[${sql.join(a.map((x) => sql`${x}`), sql`, `)}]::text[]` : sql`'{}'::text[]`)
const rowsOf = async (db: Db | Tx, q: ReturnType<typeof sql>) => (await db.execute(q)).rows as Array<Record<string, unknown>>

/** Bộ nhớ đệm khoá space cho một lần gọi. */
function keyCache(db: Db | Tx, master: Buffer) {
  const m = new Map<string, Buffer>()
  return async (spaceId: string): Promise<Buffer> => {
    let k = m.get(spaceId)
    if (!k) { k = await spaceKeyOf(db, master, spaceId); m.set(spaceId, k) }
    return k
  }
}

/** Dòng log đã đủ điều kiện để gom (§4.2 bước 1): đã biết có trích hay chưa, hoặc đã quá KB_GAP_SETTLE_MS. Dùng chung cho gapBatch và số "chưa gom" ở API. `a` là bí danh bảng kb_search_log. */
export function gapSettledSql(a: string, now: Date = new Date()) {
  const cutoff = new Date(now.getTime() - KB_GAP_SETTLE_MS).toISOString()
  return sql`(${sql.raw(a)}.answer_cited is not null or ${sql.raw(a)}.created_at < ${cutoff}::timestamptz)`
}

export type GapCandidate = { logId: string; orgId: string; spaceId: string; collectionIds: string[]; query: string; embedding: number[] | null; embedModel: string | null; createdAt: Date }

/** Dòng chưa gom đã đủ điều kiện xét (§4.2 bước 1). Dòng là lỗ hổng vào `gaps`, dòng không phải vào `skip`; dòng chờ (answer_cited null, chưa đủ 1 giờ) bị bỏ qua. Chỉ câu ở thread thuộc GAP_THREAD_KINDS (hay lượt không còn) thành lỗ hổng: câu ở thread việc nền, API, phòng, mật vào `skip` vì chỉ người của thread đọc được, còn chủ đề thì cả người quản lý đọc. Câu ở chat riêng của chủ cũ (owner_hidden) cũng vậy. */
export async function gapBatch(sys: Db, master: Buffer, o: { orgId?: string; spaceId?: string; limit: number; now?: Date }): Promise<{ gaps: GapCandidate[]; skip: string[] }> {
  const cutoff = new Date((o.now ?? new Date()).getTime() - KB_GAP_SETTLE_MS).toISOString()
  const orgCond = o.orgId ? sql` and l.org_id = ${o.orgId}` : sql``
  const spaceCond = o.spaceId ? sql` and l.space_id = ${o.spaceId}` : sql``
  const rows = await rowsOf(sys, sql`
    select l.id, l.org_id, l.space_id, l.collection_ids, l.query, l.query_embedding::text as emb, l.query_embed_model, l.created_at,
      (l.run_id is not null and coalesce(r.trigger, '') <> 'test' and (th.id is null or th.kind in (${sql.join(GAP_THREAD_KINDS.map((k) => sql`${k}`), sql`, `)}))
        and not (coalesce(th.owner_hidden, false) and th.user_id is distinct from b.owner_id) and (
        l.answer_cited = false
        or (l.answer_cited is null and l.created_at < ${cutoff}::timestamptz and (l.hits = 0 or (l.top_similarity is not null and l.top_similarity < ${KB_MIN_SIMILARITY}))))) as is_gap
    from kb_search_log l left join run r on r.id = l.run_id left join thread th on th.id = r.thread_id left join bot b on b.id = th.bot_id
    where l.grouped_at is null${orgCond}${spaceCond}
      and not ${departedSpaceSql(sql`l.space_id`)}
      and ${gapSettledSql('l', o.now)}
    order by l.created_at asc, l.id asc limit ${o.limit}`)
  const key = keyCache(sys, master)
  const gaps: GapCandidate[] = []; const skip: string[] = []
  for (const r of rows) {
    const id = String(r.id)
    if (!r.is_gap) { skip.push(id); continue }
    const spaceId = String(r.space_id)
    let query: string
    // Dòng không giải mã được (khoá/AAD hỏng) không được chặn cả lô mãi mãi: đánh dấu đã xét, không thành lỗ hổng.
    try { query = open(await key(spaceId), String(r.query), queryAad(id, spaceId)) } catch { skip.push(id); continue }
    gaps.push({ logId: id, orgId: String(r.org_id), spaceId, collectionIds: (r.collection_ids as string[]) ?? [], query, embedding: parseVec(r.emb),
      embedModel: (r.query_embed_model as string | null) ?? null, createdAt: toDate(r.created_at) })
  }
  return { gaps, skip }
}

/** Đặt grouped_at (và chủ đề nếu có) cho các dòng log. Dòng vừa được trích nguồn (answer_cited = true) giữa lúc đọc lô và lúc ghi thì không gắn vào chủ đề. */
export async function markGrouped(sys: Db, logIds: string[], topicId: string | null): Promise<void> {
  if (!logIds.length) return
  await sys.execute(sql`update kb_search_log set grouped_at = now(), gap_topic_id = case when answer_cited is true then null else ${topicId} end where id in (${sql.join(logIds.map((i) => sql`${i}`), sql`, `)})`)
}

export type TopicSeed = { id: string; spaceId: string; centroid: number[] | null; embedModel: string | null; memberCount: number; firstQuery: string | null }

/** Mọi chủ đề của space (mọi trạng thái) kèm câu hỏi cũ nhất còn trong log, để gom theo vector hoặc theo từ. */
export async function topicsForSpace(sys: Db, master: Buffer, spaceId: string): Promise<TopicSeed[]> {
  const rows = await rowsOf(sys, sql`
    select t.id, t.centroid::text as centroid, t.embed_model, t.member_count, f.id as log_id, f.query
    from kb_gap_topic t
    left join lateral (select l.id, l.query from kb_search_log l where l.gap_topic_id = t.id order by l.created_at asc, l.id asc limit 1) f on true
    where t.space_id = ${spaceId} order by t.created_at, t.id`)
  const key = keyCache(sys, master)
  const out: TopicSeed[] = []
  for (const r of rows) {
    let firstQuery: string | null = null
    if (r.log_id) { try { firstQuery = open(await key(spaceId), String(r.query), queryAad(String(r.log_id), spaceId)) } catch { firstQuery = null } }
    out.push({ id: String(r.id), spaceId, centroid: parseVec(r.centroid), embedModel: (r.embed_model as string | null) ?? null, memberCount: Number(r.member_count), firstQuery })
  }
  return out
}

export async function createTopic(sys: Db, master: Buffer, p: { orgId: string; spaceId: string; title: string; collectionIds: string[]; embedding: number[] | null; embedModel: string | null }): Promise<string> {
  const id = crypto.randomUUID()
  const key = await spaceKeyOf(sys, master, p.spaceId)
  const title = seal(key, p.title.trim().slice(0, TITLE_MAX) || '(không tên)', topicAad(id, 'title', p.spaceId))
  const vec = p.embedding && p.embedding.length > 0 ? vecText(p.embedding) : null
  await sys.execute(sql`insert into kb_gap_topic (id, org_id, space_id, collection_ids, title, centroid, embed_model, member_count)
    values (${id}, ${p.orgId}, ${p.spaceId}, ${textArr([...new Set(p.collectionIds)])}, ${title}, ${vec}::vector, ${vec ? p.embedModel : null}, ${vec ? 1 : 0})`)
  return id
}

/** Cộng một câu vào chủ đề: centroid trung bình cộng dồn rồi chuẩn hoá (chỉ khi có vector), member_count đếm số vector đã cộng, hợp collection_ids. */
export async function joinTopic(sys: Db, p: { topicId: string; embedding: number[] | null; collectionIds: string[] }): Promise<void> {
  await sys.transaction(async (tx) => {
    const [cur] = await rowsOf(tx, sql`select centroid::text as centroid, member_count, collection_ids from kb_gap_topic where id = ${p.topicId} for update`)
    if (!cur) throw new KbError('NOT_FOUND', 'Không có chủ đề này')
    const centroid = parseVec(cur.centroid); const count = Number(cur.member_count)
    const emb = p.embedding && p.embedding.length > 0 && (!centroid || centroid.length === p.embedding.length) ? p.embedding : null
    const merged = centroid && emb ? normalize(centroid.map((x, i) => (x * count + emb[i]!) / (count + 1))) : centroid ?? emb
    const cols = [...new Set([...((cur.collection_ids as string[]) ?? []), ...p.collectionIds])]
    await tx.execute(sql`update kb_gap_topic set centroid = ${merged ? vecText(merged) : null}::vector, member_count = ${emb ? count + 1 : count},
      collection_ids = ${textArr(cols)}, updated_at = now() where id = ${p.topicId}`)
  })
}

/** Xoá chủ đề không còn dòng log nào trỏ về (kể cả nháp). Trả số chủ đề đã xoá. */
export async function pruneEmptyTopics(sys: Db): Promise<number> {
  const r = await rowsOf(sys, sql`delete from kb_gap_topic t where not exists (select 1 from kb_search_log l where l.gap_topic_id = t.id) returning t.id`)
  return r.length
}

/** Chủ đề covered mà nguồn phủ đã mất (null sau khi xoá) hoặc đang lỗi: mở lại. */
export async function reopenLostCovers(sys: Db): Promise<number> {
  const r = await rowsOf(sys, sql`update kb_gap_topic t set status = 'open', covered_source_id = null, status_by = null, status_at = now(), updated_at = now()
    where t.status = 'covered' and (t.covered_source_id is null or exists (select 1 from kb_source s where s.id = t.covered_source_id and s.status = 'error')) returning t.id`)
  return r.length
}

type ListQ = { orgId?: string; id?: string; spaceId?: string; botId?: string; collectionId?: string; since?: Date; createdSince?: Date; status?: KbGapStatus[]; limit?: number; allowEmpty?: boolean }
type TopicRow = KbGapTopic & { orgId: string; raw: Record<string, unknown> }

async function loadTopics(db: Db | Tx, master: Buffer, q: ListQ): Promise<TopicRow[]> {
  const logCond = (a: string) => sql.join([
    q.botId ? sql`${sql.raw(a)}.bot_id = ${q.botId}` : sql`true`,
    q.since ? sql`${sql.raw(a)}.created_at >= ${q.since.toISOString()}::timestamptz` : sql`true`,
    q.orgId ? sql`${sql.raw(a)}.org_id = ${q.orgId}` : sql`true`,
  ], sql` and `)
  const topicCond = sql.join([
    q.orgId ? sql`t.org_id = ${q.orgId}` : sql`true`,
    q.id ? sql`t.id = ${q.id}` : sql`true`,
    q.spaceId ? sql`t.space_id = ${q.spaceId}` : sql`true`,
    q.status?.length ? sql`t.status in (${sql.join(q.status.map((s) => sql`${s}`), sql`, `)})` : sql`true`,
    q.collectionId ? sql`${q.collectionId} = any(t.collection_ids)` : sql`true`,
    q.createdSince ? sql`t.created_at >= ${q.createdSince.toISOString()}::timestamptz` : sql`true`,
  ], sql` and `)
  const limit = Math.min(Math.max(q.limit ?? 50, 1), 500)
  const rows = await rowsOf(db, sql`
    with q as (
      select l.gap_topic_id, count(*)::int as n, count(distinct l.run_id)::int as runs, array_agg(distinct l.bot_id) as bots, max(l.created_at) as last, bool_or(l.guest) as guest
      from kb_search_log l where ${q.id ? sql`l.gap_topic_id = ${q.id}` : sql`l.gap_topic_id is not null`} and ${logCond('l')} group by l.gap_topic_id)
    select t.*, q.n, q.runs, q.bots, q.last, q.guest,
      case when t.status = 'covered' then (select count(*)::int from kb_search_log l2 where l2.gap_topic_id = t.id and l2.created_at > t.status_at and ${logCond('l2')}) else 0 end as new_since
    from kb_gap_topic t ${q.allowEmpty ? sql`left join q on q.gap_topic_id = t.id` : sql`join q on q.gap_topic_id = t.id`}
    where ${topicCond}
    order by coalesce(q.last, t.created_at) desc, t.id limit ${limit}`)
  if (!rows.length) return []
  const key = keyCache(db, master)
  const ids = rows.map((r) => String(r.id))
  const ex = await rowsOf(db, sql`
    select id, space_id, gap_topic_id, query from (
      select l.id, l.space_id, l.gap_topic_id, l.query, row_number() over (partition by l.gap_topic_id order by l.created_at desc, l.id desc) as rn
      from kb_search_log l where l.gap_topic_id in (${sql.join(ids.map((i) => sql`${i}`), sql`, `)}) and ${logCond('l')}) x where rn <= 3 order by rn`)
  const examples = new Map<string, string[]>()
  for (const e of ex) {
    const sp = String(e.space_id)
    let text: string
    try { text = open(await key(sp), String(e.query), queryAad(String(e.id), sp)) } catch { continue }
    const k = String(e.gap_topic_id); examples.set(k, [...(examples.get(k) ?? []), text])
  }
  const out: TopicRow[] = []
  for (const r of rows) {
    const id = String(r.id); const spaceId = String(r.space_id)
    out.push({ id, spaceId, orgId: String(r.org_id), title: open(await key(spaceId), String(r.title), topicAad(id, 'title', spaceId)), status: r.status as KbGapStatus,
      collectionIds: (r.collection_ids as string[]) ?? [], questionCount: Number(r.n ?? 0), runCount: Number(r.runs ?? 0), botIds: (r.bots as string[] | null) ?? [],
      lastAskedAt: toDate(r.last ?? r.created_at).toISOString(), createdAt: toDate(r.created_at).toISOString(), examples: examples.get(id) ?? [], guest: Boolean(r.guest),
      coveredSourceId: (r.covered_source_id as string | null) ?? null, draftState: r.draft_state as KbDraftState, newSinceCovered: Number(r.new_since ?? 0), raw: r })
  }
  return out
}

/**
 * Danh sách chủ đề. `since` lọc theo thời điểm câu hỏi trong log (chỉ đếm và xét câu hỏi từ mốc đó), KHÔNG phải ngày tạo chủ đề;
 * `createdSince` lọc theo `created_at` của chủ đề.
 */
export async function listGapTopics(db: Db | Tx, master: Buffer, q: { orgId: string; spaceId?: string; botId?: string; collectionId?: string; since?: Date; createdSince?: Date; status?: KbGapStatus[]; limit?: number }): Promise<KbGapTopic[]> {
  return (await loadTopics(db, master, q)).map(({ orgId: _o, raw: _r, ...t }) => t)
}

export async function gapQuestions(db: Db | Tx, master: Buffer, q: { topicId: string; botId?: string; limit?: number }): Promise<KbGapQuestion[]> {
  const limit = Math.min(Math.max(q.limit ?? 20, 1), 200)
  const rows = await rowsOf(db, sql`select id, run_id, bot_id, space_id, query, hits, top_similarity, answer_cited, guest, created_at, collection_ids from kb_search_log
    where gap_topic_id = ${q.topicId}${q.botId ? sql` and bot_id = ${q.botId}` : sql``} order by created_at desc, id desc limit ${limit}`)
  const key = keyCache(db, master)
  const out: KbGapQuestion[] = []
  for (const r of rows) {
    const id = String(r.id); const sp = String(r.space_id)
    let query: string
    try { query = open(await key(sp), String(r.query), queryAad(id, sp)) } catch { continue }
    out.push({ logId: id, runId: (r.run_id as string | null) ?? null, botId: String(r.bot_id), query, hits: Number(r.hits),
      topSimilarity: r.top_similarity === null || r.top_similarity === undefined ? null : Number(r.top_similarity), answerCited: (r.answer_cited as boolean | null) ?? null,
      guest: Boolean(r.guest), createdAt: toDate(r.created_at).toISOString(), collectionIds: (r.collection_ids as string[] | null) ?? [] })
  }
  return out
}

export async function readTopic(db: Db | Tx, master: Buffer, id: string): Promise<(KbGapTopic & { draftTitle: string | null; draftBody: string | null; draftNote: string | null; draftError: string | null; draftEdited: boolean; draftAt: string | null; draftModel: string | null; orgId: string }) | null> {
  const [t] = await loadTopics(db, master, { id, limit: 1, allowEmpty: true })
  if (!t) return null
  const { raw, ...view } = t
  const key = await spaceKeyOf(db, master, t.spaceId)
  const dec = (v: unknown, f: 'draft_title' | 'draft_body' | 'draft_note') => (v ? open(key, String(v), topicAad(id, f, t.spaceId)) : null)
  return { ...view, draftTitle: dec(raw.draft_title, 'draft_title'), draftBody: dec(raw.draft_body, 'draft_body'), draftNote: dec(raw.draft_note, 'draft_note'),
    draftError: (raw.draft_error as string | null) ?? null, draftEdited: Boolean(raw.draft_edited), draftAt: raw.draft_at ? toDate(raw.draft_at).toISOString() : null, draftModel: (raw.draft_model as string | null) ?? null }
}

/** Đổi trạng thái chủ đề (chạy bằng tx người dùng). Nguồn phủ phải thuộc bộ của chủ đề, hoặc bộ space của chủ đề (bộ công ty chỉ nhận khi đã nằm trong collection_ids); nguồn lạ thì KbError. */
export async function setTopicStatus(tx: Db | Tx, p: { id: string; status: KbGapStatus; by: string; coveredSourceId?: string | null }): Promise<void> {
  const [t] = await rowsOf(tx, sql`select org_id, space_id, collection_ids from kb_gap_topic where id = ${p.id}`)
  if (!t) throw new KbError('NOT_FOUND', 'Không có chủ đề này')
  const src = p.status === 'covered' ? (p.coveredSourceId ?? null) : null
  if (src) {
    const [ok] = await rowsOf(tx, sql`select 1 from kb_source s join kb_collection k on k.id = s.collection_id
      where s.id = ${src} and k.org_id = ${String(t.org_id)}
        and (k.id = any(${textArr((t.collection_ids as string[]) ?? [])}) or (k.scope = 'space' and k.space_id = ${String(t.space_id)}))`)
    if (!ok) throw new KbError('INVALID', 'Nguồn này không thuộc chủ đề')
  }
  await tx.execute(sql`update kb_gap_topic set status = ${p.status}, covered_source_id = ${src}, status_by = ${p.by}, status_at = now(), updated_at = now() where id = ${p.id}`)
}

export async function renameTopic(tx: Db | Tx, master: Buffer, p: { id: string; title: string }): Promise<void> {
  const title = p.title.trim().slice(0, TITLE_MAX)
  if (!title) throw new KbError('INVALID', 'Tên chủ đề không được để trống')
  const [t] = await rowsOf(tx, sql`select space_id from kb_gap_topic where id = ${p.id}`)
  if (!t) throw new KbError('NOT_FOUND', 'Không có chủ đề này')
  const sp = String(t.space_id)
  const sealed = seal(await spaceKeyOf(tx, master, sp), title, topicAad(p.id, 'title', sp))
  await tx.execute(sql`update kb_gap_topic set title = ${sealed}, updated_at = now() where id = ${p.id}`)
}

/**
 * Ghi nháp. Không có `state`: người dùng bấm Lưu (tx người dùng); chặn (CONFLICT) khi nháp đang xếp hàng hoặc đang viết.
 * `state: 'ready'`: worker ghi kết quả, bắt buộc kèm `lockedUntil` đã nhận; chỉ ghi khi chỗ giữ còn nguyên (trả false nếu mất)
 * và xoá chỗ giữ (draft_locked_until chỉ systemDb ghi được).
 */
export async function saveDraft(tx: Db | Tx, master: Buffer, p: { id: string; title: string; body: string; edited: boolean; note?: string | null; model?: string | null; state?: 'ready'; lockedUntil?: Date }): Promise<boolean> {
  if (p.state === 'ready' && !p.lockedUntil) throw new KbError('INVALID', 'Ghi nháp từ worker cần lockedUntil')
  const [t] = await rowsOf(tx, sql`select space_id from kb_gap_topic where id = ${p.id}`)
  if (!t) { if (p.state === 'ready') return false; throw new KbError('NOT_FOUND', 'Không có chủ đề này') }
  const sp = String(t.space_id); const key = await spaceKeyOf(tx, master, sp)
  const title = seal(key, p.title, topicAad(p.id, 'draft_title', sp)); const body = seal(key, p.body, topicAad(p.id, 'draft_body', sp))
  const note = p.note === undefined ? sql`draft_note` : p.note === null ? sql`null` : sql`${seal(key, p.note, topicAad(p.id, 'draft_note', sp))}`
  const model = p.model === undefined ? sql`draft_model` : sql`${p.model}`
  if (p.state === 'ready') {
    const r = await rowsOf(tx, sql`update kb_gap_topic set draft_title = ${title}, draft_body = ${body}, draft_note = ${note}, draft_model = ${model}, draft_edited = ${p.edited},
      draft_state = 'ready', draft_error = null, draft_at = now(), draft_locked_until = null, draft_next_try_at = null, updated_at = now()
      where id = ${p.id} and draft_state = 'drafting' and draft_locked_until = ${p.lockedUntil!.toISOString()}::timestamptz returning id`)
    return r.length > 0
  }
  const r = await rowsOf(tx, sql`update kb_gap_topic set draft_title = ${title}, draft_body = ${body}, draft_note = ${note}, draft_model = ${model}, draft_edited = ${p.edited},
    draft_state = 'ready', draft_error = null, draft_at = now(), updated_at = now()
    where id = ${p.id} and draft_state not in ('queued', 'drafting') returning id`)
  if (!r.length) throw new KbError('CONFLICT', 'Nháp đang được viết, chưa lưu được')
  return true
}

/** Xếp chủ đề vào hàng viết nháp. false nếu đang queued/drafting. Chỉ ghi cột có trong GRANT của aris_app (không đụng draft_locked_until). */
export async function queueDraft(tx: Db | Tx, p: { id: string; by: string }): Promise<boolean> {
  const r = await rowsOf(tx, sql`update kb_gap_topic set draft_state = 'queued', draft_by = ${p.by}, draft_attempts = 0, draft_next_try_at = null, draft_error = null, updated_at = now()
    where id = ${p.id} and draft_state not in ('queued', 'drafting') returning id`)
  if (r.length) return true
  const [t] = await rowsOf(tx, sql`select 1 from kb_gap_topic where id = ${p.id}`)
  if (!t) throw new KbError('NOT_FOUND', 'Không có chủ đề này')
  return false
}

export type ClaimedDraft = { id: string; orgId: string; spaceId: string; by: string; attempts: number; lockedUntil: Date }

export async function claimDrafts(sys: Db, o: { limit: number; leaseMs: number; now?: Date }): Promise<ClaimedDraft[]> {
  const now = o.now ?? new Date(); const nowIso = now.toISOString(); const until = new Date(now.getTime() + o.leaseMs)
  // Nháp đã nhận đủ số lần mà vẫn treo quá hạn giữ chỗ (worker sập): đánh lỗi, không để lặp mãi.
  await sys.execute(sql`update kb_gap_topic set draft_state = 'error', draft_error = 'Viết nháp quá lâu, đã thử 3 lần.', draft_locked_until = null, draft_next_try_at = null
    where draft_state = 'drafting' and draft_locked_until < ${nowIso}::timestamptz and draft_attempts >= ${DRAFT_MAX_ATTEMPTS}`)
  const rows = await rowsOf(sys, sql`
    update kb_gap_topic t set draft_state = 'drafting', draft_locked_until = ${until.toISOString()}::timestamptz, draft_attempts = t.draft_attempts + 1
    where t.id in (
      select t2.id from kb_gap_topic t2
      where (t2.draft_state = 'queued' and (t2.draft_next_try_at is null or t2.draft_next_try_at <= ${nowIso}::timestamptz))
         or (t2.draft_state = 'drafting' and t2.draft_locked_until < ${nowIso}::timestamptz)
      order by t2.updated_at, t2.id limit ${o.limit} for update of t2 skip locked)
    returning t.id, t.org_id, t.space_id, t.draft_by, t.draft_attempts`)
  return rows.map((x) => ({ id: String(x.id), orgId: String(x.org_id), spaceId: String(x.space_id), by: String(x.draft_by ?? ''), attempts: Number(x.draft_attempts), lockedUntil: until }))
}

/** Báo nháp lỗi. Chỉ ghi khi chỗ giữ còn nguyên. Thử lại giãn 1 phút rồi 5 phút; hết 3 lần hoặc retry=false thì 'error'. */
export async function failDraft(sys: Db, p: { id: string; lockedUntil: Date; error: string; retry: boolean; attempts: number; now?: Date }): Promise<void> {
  const held = sql`id = ${p.id} and draft_state = 'drafting' and draft_locked_until = ${p.lockedUntil.toISOString()}::timestamptz`
  if (p.retry && p.attempts < DRAFT_MAX_ATTEMPTS) {
    const next = new Date((p.now ?? new Date()).getTime() + (p.attempts <= 1 ? 60_000 : 300_000))
    await sys.execute(sql`update kb_gap_topic set draft_state = 'queued', draft_error = ${p.error}, draft_next_try_at = ${next.toISOString()}::timestamptz, draft_locked_until = null where ${held}`)
    return
  }
  await sys.execute(sql`update kb_gap_topic set draft_state = 'error', draft_error = ${p.error}, draft_next_try_at = null, draft_locked_until = null where ${held}`)
}
