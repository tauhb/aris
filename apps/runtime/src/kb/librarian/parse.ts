// apps/runtime/src/kb/librarian/parse.ts
// NC6b: soát đầu ra model của Thủ thư. Chỉ nhận JSON đúng khuôn; mọi id phải thuộc tập id đã gửi; số trích phải trỏ đoạn đã gửi.
import { citationNums, keepValidCitations, LIB_LIMITS, toFootnotes, topicKey, type KbLoc, type PageCite } from '@aris/contracts'
import type { PageState } from '@aris/db'
import { z } from 'zod'

export const TopicsJson = z.object({ topics: z.array(z.object({
  title: z.string().trim().min(1).max(LIB_LIMITS.titleChars), summary: z.string().max(500).default(''), sources: z.array(z.string()).max(60), page: z.string().optional(),
})).max(60) })
export type TopicsJson = z.infer<typeof TopicsJson>
export const WriteJson = z.object({
  title: z.string().trim().min(1).max(LIB_LIMITS.titleChars), summary: z.string().max(500).default(''), body: z.string().min(1).max(80_000),
  conflicts: z.array(z.object({ a: z.number().int(), b: z.number().int(), note: z.string().max(500) })).max(20).default([]),
})
export type WriteJson = z.infer<typeof WriteJson>

/** Bỏ rào ```json nếu có rồi kiểm khuôn; hỏng thì null (askModel gọi lại một lần). */
export function parseJsonWith<T>(schema: z.ZodType<T>): (text: string) => T | null {
  return (text) => {
    const raw = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
    try { const r = schema.safeParse(JSON.parse(raw)); return r.success ? r.data : null } catch { return null }
  }
}

export interface NumberedChunk { n: number; sourceId: string; sourceTitle: string; loc: KbLoc; text: string }
export interface TopicJob { title: string; summary: string; sourceIds: string[]; page?: PageState }

/**
 * Bước 1 (spec 5.3): đổi id rút gọn sang id thật, bỏ nguồn lạ, chủ đề không nguồn, chủ đề đã xoá; chủ đề trùng khoá thì gộp;
 * chủ đề trỏ trang có sẵn (`page`, hoặc trùng khoá với trang có sẵn) thành việc viết lại trang đó với nguồn cũ cộng nguồn mới.
 * Trần trang mới: min(5 mỗi đêm, 30 − số trang hiện có).
 */
export function checkTopics(raw: TopicsJson, ctx: { sources: Map<string, string>; pages: Map<string, PageState>; dismissed: Set<string>; pageCount: number }): TopicJob[] {
  const byPage = new Map<string, TopicJob>()
  const fresh = new Map<string, TopicJob>()
  const pagesByKey = new Map([...ctx.pages.values()].map((p) => [p.topicKey, p]))
  const add = (j: TopicJob, ids: string[]) => { for (const id of ids) if (!j.sourceIds.includes(id)) j.sourceIds.push(id) }
  for (const t of raw.topics) {
    const ids = [...new Set(t.sources.map((s) => ctx.sources.get(s)).filter((x): x is string => !!x))]
    if (!ids.length) continue
    const key = topicKey(t.title)
    const page = (t.page ? ctx.pages.get(t.page) : undefined) ?? pagesByKey.get(key)
    if (page) {
      const j = byPage.get(page.sourceId) ?? { title: page.title, summary: page.summary, sourceIds: page.inputs.filter((i) => i.current !== null).map((i) => i.sourceId), page }
      add(j, ids); byPage.set(page.sourceId, j); continue
    }
    if (ctx.dismissed.has(key)) continue
    const j = fresh.get(key) ?? { title: t.title.trim(), summary: t.summary, sourceIds: [] }
    add(j, ids); fresh.set(key, j)
  }
  const room = Math.max(0, Math.min(LIB_LIMITS.newPerNight, LIB_LIMITS.maxPages - ctx.pageCount))
  return [...[...fresh.values()].slice(0, room), ...byPage.values()]
}

/** Bước 2 (spec 5.4): giữ số trích hợp lệ, đổi sang chú thích, cites theo nguồn và vị trí của đoạn (không theo chunkId), mâu thuẫn khác nguồn. */
export interface CheckedWrite { title: string; summary: string; body: string; cites: PageCite[]; conflicts: Array<{ a: NumberedChunk; b: NumberedChunk; note: string }> }
export function checkWrite(raw: WriteJson, chunks: NumberedChunk[]): CheckedWrite | { why: string } {
  const valid = new Set(chunks.map((c) => c.n))
  // Chú thích cũ [^k] model chép lại từ bản hiện tại sẽ trỏ sai nguồn của bản mới: bỏ hết, chỉ giữ [n] của đoạn đã gửi.
  const body0 = raw.body.replace(/\[\^\d+\]/g, '').slice(0, LIB_LIMITS.bodyChars)
  if (!citationNums(keepValidCitations(body0, valid)).length) return { why: 'không có trích dẫn' }
  const { body, order } = toFootnotes(body0, valid)
  const at = (n: number) => chunks.find((c) => c.n === n)!
  const cites: PageCite[] = order.map((n, i) => ({ n: i + 1, sourceId: at(n).sourceId, loc: at(n).loc }))
  const conflicts = raw.conflicts.filter((c) => valid.has(c.a) && valid.has(c.b) && at(c.a).sourceId !== at(c.b).sourceId).map((c) => ({ a: at(c.a), b: at(c.b), note: c.note }))
  return { title: raw.title.trim(), summary: raw.summary.trim().slice(0, LIB_LIMITS.summaryChars), body: body.slice(0, LIB_LIMITS.bodyChars), cites, conflicts }
}
