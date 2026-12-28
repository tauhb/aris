import { and, eq, inArray, isNull, sql } from 'drizzle-orm'
import type { Db } from '../client.ts'
import { bot, botKbCollection, kbCollection, kbFact, kbGapTopic, kbSource, memberDepartment, type OrgScopeJson } from '../schema/app.ts'
import type { Tx } from '../tenant.ts'
import { KbError } from './error.ts'

export interface KbCollectionView {
  id: string; scope: 'space' | 'org'; spaceId: string | null; name: string; description: string; forGuests: boolean; showSourcesToGuests: boolean; required: boolean
  orgScope: OrgScopeJson | null; sources: number; pages: number; chunks: number; processing: number; errors: number; bots: Array<{ id: string; name: string }>; updatedAt: Date; createdBy: string
  /** Số dữ kiện theo trạng thái chấm; null khi bộ chưa có dữ kiện. */
  facts: { total: number; covered: number; partial: number; missing: number } | null
  /** Số chủ đề lỗ hổng đang mở có bộ này trong collection_ids (theo quyền của người đọc). */
  openGaps: number
}

const NAME_MAX = 120, DESC_MAX = 500
function cleanName(n: string): string {
  const v = n.slice(0, NAME_MAX).trim()
  if (!v) throw new KbError('INVALID', 'Tên bộ không được trống')
  return v
}
const isUnique = (e: unknown) => (e as { code?: string; cause?: { code?: string } }).code === '23505' || (e as { cause?: { code?: string } }).cause?.code === '23505'
const DUP = 'Tên bộ đã có'

/** Phạm vi bộ công ty có phủ bot không: toàn công ty, space của bot trong spaceIds, hoặc chủ bot thuộc một phòng ban được chọn. */
export function orgScopeCoversBot(scope: OrgScopeJson | null, botSpaceId: string, ownerDeptIds: string[]): boolean {
  return !!scope && (scope.all || scope.spaceIds.includes(botSpaceId) || scope.departmentIds.some((d) => ownerDeptIds.includes(d)))
}
const ownerDepts = async (tx: Db | Tx, userId: string) =>
  (await tx.select({ d: memberDepartment.departmentId }).from(memberDepartment).where(eq(memberDepartment.userId, userId))).map((r) => r.d)

export async function createCollection(tx: Tx, input: { orgId: string; spaceId: string; name: string; description?: string; forGuests?: boolean; showSourcesToGuests?: boolean; createdBy: string }): Promise<{ id: string }> {
  try {
    const [r] = await tx.insert(kbCollection).values({
      orgId: input.orgId, scope: 'space', spaceId: input.spaceId, name: cleanName(input.name), description: (input.description ?? '').slice(0, DESC_MAX),
      forGuests: !!input.forGuests, showSourcesToGuests: !!input.forGuests && !!input.showSourcesToGuests, createdBy: input.createdBy,
    }).returning({ id: kbCollection.id })
    return r!
  } catch (e) { if (isUnique(e)) throw new KbError('CONFLICT', DUP); throw e }
}

export async function createOrgCollection(sys: Db | Tx, input: { orgId: string; name: string; description?: string; forGuests?: boolean; showSourcesToGuests?: boolean; required?: boolean; orgScope: OrgScopeJson; createdBy: string }): Promise<{ id: string }> {
  try {
    const [r] = await sys.insert(kbCollection).values({
      orgId: input.orgId, scope: 'org', spaceId: null, name: cleanName(input.name), description: (input.description ?? '').slice(0, DESC_MAX),
      forGuests: !!input.forGuests, showSourcesToGuests: !!input.forGuests && !!input.showSourcesToGuests, orgScope: input.orgScope, required: !!input.required, createdBy: input.createdBy,
    }).returning({ id: kbCollection.id })
    return r!
  } catch (e) { if (isUnique(e)) throw new KbError('CONFLICT', DUP); throw e }
}

