// packages/db/src/kb/pages.ts
// NC6b: trang wiki của Thủ thư. Trang là một dòng kb_source kind 'page' (chữ Markdown có chú thích [^k], mã hoá như mục soạn tay)
// cộng dòng kb_page (khoá chủ đề, chú thích, đã sửa tay hay chưa, số bản). Mọi lần ghi chữ trang tạo một bản sửa và đưa nguồn về hàng nạp.
import { LIB_LIMITS, LIBRARIAN_ADDED_BY, LIBRARIAN_AUTHOR, pageInputsSignature, type PageCite, type PageInput } from '@aris/contracts'
import { and, asc, desc, eq, inArray, ne, sql } from 'drizzle-orm'
import type { Db } from '../client.ts'
import { open, seal } from '../crypto.ts'
import { user } from '../schema/auth.ts'
import { kbCollection, kbLibrarian, kbPage, kbPageInput, kbPageProposal, kbPageRevision, kbSource } from '../schema/app.ts'
import type { Tx } from '../tenant.ts'
import { KbError } from './error.ts'
import { chunkAad, kbKey, pageAad, proposalAad, revisionAad, seatOf, sourceAad, type KbSeat } from './keys.ts'
import { cleanTitle, type KbStatus } from './sources.ts'

export interface PageDraft { title: string; summary: string; body: string; cites: PageCite[]; inputs: PageInput[] }
export type CommitResult = { kind: 'written'; revision: number } | { kind: 'proposed'; proposalId: string; reason: 'stale' | 'conflict' } | { kind: 'skipped'; why: string }
export const PAGE_CHANGED = 'Trang đã có người sửa sau khi Thủ thư viết đề xuất này'
const BODY_MAX = 200_000
type Q = Db | Tx
type Seated = { seat: KbSeat; key: Buffer; orgId: string; spaceId: string | null; collectionId: string }
type PageRow = typeof kbPage.$inferSelect

async function seatedCollection(tx: Q, master: Buffer, collectionId: string): Promise<Seated> {
  const [c] = await tx.select({ id: kbCollection.id, scope: kbCollection.scope, orgId: kbCollection.orgId, spaceId: kbCollection.spaceId }).from(kbCollection)
    .where(and(eq(kbCollection.id, collectionId), sql`${kbCollection.archivedAt} is null`))
  if (!c) throw new KbError('NOT_FOUND', 'Không tìm thấy bộ tài liệu')
  const seat = seatOf(c)
  return { seat, key: await kbKey(tx, master, seat), orgId: c.orgId, spaceId: c.spaceId, collectionId: c.id }
}
/** Trang (khoá dòng kb_page khi lock) cùng chỗ ở của bộ; null khi không thấy (đã xoá hoặc RLS chặn). */
async function pageOf(tx: Q, master: Buffer, sourceId: string, lock = false): Promise<(Seated & { page: PageRow; title: string; body: string }) | null> {
  const q = tx.select().from(kbPage).where(eq(kbPage.sourceId, sourceId))
  const [page] = lock ? await q.for('update') : await q
  if (!page) return null
  const s = await seatedCollection(tx, master, page.collectionId)
  const [src] = await tx.select({ title: kbSource.title, body: kbSource.body }).from(kbSource).where(eq(kbSource.id, sourceId))
  if (!src) return null
  return { ...s, page, title: src.title, body: src.body ? open(s.key, src.body, sourceAad(sourceId, s.seat)) : '' }
}
const requeue = { status: 'pending' as const, attempts: 0, error: null, lockedUntil: null, nextTryAt: null }
function checkBody(body: string) {
  if (!body.trim()) throw new KbError('INVALID', 'Nội dung không được trống')
  if (body.length > BODY_MAX) throw new KbError('INVALID', 'Nội dung quá dài (tối đa 200.000 ký tự)')
}

