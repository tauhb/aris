// apps/runtime/src/kb/librarian/distill.ts
// NC6b: chưng cất trang cho một bộ (spec 5.2–5.5). Bước 1 lập chủ đề khi bộ chưa có trang hoặc có nguồn mới; bước 2 viết trang mới,
// trang được gán thêm nguồn và trang cũ hơn nguồn (tối đa 8 mỗi đêm); bước 3 ghi có điều kiện (ghi thẳng hoặc đề xuất).
import { LIB_LIMITS, pageInputsSignature, stripFootnotes, topicKey, type LibrarianRun } from '@aris/contracts'
import {
  addConflict, commitLibrarianPage, createPage, librarianHelper, pageStates, readPage, schema, searchKb, sourceChunks, sourceOutlines,
  type Db, type PageState, type SourceOutline,
} from '@aris/db'
import { eq } from 'drizzle-orm'
import { askModel, BUDGET_WHY, JSON_BAD_WHY, type Candidate } from '../../memory-review/review.ts'
import { checkTopics, checkWrite, parseJsonWith, TopicsJson, WriteJson, type NumberedChunk, type TopicJob } from './parse.ts'
import { topicMessages, writeMessages } from './prompt.ts'

export interface DistillDeps {
  db: Db; master: Buffer
  /** Che bí mật trước khi gửi model: bộ space theo bí mật của space, bộ công ty chỉ che khoá theo tiền tố. */
  redact(spaceId: string | null): Promise<(t: string) => string>
  fetch?: typeof fetch; timeoutMs?: number; deepseekHosts?: string[]; signal?: AbortSignal
}
type Coll = { collectionId: string; orgId: string; spaceId: string | null; name: string }

const isStale = (p: PageState) => p.inputs.some((i) => i.current === null || i.current !== i.contentHash)
const liveInputs = (p: PageState) => p.inputs.filter((i) => i.current !== null).map((i) => ({ sourceId: i.sourceId, contentHash: i.current! }))

