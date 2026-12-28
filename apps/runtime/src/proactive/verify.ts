// Kiểm đề xuất của model bằng code (NC21a): dẫn chứng phải có thật và trích nguyên văn, bot phải của người đó, không trùng.
import { suggestionKey } from '@aris/db'

export const QUOTE_MIN_CHARS = 8

export interface Source { kind: 'memory' | 'message' | 'open_work' | 'routine'; sourceId: string; botId: string | null; spaceId: string; label: string; text: string; link: string | null; at: string }
export interface Draft { botId: string; title: string; draft: string; evidence: Array<{ kind: Source['kind']; sourceId: string; quote: string }> }
export type Rejection = 'bot' | 'source' | 'quote' | 'duplicate'

/** Chuẩn hoá để so trích dẫn: NFC, gộp khoảng trắng, bỏ khoảng trắng đầu cuối, chữ thường. */
export const norm = (s: string): string => s.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase()

export function checkDrafts(
  drafts: Draft[],
  ctx: { sources: Source[]; bots: Array<{ id: string; spaceId: string }>; blockedKeys: Set<string> },
): { kept: Array<Draft & { spaceId: string; key: string }>; rejected: Array<{ draft: Draft; why: Rejection }> } {
  const byId = new Map(ctx.sources.map((s) => [`${s.kind}|${s.sourceId}`, s]))
  const bots = new Map(ctx.bots.map((b) => [b.id, b]))
  const seen = new Set(ctx.blockedKeys)
  const kept: Array<Draft & { spaceId: string; key: string }> = []
  const rejected: Array<{ draft: Draft; why: Rejection }> = []
  for (const dr of drafts) {
    const b = bots.get(dr.botId)
    if (!b) { rejected.push({ draft: dr, why: 'bot' }); continue }
    let why: Rejection | null = dr.evidence.length === 0 || dr.evidence.length > 3 ? 'source' : null
    for (const e of why ? [] : dr.evidence) {
      const s = byId.get(`${e.kind}|${e.sourceId}`)
      if (!s) { why = 'source'; break }
      const q = norm(e.quote)
      if (q.length < QUOTE_MIN_CHARS || !norm(s.text).includes(q)) { why = 'quote'; break }
    }
    if (why) { rejected.push({ draft: dr, why }); continue }
    const key = suggestionKey(dr.botId, dr.title)
    if (seen.has(key)) { rejected.push({ draft: dr, why: 'duplicate' }); continue }
    seen.add(key)
    kept.push({ ...dr, spaceId: b.spaceId, key })
  }
  return { kept, rejected }
}