/** Ghi một bản sửa và xoá bản cũ quá 50 bản mới nhất. */
async function pushRevision(tx: Q, s: Seated, pageId: string, revision: number, v: { title: string; body: string; cites: PageCite[]; author: string; note: string }) {
  const id = crypto.randomUUID()
  await tx.insert(kbPageRevision).values({ id, pageId, orgId: s.orgId, collectionId: s.collectionId, spaceId: s.spaceId, revision, title: v.title,
    body: seal(s.key, v.body, revisionAad(id, s.seat)), cites: v.cites, author: v.author, note: v.note.slice(0, 200) })
  await tx.delete(kbPageRevision).where(and(eq(kbPageRevision.pageId, pageId), sql`${kbPageRevision.revision} <= ${revision - LIB_LIMITS.revisionsKept}`))
}
async function replaceInputs(tx: Q, s: Seated, pageId: string, inputs: PageInput[]) {
  await tx.delete(kbPageInput).where(eq(kbPageInput.pageId, pageId))
  if (inputs.length) await tx.insert(kbPageInput).values(inputs.map((i) => ({ pageId, sourceId: i.sourceId, contentHash: i.contentHash, orgId: s.orgId, collectionId: s.collectionId })))
}
/** Ghi chữ mới cho trang: nguồn về hàng nạp, kb_page tăng bản, thêm bản sửa. */
async function writeBody(tx: Q, p: Seated & { page: PageRow }, v: { title: string; body: string; cites: PageCite[]; author: string; note: string; set: Partial<typeof kbPage.$inferInsert> }): Promise<number> {
  const revision = p.page.revision + 1
  await tx.update(kbSource).set({ ...requeue, title: cleanTitle(v.title), body: seal(p.key, v.body, sourceAad(p.page.sourceId, p.seat)) }).where(eq(kbSource.id, p.page.sourceId))
  await tx.update(kbPage).set({ ...v.set, cites: v.cites, revision }).where(eq(kbPage.sourceId, p.page.sourceId))
  await pushRevision(tx, p, p.page.sourceId, revision, { title: cleanTitle(v.title), body: v.body, cites: v.cites, author: v.author, note: v.note })
  return revision
}

export async function createPage(sys: Db, master: Buffer, input: { collectionId: string; topicKey: string; draft: PageDraft; now?: Date }): Promise<{ sourceId: string } | null> {
  const d = input.draft
  return sys.transaction(async (tx) => {
    const s = await seatedCollection(tx, master, input.collectionId)
    const [dup] = await tx.select({ id: kbPage.sourceId }).from(kbPage).where(and(eq(kbPage.collectionId, s.collectionId), eq(kbPage.topicKey, input.topicKey)))
    if (dup) return null
    const id = crypto.randomUUID()
    const title = cleanTitle(d.title)
    await tx.insert(kbSource).values({ id, orgId: s.orgId, collectionId: s.collectionId, spaceId: s.spaceId, kind: 'page', title, mime: 'text/markdown',
      body: seal(s.key, d.body, sourceAad(id, s.seat)), addedBy: LIBRARIAN_ADDED_BY })
    await tx.insert(kbPage).values({ sourceId: id, orgId: s.orgId, collectionId: s.collectionId, spaceId: s.spaceId, topicKey: input.topicKey,
      summary: seal(s.key, d.summary.slice(0, LIB_LIMITS.summaryChars), pageAad(id, s.seat)), cites: d.cites, revision: 1, distilledAt: input.now ?? new Date() })
    await replaceInputs(tx, s, id, d.inputs)
    await pushRevision(tx, s, id, 1, { title, body: d.body, cites: d.cites, author: LIBRARIAN_AUTHOR, note: '' })
    return { sourceId: id }
  })
}

/** Đề xuất cuối của trang đã bị từ chối với đúng tập nguồn này thì không đề xuất lại (spec 5.8). */
async function rejectedSame(tx: Q, pageId: string, inputs: PageInput[]): Promise<boolean> {
  const [last] = await tx.select({ status: kbPageProposal.status, inputs: kbPageProposal.inputs }).from(kbPageProposal).where(eq(kbPageProposal.pageId, pageId)).orderBy(desc(kbPageProposal.createdAt)).limit(1)
  return last?.status === 'rejected' && pageInputsSignature(last.inputs) === pageInputsSignature(inputs)
}

