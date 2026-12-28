// NC6d: RPC lỗ hổng tri thức (kb.gaps.*) và phần quản trị công ty (admin.kb.gaps, admin.kb.gap).
import { ORPCError } from '@orpc/server'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { draftBlanks, findPersonal, KB_DRAFT_QUESTIONS, type KbGapStatus } from '@aris/contracts'
import { addNoteSource, gapQuestions, gapSettledSql, isAdminRole, listGapTopics, queueDraft, readTopic, renameTopic, saveDraft, schema, setTopicStatus, type Db, type Tx } from '@aris/db'
import { adminOrgCollection, collectionFor, kbErr, spaceRole, tenantTx, writeSource } from './kb.ts'
import { needAdmin, type AdminCtx } from './admin/guard.ts'
import { RuntimeError } from './runtime-client.ts'

type Ctx = AdminCtx

const NOT_FOUND = 'Không tìm thấy chủ đề này'
const NO_HELPER = 'Công ty chưa chọn Model phụ'
const GROUP_BUSY = 'Hệ thống đang gom lỗ hổng, chưa xong kịp. Anh thử lại sau ít phút.'
const GROUP_FAIL = 'Chưa gom được lỗ hổng, anh thử lại sau.'

const helperReady = async (context: Ctx): Promise<boolean> => {
  const [p] = await context.deps.systemDb.select({ h: schema.orgPolicy.helperModel }).from(schema.orgPolicy).where(eq(schema.orgPolicy.orgId, context.orgId))
  return !!p?.h
}

/** Chủ đề kèm nháp đã giải mã, chỗ trống còn lại và 20 câu hỏi gần nhất. Không có thì null. */
async function detailOf(db: Db | Tx, context: Ctx, id: string) {
  const t = await readTopic(db, context.deps.env.masterKey, id)
  if (!t || t.orgId !== context.orgId) return null
  const { orgId: _o, draftTitle, draftBody, draftNote, draftError, draftEdited, draftAt, draftModel, ...topic } = t
  const draft = draftTitle !== null || draftBody !== null
    ? { title: draftTitle ?? '', body: draftBody ?? '', note: draftNote, error: draftError, edited: draftEdited, at: draftAt, model: draftModel }
    : null
  // draftError ở cấp chủ đề: trạng thái error chưa từng có nháp vẫn có lý do để hiện.
  return { topic, draft, draftError, canEdit: true, spaceName: null as string | null, blanks: draft ? draftBlanks(draft.body) : [], questions: await gapQuestions(db, context.deps.env.masterKey, { topicId: id, limit: KB_DRAFT_QUESTIONS }) }
}

/** Chủ đề trong tầm nhìn của người phiên (RLS: thành viên space); không thấy thì NOT_FOUND. */
async function memberDetail(context: Ctx, id: string) {
  const d = await tenantTx(context, (tx) => detailOf(tx, context, id))
  if (!d) throw new ORPCError('NOT_FOUND', { message: NOT_FOUND })
  return d
}

export async function kbGapsList(context: Ctx, input: { spaceId: string; collectionId?: string; status?: KbGapStatus; createdSince?: string; limit?: number }) {
  await spaceRole(context, input.spaceId)
  const { topics, ungrouped } = await tenantTx(context, async (tx) => {
    const topics = await listGapTopics(tx, context.deps.env.masterKey, { orgId: context.orgId, spaceId: input.spaceId, collectionId: input.collectionId, ...(input.status ? { status: [input.status] } : {}),
      ...(input.createdSince ? { createdSince: new Date(input.createdSince) } : {}), ...(input.limit ? { limit: input.limit } : {}) })
    const [u] = (await tx.execute(sql`select count(*)::int as n from kb_search_log l where l.space_id = ${input.spaceId} and l.grouped_at is null and ${gapSettledSql('l')}`)).rows as Array<{ n: number }>
    return { topics, ungrouped: Number(u?.n ?? 0) }
  })
  return { topics, ungrouped, helperReady: await helperReady(context) }
}

export const kbGapsGet = (context: Ctx, input: { id: string }) => memberDetail(context, input.id)

export async function kbGapsRename(context: Ctx, input: { id: string; title: string }) {
  await tenantTx(context, (tx) => renameTopic(tx, context.deps.env.masterKey, input))
  return { ok: true as const }
}

export async function kbGapsSetStatus(context: Ctx, input: { id: string; status: 'open' | 'dismissed' }) {
  await tenantTx(context, (tx) => setTopicStatus(tx, { id: input.id, status: input.status, by: context.user.id }))
  return { ok: true as const }
}

export async function kbGapsDraft(context: Ctx, input: { id: string }) {
  if (!(await helperReady(context))) throw new ORPCError('BAD_REQUEST', { message: NO_HELPER })
  return { queued: await tenantTx(context, (tx) => queueDraft(tx, { id: input.id, by: context.user.id })) }
}

export async function kbGapsSaveDraft(context: Ctx, input: { id: string; title: string; body: string }) {
  await tenantTx(context, (tx) => saveDraft(tx, context.deps.env.masterKey, { ...input, edited: true }))
  return { ok: true as const }
}