export async function updateCollection(tx: Db | Tx, id: string, patch: { name?: string; description?: string; forGuests?: boolean; showSourcesToGuests?: boolean; required?: boolean; orgScope?: OrgScopeJson }): Promise<void> {
  const set: Partial<typeof kbCollection.$inferInsert> = { updatedAt: new Date() }
  if (patch.name !== undefined) set.name = cleanName(patch.name)
  if (patch.description !== undefined) set.description = patch.description.slice(0, DESC_MAX)
  if (patch.forGuests !== undefined) set.forGuests = patch.forGuests
  if (patch.showSourcesToGuests !== undefined) set.showSourcesToGuests = patch.showSourcesToGuests
  if (patch.showSourcesToGuests === true && patch.forGuests === undefined) {
    const [cur] = await tx.select({ g: kbCollection.forGuests }).from(kbCollection).where(eq(kbCollection.id, id))
    if (!cur?.g) set.showSourcesToGuests = false
  }
  if (patch.forGuests === false) set.showSourcesToGuests = false
  if (patch.orgScope !== undefined) set.orgScope = patch.orgScope
  if (patch.required !== undefined) set.required = patch.required
  try {
    const r = await tx.update(kbCollection).set(set).where(and(eq(kbCollection.id, id), isNull(kbCollection.archivedAt))).returning({ id: kbCollection.id })
    if (!r.length) throw new KbError('NOT_FOUND', 'Không tìm thấy bộ tài liệu')
  } catch (e) { if (isUnique(e)) throw new KbError('CONFLICT', DUP); throw e }
}

/** Lưu trữ bộ: bỏ gán khỏi mọi bot; bot hết bộ thì tắt docs-only. Xoá hẳn sau 30 ngày (purgeArchived, Task 4). */
export async function archiveCollection(tx: Db | Tx, id: string): Promise<{ docsOnlyOff: string[] }> {
  const r = await tx.update(kbCollection).set({ archivedAt: new Date(), updatedAt: new Date() }).where(and(eq(kbCollection.id, id), isNull(kbCollection.archivedAt))).returning({ id: kbCollection.id })
  if (!r.length) throw new KbError('NOT_FOUND', 'Không tìm thấy bộ tài liệu')
  const bots = (await tx.delete(botKbCollection).where(eq(botKbCollection.collectionId, id)).returning({ botId: botKbCollection.botId })).map((x) => x.botId)
  const off: string[] = []
  for (const b of bots) {
    // NC6b: bot còn bộ bắt buộc thì giữ docs-only.
    if (!(await botCollections(tx, b)).length) {
      const u = await tx.update(bot).set({ kbDocsOnly: false }).where(and(eq(bot.id, b), eq(bot.kbDocsOnly, true))).returning({ id: bot.id })
      if (u.length) off.push(b)
    }
  }
  return { docsOnlyOff: off }
}

