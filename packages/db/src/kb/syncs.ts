// NC6c: CRUD đồng bộ định kỳ của Kho kiến thức. aris_app không có quyền đọc cột secret của kb_sync:
// mọi truy vấn dùng cột chỉ định rõ; token chỉ ghi qua systemDb (setSyncSecret).
import { and, asc, desc, eq, sql } from 'drizzle-orm'
import type { Db } from '../client.ts'
import { seal } from '../crypto.ts'
import { user } from '../schema/auth.ts'
import { kbSource, kbSync, kbSyncRun } from '../schema/app.ts'
import type { Tx } from '../tenant.ts'
import { KbError } from './error.ts'
import { kbKey, syncSecretAad } from './keys.ts'
import { collectionSeat } from './sources.ts'
import { KB_SYNC_LIMITS, type KbSyncConfig, type KbSyncKind, type KbSyncRunItem, type KbSyncSchedule, type KbSyncStats, type KbSyncStatus } from './sync-schedule.ts'

export interface KbSyncView {
  id: string; collectionId: string; kind: KbSyncKind; title: string; config: KbSyncConfig; schedule: KbSyncSchedule; paused: boolean
  hasSecret: boolean; connectionId: string | null; running: boolean; runRequestedAt: Date | null; nextRunAt: Date | null; lastRunAt: Date | null
  lastStatus: KbSyncStatus | null; lastError: string | null; lastStats: KbSyncStats | null; sourceCount: number; chunkCount: number
  createdBy: string; createdByName: string
}
export interface KbSyncRunView { id: string; trigger: 'schedule' | 'manual'; status: KbSyncStatus; stats: KbSyncStats; error: string | null; items: KbSyncRunItem[]; startedAt: Date; finishedAt: Date }

const TITLE_MAX = 200
const cleanTitle = (t: string) => (t.trim() || 'Không tên').slice(0, TITLE_MAX)

export async function createSync(tx: Db | Tx, input: { collectionId: string; kind: KbSyncKind; title: string; config: KbSyncConfig; schedule: KbSyncSchedule; connectionId?: string | null; createdBy: string; now?: Date }): Promise<{ id: string }> {
  const now = input.now ?? new Date()
  const c = await collectionSeat(tx, input.collectionId)
  if (input.kind === 'drive' && !input.connectionId) throw new KbError('INVALID', 'Chọn tài khoản Google Drive')
  const [inColl] = await tx.select({ n: sql<number>`count(*)::int` }).from(kbSync).where(eq(kbSync.collectionId, input.collectionId))
  if ((inColl?.n ?? 0) >= KB_SYNC_LIMITS.perCollection) throw new KbError('CONFLICT', `Bộ này đã có ${KB_SYNC_LIMITS.perCollection} đồng bộ`)
  // Đếm cả đồng bộ ở space khác mà người dùng không thấy qua RLS, nên đi qua hàm SECURITY DEFINER.
  const orgRes = await tx.execute(sql`select aris_kb_sync_org_count() as n`)
  if (Number((orgRes.rows[0] as { n: number } | undefined)?.n ?? 0) >= KB_SYNC_LIMITS.perOrg) throw new KbError('CONFLICT', `Công ty đã có ${KB_SYNC_LIMITS.perOrg} đồng bộ`)
  const [r] = await tx.insert(kbSync).values({ orgId: c.orgId, collectionId: input.collectionId, spaceId: c.spaceId, kind: input.kind, title: cleanTitle(input.title), config: input.config,
    schedule: input.schedule, connectionId: input.connectionId ?? null, createdBy: input.createdBy, nextRunAt: null, runRequestedAt: now }).returning({ id: kbSync.id })
  return r!
}

/** Chỉ gọi bằng systemDb: aris_app không ghi được cột secret. token = null thì xoá. */
export async function setSyncSecret(sys: Db | Tx, master: Buffer, id: string, token: string | null): Promise<void> {
  const [s] = await sys.select({ collectionId: kbSync.collectionId }).from(kbSync).where(eq(kbSync.id, id))
  if (!s) throw new KbError('NOT_FOUND', 'Không tìm thấy đồng bộ')
  const c = await collectionSeat(sys, s.collectionId)
  const secret = token === null ? null : seal(await kbKey(sys, master, c.seat), token, syncSecretAad(id, c.seat))
  await sys.update(kbSync).set({ secret }).where(eq(kbSync.id, id))
}

export async function getSync(tx: Db | Tx, id: string) {
  const [s] = await tx.select({ id: kbSync.id, collectionId: kbSync.collectionId, kind: kbSync.kind, createdBy: kbSync.createdBy, spaceId: kbSync.spaceId, config: kbSync.config,
    lockedUntil: kbSync.lockedUntil, lastRunAt: kbSync.lastRunAt, runRequestedAt: kbSync.runRequestedAt }).from(kbSync).where(eq(kbSync.id, id))
  if (!s) throw new KbError('NOT_FOUND', 'Không tìm thấy đồng bộ')
  return s
}

