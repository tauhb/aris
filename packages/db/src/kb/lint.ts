// packages/db/src/kb/lint.ts
// NC6b: vấn đề lint của bộ (mở theo dedupe_key, tự đóng khi lần lint sau không thấy, bỏ qua thì giữ nguyên) và bộ nhớ kiểm link 7 ngày.
import { LINT_LABELS, type LintKind, type PageCite } from '@aris/contracts'
import { and, asc, eq, inArray, ne, notInArray, sql } from 'drizzle-orm'
import type { Db } from '../client.ts'
import { open, seal } from '../crypto.ts'
import { kbCollection, kbLinkCheck, kbLintIssue, kbPage, kbPageInput, kbSource } from '../schema/app.ts'
import type { Tx } from '../tenant.ts'
import { KbError } from './error.ts'
import { issueAad, kbKey, seatOf, sourceAad, type KbSeat } from './keys.ts'
import type { KbSourceKind, KbStatus } from './sources.ts'

type Q = Db | Tx
async function seated(tx: Q, master: Buffer, collectionId: string): Promise<{ seat: KbSeat; key: Buffer; orgId: string; spaceId: string | null }> {
  const [c] = await tx.select({ scope: kbCollection.scope, orgId: kbCollection.orgId, spaceId: kbCollection.spaceId }).from(kbCollection).where(eq(kbCollection.id, collectionId))
  if (!c) throw new KbError('NOT_FOUND', 'Không tìm thấy bộ tài liệu')
  const seat = seatOf(c)
  return { seat, key: await kbKey(tx, master, seat), orgId: c.orgId, spaceId: c.spaceId }
}

export interface LintInputs {
  sources: Array<{ id: string; kind: KbSourceKind; title: string; status: KbStatus; contentHash: string | null; since: Date }>
  pages: Array<{ sourceId: string; title: string; cites: PageCite[]; inputs: Array<{ sourceId: string; contentHash: string }> }>
  texts: Array<{ sourceId: string; text: string }>
}
export async function lintInputs(sys: Db, master: Buffer, collectionId: string): Promise<LintInputs> {
  const s = await seated(sys, master, collectionId)
  const rows = await sys.select({ id: kbSource.id, kind: kbSource.kind, title: kbSource.title, status: kbSource.status, contentHash: kbSource.contentHash, body: kbSource.body,
    since: sql<Date>`coalesce(${kbSource.processedAt}, ${kbSource.createdAt})` }).from(kbSource).where(eq(kbSource.collectionId, collectionId)).orderBy(asc(kbSource.createdAt))
  const pages = await sys.select({ sourceId: kbPage.sourceId, cites: kbPage.cites }).from(kbPage).where(eq(kbPage.collectionId, collectionId))
  const inputs = pages.length ? await sys.select().from(kbPageInput).where(inArray(kbPageInput.pageId, pages.map((p) => p.sourceId))) : []
  return {
    sources: rows.map((r) => ({ id: r.id, kind: r.kind, title: r.title, status: r.status, contentHash: r.contentHash, since: new Date(r.since) })),
    pages: pages.map((p) => ({ sourceId: p.sourceId, title: rows.find((r) => r.id === p.sourceId)?.title ?? '', cites: p.cites,
      inputs: inputs.filter((i) => i.pageId === p.sourceId).map((i) => ({ sourceId: i.sourceId, contentHash: i.contentHash })) })),
    texts: rows.filter((r) => (r.kind === 'note' || r.kind === 'page') && r.body).map((r) => ({ sourceId: r.id, text: open(s.key, r.body!, sourceAad(r.id, s.seat)) })),
  }
}

export interface LintFinding { kind: Exclude<LintKind, 'conflict'>; dedupeKey: string; subjectId: string; refs: string[]; detail: string }