async function views(tx: Db | Tx, rows: Array<typeof kbCollection.$inferSelect>): Promise<KbCollectionView[]> {
  if (!rows.length) return []
  const ids = rows.map((r) => r.id)
  const src = await tx.select({ c: kbSource.collectionId, n: sql<number>`count(*) filter (where ${kbSource.kind} <> 'page')::int`, pages: sql<number>`count(*) filter (where ${kbSource.kind} = 'page')::int`,
    chunks: sql<number>`coalesce(sum(${kbSource.chunkCount}),0)::int`,
    processing: sql<number>`count(*) filter (where ${kbSource.kind} <> 'page' and ${kbSource.status} in ('pending','processing'))::int`, errors: sql<number>`count(*) filter (where ${kbSource.kind} <> 'page' and ${kbSource.status} = 'error')::int` })
    .from(kbSource).where(inArray(kbSource.collectionId, ids)).groupBy(kbSource.collectionId)
  const used = await tx.select({ c: botKbCollection.collectionId, id: bot.id, name: bot.name }).from(botKbCollection).innerJoin(bot, eq(bot.id, botKbCollection.botId))
    .where(and(inArray(botKbCollection.collectionId, ids), isNull(bot.archivedAt)))
  const fc = await tx.select({ c: kbFact.collectionId, total: sql<number>`count(*)::int`, covered: sql<number>`count(*) filter (where ${kbFact.status} = 'covered')::int`,
    partial: sql<number>`count(*) filter (where ${kbFact.status} = 'partial')::int`, missing: sql<number>`count(*) filter (where ${kbFact.status} = 'missing')::int` })
    .from(kbFact).where(inArray(kbFact.collectionId, ids)).groupBy(kbFact.collectionId)
  const orgIds = [...new Set(rows.map((r) => r.orgId))]
  const gaps = await tx.select({ c: sql<string>`c`, n: sql<number>`count(*)::int` }).from(sql`${kbGapTopic}, unnest(${kbGapTopic.collectionIds}) as c`)
    .where(and(inArray(kbGapTopic.orgId, orgIds), eq(kbGapTopic.status, 'open'), inArray(sql`c`, ids))).groupBy(sql`c`)
  return rows.map((r) => {
    const s = src.find((x) => x.c === r.id)
    const f = fc.find((x) => x.c === r.id)
    return { id: r.id, scope: r.scope, spaceId: r.spaceId, name: r.name, description: r.description, forGuests: r.forGuests, showSourcesToGuests: r.showSourcesToGuests, required: r.required,
      orgScope: r.orgScope ?? null, sources: s?.n ?? 0, pages: s?.pages ?? 0, chunks: s?.chunks ?? 0, processing: s?.processing ?? 0, errors: s?.errors ?? 0,
      bots: used.filter((u) => u.c === r.id).map((u) => ({ id: u.id, name: u.name })), updatedAt: r.updatedAt, createdBy: r.createdBy,
      facts: f ? { total: f.total, covered: f.covered, partial: f.partial, missing: f.missing } : null, openGaps: gaps.find((g) => g.c === r.id)?.n ?? 0 }
  })
}

/** Qua RLS: bộ của space `spaceId` và bộ công ty người xem thấy. */
export async function listCollections(tx: Tx, input: { spaceId: string }): Promise<KbCollectionView[]> {
  const rows = await tx.select().from(kbCollection).where(and(isNull(kbCollection.archivedAt), sql`(${kbCollection.spaceId} = ${input.spaceId} or ${kbCollection.scope} = 'org')`))
    .orderBy(kbCollection.scope, sql`lower(${kbCollection.name})`)
  return views(tx, rows)
}

export async function listOrgCollections(sys: Db | Tx, orgId: string): Promise<KbCollectionView[]> {
  const rows = await sys.select().from(kbCollection).where(and(eq(kbCollection.orgId, orgId), eq(kbCollection.scope, 'org'), isNull(kbCollection.archivedAt))).orderBy(sql`lower(${kbCollection.name})`)
  return views(sys, rows)
}

/** Thay toàn bộ danh sách bộ của bot (qua RLS: bộ không thấy thì chèn bị chặn). */
export async function setBotCollections(tx: Tx, input: { botId: string; collectionIds: string[] }): Promise<{ docsOnlyOff: boolean }> {
  const [b] = await tx.select({ id: bot.id, orgId: bot.orgId, spaceId: bot.spaceId, ownerId: bot.ownerId, docsOnly: bot.kbDocsOnly }).from(bot).where(eq(bot.id, input.botId))
  if (!b) throw new KbError('NOT_FOUND', 'Không tìm thấy bot')
  // NC6b: bộ công ty bắt buộc không ghi dòng gán (bot tự có), id gửi lên thì bỏ qua, không báo lỗi.
  const req = new Set((await tx.select({ id: kbCollection.id }).from(kbCollection).where(and(eq(kbCollection.orgId, b.orgId), eq(kbCollection.required, true)))).map((r) => r.id))
  const want = [...new Set(input.collectionIds)].filter((id) => !req.has(id))
  if (want.length) {
    const seen = await tx.select({ id: kbCollection.id, scope: kbCollection.scope, orgScope: kbCollection.orgScope }).from(kbCollection).where(and(inArray(kbCollection.id, want), isNull(kbCollection.archivedAt),
      sql`(${kbCollection.spaceId} = ${b.spaceId} or ${kbCollection.scope} = 'org')`))
    const depts = seen.some((r) => r.scope === 'org') ? await ownerDepts(tx, b.ownerId) : []
    const ok = seen.filter((r) => r.scope === 'space' ? true : orgScopeCoversBot(r.orgScope, b.spaceId, depts))
    if (ok.length !== want.length) throw new KbError('FORBIDDEN', 'Có bộ tài liệu anh không dùng được cho bot này')
  }
  await tx.delete(botKbCollection).where(eq(botKbCollection.botId, b.id))
  if (want.length) await tx.insert(botKbCollection).values(want.map((c) => ({ botId: b.id, collectionId: c, orgId: b.orgId, spaceId: b.spaceId })))
  if (b.docsOnly && !(await botCollections(tx, b.id)).length) { await tx.update(bot).set({ kbDocsOnly: false }).where(eq(bot.id, b.id)); return { docsOnlyOff: true } }
  return { docsOnlyOff: false }
}