export async function commitLibrarianPage(sys: Db, master: Buffer, input: { sourceId: string; baseRevision: number; draft: PageDraft; now?: Date }): Promise<CommitResult> {
  const d = input.draft
  return sys.transaction(async (tx) => {
    const p = await pageOf(tx, master, input.sourceId, true)
    if (!p) return { kind: 'skipped', why: 'trang đã bị xoá' }
    if (p.page.humanEditedAt || p.page.revision !== input.baseRevision) {
      const reason = p.page.revision !== input.baseRevision ? 'conflict' as const : 'stale' as const
      if (await rejectedSame(tx, p.page.sourceId, d.inputs)) return { kind: 'skipped', why: 'đề xuất cho các nguồn này đã bị từ chối' }
      await tx.update(kbPageProposal).set({ status: 'superseded' }).where(and(eq(kbPageProposal.pageId, p.page.sourceId), eq(kbPageProposal.status, 'pending')))
      const id = crypto.randomUUID()
      await tx.insert(kbPageProposal).values({ id, pageId: p.page.sourceId, orgId: p.orgId, collectionId: p.collectionId, spaceId: p.spaceId, baseRevision: input.baseRevision,
        title: cleanTitle(d.title), body: seal(p.key, d.body, proposalAad(id, p.seat)), cites: d.cites, inputs: d.inputs, reason })
      return { kind: 'proposed', proposalId: id, reason }
    }
    const revision = await writeBody(tx, p, { title: d.title, body: d.body, cites: d.cites, author: LIBRARIAN_AUTHOR, note: '',
      set: { summary: seal(p.key, d.summary.slice(0, LIB_LIMITS.summaryChars), pageAad(p.page.sourceId, p.seat)), distilledAt: input.now ?? new Date() } })
    await replaceInputs(tx, p, p.page.sourceId, d.inputs)
    return { kind: 'written', revision }
  })
}

export interface PageListItem { sourceId: string; title: string; status: KbStatus; humanEdited: boolean; revision: number; stale: boolean; hasProposal: boolean; sourceCount: number; updatedAt: Date | null }
/** Cũ hơn nguồn: một nguồn đầu vào đã xoá, hoặc đã nạp lại với hash khác lúc viết. */
const staleSql = sql<boolean>`exists (select 1 from kb_page_input i left join kb_source x on x.id = i.source_id
  where i.page_id = ${kbPage.sourceId} and (x.id is null or (x.content_hash is not null and x.content_hash <> i.content_hash)))`

export async function listKbPages(tx: Q, collectionId: string): Promise<PageListItem[]> {
  const rows = await tx.select({ sourceId: kbPage.sourceId, title: kbSource.title, status: kbSource.status, humanEditedAt: kbPage.humanEditedAt, revision: kbPage.revision, stale: staleSql,
    hasProposal: sql<boolean>`exists (select 1 from kb_page_proposal pp where pp.page_id = ${kbPage.sourceId} and pp.status = 'pending')`,
    sourceCount: sql<number>`(select count(*) from kb_page_input i where i.page_id = ${kbPage.sourceId})::int`,
    updatedAt: sql<Date | null>`(select max(r.created_at) from kb_page_revision r where r.page_id = ${kbPage.sourceId})` })
    .from(kbPage).innerJoin(kbSource, eq(kbSource.id, kbPage.sourceId)).where(eq(kbPage.collectionId, collectionId)).orderBy(sql`lower(${kbSource.title})`)
  return rows.map((r) => ({ sourceId: r.sourceId, title: r.title, status: r.status, humanEdited: !!r.humanEditedAt, revision: r.revision, stale: !!r.stale, hasProposal: !!r.hasProposal,
    sourceCount: r.sourceCount, updatedAt: r.updatedAt ? new Date(r.updatedAt) : null }))
}

async function citeTitles(tx: Q, cites: PageCite[]): Promise<Array<PageCite & { title: string | null }>> {
  const ids = [...new Set(cites.map((c) => c.sourceId))]
  const rows = ids.length ? await tx.select({ id: kbSource.id, title: kbSource.title }).from(kbSource).where(inArray(kbSource.id, ids)) : []
  return cites.map((c) => ({ ...c, title: rows.find((r) => r.id === c.sourceId)?.title ?? null }))
}

