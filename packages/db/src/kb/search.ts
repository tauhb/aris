// packages/db/src/kb/search.ts
import { departedSpaceSql } from '../departed.ts'
import { foldVi, KB_DIM, KB_LIMITS, KB_RERANK_CANDIDATES, type KbLoc } from '@aris/contracts'
import { and, asc, eq, inArray, isNull, lt, ne, or, sql } from 'drizzle-orm'
import type { Db } from '../client.ts'
import { open, seal } from '../crypto.ts'
import { spaceKeyOf } from '../memory.ts'
import { kbChunk, kbCollection, kbSearchLog, kbSource, kbSync } from '../schema/app.ts'
import type { Tx } from '../tenant.ts'
import { chunkAad, kbKey, queryAad, seatOf } from './keys.ts'
import type { KbSourceKind } from './sources.ts'

export interface KbHit { chunkId: string; sourceId: string; collectionId: string; title: string; sourceKind: KbSourceKind; loc: KbLoc; text: string; score: number; via: 'lexical' | 'vector' | 'both'; similarity: number | null }

type Row = { id: string; source_id: string; collection_id: string; title: string; kind: KbSourceKind; loc: KbLoc; body: string; ord: number; sim?: number }

export async function searchKb(db: Db | Tx, master: Buffer, input: { collectionIds: string[]; query: string; embedding?: number[] | null; embedModel?: string | null; limit?: number; minSimilarity?: number;
  filter?: { titleLike?: string[]; updatedAfter?: Date }; candidates?: number; sourceIds?: string[] }): Promise<{ hits: KbHit[]; topSimilarity: number | null }> {
  const limit = Math.min(Math.max(input.limit ?? KB_LIMITS.searchDefault, 1), KB_LIMITS.searchMax)
  const ids = [...new Set(input.collectionIds)]
  if (!ids.length || !input.query.trim()) return { hits: [], topSimilarity: null }
  // Nối các từ bằng OR để câu hỏi dài vẫn khớp đoạn chỉ chứa một phần từ khoá; xếp hạng bằng ts_rank_cd.
  const words = [...new Set((foldVi(input.query).match(/[\p{L}\p{N}]+/gu) ?? []).map((w) => w.slice(0, 64)))].slice(0, 32)
  const tsq = words.join(' | ')
  if (!tsq) return { hits: [], topSimilarity: null }
  const idList = sql.join(ids.map((i) => sql`${i}`), sql`, `)
  const f = input.filter ?? {}
  // Postgres không có hàm bỏ dấu: lọc theo tên nguồn ở JS rồi đưa danh sách id nguồn vào cả hai nhánh.
  let srcCond = sql``
  const likes = (f.titleLike ?? []).map((t) => foldVi(t).trim()).filter(Boolean)
  if (likes.length) {
    const srcs = await db.select({ id: kbSource.id, title: kbSource.title }).from(kbSource).where(inArray(kbSource.collectionId, ids))
    const ok = srcs.filter((s) => { const t = foldVi(s.title); return likes.some((l) => t.includes(l)) }).map((s) => s.id)
    if (!ok.length) return { hits: [], topSimilarity: null }
    srcCond = sql` and s.id in (${sql.join(ok.map((i) => sql`${i}`), sql`, `)})`
  }
  const dateCond = f.updatedAfter ? sql` and coalesce(s.content_updated_at, s.created_at) >= ${f.updatedAfter.toISOString()}::timestamptz` : sql``
  const cut = Math.min(Math.max(input.candidates ?? 0, limit), KB_RERANK_CANDIDATES)
  // NC6b: Thủ thư lấy đoạn chỉ trong các nguồn của một chủ đề.
  const srcFilter = input.sourceIds?.length ? sql`and c.source_id in (${sql.join(input.sourceIds.map((i) => sql`${i}`), sql`, `)})` : sql``
  let vec: Row[] = []
  if (input.embedding && input.embedModel && input.embedding.length === KB_DIM && input.embedding.every((x) => Number.isFinite(x))) {
    const v = `[${input.embedding.join(',')}]`
    // Chỉ mục HNSW là một chỉ mục chung cho mọi công ty: quét thường chỉ lấy ef_search ứng viên gần nhất toàn bảng rồi mới lọc theo bộ,
    // nên bộ nhỏ giữa bảng lớn sẽ trắng nhánh vector. Quét lặp (relaxed_order) đi tiếp tới khi đủ dòng qua bộ lọc; thứ tự cuối xếp lại bên ngoài.
    vec = await db.transaction(async (tx) => {
      await tx.execute(sql`set local hnsw.iterative_scan = relaxed_order`)
      await tx.execute(sql`set local hnsw.ef_search = 100`)
      await tx.execute(sql`set local hnsw.max_scan_tuples = 50000`)
      return (await tx.execute(sql`
      with near as materialized (
        select c.id, c.source_id, c.collection_id, s.title, s.kind, c.loc, c.body, c.ord, c.embedding <=> ${v}::vector as dist
        from kb_chunk c join kb_source s on s.id = c.source_id join kb_collection k on k.id = c.collection_id
        where c.collection_id in (${idList}) and k.archived_at is null ${srcFilter} and c.embedding is not null and c.embed_model = ${input.embedModel}${srcCond}${dateCond}
        order by c.embedding <=> ${v}::vector limit ${KB_LIMITS.branch})
      select id, source_id, collection_id, title, kind, loc, body, ord, 1 - dist as sim from near order by dist, id`)).rows as Row[]
    })
  }
  // Đoạn chỉ nhánh chữ trúng (nhánh vector không trúng đoạn đó với cosine ≥ minSimilarity, hoặc không có embedding) phải khớp ít nhất
  // nửa số từ khác nhau (làm tròn lên) của câu hỏi; không thì câu ngoài tài liệu luôn khớp vài từ chung chung ("có", "không", "công ty")
  // và không bao giờ ra "không tìm thấy". Nhánh vector luôn trả các đoạn gần nhất, nên kho nhỏ thì đoạn nào cũng "trúng" vector: phải xét ngưỡng.
  const need = Math.ceil(words.length / 2)
  const wordList = sql.join(words.map((w) => sql`${w}`), sql`, `)
  const strong = vec.filter((r) => Number(r.sim) >= (input.minSimilarity ?? 0))
  const vecIds = strong.length ? sql.join(strong.map((r) => sql`${r.id}`), sql`, `) : sql`null`
  const lex = (await db.execute(sql`
    select c.id, c.source_id, c.collection_id, s.title, s.kind, c.loc, c.body, c.ord
    from kb_chunk c join kb_source s on s.id = c.source_id join kb_collection k on k.id = c.collection_id
    where c.collection_id in (${idList}) and k.archived_at is null ${srcFilter} and c.tsv @@ to_tsquery('simple', ${tsq})${srcCond}${dateCond}
      and (c.id in (${vecIds}) or (select count(*) from unnest(array[${wordList}]::text[]) w where c.tsv @@ to_tsquery('simple', w)) >= ${need})
    order by ts_rank_cd(c.tsv, to_tsquery('simple', ${tsq})) desc, c.id limit ${KB_LIMITS.branch}`)).rows as Row[]
  const fused = new Map<string, { row: Row; score: number; lex: boolean; vec: boolean; sim: number | null }>()
  lex.forEach((r, i) => fused.set(r.id, { row: r, score: 1 / (KB_LIMITS.rrfK + i + 1), lex: true, vec: false, sim: null }))
  vec.forEach((r, i) => {
    const cur = fused.get(r.id)
    const add = 1 / (KB_LIMITS.rrfK + i + 1)
    if (cur) { cur.score += add; cur.vec = true; cur.sim = Number(r.sim) } else fused.set(r.id, { row: r, score: add, lex: false, vec: true, sim: Number(r.sim) })
  })
  // Bỏ đoạn liền kề cùng nguồn (chồng lặp): giữ đoạn điểm cao hơn.
  const ranked = [...fused.values()].sort((a, b) => b.score - a.score)
  const picked: typeof ranked = []
  for (const f of ranked) {
    if (picked.some((p) => p.row.source_id === f.row.source_id && Math.abs(p.row.ord - f.row.ord) === 1)) continue
    picked.push(f)
    if (picked.length === cut) break
  }
  const seats = new Map<string, { seat: ReturnType<typeof seatOf>; key: Buffer }>()
  const seatFor = async (collectionId: string) => {
    let v = seats.get(collectionId)
    if (!v) {
      const [c] = await db.select({ scope: kbCollection.scope, orgId: kbCollection.orgId, spaceId: kbCollection.spaceId }).from(kbCollection).where(eq(kbCollection.id, collectionId))
      const seat = seatOf(c!)
      v = { seat, key: await kbKey(db, master, seat) }
      seats.set(collectionId, v)
    }
    return v
  }
  const hits: KbHit[] = []
  for (const f of picked) {
    const { seat, key } = await seatFor(f.row.collection_id)
    const text = open(key, f.row.body, chunkAad(f.row.id, seat))
    hits.push({ chunkId: f.row.id, sourceId: f.row.source_id, collectionId: f.row.collection_id, title: f.row.title, sourceKind: f.row.kind, loc: f.row.loc ?? {}, text, score: f.score,
      via: f.lex && f.vec ? 'both' : f.lex ? 'lexical' : 'vector', similarity: f.sim })
  }
  const top = vec.length ? Math.max(...vec.map((r) => Number(r.sim))) : null
  return { hits, topSimilarity: top }
}