export async function updateSync(tx: Db | Tx, id: string, patch: { title?: string; schedule?: KbSyncSchedule; config?: KbSyncConfig; connectionId?: string | null; createdBy?: string; now?: Date }): Promise<void> {
  const now = patch.now ?? new Date()
  const set: Partial<typeof kbSync.$inferInsert> = { updatedAt: now }
  if (patch.title !== undefined) set.title = cleanTitle(patch.title)
  if (patch.schedule !== undefined) { set.schedule = patch.schedule; set.nextRunAt = null }
  if (patch.config !== undefined) { set.config = patch.config; set.runRequestedAt = now }
  if (patch.connectionId !== undefined) set.connectionId = patch.connectionId
  if (patch.createdBy !== undefined) set.createdBy = patch.createdBy
  const r = await tx.update(kbSync).set(set).where(eq(kbSync.id, id)).returning({ id: kbSync.id })
  if (!r.length) throw new KbError('NOT_FOUND', 'Không tìm thấy đồng bộ')
}

export async function listSyncs(tx: Db | Tx, collectionId: string, now: Date = new Date()): Promise<KbSyncView[]> {
  const rows = await tx.select({ id: kbSync.id, collectionId: kbSync.collectionId, kind: kbSync.kind, title: kbSync.title, config: kbSync.config, schedule: kbSync.schedule, paused: kbSync.paused,
    hasSecret: kbSync.hasSecret, connectionId: kbSync.connectionId, lockedUntil: kbSync.lockedUntil, runRequestedAt: kbSync.runRequestedAt, nextRunAt: kbSync.nextRunAt, lastRunAt: kbSync.lastRunAt, lastStatus: kbSync.lastStatus,
    lastError: kbSync.lastError, lastStats: kbSync.lastStats, createdBy: kbSync.createdBy, name: user.name,
    sourceCount: sql<number>`(select count(*)::int from kb_source where sync_id = ${kbSync.id})`,
    chunkCount: sql<number>`(select coalesce(sum(chunk_count), 0)::int from kb_source where sync_id = ${kbSync.id})` })
    .from(kbSync).leftJoin(user, eq(user.id, kbSync.createdBy)).where(eq(kbSync.collectionId, collectionId)).orderBy(asc(kbSync.createdAt), asc(kbSync.id))
  return rows.map((r) => ({ id: r.id, collectionId: r.collectionId, kind: r.kind, title: r.title, config: r.config, schedule: r.schedule, paused: r.paused, hasSecret: r.hasSecret,
    connectionId: r.connectionId, running: r.lockedUntil !== null && r.lockedUntil > now, runRequestedAt: r.runRequestedAt, nextRunAt: r.nextRunAt, lastRunAt: r.lastRunAt, lastStatus: r.lastStatus, lastError: r.lastError,
    lastStats: r.lastStats, sourceCount: r.sourceCount, chunkCount: r.chunkCount, createdBy: r.createdBy, createdByName: r.name ?? '' }))
}

export async function setSyncPaused(tx: Db | Tx, id: string, paused: boolean, now: Date = new Date()): Promise<void> {
  const r = await tx.update(kbSync).set({ paused, updatedAt: now, ...(paused ? {} : { nextRunAt: null }) }).where(eq(kbSync.id, id)).returning({ id: kbSync.id })
  if (!r.length) throw new KbError('NOT_FOUND', 'Không tìm thấy đồng bộ')
}

export async function requestSyncRun(tx: Db | Tx, id: string, now: Date = new Date()): Promise<void> {
  const s = await getSync(tx, id)
  const busy = (s.lockedUntil !== null && s.lockedUntil > now) || s.runRequestedAt !== null
    || (s.lastRunAt !== null && s.lastRunAt.getTime() > now.getTime() - KB_SYNC_LIMITS.manualGapMs)
  if (busy) throw new KbError('CONFLICT', 'Vừa đồng bộ, thử lại sau ít phút')
  await tx.update(kbSync).set({ runRequestedAt: now, updatedAt: now }).where(eq(kbSync.id, id))
}

export async function deleteSync(tx: Db | Tx, id: string, o: { keepSources: boolean }): Promise<void> {
  if (o.keepSources) await tx.update(kbSource).set({ syncId: null }).where(eq(kbSource.syncId, id))
  const r = await tx.delete(kbSync).where(eq(kbSync.id, id)).returning({ id: kbSync.id })
  if (!r.length) throw new KbError('NOT_FOUND', 'Không tìm thấy đồng bộ')
}

export async function listSyncRuns(tx: Db | Tx, syncId: string): Promise<KbSyncRunView[]> {
  const rows = await tx.select({ id: kbSyncRun.id, trigger: kbSyncRun.trigger, status: kbSyncRun.status, stats: kbSyncRun.stats, error: kbSyncRun.error, items: kbSyncRun.items,
    startedAt: kbSyncRun.startedAt, finishedAt: kbSyncRun.finishedAt }).from(kbSyncRun).where(and(eq(kbSyncRun.syncId, syncId))).orderBy(desc(kbSyncRun.startedAt)).limit(KB_SYNC_LIMITS.runsKept)
  return rows
}
