// NC6d: việc nền gom lỗ hổng tri thức (câu hỏi Kho không có đáp) thành chủ đề (§4.2).
// Gom (tạo, nhập, đánh dấu) rồi mới dọn chủ đề rỗng, tuần tự trong một job. pruneEmptyTopics không có thời gian ân hạn nên không bao giờ để hai lượt gom chạy song song.
import { jaccard, KB_GAP_GROUP_BATCH, KB_GAP_LEXICAL_JACCARD, KB_GAP_TOPIC_SIMILARITY, tokenSet } from '@aris/contracts'
import { createTopic, gapBatch, joinTopic, markGrouped, pruneEmptyTopics, reopenLostCovers, topicsForSpace, type Db, type GapCandidate, type TopicSeed } from '@aris/db'
import { sql } from 'drizzle-orm'

const cosine = (a: number[], b: number[]): number => {
  if (a.length !== b.length || a.length === 0) return -1
  let dot = 0, na = 0, nb = 0
  for (let i = 0; i < a.length; i++) { dot += a[i]! * b[i]!; na += a[i]! * a[i]!; nb += b[i]! * b[i]! }
  return na > 0 && nb > 0 ? dot / Math.sqrt(na * nb) : -1
}
const normalize = (v: number[]): number[] => { const n = Math.hypot(...v); return n > 0 ? v.map((x) => x / n) : v }

export class KbGapGrouper {
  private running: Promise<number> | null = null
  constructor(private d: { db: Db; master: Buffer; now?: () => Date }) {}

  /**
   * Gom một lượt. Lượt toàn cục (timer) gặp lượt đang chạy thì bỏ qua (trả 0). Lượt theo space ("Gom ngay") chờ lượt đang chạy xong rồi mới chạy lượt của mình.
   * Trả số dòng đã gán chủ đề.
   */
  async tick(o: { orgId?: string; spaceId?: string } = {}): Promise<number> {
    const prev = this.running
    if (prev && !o.spaceId) return 0
    const job = (async () => {
      if (prev) await prev.catch(() => {})
      return this.run(o)
    })()
    this.running = job
    try { return await job } finally { if (this.running === job) this.running = null }
  }

  /** Chờ lượt đang chạy (kể cả lượt xếp hàng sau nó) xong, cho lúc tắt máy. */
  async idle(): Promise<void> {
    while (this.running) { const r = this.running; await r.catch(() => {}); if (this.running === r) this.running = null }
  }

  private async run(o: { orgId?: string; spaceId?: string }): Promise<number> {
    const { db, master } = this.d
    const orgs = o.orgId ? [o.orgId] : await this.pendingOrgs(o.spaceId)
    let grouped = 0
    // Mỗi công ty tối đa KB_GAP_GROUP_BATCH dòng mỗi lượt (spec §4.2), để một công ty ồn không nuốt cả lượt.
    for (const orgId of orgs) {
      const { gaps, skip } = await gapBatch(db, master, { orgId, ...(o.spaceId ? { spaceId: o.spaceId } : {}), limit: KB_GAP_GROUP_BATCH, now: this.d.now?.() })
      await markGrouped(db, skip, null)
      const bySpace = new Map<string, GapCandidate[]>()
      for (const g of gaps) bySpace.set(g.spaceId, [...(bySpace.get(g.spaceId) ?? []), g])
      for (const [spaceId, list] of bySpace) grouped += await this.groupSpace(spaceId, list)
    }
    await reopenLostCovers(db)
    await pruneEmptyTopics(db)
    return grouped
  }

  private async pendingOrgs(spaceId?: string): Promise<string[]> {
    const r = await this.d.db.execute(sql`select distinct org_id from kb_search_log where grouped_at is null${spaceId ? sql` and space_id = ${spaceId}` : sql``}`)
    return (r.rows as Array<{ org_id: string }>).map((x) => String(x.org_id))
  }

  private async groupSpace(spaceId: string, gaps: GapCandidate[]): Promise<number> {
    const { db, master } = this.d
    const topics: TopicSeed[] = await topicsForSpace(db, master, spaceId)
    let n = 0
    for (const g of gaps) {
      const emb = g.embedding && g.embedding.length > 0 ? g.embedding : null
      let best: TopicSeed | null = null
      if (emb) {
        let bestSim = KB_GAP_TOPIC_SIMILARITY
        for (const t of topics) {
          if (!t.centroid || !g.embedModel || t.embedModel !== g.embedModel) continue
          const s = cosine(emb, t.centroid)
          if (s >= bestSim) { best = t; bestSim = s }
        }
      } else {
        const qs = tokenSet(g.query)
        let bestJ = KB_GAP_LEXICAL_JACCARD
        for (const t of topics) {
          if (t.centroid || !t.firstQuery) continue
          const j = jaccard(qs, tokenSet(t.firstQuery))
          if (j >= bestJ) { best = t; bestJ = j }
        }
      }
      let topicId: string
      if (best) {
        topicId = best.id
        await joinTopic(db, { topicId, embedding: emb, collectionIds: g.collectionIds })
        // Giữ bản trong bộ nhớ khớp với joinTopic.
        if (emb && best.centroid && best.centroid.length === emb.length) {
          best.centroid = normalize(best.centroid.map((x, i) => (x * best.memberCount + emb[i]!) / (best.memberCount + 1)))
          best.memberCount += 1
        }
      } else {
        topicId = await createTopic(db, master, { orgId: g.orgId, spaceId, title: g.query, collectionIds: g.collectionIds, embedding: emb, embedModel: emb ? g.embedModel : null })
        topics.push({ id: topicId, spaceId, centroid: emb, embedModel: emb ? g.embedModel : null, memberCount: emb ? 1 : 0, firstQuery: g.query })
      }
      await markGrouped(db, [g.logId], topicId)
      n++
    }
    return n
  }
}
