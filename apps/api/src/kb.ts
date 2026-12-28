// NC6: RPC Kho kiến thức (kb.*) và gán bộ cho bot (bots.kb.*).
import { ORPCError } from '@orpc/server'
import { and, eq, isNull } from 'drizzle-orm'
import { parseKbFilter } from '@aris/contracts'
import {
  addNoteSource, addUrlSource, archiveCollection, botCollections, createCollection, deleteSource, isAdminRole, KbError, listCollections, listSources, readChunk, readTopic, readNoteBody,
  renameSource, retrySource, schema, setBotCollections, sourceChunks, updateCollection, updateNoteSource, withTenant, type Tx,
} from '@aris/db'
import { adminWrite, type AdminCtx } from './admin/guard.ts'
import { versioned } from './bot-versions.ts'

/** Ngữ cảnh RPC đã qua authed (orgId, role lấy từ hàng member của người phiên). */
type Ctx = AdminCtx

const ORG_READONLY = 'Bộ tài liệu của công ty chỉ quản trị sửa được.'
const ARCHIVE_FORBIDDEN = 'Chỉ người tạo bộ hoặc chủ space xoá được bộ này'
const NEED_COLLECTION = 'Chọn ít nhất một bộ tài liệu để bật'

/** Lỗi nghiệp vụ của Kho đổi thành lỗi RPC cùng mã; INVALID thành BAD_REQUEST. */
export function kbErr(e: unknown): never {
  if (e instanceof KbError) throw new ORPCError(e.code === 'INVALID' ? 'BAD_REQUEST' : e.code, { message: e.message })
  throw e
}
export const tenantTx = <T>(context: Ctx, fn: (tx: Tx) => Promise<T>): Promise<T> => withTenant(context.deps.appDb, context.tenant, fn).catch(kbErr)
const log = (e: unknown) => console.error('[kho] không báo được runtime:', (e as Error).message)

/** Thành viên space (không thuộc space, kể cả space công ty khác: NOT_FOUND); admin là owner/admin của space. */
export async function spaceRole(context: Ctx, spaceId: string): Promise<{ admin: boolean }> {
  const [m] = await context.deps.systemDb.select({ role: schema.spaceMember.role }).from(schema.spaceMember)
    .innerJoin(schema.space, eq(schema.space.id, schema.spaceMember.spaceId))
    .where(and(eq(schema.spaceMember.spaceId, spaceId), eq(schema.spaceMember.userId, context.user.id), eq(schema.space.orgId, context.orgId)))
  if (!m) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy space' })
  return { admin: m.role === 'owner' || m.role === 'admin' }
}

/**
 * Bộ công ty chưa lưu trữ của chính công ty, đọc bằng systemDb, chỉ cho owner/admin: quản trị sửa bộ công ty ở trang Quản trị
 * kể cả khi mình không nằm trong phạm vi của bộ (RLS aris_scope_visible không có ngoại lệ cho quản trị). Bộ space không đi đường này.
 */
export async function adminOrgCollection(context: Ctx, id: string) {
  if (!isAdminRole(context.role)) return null
  const [c] = await context.deps.systemDb.select().from(schema.kbCollection)
    .where(and(eq(schema.kbCollection.id, id), eq(schema.kbCollection.orgId, context.orgId), eq(schema.kbCollection.scope, 'org'), isNull(schema.kbCollection.archivedAt)))
  return c ?? null
}
/** Id bộ công ty (của công ty) chứa nguồn hay đoạn này, cho owner/admin; còn lại null. */
export async function adminOrgCollectionOf(context: Ctx, by: { sourceId: string } | { chunkId: string }) {
  if (!isAdminRole(context.role)) return null
  const t = 'sourceId' in by ? schema.kbSource : schema.kbChunk
  const [r] = await context.deps.systemDb.select({ c: t.collectionId }).from(t).where(and(eq(t.id, 'sourceId' in by ? by.sourceId : by.chunkId), eq(t.orgId, context.orgId)))
  return r ? adminOrgCollection(context, r.c) : null
}
/** Đọc của Kho: bộ công ty với quản trị đọc bằng systemDb (trong giao dịch), mọi trường hợp khác qua RLS. */
export const readTx = <T>(context: Ctx, orgCol: { id: string } | null, fn: (tx: Tx) => Promise<T>): Promise<T> =>
  orgCol ? context.deps.systemDb.transaction((tx) => fn(tx)).catch(kbErr) : tenantTx(context, fn)

