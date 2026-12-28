// NC6: số trích dẫn theo lượt. kb_search gán số liên tục trong lượt; khi bot trả lời, finalize giữ số khớp đoạn đã tìm, xoá số bịa.
import { citationNums, keepValidCitations, sourcesLine, stripCitations, type CitationItem, type CitationsCard } from '@aris/contracts'
import { markAnswerCited, type Db, type KbHit } from '@aris/db'

const TTL_MS = 2 * 3_600_000
const CITATIONS_MAX = 50
type Run = { at: number; byChunk: Map<string, number>; items: Map<number, CitationItem> }

export class CitationBook {
  private runs = new Map<string, Run>()
  private run(runId: string): Run {
    let r = this.runs.get(runId)
    if (!r) { r = { at: Date.now(), byChunk: new Map(), items: new Map() }; this.runs.set(runId, r) }
    r.at = Date.now()
    return r
  }
  assign(runId: string, hits: KbHit[]): Array<{ n: number; hit: KbHit }> {
    const r = this.run(runId)
    return hits.map((h) => {
      let n = r.byChunk.get(h.chunkId)
      if (!n) {
        n = r.items.size + 1
        r.byChunk.set(h.chunkId, n)
        r.items.set(n, { n, sourceId: h.sourceId, chunkId: h.chunkId, collectionId: h.collectionId, title: h.title, loc: h.loc, ...(h.sourceKind === 'page' ? { page: true } : {}) })
      }
      return { n, hit: h }
    })
  }
  finalize(runId: string, text: string): { text: string; card: CitationsCard | null } {
    const r = this.runs.get(runId)
    // Lượt chưa gọi kb_search (hoặc sổ đã dọn): không đụng chữ. `[1]` của bot không dùng Kho là mảng, liên kết tham chiếu…, không phải trích dẫn.
    if (!r) return { text, card: null }
    const valid = new Set(r.items.keys())
    const clean = citationNums(text).length ? keepValidCitations(text, valid) : text
    // CitationsCard nhận tối đa 50 mục: giữ 50 số nhỏ nhất để thẻ không bị channels bỏ cả; số lớn hơn bỏ khỏi chữ như số bịa.
    const all = citationNums(clean).filter((n) => valid.has(n)).sort((a, b) => a - b)
    const used = all.slice(0, CITATIONS_MAX)
    const out = all.length > used.length ? keepValidCitations(clean, new Set(used)) : clean
    return { text: out, card: used.length ? { kind: 'citations', items: used.map((n) => r.items.get(n)!) } : null }
  }
  has(runId: string): boolean { return this.runs.has(runId) }
  drop(runId: string): void { this.runs.delete(runId) }
  sweep(now = Date.now()): void { for (const [k, v] of this.runs) if (now - v.at > TTL_MS) this.runs.delete(k) }
}

/** finalize + ghi `answer_cited` (NC6d) cho lượt đã gọi kb_search. Ghi lỗi chỉ cảnh báo, không chặn trả lời. */
export const citeAndMark = (book: CitationBook, db: Db) => (runId: string, text: string): { text: string; card: CitationsCard | null } => {
  const had = book.has(runId)
  const r = book.finalize(runId, text)
  if (had) void markAnswerCited(db, runId, !!r.card).catch(() => console.warn('[kho] ghi answer_cited lỗi'))
  return r
}

/**
 * Chữ gửi khách của lượt khách có trích dẫn. `show`: mọi bộ được trích đều bật hiện nguồn cho khách → giữ số, thêm dòng "Nguồn: …".
 * Không hiện: bỏ số khỏi chữ gửi khách, trả dòng "Nguồn bot dùng: …" cho nhân viên xem trong hộp thư.
 */
export function guestReply(text: string, items: CitationItem[], show: boolean): { text: string; sources?: string } {
  if (!items.length) return { text }
  if (show) return { text: `${text}\n\n${sourcesLine(items)}` }
  return { text: stripCitations(text), sources: `Nguồn bot dùng: ${sourcesLine(items).replace(/^Nguồn: /, '')}` }
}