export interface PageView {
  sourceId: string; collectionId: string; title: string; body: string; cites: Array<PageCite & { title: string | null }>; revision: number; status: KbStatus
  humanEditedAt: Date | null; humanEditedByName: string | null; stale: boolean; proposal: { id: string; reason: 'stale' | 'conflict'; createdAt: Date } | null; updatedAt: Date | null
}
export async function readPage(tx: Q, master: Buffer, sourceId: string): Promise<PageView | null> {
  const p = await pageOf(tx, master, sourceId)
  if (!p) return null
  const [meta] = await tx.select({ status: kbSource.status, stale: staleSql, name: user.name, updatedAt: sql<Date | null>`(select max(r.created_at) from kb_page_revision r where r.page_id = ${kbPage.sourceId})` })
    .from(kbPage).innerJoin(kbSource, eq(kbSource.id, kbPage.sourceId)).leftJoin(user, eq(user.id, kbPage.humanEditedBy)).where(eq(kbPage.sourceId, sourceId))
  const [prop] = await tx.select({ id: kbPageProposal.id, reason: kbPageProposal.reason, createdAt: kbPageProposal.createdAt }).from(kbPageProposal)
    .where(and(eq(kbPageProposal.pageId, sourceId), eq(kbPageProposal.status, 'pending')))
  return { sourceId, collectionId: p.collectionId, title: p.title, body: p.body, cites: await citeTitles(tx, p.page.cites), revision: p.page.revision, status: meta!.status,
    humanEditedAt: p.page.humanEditedAt, humanEditedByName: p.page.humanEditedBy ? meta!.name ?? null : null, stale: !!meta!.stale, proposal: prop ?? null,
    updatedAt: meta!.updatedAt ? new Date(meta!.updatedAt) : null }
}

export async function editPage(tx: Q, master: Buffer, input: { sourceId: string; title?: string; body: string; baseRevision: number; by: string; note?: string; cites?: PageCite[]; now?: Date }): Promise<{ revision: number }> {
  checkBody(input.body)
  const p = await pageOf(tx, master, input.sourceId, true)
  if (!p) throw new KbError('NOT_FOUND', 'Không tìm thấy trang')
  if (p.page.revision !== input.baseRevision) throw new KbError('CONFLICT', 'Trang đã có bản mới hơn. Tải lại rồi sửa tiếp.')
  const revision = await writeBody(tx, p, { title: input.title ?? p.title, body: input.body, cites: input.cites ?? p.page.cites, author: input.by, note: input.note ?? '',
    set: { humanEditedAt: input.now ?? new Date(), humanEditedBy: input.by } })
  return { revision }
}

export async function releasePage(tx: Q, sourceId: string): Promise<void> {
  const r = await tx.update(kbPage).set({ humanEditedAt: null, humanEditedBy: null }).where(eq(kbPage.sourceId, sourceId)).returning({ id: kbPage.sourceId })
  if (!r.length) throw new KbError('NOT_FOUND', 'Không tìm thấy trang')
}

/** Xoá trang (kb_source; đoạn, kb_page, bản sửa, đề xuất theo khoá ngoại) và khoá chủ đề để Thủ thư không viết lại. */
export async function deletePage(tx: Q, sourceId: string): Promise<{ collectionId: string; topicKey: string }> {
  const [p] = await tx.select({ collectionId: kbPage.collectionId, topicKey: kbPage.topicKey, orgId: kbPage.orgId, spaceId: kbPage.spaceId }).from(kbPage).where(eq(kbPage.sourceId, sourceId))
  if (!p) throw new KbError('NOT_FOUND', 'Không tìm thấy trang')
  await tx.delete(kbSource).where(eq(kbSource.id, sourceId))
  await tx.insert(kbLibrarian).values({ collectionId: p.collectionId, orgId: p.orgId, spaceId: p.spaceId, dismissedTopics: [p.topicKey] })
    .onConflictDoUpdate({ target: kbLibrarian.collectionId, set: { dismissedTopics: sql`(select array(select distinct unnest(${kbLibrarian.dismissedTopics} || excluded.dismissed_topics) order by 1))` } })
  return { collectionId: p.collectionId, topicKey: p.topicKey }
}

export async function listPageRevisions(tx: Q, sourceId: string) {
  const rows = await tx.select({ id: kbPageRevision.id, revision: kbPageRevision.revision, title: kbPageRevision.title, author: kbPageRevision.author, authorName: user.name, note: kbPageRevision.note, createdAt: kbPageRevision.createdAt })
    .from(kbPageRevision).leftJoin(user, eq(user.id, kbPageRevision.author)).where(eq(kbPageRevision.pageId, sourceId)).orderBy(desc(kbPageRevision.revision))
  return rows.map((r) => ({ ...r, authorName: r.authorName ?? null }))
}

export async function readRevision(tx: Q, master: Buffer, id: string) {
  const [r] = await tx.select({ rev: kbPageRevision, authorName: user.name }).from(kbPageRevision).leftJoin(user, eq(user.id, kbPageRevision.author)).where(eq(kbPageRevision.id, id))
  if (!r) return null
  const s = await seatedCollection(tx, master, r.rev.collectionId)
  return { id: r.rev.id, pageId: r.rev.pageId, revision: r.rev.revision, title: r.rev.title, body: open(s.key, r.rev.body, revisionAad(r.rev.id, s.seat)), cites: r.rev.cites,
    author: r.rev.author, authorName: r.authorName ?? null, note: r.rev.note, createdAt: r.rev.createdAt }
}