/** Bộ người xem thấy được (RLS; bộ công ty với quản trị: systemDb), chưa lưu trữ. */
export async function collectionFor(context: Ctx, id: string) {
  const c = (await adminOrgCollection(context, id)) ?? await tenantTx(context, async (tx) => (await tx.select().from(schema.kbCollection).where(eq(schema.kbCollection.id, id)))[0])
  if (!c || c.archivedAt) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy bộ tài liệu' })
  return c
}

/** Thao tác ghi nguồn: bộ space qua RLS, bộ công ty chỉ owner/admin qua adminWrite (systemDb, ghi nhật ký org.kb_source). */
export async function writeSource<T>(context: Ctx, collectionId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const c = await collectionFor(context, collectionId)
  if (c.scope === 'space') return tenantTx(context, fn)
  if (!isAdminRole(context.role)) throw new ORPCError('FORBIDDEN', { message: ORG_READONLY })
  return adminWrite(context, { action: 'org.kb_source', targetKind: 'kb_collection', targetId: c.id, detail: {} }, fn).catch(kbErr)
}

/** Bộ của nguồn (RLS; bộ công ty với quản trị: systemDb): không thấy nguồn thì NOT_FOUND. */
export async function sourceCollection(context: Ctx, sourceId: string): Promise<string> {
  const org = await adminOrgCollectionOf(context, { sourceId })
  if (org) return org.id
  const s = await tenantTx(context, async (tx) => (await tx.select({ c: schema.kbSource.collectionId }).from(schema.kbSource).where(eq(schema.kbSource.id, sourceId)))[0])
  if (!s) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy nguồn' })
  return s.c
}

/** Báo runtime các bot đổi persona hay chế độ (lỗi chỉ ghi log). */
async function botsUpdated(context: Ctx, botIds: Iterable<string>) {
  for (const id of new Set(botIds)) await context.deps.runtime.botUpdated(id).catch(log)
}

export async function kbStatus(context: Ctx, _input: Record<string, never>) {
  const [p] = await context.deps.systemDb.select({ ref: schema.orgPolicy.kbEmbedding }).from(schema.orgPolicy).where(eq(schema.orgPolicy.orgId, context.orgId))
  return { embedding: !!p?.ref, isAdmin: isAdminRole(context.role) }
}

export async function kbList(context: Ctx, input: { spaceId: string }) {
  const { admin: spaceAdmin } = await spaceRole(context, input.spaceId)
  const isAdmin = isAdminRole(context.role)
  const rows = await tenantTx(context, (tx) => listCollections(tx, { spaceId: input.spaceId }))
  return rows.map(({ createdBy, ...c }) => ({
    ...c, canEdit: c.scope === 'space' || isAdmin, canArchive: c.scope === 'space' && (createdBy === context.user.id || spaceAdmin),
  }))
}

export async function kbCreate(context: Ctx, input: { spaceId: string; name: string; description?: string; forGuests?: boolean; showSourcesToGuests?: boolean }) {
  await spaceRole(context, input.spaceId)
  return tenantTx(context, (tx) => createCollection(tx, { ...input, orgId: context.orgId, createdBy: context.user.id }))
}

export async function kbUpdate(context: Ctx, input: { id: string; name?: string; description?: string; forGuests?: boolean; showSourcesToGuests?: boolean }) {
  const c = await collectionFor(context, input.id)
  if (c.scope !== 'space') throw new ORPCError('FORBIDDEN', { message: 'Bộ tài liệu của công ty sửa ở trang Quản trị.' })
  const { id, ...patch } = input
  const bots = await tenantTx(context, async (tx) => {
    await updateCollection(tx, id, patch)
    return (await tx.select({ b: schema.botKbCollection.botId }).from(schema.botKbCollection).where(eq(schema.botKbCollection.collectionId, id))).map((r) => r.b)
  })
  // Tên, mô tả, "cho khách" nằm trong persona của bot đang dùng bộ.
  await botsUpdated(context, bots)
  return { ok: true as const }
}

export async function kbArchive(context: Ctx, input: { id: string }) {
  const c = await collectionFor(context, input.id)
  if (c.scope !== 'space' || !c.spaceId) throw new ORPCError('FORBIDDEN', { message: 'Bộ tài liệu của công ty lưu trữ ở trang Quản trị.' })
  if (c.createdBy !== context.user.id && !(await spaceRole(context, c.spaceId)).admin) throw new ORPCError('FORBIDDEN', { message: ARCHIVE_FORBIDDEN })
  const bots = await tenantTx(context, async (tx) => {
    const using = (await tx.select({ b: schema.botKbCollection.botId }).from(schema.botKbCollection).where(eq(schema.botKbCollection.collectionId, c.id))).map((r) => r.b)
    const { docsOnlyOff } = await archiveCollection(tx, c.id)
    return [...docsOnlyOff, ...using]
  })
  await botsUpdated(context, bots)
  return { ok: true as const }
}