export async function distillCollection(d: DistillDeps, c: Coll, now: Date): Promise<LibrarianRun> {
  const run: LibrarianRun = { startedAt: now.toISOString(), finishedAt: null, pagesCreated: 0, pagesUpdated: 0, proposals: 0, skipped: [], tokensIn: 0, tokensOut: 0 }
  const done = (stopped?: LibrarianRun['stopped']): LibrarianRun => ({ ...run, finishedAt: new Date().toISOString(), ...(stopped ? { stopped } : {}) })
  const helper = await librarianHelper(d.db, c.orgId)
  if (!helper) return done('no_model')
  // Hai lần cùng ứng viên: askModel sang ứng viên sau khi lỗi mạng/429/5xx, nên đây là "thử lại một lần" (spec 11.2).
  const cands = [helper, helper] as unknown as Candidate[]
  const bot = { id: `kb:${c.collectionId}`, orgId: c.orgId, spaceId: c.spaceId ?? '' }
  const redact = await d.redact(c.spaceId)
  const ask = async <T>(messages: unknown[], parse: (t: string) => T | null, timeoutMs?: number): Promise<T | 'budget' | 'error' | 'bad'> => {
    const r = await askModel<T>(timeoutMs ? { ...d, timeoutMs: d.timeoutMs ?? timeoutMs } : d, bot, null, cands, messages, { kind: 'kb_librarian', parse, maxTokens: LIB_LIMITS.maxTokens,
      onUsage: (u) => { run.tokensIn += u.inputTokens + u.cacheReadTokens + u.cacheWriteTokens; run.tokensOut += u.outputTokens } })
    if ('value' in r) return r.value
    return r.why === BUDGET_WHY ? 'budget' : r.why === JSON_BAD_WHY ? 'bad' : 'error'
  }

  const outlines = await sourceOutlines(d.db, d.master, c.collectionId)
  const pages = await pageStates(d.db, d.master, c.collectionId)
  const [lib] = await d.db.select({ dismissed: schema.kbLibrarian.dismissedTopics }).from(schema.kbLibrarian).where(eq(schema.kbLibrarian.collectionId, c.collectionId))
  const used = new Set(pages.flatMap((p) => p.inputs.map((i) => i.sourceId)))
  const fresh = outlines.filter((o) => !used.has(o.id))
  const jobs: TopicJob[] = []

  // Bước 1: lập chủ đề.
  if (outlines.length && (!pages.length || fresh.length)) {
    const sIds = new Map(outlines.map((o, i) => [`s${i + 1}`, o.id]))
    const pIds = new Map(pages.map((p, i) => [`p${i + 1}`, p]))
    const short = new Map([...sIds].map(([k, v]) => [v, k]))
    const prompt = topicMessages({
      collection: c.name, maxNew: Math.max(0, Math.min(LIB_LIMITS.newPerNight, LIB_LIMITS.maxPages - pages.length)), dismissed: lib?.dismissed ?? [],
      sources: outlines.map((o) => ({ id: short.get(o.id)!, title: redact(o.title), headings: o.headings.map(redact), lead: redact(o.lead) })),
      pages: [...pIds].map(([id, p]) => ({ id, title: redact(p.title), summary: redact(p.summary), sources: p.inputs.map((i) => short.get(i.sourceId)).filter((x): x is string => !!x) })),
    })
    // Chỉ nhận id nguồn thực sự đã gửi trong mục lục (mục lục có trần ký tự).
    const sent = new Set(prompt.sentSources)
    for (const k of [...sIds.keys()]) if (!sent.has(k)) sIds.delete(k)
    const res = await ask(prompt.messages, parseJsonWith(TopicsJson))
    if (res === 'budget' || res === 'error') return done(res)
    if (res === 'bad') run.skipped.push({ topic: 'Lập chủ đề', why: 'model trả JSON hỏng' })
    else jobs.push(...checkTopics(res, { sources: sIds, pages: pIds, dismissed: new Set(lib?.dismissed ?? []), pageCount: pages.length }))
  }
  // Trang cũ hơn nguồn chưa có trong danh sách (bước 1 có thể đã gán thêm nguồn cho trang đó).
  for (const p of pages) if (isStale(p) && !jobs.some((j) => j.page?.sourceId === p.sourceId)) jobs.push({ title: p.title, summary: p.summary, sourceIds: liveInputs(p).map((i) => i.sourceId), page: p })
  // Ưu tiên trang có sẵn (pageStates đã xếp theo distilled_at cũ trước) rồi tới trang mới; tối đa 8.
  const order = [...jobs.filter((j) => j.page).sort((x, y) => pages.indexOf(x.page!) - pages.indexOf(y.page!)), ...jobs.filter((j) => !j.page)]

  const hashOf = new Map<string, string>([...outlines.map((o): [string, string] => [o.id, o.contentHash]), ...pages.flatMap((p) => liveInputs(p).map((i): [string, string] => [i.sourceId, i.contentHash]))])
  let writes = 0
  for (const j of order) {
    if (d.signal?.aborted || writes >= LIB_LIMITS.writesPerNight) break
    const inputs = j.sourceIds.filter((id) => hashOf.has(id)).map((id) => ({ sourceId: id, contentHash: hashOf.get(id)! }))
    if (!inputs.length) { run.skipped.push({ topic: j.title, why: 'mọi nguồn đã xoá' }); continue }
    // Đề xuất đang chờ hay vừa bị từ chối cho đúng tập nguồn này: không gọi model lại (spec 5.8).
    const lp = j.page?.lastProposal
    if (j.page && lp && (lp.status === 'pending' || lp.status === 'rejected') && lp.signature === pageInputsSignature(inputs)) continue
    const chunks = await pickChunks(d, c.collectionId, j, outlines, redact)
    if (!chunks.length) { run.skipped.push({ topic: j.title, why: 'không có đoạn nào' }); continue }
    const current = j.page ? (await readPage(d.db, d.master, j.page.sourceId))?.body ?? null : null
    writes++
    const res = await ask(writeMessages({ title: redact(j.title), summary: redact(j.summary), chunks, current: current ? redact(stripFootnotes(current)) : null }, redact), parseJsonWith(WriteJson), LIB_LIMITS.writeTimeoutMs)
    if (res === 'budget' || res === 'error') return done(res)
    if (res === 'bad') { run.skipped.push({ topic: j.title, why: 'model trả JSON hỏng' }); continue }
    const w = checkWrite(res, chunks)
    if ('why' in w) { run.skipped.push({ topic: j.title, why: w.why }); continue }
    for (const x of w.conflicts) {
      await addConflict(d.db, d.master, { collectionId: c.collectionId, pageId: j.page?.sourceId ?? null, note: x.note,
        a: { sourceId: x.a.sourceId, contentHash: hashOf.get(x.a.sourceId) ?? '' }, b: { sourceId: x.b.sourceId, contentHash: hashOf.get(x.b.sourceId) ?? '' } })
    }
    const draft = { title: w.title, summary: w.summary, body: w.body, cites: w.cites, inputs }
    if (!j.page) {
      const r = await createPage(d.db, d.master, { collectionId: c.collectionId, topicKey: topicKey(j.title), draft, now })
      if (r) run.pagesCreated++; else run.skipped.push({ topic: j.title, why: 'chủ đề đã có trang' })
      continue
    }
    const r = await commitLibrarianPage(d.db, d.master, { sourceId: j.page.sourceId, baseRevision: j.page.revision, draft, now })
    if (r.kind === 'written') run.pagesUpdated++
    else if (r.kind === 'proposed') run.proposals++
    else run.skipped.push({ topic: j.title, why: r.why })
  }
  return done()
}