export async function restorePageRevision(tx: Q, master: Buffer, input: { id: string; by: string }): Promise<{ revision: number }> {
  const r = await readRevision(tx, master, input.id)
  if (!r) throw new KbError('NOT_FOUND', 'Không tìm thấy bản này')
  const [cur] = await tx.select({ revision: kbPage.revision }).from(kbPage).where(eq(kbPage.sourceId, r.pageId))
  if (!cur) throw new KbError('NOT_FOUND', 'Không tìm thấy trang')
  return editPage(tx, master, { sourceId: r.pageId, title: r.title, body: r.body, cites: r.cites, baseRevision: cur.revision, by: input.by, note: `Khôi phục bản ${r.revision}` })
}

export async function listProposals(tx: Q, collectionId: string) {
  return tx.select({ id: kbPageProposal.id, pageId: kbPageProposal.pageId, pageTitle: kbSource.title, reason: kbPageProposal.reason, createdAt: kbPageProposal.createdAt })
    .from(kbPageProposal).innerJoin(kbSource, eq(kbSource.id, kbPageProposal.pageId))
    .where(and(eq(kbPageProposal.collectionId, collectionId), eq(kbPageProposal.status, 'pending'))).orderBy(asc(kbPageProposal.createdAt))
}

export async function readProposal(tx: Q, master: Buffer, id: string) {
  const [r] = await tx.select().from(kbPageProposal).where(eq(kbPageProposal.id, id))
  if (!r) return null
  const p = await pageOf(tx, master, r.pageId)
  if (!p) return null
  return { id: r.id, pageId: r.pageId, collectionId: r.collectionId, title: r.title, body: open(p.key, r.body, proposalAad(r.id, p.seat)), cites: await citeTitles(tx, r.cites),
    reason: r.reason, status: r.status, baseRevision: r.baseRevision, currentRevision: p.page.revision, changed: p.page.revision !== r.baseRevision,
    current: { title: p.title, body: p.body }, createdAt: r.createdAt }
}

export async function decideProposal(tx: Q, master: Buffer, input: { id: string; accept: boolean; by: string; confirmChanged?: boolean; now?: Date }): Promise<{ status: 'accepted' | 'rejected'; revision?: number }> {
  const now = input.now ?? new Date()
  const [r] = await tx.select().from(kbPageProposal).where(eq(kbPageProposal.id, input.id)).for('update')
  if (!r) throw new KbError('NOT_FOUND', 'Không tìm thấy đề xuất')
  if (r.status !== 'pending') throw new KbError('CONFLICT', 'Đề xuất này đã được xử lý')
  if (!input.accept) {
    await tx.update(kbPageProposal).set({ status: 'rejected', decidedBy: input.by, decidedAt: now }).where(eq(kbPageProposal.id, r.id))
    return { status: 'rejected' }
  }
  const p = await pageOf(tx, master, r.pageId, true)
  if (!p) throw new KbError('NOT_FOUND', 'Không tìm thấy trang')
  if (p.page.revision !== r.baseRevision && !input.confirmChanged) throw new KbError('CONFLICT', PAGE_CHANGED)
  // Nhận đề xuất: trang vẫn là đã sửa tay (spec 5.8); muốn Thủ thư tự ghi lại phải "Trả lại cho Thủ thư".
  const revision = await writeBody(tx, p, { title: r.title, body: open(p.key, r.body, proposalAad(r.id, p.seat)), cites: r.cites, author: input.by, note: 'Nhận đề xuất của Thủ thư',
    set: { humanEditedAt: p.page.humanEditedAt ?? now, humanEditedBy: p.page.humanEditedBy ?? input.by } })
  await replaceInputs(tx, p, r.pageId, r.inputs)
  await tx.update(kbPageProposal).set({ status: 'accepted', decidedBy: input.by, decidedAt: now }).where(eq(kbPageProposal.id, r.id))
  return { status: 'accepted', revision }
}

