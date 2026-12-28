// apps/runtime/src/kb/librarian/lint.ts
// NC6b: lint một bộ (spec 6). Mọi kiểm tra là code thuần trừ link (gọi mạng qua checkLink, nhớ 7 ngày, tối đa 50 link mỗi bộ mỗi ngày).
// Mâu thuẫn do bước viết trang tạo; ở đây chỉ đóng khi một trong hai nguồn bị xoá hay đổi nội dung.
import { LIB_LIMITS } from '@aris/contracts'
import { linkChecks, lintInputs, openConflicts, resolveIssues, saveLinkCheck, sha256, syncIssues, type Db, type LintFinding } from '@aris/db'
import { extractLinks } from './links.ts'

export interface LintDeps {
  db: Db; master: Buffer
  checkLink(url: string, signal?: AbortSignal): Promise<{ ok: boolean; status: number }>
  signal?: AbortSignal
}
const DAY = 86_400_000

export async function lintCollection(d: LintDeps, c: { collectionId: string; orgId: string }, now: Date): Promise<{ opened: number; resolved: number; checked: number }> {
  const inp = await lintInputs(d.db, d.master, c.collectionId)
  const byId = new Map(inp.sources.map((s) => [s.id, s]))
  const findings: LintFinding[] = []

  for (const p of inp.pages) {
    const changed = p.inputs.filter((i) => { const s = byId.get(i.sourceId); return !!s?.contentHash && s.contentHash !== i.contentHash }).map((i) => i.sourceId)
    if (changed.length) findings.push({ kind: 'stale', dedupeKey: `stale:${p.sourceId}`, subjectId: p.sourceId, refs: [p.sourceId, ...changed], detail: '' })
    const missing = [...new Set([...p.inputs.map((i) => i.sourceId), ...p.cites.map((x) => x.sourceId)])].filter((id) => !byId.has(id))
    if (missing.length) findings.push({ kind: 'missing_source', dedupeKey: `missing:${p.sourceId}`, subjectId: p.sourceId, refs: [p.sourceId], detail: '' })
  }
  for (const s of inp.sources) {
    if (s.status === 'error' && now.getTime() - s.since.getTime() > LIB_LIMITS.sourceErrorDays * DAY) findings.push({ kind: 'source_error', dedupeKey: `err:${s.id}`, subjectId: s.id, refs: [s.id], detail: '' })
  }
  const byHash = new Map<string, string[]>()
  for (const s of inp.sources) if (s.kind !== 'page' && s.contentHash) byHash.set(s.contentHash, [...(byHash.get(s.contentHash) ?? []), s.id])
  for (const [h, ids] of byHash) if (ids.length > 1) findings.push({ kind: 'duplicate', dedupeKey: `dup:${h}`, subjectId: ids[0]!, refs: ids, detail: '' })

  // Link: kiểm tối đa 50 link mỗi ngày, ưu tiên link chưa kiểm rồi link kiểm lâu nhất; kết quả cũ (kể cả quá 7 ngày) vẫn dùng để báo.
  const occ = inp.texts.flatMap((t) => extractLinks(t.text).map((url) => ({ sourceId: t.sourceId, url, hash: sha256(url) })))
  const uniq = [...new Map(occ.map((o) => [o.hash, o.url])).entries()]
  const cache = await linkChecks(d.db, c.orgId, uniq.map(([h]) => h))
  const fresh = (h: string) => { const r = cache.get(h); return !!r && now.getTime() - r.checkedAt.getTime() < LIB_LIMITS.linkCacheDays * DAY }
  const todo = uniq.filter(([h]) => !fresh(h)).sort(([a], [b]) => (cache.get(a)?.checkedAt.getTime() ?? 0) - (cache.get(b)?.checkedAt.getTime() ?? 0)).slice(0, LIB_LIMITS.linksPerDay)
  let checked = 0
  for (const [h, url] of todo) {
    if (d.signal?.aborted) break
    let r: { ok: boolean; status: number }
    try { r = await d.checkLink(url, d.signal) } catch { r = { ok: false, status: 0 } }
    // Bị huỷ giữa chừng: kết quả không đáng tin, không lưu, không nhớ, không báo link hỏng.
    if (d.signal?.aborted) break
    await saveLinkCheck(d.db, { orgId: c.orgId, urlHash: h, ok: r.ok, status: r.status, now })
    cache.set(h, { ...r, checkedAt: now }); checked++
  }
  for (const o of occ) if (cache.get(o.hash)?.ok === false) findings.push({ kind: 'broken_link', dedupeKey: `link:${o.sourceId}:${o.hash}`, subjectId: o.sourceId, refs: [o.sourceId], detail: o.url })

  // Mâu thuẫn: đóng khi một nguồn đã xoá hoặc hash khác lúc phát hiện.
  const gone = (await openConflicts(d.db, d.master, c.collectionId)).filter((x) => Object.entries(x.hashes).some(([id, h]) => byId.get(id)?.contentHash !== h)).map((x) => x.id)
  await resolveIssues(d.db, gone, now)
  const r = await syncIssues(d.db, d.master, { collectionId: c.collectionId, findings: [...new Map(findings.map((f) => [f.dedupeKey, f])).values()], now })
  return { opened: r.opened, resolved: r.resolved + gone.length, checked }
}