export async function kbSources(context: Ctx, input: { collectionId: string }) {
  return readTx(context, await adminOrgCollection(context, input.collectionId), async (tx) => {
    const rows = await listSources(tx, input.collectionId)
    // Tên chủ đề lỗ hổng cho dòng "Thêm từ lỗ hổng": đọc một lần mỗi chủ đề; không đọc được thì bỏ tên, vẫn giữ id.
    const titles = new Map<string, string>()
    for (const id of new Set(rows.flatMap((r) => (r.gapTopicId ? [r.gapTopicId] : [])))) {
      const t = await readTopic(tx, context.deps.env.masterKey, id).catch(() => null)
      if (t) titles.set(id, t.title)
    }
    return rows.map(({ addedBy: _a, ...s }) => ({ ...s, ...(s.gapTopicId && titles.has(s.gapTopicId) ? { gapTopicTitle: titles.get(s.gapTopicId)! } : {}) }))
  })
}

export async function kbAddUrl(context: Ctx, input: { collectionId: string; url: string }) {
  return writeSource(context, input.collectionId, (tx) => addUrlSource(tx, { collectionId: input.collectionId, url: input.url, addedBy: context.user.id }))
}

export async function kbAddNote(context: Ctx, input: { collectionId: string; title: string; body: string }) {
  return writeSource(context, input.collectionId, (tx) => addNoteSource(tx, context.deps.env.masterKey, { ...input, addedBy: context.user.id }))
}

export async function kbNote(context: Ctx, input: { id: string }) {
  return readTx(context, await adminOrgCollectionOf(context, { sourceId: input.id }), async (tx) => {
    const [s] = await tx.select({ title: schema.kbSource.title, kind: schema.kbSource.kind }).from(schema.kbSource).where(eq(schema.kbSource.id, input.id))
    if (!s) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy nguồn' })
    if (s.kind !== 'note') throw new ORPCError('BAD_REQUEST', { message: 'Nguồn này không phải mục soạn tay' })
    const body = await readNoteBody(tx, context.deps.env.masterKey, input.id)
    if (body === null) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy nguồn' })
    return { title: s.title, body }
  })
}

export async function kbUpdateNote(context: Ctx, input: { id: string; title?: string; body?: string }) {
  await writeSource(context, await sourceCollection(context, input.id), (tx) => updateNoteSource(tx, context.deps.env.masterKey, input))
  return { ok: true as const }
}

/** Trang wiki của Thủ thư (kind 'page') có chỗ riêng (kb.librarian.*): các thao tác nguồn của 6a từ chối id của trang. */
async function notPage(context: Ctx, sourceId: string) {
  const org = await adminOrgCollectionOf(context, { sourceId })
  const [s] = await readTx(context, org, async (tx) => tx.select({ kind: schema.kbSource.kind }).from(schema.kbSource).where(eq(schema.kbSource.id, sourceId)))
  if (s?.kind === 'page') throw new ORPCError('BAD_REQUEST', { message: 'Trang wiki xoá/đổi tên ở tab Trang wiki' })
}

export async function kbRenameSource(context: Ctx, input: { id: string; title: string }) {
  await notPage(context, input.id)
  await writeSource(context, await sourceCollection(context, input.id), (tx) => renameSource(tx, input.id, input.title))
  return { ok: true as const }
}

export async function kbDeleteSource(context: Ctx, input: { id: string }) {
  await notPage(context, input.id)
  await writeSource(context, await sourceCollection(context, input.id), (tx) => deleteSource(tx, input.id))
  return { ok: true as const }
}

export async function kbRetrySource(context: Ctx, input: { id: string }) {
  await notPage(context, input.id)
  await writeSource(context, await sourceCollection(context, input.id), (tx) => retrySource(tx, input.id))
  return { ok: true as const }
}

export async function kbChunks(context: Ctx, input: { sourceId: string; offset?: number }) {
  return readTx(context, await adminOrgCollectionOf(context, { sourceId: input.sourceId }), (tx) => sourceChunks(tx, context.deps.env.masterKey, { sourceId: input.sourceId, offset: input.offset }))
}

