// NC6b: RPC Thủ thư (kb.librarian.*). Một nhóm cho cả bộ space (RLS) và bộ công ty (quản trị đọc/ghi bằng systemDb sau khi kiểm vai trò, như kb.sources của 6a).
import { ORPCError } from '@orpc/server'
import { eq } from 'drizzle-orm'
import {
  decideProposal, deletePage, dismissIssue, editPage, isAdminRole, librarianHelper, librarianState, listIssues, listKbPages, listPageRevisions, listProposals, listReviews,
  readPage, readProposal, readReview, readRevision, releasePage, requestRun, restorePageRevision, restoreTopic, schema, setLibrarian,
} from '@aris/db'
import type { AdminCtx } from './admin/guard.ts'
import { adminOrgCollection, collectionFor, readTx, sourceCollection, spaceRole, writeSource } from './kb.ts'

type Ctx = AdminCtx
const ok = { ok: true as const }
const NEED_HELPER = 'Chọn model phụ ở Cài đặt → Model để Thủ thư chạy'
const MANAGE = 'Chỉ người tạo bộ, người phụ trách hoặc chủ space bật Thủ thư và đổi người phụ trách được'
const notFound = (what: string) => new ORPCError('NOT_FOUND', { message: `Không tìm thấy ${what}` })

const ROW_TABLES = { revision: schema.kbPageRevision, proposal: schema.kbPageProposal, issue: schema.kbLintIssue, review: schema.kbReview } as const
/** Bộ của một dòng (bản sửa, đề xuất, vấn đề, review) đọc bằng systemDb, chỉ trong công ty của người gọi; quyền xem kiểm tiếp bằng collectionFor. */
async function collectionOfRow(ctx: Ctx, kind: keyof typeof ROW_TABLES, id: string): Promise<string> {
  const t = ROW_TABLES[kind]
  const [r] = await ctx.deps.systemDb.select({ c: t.collectionId, o: t.orgId }).from(t).where(eq(t.id, id))
  if (!r || r.o !== ctx.orgId) throw notFound('mục này')
  await collectionFor(ctx, r.c)
  return r.c
}
const reader = async (ctx: Ctx, collectionId: string) => { await collectionFor(ctx, collectionId); return adminOrgCollection(ctx, collectionId) }

async function state(ctx: Ctx, collectionId: string) {
  const c = await collectionFor(ctx, collectionId)
  const s = await readTx(ctx, await adminOrgCollection(ctx, collectionId), (tx) => librarianState(tx, collectionId))
  const canManage = c.scope === 'org' ? isAdminRole(ctx.role)
    : c.createdBy === ctx.user.id || s.stewards.some((x) => x.userId === ctx.user.id) || (await spaceRole(ctx, c.spaceId!)).admin
  return { ...s, hasHelper: !!(await librarianHelper(ctx.deps.systemDb, ctx.orgId)), canWrite: c.scope === 'space' || isAdminRole(ctx.role), canManage, scope: c.scope }
}

export const libGet = (ctx: Ctx, i: { collectionId: string }) => state(ctx, i.collectionId)

export async function libSet(ctx: Ctx, i: { collectionId: string; enabled?: boolean; stewards?: string[] }) {
  const cur = await state(ctx, i.collectionId)
  if (!cur.canManage) throw new ORPCError('FORBIDDEN', { message: MANAGE })
  if (i.enabled && !cur.hasHelper) throw new ORPCError('BAD_REQUEST', { message: NEED_HELPER })
  await writeSource(ctx, i.collectionId, (tx) => setLibrarian(tx, i))
  return state(ctx, i.collectionId)
}
export async function libRunNow(ctx: Ctx, i: { collectionId: string }) {
  await writeSource(ctx, i.collectionId, (tx) => requestRun(tx, { collectionId: i.collectionId, gapMs: ctx.deps.env.kbRunNowGapMs ?? undefined }))
  return ok
}
export async function libRestoreTopic(ctx: Ctx, i: { collectionId: string; topicKey: string }) { await writeSource(ctx, i.collectionId, (tx) => restoreTopic(tx, i)); return ok }