/**
 * Cho runtime (không qua RLS): bộ đang gán của bot cộng bộ công ty bắt buộc (NC6b), chưa lưu trữ, bỏ trùng. Bộ công ty chỉ tính khi phạm vi còn khớp:
 * toàn công ty, space của bot nằm trong spaceIds, hoặc chủ bot thuộc một phòng ban trong departmentIds. guest: chỉ bộ forGuests.
 */
export async function botCollections(db: Db | Tx, botId: string, o: { guest?: boolean } = {}) {
  const [b] = await db.select({ orgId: bot.orgId, spaceId: bot.spaceId, ownerId: bot.ownerId }).from(bot).where(eq(bot.id, botId))
  if (!b) return []
  const depts = await ownerDepts(db, b.ownerId)
  const cols = { id: kbCollection.id, name: kbCollection.name, description: kbCollection.description, scope: kbCollection.scope, spaceId: kbCollection.spaceId,
    forGuests: kbCollection.forGuests, showSourcesToGuests: kbCollection.showSourcesToGuests, orgScope: kbCollection.orgScope, required: kbCollection.required }
  const assigned = await db.select(cols).from(botKbCollection).innerJoin(kbCollection, eq(kbCollection.id, botKbCollection.collectionId))
    .where(and(eq(botKbCollection.botId, botId), isNull(kbCollection.archivedAt)))
  const required = await db.select(cols).from(kbCollection)
    .where(and(eq(kbCollection.orgId, b.orgId), eq(kbCollection.scope, 'org'), eq(kbCollection.required, true), isNull(kbCollection.archivedAt)))
  const rows = [...assigned, ...required.filter((r) => !assigned.some((a) => a.id === r.id))].sort((x, y) => x.name.toLowerCase().localeCompare(y.name.toLowerCase(), 'vi'))
  return rows.filter((r) => {
    if (o.guest && !r.forGuests) return false
    if (r.scope === 'space') return r.spaceId === b.spaceId
    return orgScopeCoversBot(r.orgScope, b.spaceId, depts)
  }).map(({ forGuests: _f, orgScope: _o, ...r }) => r)
}

/** NC6b: bot đang bật "Chỉ trả lời theo tài liệu" mà không còn bộ nào dùng được (vd vừa bỏ "Bắt buộc"): tắt chế độ, trả id bot. */
export async function docsOnlyOffWithoutCollections(sys: Db | Tx, orgId: string): Promise<string[]> {
  const bots = await sys.select({ id: bot.id }).from(bot).where(and(eq(bot.orgId, orgId), eq(bot.kbDocsOnly, true), isNull(bot.archivedAt)))
  const off: string[] = []
  for (const b of bots) {
    if ((await botCollections(sys, b.id)).length) continue
    await sys.update(bot).set({ kbDocsOnly: false }).where(eq(bot.id, b.id))
    off.push(b.id)
  }
  return off
}
