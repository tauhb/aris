// packages/db/src/kb/reviews.ts
// NC6b: review tuần. sections chỉ có id và số; màn hình đọc tên hiện hành qua readReview.labels.
import type { ReviewSections } from '@aris/contracts'
import { and, desc, eq, inArray } from 'drizzle-orm'
import type { Db } from '../client.ts'
import { kbCollection, kbLintIssue, kbPageProposal, kbReview, kbSource } from '../schema/app.ts'
import type { Tx } from '../tenant.ts'
import { lintLabel } from './lint.ts'

type Q = Db | Tx
export async function saveReview(sys: Db, input: { collectionId: string; week: string; sections: ReviewSections }): Promise<{ id: string; created: boolean; notifiedAt: Date | null }> {
  const [c] = await sys.select({ orgId: kbCollection.orgId, spaceId: kbCollection.spaceId }).from(kbCollection).where(eq(kbCollection.id, input.collectionId))
  const [r] = await sys.insert(kbReview).values({ orgId: c!.orgId, collectionId: input.collectionId, spaceId: c!.spaceId, week: input.week, sections: input.sections })
    .onConflictDoNothing({ target: [kbReview.collectionId, kbReview.week] }).returning({ id: kbReview.id })
  if (r) return { id: r.id, created: true, notifiedAt: null }
  const [old] = await sys.select({ id: kbReview.id, notifiedAt: kbReview.notifiedAt }).from(kbReview).where(and(eq(kbReview.collectionId, input.collectionId), eq(kbReview.week, input.week)))
  return { id: old!.id, created: false, notifiedAt: old!.notifiedAt }
}
export async function markReviewNotified(sys: Db, id: string, now = new Date()): Promise<void> {
  await sys.update(kbReview).set({ notifiedAt: now }).where(eq(kbReview.id, id))
}
export async function listReviews(tx: Q, collectionId: string) {
  return tx.select({ id: kbReview.id, week: kbReview.week, sections: kbReview.sections, notifiedAt: kbReview.notifiedAt, createdAt: kbReview.createdAt })
    .from(kbReview).where(eq(kbReview.collectionId, collectionId)).orderBy(desc(kbReview.week)).limit(26)
}
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
export async function readReview(tx: Q, id: string) {
  const [r] = await tx.select().from(kbReview).where(eq(kbReview.id, id))
  if (!r) return null
  const s = r.sections
  const pageIds = [...strs(s.pages?.created), ...strs(s.pages?.updated)]
  const propIds = strs(s.proposals?.pending)
  const issueIds = strs(s.lint?.opened)
  const labels: Record<string, string | null> = {}
  for (const i of [...pageIds, ...propIds, ...issueIds]) labels[i] = null
  if (pageIds.length) for (const p of await tx.select({ id: kbSource.id, title: kbSource.title }).from(kbSource).where(inArray(kbSource.id, pageIds))) labels[p.id] = p.title
  if (propIds.length) for (const p of await tx.select({ id: kbPageProposal.id, title: kbSource.title }).from(kbPageProposal).innerJoin(kbSource, eq(kbSource.id, kbPageProposal.pageId)).where(inArray(kbPageProposal.id, propIds))) labels[p.id] = p.title
  if (issueIds.length) {
    const iss = await tx.select({ id: kbLintIssue.id, kind: kbLintIssue.kind, subjectId: kbLintIssue.subjectId }).from(kbLintIssue).where(inArray(kbLintIssue.id, issueIds))
    const subj = iss.length ? await tx.select({ id: kbSource.id, title: kbSource.title }).from(kbSource).where(inArray(kbSource.id, iss.map((x) => x.subjectId))) : []
    for (const x of iss) labels[x.id] = lintLabel(x.kind, subj.find((y) => y.id === x.subjectId)?.title ?? null)
  }
  return { id: r.id, collectionId: r.collectionId, week: r.week, sections: s, notifiedAt: r.notifiedAt, labels }
}
