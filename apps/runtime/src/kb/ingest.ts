// NC6: việc nền nạp nguồn của Kho. Nhận việc bằng giữ chỗ (SKIP LOCKED), trích chữ, chia đoạn, nhúng, ghi một giao dịch.
// Lỗi tạm (mạng, quá giờ) thì thử lại giãn 1/5/15 phút; lỗi tệp thì báo ngay. Embedding lỗi không làm kẹt: ghi đoạn, bù vector sau.
import {
  chunksNeedingEmbedding, claimSources, failSource, finishSource, KB_MAX_ATTEMPTS, pruneKbSearchLog, purgeArchived, schema, setChunkEmbeddings, sha256, skipUnchanged, sourceInput,
  type ClaimedSource, type Db,
} from '@aris/db'
import { isNotNull } from 'drizzle-orm'
import { chunkSections } from './chunk.ts'
import { embedBatched, kbEmbedder } from './embed.ts'
import { ExtractError, extractSource } from './extract.ts'

const LEASE_MS = 5 * 60_000
const PER_TICK = 2
const BACKFILL_BATCH = 64
const DAY = 86_400_000

export class KbIngest {
  private running: Promise<unknown> | null = null
  private backfilling: Promise<unknown> | null = null
  private pruning: Promise<unknown> | null = null
  /** Công ty → ref model đã trả sai số chiều: không gọi lại (tốn tiền mà vector bị bỏ) tới khi quản trị chọn model khác. */
  private badRef = new Map<string, string>()
  constructor(private d: { db: Db; master: Buffer; fetchPage(url: string, signal: AbortSignal): Promise<{ html: string; url: string } | { text: string; url: string }>; fetch?: typeof fetch; signal?: AbortSignal; now?: () => Date }) {}

  async tick(): Promise<number> {
    if (this.running) return 0
    const job = (async () => {
      const claimed = await claimSources(this.d.db, { limit: PER_TICK, leaseMs: LEASE_MS, now: this.d.now?.() })
      for (const s of claimed) await this.process(s)
      return claimed.length
    })()
    this.running = job
    try { return await job } finally { this.running = null }
  }

  private async process(s: ClaimedSource): Promise<void> {
    // claimSources đã tăng attempts: s.attempts là lần thử hiện tại.
    const attempts = s.attempts
    try {
      const input = await sourceInput(this.d.db, this.d.master, s)
      const ex = await extractSource({ kind: s.kind, mime: s.mime, title: s.title, data: input.data, body: input.body, url: s.url }, { fetchPage: this.d.fetchPage, signal: this.d.signal })
      const hash = sha256(ex.hashInput)
      if (s.contentHash && s.contentHash === hash) { await skipUnchanged(this.d.db, { id: s.id, lockedUntil: s.lockedUntil }); return }
      const title = ex.title?.trim() || undefined
      const chunks = chunkSections(ex.sections, title ?? s.title)
      const e = await this.embedderFor(s.orgId)
      const vectors = e && chunks.length
        ? await embedBatched(e, chunks.map((c) => c.indexText), { usage: { db: this.d.db, orgId: s.orgId, spaceId: s.spaceId ?? '', botId: `kb:${s.collectionId}`, userId: s.kind === 'page' ? null : s.addedBy }, signal: this.d.signal,
          onBadDims: (dims) => this.markBad(s.orgId, e.ref, dims) })
        : null
      // false: nguồn đã bị xếp lại hàng hoặc người khác giữ chỗ: dừng, không báo lỗi.
      await finishSource(this.d.db, this.d.master, { source: s, contentHash: hash, embedModel: vectors ? e!.model : null, title: s.kind === 'url' ? title : undefined,
        chunks: chunks.map((c, i) => ({ ...c, embedding: vectors?.[i] ?? null })) })
    } catch (err) {
      // Đang tắt: để hết hạn giữ chỗ rồi nhận lại, không tốn một lần thử.
      if (this.d.signal?.aborted) return
      const now = this.d.now?.()
      if (err instanceof ExtractError) {
        const msg = err.retry && attempts >= KB_MAX_ATTEMPTS ? `${err.message.replace(/\.$/, '')}, đã thử ${KB_MAX_ATTEMPTS} lần.` : err.message
        await failSource(this.d.db, { id: s.id, lockedUntil: s.lockedUntil, error: msg, retry: err.retry, attempts, now })
      } else {
        console.warn(`[kho] nguồn ${s.id} lỗi: ${(err as Error).name}`)
        await failSource(this.d.db, { id: s.id, lockedUntil: s.lockedUntil, error: attempts >= KB_MAX_ATTEMPTS ? `Lỗi khi xử lý, đã thử ${KB_MAX_ATTEMPTS} lần.` : 'Lỗi tạm thời, sẽ thử lại.', retry: true, attempts, now })
      }
    }
  }