/**
 * Đoạn cho một chủ đề (spec 5.4): tối đa 24 đoạn, 30.000 ký tự, chỉ trong nguồn của chủ đề (không lấy đoạn của trang khác).
 * Trước hết các đoạn khớp tiêu đề + tóm tắt (nhánh từ khoá, giới hạn nguồn), còn chỗ thì đoạn đầu mỗi nguồn theo ord.
 */
async function pickChunks(d: DistillDeps, collectionId: string, j: TopicJob, outlines: SourceOutline[], redact: (t: string) => string): Promise<NumberedChunk[]> {
  const titleOf = new Map(outlines.map((o) => [o.id, o.title]))
  const out: NumberedChunk[] = []
  const seen = new Set<string>()
  let chars = 0
  const push = (x: { chunkId: string; sourceId: string; loc: NumberedChunk['loc']; text: string }) => {
    if (seen.has(x.chunkId) || out.length >= LIB_LIMITS.chunkCount) return
    const text = redact(x.text)
    if (chars + text.length > LIB_LIMITS.chunkChars) return
    seen.add(x.chunkId); chars += text.length
    out.push({ n: out.length + 1, sourceId: x.sourceId, sourceTitle: redact(titleOf.get(x.sourceId) ?? ''), loc: x.loc, text })
  }
  const { hits } = await searchKb(d.db, d.master, { collectionIds: [collectionId], query: `${j.title} ${j.summary}`, sourceIds: j.sourceIds, limit: 10 })
  for (const h of hits) push({ chunkId: h.chunkId, sourceId: h.sourceId, loc: h.loc, text: h.text })
  const per = Math.max(1, Math.ceil((LIB_LIMITS.chunkCount - out.length) / Math.max(1, j.sourceIds.length)))
  for (const id of j.sourceIds) {
    if (out.length >= LIB_LIMITS.chunkCount) break
    const r = await sourceChunks(d.db, d.master, { sourceId: id, limit: per })
    for (const x of r.items) push({ chunkId: x.id, sourceId: id, loc: x.loc, text: x.text })
  }
  return out
}