export interface PageState {
  sourceId: string; title: string; topicKey: string; revision: number; humanEdited: boolean; summary: string; distilledAt: Date | null
  inputs: Array<{ sourceId: string; contentHash: string; current: string | null }>
  /** Đề xuất mới nhất của trang và chữ ký tập nguồn của nó: Thủ thư không viết lại khi đề xuất chờ hay bị từ chối có đúng tập nguồn hiện tại. */
  lastProposal: { status: 'pending' | 'accepted' | 'rejected' | 'superseded'; signature: string } | null
}
/** Cho runtime (systemDb): mọi trang của bộ, tóm tắt đã giải mã, đầu vào với hash hiện tại (null: nguồn đã xoá). */
export async function pageStates(sys: Db, master: Buffer, collectionId: string): Promise<PageState[]> {
  const s = await seatedCollection(sys, master, collectionId)
  const pages = await sys.select({ p: kbPage, title: kbSource.title }).from(kbPage).innerJoin(kbSource, eq(kbSource.id, kbPage.sourceId)).where(eq(kbPage.collectionId, collectionId)).orderBy(asc(kbPage.distilledAt))
  if (!pages.length) return []
  const ids = pages.map((x) => x.p.sourceId)
  const inputs = await sys.select({ pageId: kbPageInput.pageId, sourceId: kbPageInput.sourceId, contentHash: kbPageInput.contentHash, current: kbSource.contentHash, exists: kbSource.id })
    .from(kbPageInput).leftJoin(kbSource, eq(kbSource.id, kbPageInput.sourceId)).where(inArray(kbPageInput.pageId, ids))
  const props = await sys.select({ pageId: kbPageProposal.pageId, status: kbPageProposal.status, inputs: kbPageProposal.inputs, createdAt: kbPageProposal.createdAt })
    .from(kbPageProposal).where(inArray(kbPageProposal.pageId, ids)).orderBy(desc(kbPageProposal.createdAt))
  return pages.map(({ p, title }) => {
    const last = props.find((x) => x.pageId === p.sourceId)
    return {
      sourceId: p.sourceId, title, topicKey: p.topicKey, revision: p.revision, humanEdited: !!p.humanEditedAt, distilledAt: p.distilledAt,
      summary: p.summary ? open(s.key, p.summary, pageAad(p.sourceId, s.seat)) : '',
      inputs: inputs.filter((i) => i.pageId === p.sourceId).map((i) => ({ sourceId: i.sourceId, contentHash: i.contentHash, current: i.exists ? (i.current ?? i.contentHash) : null })),
      lastProposal: last ? { status: last.status, signature: pageInputsSignature(last.inputs) } : null,
    }
  })
}

export interface SourceOutline { id: string; title: string; contentHash: string; headings: string[]; lead: string }
/** Mục lục từng nguồn đầu vào (khác trang, đã nạp xong): đề mục khác nhau theo thứ tự, 200 ký tự đầu của đoạn đầu. */
export async function sourceOutlines(sys: Db, master: Buffer, collectionId: string): Promise<SourceOutline[]> {
  const s = await seatedCollection(sys, master, collectionId)
  const srcs = await sys.select({ id: kbSource.id, title: kbSource.title, contentHash: kbSource.contentHash }).from(kbSource)
    .where(and(eq(kbSource.collectionId, collectionId), ne(kbSource.kind, 'page'), inArray(kbSource.status, ['ready', 'ready_lexical']), sql`${kbSource.contentHash} is not null`))
    .orderBy(asc(kbSource.createdAt), asc(kbSource.id))
  if (!srcs.length) return []
  const ids = sql.join(srcs.map((x) => sql`${x.id}`), sql`, `)
  const heads = (await sys.execute(sql`select source_id, loc->>'heading' as h, min(ord) as o from kb_chunk where source_id in (${ids}) and loc ? 'heading' group by 1, 2 order by 1, 3`)).rows as Array<{ source_id: string; h: string }>
  const firsts = (await sys.execute(sql`select distinct on (source_id) id, source_id, body from kb_chunk where source_id in (${ids}) order by source_id, ord`)).rows as Array<{ id: string; source_id: string; body: string }>
  return srcs.map((x) => {
    const f = firsts.find((r) => r.source_id === x.id)
    return { id: x.id, title: x.title, contentHash: x.contentHash!, headings: heads.filter((h) => h.source_id === x.id).map((h) => h.h),
      lead: f ? open(s.key, f.body, chunkAad(f.id, s.seat)).slice(0, LIB_LIMITS.tocLeadChars) : '' }
  })
}
