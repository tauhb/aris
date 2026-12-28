// apps/runtime/src/kb/librarian/review.ts
// NC6b: review tuần (spec 7). Mỗi mục là một hàm trong REVIEW_SECTIONS trả { key, data } hoặc null; NC6d thêm mục `gaps` vào mảng này.
// sections chỉ có id và số, không có chữ tài liệu. Tuần trống vẫn lưu nhưng không gửi.
import { LIBRARIAN_AUTHOR, NOTIFY_LIMITS, reviewLine, reviewWorthSending, type LibrarianRun, type LintKind, type ReviewSections } from '@aris/contracts'
import { markReviewNotified, notify, reviewRecipients, saveReview, schema, type ClaimedLibrarian, type Db } from '@aris/db'
import { and, eq, gte, lt, sql } from 'drizzle-orm'

export interface ReviewCtx { db: Db; collectionId: string; from: Date; to: Date }
export type ReviewSection = (ctx: ReviewCtx) => Promise<{ key: string; data: unknown } | null>

const pages: ReviewSection = async ({ db, collectionId, from, to }) => {
  const r = schema.kbPageRevision
  const rows = await db.select({ pageId: r.pageId, revision: r.revision, author: r.author }).from(r).where(and(eq(r.collectionId, collectionId), gte(r.createdAt, from), lt(r.createdAt, to)))
  const created = [...new Set(rows.filter((x) => x.revision === 1 && x.author === LIBRARIAN_AUTHOR).map((x) => x.pageId))]
  const updated = [...new Set(rows.filter((x) => x.revision > 1 && x.author === LIBRARIAN_AUTHOR && !created.includes(x.pageId)).map((x) => x.pageId))]
  return { key: 'pages', data: { created, updated, humanEdits: rows.filter((x) => x.author !== LIBRARIAN_AUTHOR).length } }
}
const proposals: ReviewSection = async ({ db, collectionId }) => {
  const p = schema.kbPageProposal
  const rows = await db.select({ id: p.id }).from(p).where(and(eq(p.collectionId, collectionId), eq(p.status, 'pending'))).orderBy(p.createdAt)
  return { key: 'proposals', data: { pending: rows.map((x) => x.id) } }
}
const lint: ReviewSection = async ({ db, collectionId, from, to }) => {
  const i = schema.kbLintIssue
  const rows = await db.select({ id: i.id, kind: i.kind, firstSeenAt: i.firstSeenAt }).from(i).where(and(eq(i.collectionId, collectionId), eq(i.status, 'open')))
  const open: Partial<Record<LintKind, number>> = {}
  for (const x of rows) open[x.kind] = (open[x.kind] ?? 0) + 1
  return { key: 'lint', data: { open, opened: rows.filter((x) => x.firstSeenAt >= from && x.firstSeenAt < to).map((x) => x.id) } }
}
const searches: ReviewSection = async ({ db, collectionId, from, to }) => {
  const l = schema.kbSearchLog
  const [r] = await db.select({ total: sql<number>`count(*)::int`, withHits: sql<number>`count(*) filter (where ${l.hits} > 0)::int` }).from(l)
    .where(and(sql`${l.collectionIds} @> array[${collectionId}]::text[]`, gte(l.createdAt, from), lt(l.createdAt, to)))
  return { key: 'searches', data: { total: r?.total ?? 0, withHits: r?.withHits ?? 0 } }
}
const librarian: ReviewSection = async ({ db, collectionId, from, to }) => {
  const [l] = await db.select({ enabled: schema.kbLibrarian.enabled, history: schema.kbLibrarian.history }).from(schema.kbLibrarian).where(eq(schema.kbLibrarian.collectionId, collectionId))
  if (!l?.enabled) return null
  const runs = l.history.filter((h: LibrarianRun) => { const t = new Date(h.startedAt); return t >= from && t < to })
  return { key: 'librarian', data: { runs: runs.length, tokensIn: runs.reduce((n, h) => n + h.tokensIn, 0), tokensOut: runs.reduce((n, h) => n + h.tokensOut, 0), skipped: runs.reduce((n, h) => n + h.skipped.length, 0) } }
}

/** Danh sách hàm tạo mục review. NC6d thêm hàm tạo mục `gaps` (cùng chữ ký) vào mảng này. */
export const REVIEW_SECTIONS: ReviewSection[] = [pages, proposals, lint, searches, librarian]

export async function buildReview(d: { db: Db }, c: Pick<ClaimedLibrarian, 'collectionId' | 'orgId' | 'scope' | 'name' | 'review'>, now: Date): Promise<{ id: string; sent: boolean } | null> {
  if (!c.review) return null
  const ctx: ReviewCtx = { db: d.db, collectionId: c.collectionId, from: c.review.from, to: c.review.to }
  const sections: ReviewSections = {}
  for (const f of REVIEW_SECTIONS) { const r = await f(ctx); if (r) sections[r.key] = r.data }
  const saved = await saveReview(d.db, { collectionId: c.collectionId, week: c.review.week, sections })
  if (saved.notifiedAt || !reviewWorthSending(sections)) return { id: saved.id, sent: false }
  const users = await reviewRecipients(d.db, c.collectionId)
  if (users.length) {
    await notify(d.db, {
      orgId: c.orgId, userIds: users, type: 'kb.weekly_review', title: `Review tuần: ${c.name}`.slice(0, NOTIFY_LIMITS.title), body: reviewLine(sections),
      link: c.scope === 'org' ? `/admin/knowledge/${c.collectionId}/librarian` : `/app/knowledge/${c.collectionId}/librarian`,
      dedupeKey: `kb.review:${c.collectionId}:${c.review.week}`, now,
    })
  }
  await markReviewNotified(d.db, saved.id, now)
  return { id: saved.id, sent: users.length > 0 }
}