export async function libPages(ctx: Ctx, i: { collectionId: string }) { return readTx(ctx, await reader(ctx, i.collectionId), (tx) => listKbPages(tx, i.collectionId)) }
export async function libPage(ctx: Ctx, i: { sourceId: string }) {
  const c = await sourceCollection(ctx, i.sourceId)
  const v = await readTx(ctx, await adminOrgCollection(ctx, c), (tx) => readPage(tx, ctx.deps.env.masterKey, i.sourceId))
  if (!v) throw notFound('trang')
  return v
}
export async function libEditPage(ctx: Ctx, i: { sourceId: string; title?: string; body: string; baseRevision: number; note?: string }) {
  return writeSource(ctx, await sourceCollection(ctx, i.sourceId), (tx) => editPage(tx, ctx.deps.env.masterKey, { ...i, by: ctx.user.id }))
}
export async function libReleasePage(ctx: Ctx, i: { sourceId: string }) { await writeSource(ctx, await sourceCollection(ctx, i.sourceId), (tx) => releasePage(tx, i.sourceId)); return ok }
export async function libDeletePage(ctx: Ctx, i: { sourceId: string }) { await writeSource(ctx, await sourceCollection(ctx, i.sourceId), (tx) => deletePage(tx, i.sourceId)); return ok }

export async function libRevisions(ctx: Ctx, i: { sourceId: string }) {
  const c = await sourceCollection(ctx, i.sourceId)
  return readTx(ctx, await adminOrgCollection(ctx, c), (tx) => listPageRevisions(tx, i.sourceId))
}
export async function libRevision(ctx: Ctx, i: { id: string }) {
  const c = await collectionOfRow(ctx, 'revision', i.id)
  const v = await readTx(ctx, await adminOrgCollection(ctx, c), (tx) => readRevision(tx, ctx.deps.env.masterKey, i.id))
  if (!v) throw notFound('bản này')
  return v
}
export async function libRestoreRevision(ctx: Ctx, i: { id: string }) {
  return writeSource(ctx, await collectionOfRow(ctx, 'revision', i.id), (tx) => restorePageRevision(tx, ctx.deps.env.masterKey, { id: i.id, by: ctx.user.id }))
}

export async function libProposals(ctx: Ctx, i: { collectionId: string }) { return readTx(ctx, await reader(ctx, i.collectionId), (tx) => listProposals(tx, i.collectionId)) }
export async function libProposal(ctx: Ctx, i: { id: string }) {
  const c = await collectionOfRow(ctx, 'proposal', i.id)
  const v = await readTx(ctx, await adminOrgCollection(ctx, c), (tx) => readProposal(tx, ctx.deps.env.masterKey, i.id))
  if (!v) throw notFound('đề xuất')
  return v
}
export async function libDecide(ctx: Ctx, i: { id: string; accept: boolean; confirmChanged?: boolean }) {
  return writeSource(ctx, await collectionOfRow(ctx, 'proposal', i.id), (tx) => decideProposal(tx, ctx.deps.env.masterKey, { ...i, by: ctx.user.id }))
}

export async function libIssues(ctx: Ctx, i: { collectionId: string; status?: 'open' | 'dismissed' }) {
  return readTx(ctx, await reader(ctx, i.collectionId), (tx) => listIssues(tx, ctx.deps.env.masterKey, i))
}
export async function libDismissIssue(ctx: Ctx, i: { id: string }) {
  await writeSource(ctx, await collectionOfRow(ctx, 'issue', i.id), (tx) => dismissIssue(tx, { id: i.id, by: ctx.user.id })); return ok
}
export async function libReviews(ctx: Ctx, i: { collectionId: string }) { return readTx(ctx, await reader(ctx, i.collectionId), (tx) => listReviews(tx, i.collectionId)) }
export async function libReview(ctx: Ctx, i: { id: string }) {
  const c = await collectionOfRow(ctx, 'review', i.id)
  const v = await readTx(ctx, await adminOrgCollection(ctx, c), (tx) => readReview(tx, i.id))
  if (!v) throw notFound('review')
  return v
}