export async function logKbSearch(sys: Db, master: Buffer, row: { orgId: string; spaceId: string; botId: string; runId: string | null; query: string; collectionIds: string[]; hits: number; topSimilarity: number | null; guest: boolean;
  queryEmbedding?: number[] | null; queryEmbedModel?: string | null; reranked?: boolean }): Promise<void> {
  const id = crypto.randomUUID()
  const key = await spaceKeyOf(sys as unknown as Tx, master, row.spaceId)
  const qe = row.queryEmbedding && row.queryEmbedding.length === KB_DIM && row.queryEmbedding.every((x) => Number.isFinite(x)) ? row.queryEmbedding : null
  await sys.insert(kbSearchLog).values({ id, orgId: row.orgId, spaceId: row.spaceId, botId: row.botId, runId: row.runId, query: seal(key, row.query.slice(0, KB_LIMITS.logQueryChars), queryAad(id, row.spaceId)),
    collectionIds: row.collectionIds, hits: row.hits, topSimilarity: row.topSimilarity, guest: row.guest,
    queryEmbedding: qe, queryEmbedModel: qe ? (row.queryEmbedModel ?? null) : null, reranked: row.reranked ?? false })
}

/**
 * Đánh dấu câu trả lời của lượt chạy có trích Kho hay không. finalize chạy ở mỗi tin bot nên:
 * tin có trích → true cho mọi dòng của run (nâng cả dòng đang false); tin không trích → chỉ ghi false vào dòng đang null.
 * Chạy bằng systemDb (aris_app không có quyền UPDATE).
 */