/** Tạo hoặc cập nhật một vấn đề theo dedupe_key. Đang dismissed: chỉ cập nhật last_seen. Đã resolved: mở lại như mới. Trả true khi mở mới. */
async function upsertIssue(tx: Q, s: Awaited<ReturnType<typeof seated>>, collectionId: string, v: { kind: LintKind; dedupeKey: string; subjectId: string; refs: string[]; detail: string }, now: Date): Promise<boolean> {
  const [cur] = await tx.select({ id: kbLintIssue.id, status: kbLintIssue.status }).from(kbLintIssue).where(and(eq(kbLintIssue.collectionId, collectionId), eq(kbLintIssue.dedupeKey, v.dedupeKey))).for('update')
  if (!cur) {
    const id = crypto.randomUUID()
    await tx.insert(kbLintIssue).values({ id, orgId: s.orgId, collectionId, spaceId: s.spaceId, kind: v.kind, subjectId: v.subjectId, dedupeKey: v.dedupeKey,
      detail: seal(s.key, v.detail, issueAad(id, s.seat)), refs: v.refs, firstSeenAt: now, lastSeenAt: now })
    return true
  }
  const detail = seal(s.key, v.detail, issueAad(cur.id, s.seat))
  if (cur.status === 'dismissed') { await tx.update(kbLintIssue).set({ lastSeenAt: now, detail, refs: v.refs }).where(eq(kbLintIssue.id, cur.id)); return false }
  const reopen = cur.status === 'resolved'
  await tx.update(kbLintIssue).set({ lastSeenAt: now, detail, refs: v.refs, subjectId: v.subjectId, ...(reopen ? { status: 'open' as const, firstSeenAt: now, resolvedAt: null } : {}) }).where(eq(kbLintIssue.id, cur.id))
  return reopen
}

export async function syncIssues(sys: Db, master: Buffer, input: { collectionId: string; findings: LintFinding[]; now?: Date }): Promise<{ opened: number; resolved: number }> {
  const now = input.now ?? new Date()
  return sys.transaction(async (tx) => {
    const s = await seated(tx, master, input.collectionId)
    let opened = 0
    for (const f of input.findings) if (await upsertIssue(tx, s, input.collectionId, f, now)) opened++
    const keys = input.findings.map((f) => f.dedupeKey)
    // Mâu thuẫn chỉ tự đóng khi một trong hai nguồn bị xoá hay đổi nội dung (resolveIssues), không theo lần lint.
    const gone = await tx.update(kbLintIssue).set({ status: 'resolved', resolvedAt: now })
      .where(and(eq(kbLintIssue.collectionId, input.collectionId), eq(kbLintIssue.status, 'open'), ne(kbLintIssue.kind, 'conflict'), ...(keys.length ? [notInArray(kbLintIssue.dedupeKey, keys)] : [])))
      .returning({ id: kbLintIssue.id })
    return { opened, resolved: gone.length }
  })
}

export async function addConflict(sys: Db, master: Buffer, input: { collectionId: string; pageId: string | null; a: { sourceId: string; contentHash: string }; b: { sourceId: string; contentHash: string }; note: string; now?: Date }): Promise<void> {
  const [x, y] = [input.a, input.b].sort((p, q) => p.sourceId.localeCompare(q.sourceId))
  await sys.transaction(async (tx) => {
    const s = await seated(tx, master, input.collectionId)
    await upsertIssue(tx, s, input.collectionId, { kind: 'conflict', dedupeKey: `conflict:${x!.sourceId}:${y!.sourceId}`, subjectId: input.pageId ?? x!.sourceId,
      refs: [x!.sourceId, y!.sourceId, ...(input.pageId ? [input.pageId] : [])],
      detail: JSON.stringify({ note: input.note.slice(0, 500), hashes: { [x!.sourceId]: x!.contentHash, [y!.sourceId]: y!.contentHash } }) }, input.now ?? new Date())
  })
}