export async function kbChunk(context: Ctx, input: { chunkId: string }) {
  const c = await readTx(context, await adminOrgCollectionOf(context, { chunkId: input.chunkId }), (tx) => readChunk(tx, context.deps.env.masterKey, input.chunkId))
  if (!c) throw new ORPCError('NOT_FOUND', { message: 'Nguồn đã xoá hoặc anh không có quyền xem' })
  return c
}

export async function kbTrySearch(context: Ctx, input: { spaceId: string; query: string; collectionId?: string; sources?: string[]; updatedAfter?: string }) {
  await spaceRole(context, input.spaceId)
  const pf = parseKbFilter({ sources: input.sources, updated_after: input.updatedAfter })
  if (!pf.ok) throw new ORPCError('BAD_REQUEST', { message: 'Bộ lọc không hợp lệ: chọn tối đa 5 nguồn và ngày đúng dạng năm-tháng-ngày.' })
  const rows = await tenantTx(context, (tx) => listCollections(tx, { spaceId: input.spaceId }))
  const collectionIds = rows.filter((c) => !input.collectionId || c.id === input.collectionId).map((c) => c.id)
  if (!collectionIds.length) return { hits: [], reranked: null }
  try {
    return await context.deps.runtime.kbSearch({ orgId: context.orgId, collectionIds, query: input.query, userId: context.user.id, spaceId: input.spaceId, ...(Object.keys(pf.filter).length ? { filter: pf.filter } : {}) }) as { hits: never[]; reranked: boolean | null }
  } catch (e) {
    console.error('[kho] thử tìm lỗi:', (e as Error).message)
    throw new ORPCError('INTERNAL_SERVER_ERROR', { message: 'Chưa tìm được, anh thử lại sau.' })
  }
}

/** Bot qua RLS, khoá dòng; quản lý được như bots.update: chủ bot hoặc owner/admin công ty. */
async function manageableBot(context: Ctx, tx: Tx, botId: string, lock: boolean) {
  const q = tx.select({ id: schema.bot.id, ownerId: schema.bot.ownerId, docsOnly: schema.bot.kbDocsOnly }).from(schema.bot).where(eq(schema.bot.id, botId))
  const [b] = lock ? await q.for('update') : await q
  if (!b) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy bot' })
  // Đọc và đổi đều cần quyền quản lý bot: thành viên space khác không xem được bot dùng bộ nào.
  if (b.ownerId !== context.user.id && context.role === 'member') throw new ORPCError('FORBIDDEN', { message: 'Cần là chủ bot hoặc quản trị để xem và gán tài liệu' })
  return b
}
const assigned = async (tx: Tx, botId: string) =>
  (await tx.select({ c: schema.botKbCollection.collectionId }).from(schema.botKbCollection).where(eq(schema.botKbCollection.botId, botId)).orderBy(schema.botKbCollection.createdAt)).map((r) => r.c)

export async function botKbGet(context: Ctx, input: { botId: string }) {
  return tenantTx(context, async (tx) => {
    const b = await manageableBot(context, tx, input.botId, false)
    return { collectionIds: await assigned(tx, b.id), docsOnly: b.docsOnly, required: (await botCollections(tx, b.id)).filter((c) => c.required).map((c) => c.id) }
  })
}

export async function botKbSet(context: Ctx, input: { botId: string; collectionIds?: string[]; docsOnly?: boolean }) {
  const r = await tenantTx(context, async (tx) => {
    const b = await manageableBot(context, tx, input.botId, true)
    let docsOnlyOff = false
    if (input.collectionIds) docsOnlyOff = (await setBotCollections(tx, { botId: b.id, collectionIds: input.collectionIds })).docsOnlyOff
    if (input.docsOnly !== undefined) {
      // Chế độ chỉ theo tài liệu chỉ có nghĩa khi bot còn ít nhất một bộ dùng được.
      if (input.docsOnly && !(await botCollections(tx, b.id)).length) throw new ORPCError('BAD_REQUEST', { message: NEED_COLLECTION })
      await tx.update(schema.bot).set({ kbDocsOnly: input.docsOnly }).where(eq(schema.bot.id, b.id))
      if (input.docsOnly) docsOnlyOff = false
    }
    const [cur] = await tx.select({ docsOnly: schema.bot.kbDocsOnly }).from(schema.bot).where(eq(schema.bot.id, b.id))
    return { collectionIds: await assigned(tx, b.id), docsOnly: !!cur?.docsOnly, docsOnlyOff }
  })
  await versioned(context, input.botId)
  await botsUpdated(context, [input.botId])
  return r
}