export async function markAnswerCited(sys: Db, runId: string, cited: boolean): Promise<number> {
  if (!cited) return (await sys.update(kbSearchLog).set({ answerCited: false }).where(and(eq(kbSearchLog.runId, runId), isNull(kbSearchLog.answerCited))).returning({ id: kbSearchLog.id })).length
  // Câu đã được trả lời không còn là lỗ hổng: dòng đang false hoặc đã gom vào chủ đề (kể cả dòng null từng quá hạn bị coi là lỗ hổng) gỡ khỏi chủ đề và để lượt gom sau xét lại (sẽ vào skip). Chủ đề rỗng do pruneEmptyTopics dọn.
  return (await sys.update(kbSearchLog).set({ answerCited: true, groupedAt: sql`case when ${kbSearchLog.answerCited} is false or ${kbSearchLog.gapTopicId} is not null then null else ${kbSearchLog.groupedAt} end`,
    gapTopicId: sql`null` })
    .where(and(eq(kbSearchLog.runId, runId), or(isNull(kbSearchLog.answerCited), eq(kbSearchLog.answerCited, false)))).returning({ id: kbSearchLog.id })).length
}

export async function pruneKbSearchLog(sys: Db, before: Date): Promise<number> {
  return (await sys.delete(kbSearchLog).where(lt(kbSearchLog.createdAt, before)).returning({ id: kbSearchLog.id })).length
}