export async function openConflicts(sys: Db, master: Buffer, collectionId: string): Promise<Array<{ id: string; hashes: Record<string, string> }>> {
  const s = await seated(sys, master, collectionId)
  const rows = await sys.select({ id: kbLintIssue.id, detail: kbLintIssue.detail }).from(kbLintIssue)
    .where(and(eq(kbLintIssue.collectionId, collectionId), eq(kbLintIssue.kind, 'conflict'), eq(kbLintIssue.status, 'open')))
  return rows.map((r) => ({ id: r.id, hashes: (JSON.parse(r.detail ? open(s.key, r.detail, issueAad(r.id, s.seat)) : '{}').hashes ?? {}) as Record<string, string> }))
}

export async function resolveIssues(sys: Db, ids: string[], now = new Date()): Promise<void> {
  if (ids.length) await sys.update(kbLintIssue).set({ status: 'resolved', resolvedAt: now }).where(and(inArray(kbLintIssue.id, ids), eq(kbLintIssue.status, 'open')))
}

export interface IssueView {
  id: string; kind: LintKind; subjectId: string; refs: Array<{ id: string; title: string | null; kind: KbSourceKind | null }>; detail: string
  status: 'open' | 'resolved' | 'dismissed'; firstSeenAt: Date; lastSeenAt: Date
}
export async function listIssues(tx: Q, master: Buffer, input: { collectionId: string; status?: 'open' | 'dismissed' }): Promise<IssueView[]> {
  const s = await seated(tx, master, input.collectionId)
  const rows = await tx.select().from(kbLintIssue).where(and(eq(kbLintIssue.collectionId, input.collectionId), eq(kbLintIssue.status, input.status ?? 'open'))).orderBy(asc(kbLintIssue.firstSeenAt))
  const ids = [...new Set(rows.flatMap((r) => r.refs))]
  const titles = ids.length ? await tx.select({ id: kbSource.id, title: kbSource.title, kind: kbSource.kind }).from(kbSource).where(inArray(kbSource.id, ids)) : []
  return rows.map((r) => {
    const raw = r.detail ? open(s.key, r.detail, issueAad(r.id, s.seat)) : ''
    return { id: r.id, kind: r.kind, subjectId: r.subjectId, status: r.status, firstSeenAt: r.firstSeenAt, lastSeenAt: r.lastSeenAt,
      detail: r.kind === 'conflict' ? String(JSON.parse(raw || '{}').note ?? '') : raw,
      refs: r.refs.map((id) => { const t = titles.find((x) => x.id === id); return { id, title: t?.title ?? null, kind: t?.kind ?? null } }) }
  })
}

export async function dismissIssue(tx: Q, input: { id: string; by: string }): Promise<void> {
  const r = await tx.update(kbLintIssue).set({ status: 'dismissed', dismissedBy: input.by }).where(and(eq(kbLintIssue.id, input.id), eq(kbLintIssue.status, 'open'))).returning({ id: kbLintIssue.id })
  if (!r.length) throw new KbError('NOT_FOUND', 'Không tìm thấy vấn đề')
}

export async function linkChecks(sys: Db, orgId: string, hashes: string[]): Promise<Map<string, { ok: boolean; status: number; checkedAt: Date }>> {
  const rows = hashes.length ? await sys.select().from(kbLinkCheck).where(and(eq(kbLinkCheck.orgId, orgId), inArray(kbLinkCheck.urlHash, hashes))) : []
  return new Map(rows.map((r) => [r.urlHash, { ok: r.ok, status: r.status, checkedAt: r.checkedAt }]))
}
export async function saveLinkCheck(sys: Db, row: { orgId: string; urlHash: string; ok: boolean; status: number; now?: Date }): Promise<void> {
  const checkedAt = row.now ?? new Date()
  await sys.insert(kbLinkCheck).values({ orgId: row.orgId, urlHash: row.urlHash, ok: row.ok, status: row.status, checkedAt })
    .onConflictDoUpdate({ target: [kbLinkCheck.orgId, kbLinkCheck.urlHash], set: { ok: row.ok, status: row.status, checkedAt } })
}

export const lintLabel = (kind: LintKind, subject: string | null) => `${LINT_LABELS[kind]}${subject ? ` · ${subject}` : ''}`