  /** Model embedding của công ty, trừ khi model đó đã trả sai số chiều (đánh dấu theo ref, chọn model khác thì hết). */
  private async embedderFor(orgId: string) {
    const e = await kbEmbedder(this.d.db, this.d.master, orgId, { fetch: this.d.fetch })
    if (!e) { this.badRef.delete(orgId); return null }
    return this.badRef.get(orgId) === e.ref ? null : e
  }

  private markBad(orgId: string, ref: string, dims: number) {
    if (this.badRef.get(orgId) === ref) return
    this.badRef.set(orgId, ref)
    console.warn(`[kho] model embedding ${ref} của công ty ${orgId} trả ${dims} chiều, Kho cần 1.024 chiều: ngừng nhúng tới khi chọn model khác.`)
  }

  /** Bù vector cho mọi công ty đã chọn model: đoạn null hoặc khác model hiện hành (đổi model thì nạp lại dần ở đây). Không chạy chồng. */
  async backfill(): Promise<number> {
    if (this.backfilling) return 0
    const job = this.doBackfill()
    this.backfilling = job
    try { return await job } finally { this.backfilling = null }
  }

  private async doBackfill(): Promise<number> {
    let done = 0
    const orgs = await this.d.db.select({ orgId: schema.orgPolicy.orgId }).from(schema.orgPolicy).where(isNotNull(schema.orgPolicy.kbEmbedding))
    for (const { orgId } of orgs) {
      if (this.d.signal?.aborted) break
      const e = await this.embedderFor(orgId)
      if (!e) continue
      const need = await chunksNeedingEmbedding(this.d.db, this.d.master, { orgId, model: e.model, limit: BACKFILL_BATCH })
      // Mỗi bộ một lần gọi để usage tính đúng bộ và space.
      const groups = new Map<string, typeof need>()
      for (const n of need) { const g = groups.get(n.collectionId); if (g) g.push(n); else groups.set(n.collectionId, [n]) }
      for (const [collectionId, rows] of groups) {
        let badDims = false
        const v = await embedBatched(e, rows.map((n) => n.indexText), { usage: { db: this.d.db, orgId, spaceId: rows[0]!.spaceId ?? '', botId: `kb:${collectionId}`, userId: null }, signal: this.d.signal,
          onBadDims: (dims) => { badDims = true; this.markBad(orgId, e.ref, dims) } })
        // Sai số chiều: dừng cả công ty ở lượt này và các lượt sau (không trả tiền lại mỗi phút cho vector bị bỏ).
        if (badDims) break
        if (!v) continue
        await setChunkEmbeddings(this.d.db, e.model, rows.map((n, i) => ({ id: n.id, embedding: v[i]! })))
        done += rows.length
      }
    }
    return done
  }

  async prune(): Promise<void> {
    if (this.pruning) return
    const job = (async () => {
      const now = this.d.now?.() ?? new Date()
      await purgeArchived(this.d.db, new Date(now.getTime() - 30 * DAY))
      await pruneKbSearchLog(this.d.db, new Date(now.getTime() - 90 * DAY))
    })()
    this.pruning = job
    try { await job } finally { this.pruning = null }
  }

  async idle(): Promise<void> { await Promise.allSettled([this.running, this.backfilling, this.pruning]) }
}