export async function chunksNeedingEmbedding(sys: Db, master: Buffer, o: { orgId: string; model: string; limit: number }): Promise<Array<{ id: string; indexText: string; spaceId: string | null; collectionId: string }>> {
  const rows = await sys.select({ id: kbChunk.id, body: kbChunk.body, loc: kbChunk.loc, title: kbSource.title, scope: kbCollection.scope, orgId: kbCollection.orgId, spaceId: kbCollection.spaceId, collectionId: kbChunk.collectionId })
    .from(kbChunk).innerJoin(kbSource, eq(kbSource.id, kbChunk.sourceId)).innerJoin(kbCollection, eq(kbCollection.id, kbChunk.collectionId))
    .where(and(eq(kbChunk.orgId, o.orgId), isNull(kbCollection.archivedAt), sql`not ${departedSpaceSql(kbCollection.spaceId)}`, or(isNull(kbChunk.embedding), ne(kbChunk.embedModel, o.model)))).orderBy(asc(kbChunk.id)).limit(o.limit)
  const out: Array<{ id: string; indexText: string; spaceId: string | null; collectionId: string }> = []
  const keys = new Map<string, Buffer>()
  for (const r of rows) {
    try {
      const seat = seatOf(r)
      let key = keys.get(r.collectionId)
      if (!key) { key = await kbKey(sys, master, seat); keys.set(r.collectionId, key) }
      const text = open(key, r.body, chunkAad(r.id, seat))
      out.push({ id: r.id, indexText: [r.title, r.loc?.heading, text].filter(Boolean).join(' — '), spaceId: r.spaceId, collectionId: r.collectionId })
    } catch (e) {
      console.warn(`[kb] bỏ qua đoạn ${r.id} vì không giải mã được:`, e instanceof Error ? e.message : e)
    }
  }
  return out
}

export async function setChunkEmbeddings(sys: Db, model: string, rows: Array<{ id: string; embedding: number[] }>): Promise<void> {
  if (!rows.length) return
  await sys.transaction(async (tx) => {
    for (const r of rows) await tx.update(kbChunk).set({ embedding: r.embedding, embedModel: model }).where(eq(kbChunk.id, r.id))
    const ids = rows.map((r) => r.id)
    await tx.execute(sql`update kb_source s set status = 'ready' where s.status = 'ready_lexical'
      and s.id in (select source_id from kb_chunk where id in (${sql.join(ids.map((i) => sql`${i}`), sql`, `)}))
      and not exists (select 1 from kb_chunk c where c.source_id = s.id and (c.embedding is null or c.embed_model <> ${model}))`)
  })
}

export async function readChunk(tx: Db | Tx, master: Buffer, chunkId: string) {
  const [r] = await tx.select({ id: kbChunk.id, sourceId: kbChunk.sourceId, collectionId: kbChunk.collectionId, ord: kbChunk.ord, loc: kbChunk.loc, body: kbChunk.body,
    title: kbSource.title, externalUrl: kbSource.externalUrl, syncKind: kbSync.kind, collectionName: kbCollection.name, scope: kbCollection.scope, orgId: kbCollection.orgId, spaceId: kbCollection.spaceId })
    .from(kbChunk).innerJoin(kbSource, eq(kbSource.id, kbChunk.sourceId)).innerJoin(kbCollection, eq(kbCollection.id, kbChunk.collectionId))
    .leftJoin(kbSync, eq(kbSync.id, kbSource.syncId)).where(eq(kbChunk.id, chunkId))
  if (!r) return null
  const seat = seatOf(r)
  return { id: r.id, sourceId: r.sourceId, collectionId: r.collectionId, collectionName: r.collectionName, title: r.title, externalUrl: r.externalUrl ?? null, syncKind: r.syncKind ?? null, loc: r.loc, ord: r.ord, text: open(await kbKey(tx, master, seat), r.body, chunkAad(r.id, seat)) }
}