export async function kbGapsAddToCollection(context: Ctx, input: { id: string; collectionId: string; title: string; body: string; confirmPersonal?: boolean }) {
  const master = context.deps.env.masterKey
  if (draftBlanks(input.body).length > 0) throw new ORPCError('BAD_REQUEST', { message: 'Còn chỗ cần điền' })
  await memberDetail(context, input.id)
  const personal = findPersonal(`${input.title}\n${input.body}`)
  if (personal.length && !input.confirmPersonal) throw new ORPCError('CONFLICT', { message: 'Nháp có thể chứa thông tin cá nhân, cần xác nhận trước khi thêm.', data: { personal } })
  const c = await collectionFor(context, input.collectionId)
  // Chặn quyền trước khi lưu nháp: người không ghi được bộ công ty thì không để lại dấu gì.
  if (c.scope === 'org' && !isAdminRole(context.role)) throw new ORPCError('FORBIDDEN', { message: 'Bộ tài liệu của công ty chỉ quản trị sửa được.' })
  // Lưu nháp đang mở trước (người dùng sửa xong mới thêm); nháp đang xếp hàng hay đang viết thì CONFLICT.
  await tenantTx(context, (tx) => saveDraft(tx, master, { id: input.id, title: input.title, body: input.body, edited: true }))
  const sourceId = await writeSource(context, c.id, async (tx) => {
    const { id } = await addNoteSource(tx, master, { collectionId: c.id, title: input.title, body: input.body, addedBy: context.user.id, gapTopicId: input.id })
    // Bộ công ty có thể chưa nằm trong collection_ids của chủ đề (§5.2); chỗ này là systemDb nên được ghi cột này.
    if (c.scope === 'org') await tx.execute(sql`update kb_gap_topic set collection_ids = array_append(collection_ids, ${c.id}::text) where id = ${input.id} and not (${c.id}::text = any(collection_ids))`)
    await setTopicStatus(tx, { id: input.id, status: 'covered', by: context.user.id, coveredSourceId: id })
    return id
  })
  return { sourceId }
}

export async function kbGapsGroup(context: Ctx, input: { spaceId: string }) {
  await spaceRole(context, input.spaceId)
  try {
    return { grouped: await context.deps.runtime.kbGapGroup({ orgId: context.orgId, spaceId: input.spaceId }) }
  } catch (e) {
    const err = e as Error
    if (err.name === 'TimeoutError' || err.name === 'AbortError') throw new ORPCError('TIMEOUT', { message: GROUP_BUSY })
    console.error('[kho] gom lỗ hổng lỗi:', err instanceof RuntimeError ? `${err.code} ${err.message}` : err.message)
    throw new ORPCError('INTERNAL_SERVER_ERROR', { message: GROUP_FAIL })
  }
}

export async function adminKbGaps(context: Ctx, input: { collectionId: string; spaceId?: string; status?: KbGapStatus }) {
  needAdmin(context)
  if (!(await adminOrgCollection(context, input.collectionId))) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy bộ tài liệu' })
  const db = context.deps.systemDb
  const topics = await listGapTopics(db, context.deps.env.masterKey, { orgId: context.orgId, collectionId: input.collectionId, spaceId: input.spaceId, ...(input.status ? { status: [input.status] } : {}) }).catch(kbErr)
  const ids = [...new Set(topics.map((t) => t.spaceId))]
  const names = new Map(ids.length ? (await db.select({ id: schema.space.id, name: schema.space.name }).from(schema.space).where(and(eq(schema.space.orgId, context.orgId), inArray(schema.space.id, ids)))).map((s) => [s.id, s.name]) : [])
  return { topics: topics.map((t) => ({ ...t, spaceName: names.get(t.spaceId) ?? '' })), helperReady: await helperReady(context) }
}

export async function adminKbGap(context: Ctx, input: { id: string }) {
  needAdmin(context)
  const db = context.deps.systemDb
  const d = await detailOf(db, context, input.id).catch(kbErr)
  // Chỉ chủ đề có bộ công ty (của công ty, còn dùng) trong collection_ids.
  const ok = d && d.topic.collectionIds.length
    ? (await db.select({ id: schema.kbCollection.id }).from(schema.kbCollection)
      .where(and(inArray(schema.kbCollection.id, d.topic.collectionIds), eq(schema.kbCollection.orgId, context.orgId), eq(schema.kbCollection.scope, 'org')))).length > 0
    : false
  if (!d || !ok) throw new ORPCError('NOT_FOUND', { message: NOT_FOUND })
  // Quản trị chỉ sửa được chủ đề của space mình là thành viên (ghi đi qua RLS thành viên).
  const [m] = await db.select({ id: schema.spaceMember.userId }).from(schema.spaceMember).where(and(eq(schema.spaceMember.spaceId, d.topic.spaceId), eq(schema.spaceMember.userId, context.user.id)))
  const [sp] = await db.select({ name: schema.space.name }).from(schema.space).where(and(eq(schema.space.id, d.topic.spaceId), eq(schema.space.orgId, context.orgId)))
  return { ...d, canEdit: !!m, spaceName: sp?.name ?? null }
}
