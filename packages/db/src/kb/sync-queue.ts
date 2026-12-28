// NC6c: hàng đợi đồng bộ phía runtime (chỉ systemDb). Mọi hàm ghi kiểm giữ chỗ (locked_until) trong giao dịch;
// mất giữ chỗ thì không ghi. kb_sync.last_run_at = lúc BẮT ĐẦU lần chạy gần nhất (đặt khi nhận việc).
import { and, eq, sql } from 'drizzle-orm'
import type { Db } from '../client.ts'
import { open, sealBytes } from '../crypto.ts'
import { notificationPolicyOf } from '../notifications.ts'
import { nextRun } from '../schedule.ts'
import { kbSource, kbSync, kbSyncRun } from '../schema/app.ts'
import { kbKey, seatOf, sourceAad, syncSecretAad } from './keys.ts'
import { KB_SYNC_LIMITS, kbSyncTrigger, type KbSyncConfig, type KbSyncKind, type KbSyncRunItem, type KbSyncSchedule, type KbSyncStats, type KbSyncStatus } from './sync-schedule.ts'

export interface ClaimedSync {
  id: string; orgId: string; collectionId: string; spaceId: string | null; scope: 'space' | 'org'; kind: KbSyncKind; title: string
  config: KbSyncConfig; schedule: KbSyncSchedule; connectionId: string | null; createdBy: string; lockedUntil: Date
  trigger: 'schedule' | 'manual'; startedAt: Date; failStreak: number; notified: boolean; timezone: string
}
export interface SyncChild { id: string; externalId: string; externalVersion: string | null; title: string; externalPath: string | null; externalUrl: string | null }
export interface SyncedFile { externalId: string; externalVersion: string; externalUrl: string; externalPath: string; title: string; mime: string; data: Buffer }

const TITLE_MAX = 200
const cleanTitle = (t: string) => (t.trim() || 'Không tên').slice(0, TITLE_MAX)
const seatOfSync = (s: ClaimedSync) => seatOf({ scope: s.scope, orgId: s.orgId, spaceId: s.spaceId })

export async function claimSync(sys: Db, o: { leaseMs: number; now?: Date }): Promise<ClaimedSync | null> {
  const now = o.now ?? new Date()
  const nowIso = now.toISOString()
  const until = new Date(now.getTime() + o.leaseMs)
  const r = await sys.execute(sql`
    with pick as (
      select s.id, (s.run_requested_at is not null) as manual
      from kb_sync s join kb_collection k on k.id = s.collection_id
      where k.archived_at is null and not s.paused
        and (s.run_requested_at is not null or s.next_run_at is null or s.next_run_at <= ${nowIso}::timestamptz)
        and (s.locked_until is null or s.locked_until < ${nowIso}::timestamptz)
      order by coalesce(s.run_requested_at, s.next_run_at, s.created_at)
      limit 1 for update of s skip locked)
    update kb_sync s set locked_until = ${until.toISOString()}::timestamptz, last_run_at = ${nowIso}::timestamptz
    from pick, kb_collection k
    where s.id = pick.id and k.id = s.collection_id
    returning s.id, s.org_id, s.collection_id, s.space_id, k.scope, s.kind, s.title, s.config, s.schedule, s.connection_id, s.created_by, s.fail_streak, s.notified, pick.manual`)
  const x = r.rows[0] as Record<string, unknown> | undefined
  if (!x) return null
  const orgId = String(x.org_id)
  const { timezone } = await notificationPolicyOf(sys, orgId)
  return { id: String(x.id), orgId, collectionId: String(x.collection_id), spaceId: (x.space_id as string | null) ?? null, scope: x.scope as 'space' | 'org', kind: x.kind as KbSyncKind,
    title: String(x.title), config: x.config as KbSyncConfig, schedule: x.schedule as KbSyncSchedule, connectionId: (x.connection_id as string | null) ?? null, createdBy: String(x.created_by),
    lockedUntil: until, trigger: x.manual ? 'manual' : 'schedule', startedAt: now, failStreak: Number(x.fail_streak), notified: Boolean(x.notified), timezone }
}

export async function readSyncToken(sys: Db, master: Buffer, s: ClaimedSync): Promise<string | null> {
  const [row] = await sys.select({ secret: kbSync.secret }).from(kbSync).where(eq(kbSync.id, s.id))
  if (!row?.secret) return null
  const seat = seatOfSync(s)
  return open(await kbKey(sys, master, seat), row.secret, syncSecretAad(s.id, seat))
}

export async function syncChildren(sys: Db, syncId: string): Promise<SyncChild[]> {
  const rows = await sys.select({ id: kbSource.id, externalId: kbSource.externalId, externalVersion: kbSource.externalVersion, title: kbSource.title, externalPath: kbSource.externalPath,
    externalUrl: kbSource.externalUrl }).from(kbSource).where(eq(kbSource.syncId, syncId))
  return rows.map((r) => ({ ...r, externalId: r.externalId ?? '' }))
}

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]
/** Khoá dòng đồng bộ nếu còn giữ chỗ đúng giá trị đã nhận; trả hàng (kèm fail_streak, notified hiện tại) hoặc null. */
async function holdLease(tx: Tx, s: ClaimedSync): Promise<{ failStreak: number; notified: boolean; schedule: KbSyncSchedule; runRequestedAt: Date | null } | null> {
  const r = await tx.execute(sql`select fail_streak, notified, schedule, run_requested_at from kb_sync where id = ${s.id} and locked_until = ${s.lockedUntil.toISOString()}::timestamptz for update`)
  const x = r.rows[0] as { fail_streak: number; notified: boolean; schedule: KbSyncSchedule; run_requested_at: string | Date | null } | undefined
  return x ? { failStreak: Number(x.fail_streak), notified: Boolean(x.notified), schedule: x.schedule, runRequestedAt: x.run_requested_at === null ? null : new Date(x.run_requested_at) } : null
}

export async function putSyncedFile(sys: Db, master: Buffer, s: ClaimedSync, f: SyncedFile, existingId: string | null): Promise<'added' | 'updated' | 'lost'> {
  const seat = seatOfSync(s)
  const key = await kbKey(sys, master, seat)
  return sys.transaction(async (tx) => {
    if (!(await holdLease(tx, s))) return 'lost'
    const mime = f.mime || 'application/octet-stream'
    if (existingId === null) {
      const id = crypto.randomUUID()
      await tx.insert(kbSource).values({ id, orgId: s.orgId, collectionId: s.collectionId, spaceId: s.spaceId, kind: 'file', title: cleanTitle(f.title), mime,
        data: sealBytes(key, f.data, sourceAad(id, seat)), charCount: 0, addedBy: s.createdBy, status: 'pending', syncId: s.id, externalId: f.externalId,
        externalVersion: f.externalVersion, externalUrl: f.externalUrl, externalPath: f.externalPath })
      return 'added'
    }
    // Không xoá content_hash: 6a bỏ qua việc nhúng lại khi nội dung y nguyên.
    const r = await tx.update(kbSource).set({ data: sealBytes(key, f.data, sourceAad(existingId, seat)), mime, title: cleanTitle(f.title), externalVersion: f.externalVersion,
      externalPath: f.externalPath, externalUrl: f.externalUrl, status: 'pending', attempts: 0, error: null, lockedUntil: null, nextTryAt: null })
      .where(and(eq(kbSource.id, existingId), eq(kbSource.syncId, s.id))).returning({ id: kbSource.id })
    return r.length ? 'updated' : 'lost'
  })
}

export async function touchSyncedMeta(sys: Db, s: ClaimedSync, id: string, m: { title: string; externalPath: string; externalUrl: string }): Promise<boolean> {
  return sys.transaction(async (tx) => {
    if (!(await holdLease(tx, s))) return false
    const r = await tx.update(kbSource).set({ title: cleanTitle(m.title), externalPath: m.externalPath, externalUrl: m.externalUrl })
      .where(and(eq(kbSource.id, id), eq(kbSource.syncId, s.id))).returning({ id: kbSource.id })
    return r.length > 0
  })
}

export async function removeSyncedSource(sys: Db, s: ClaimedSync, id: string): Promise<boolean> {
  return sys.transaction(async (tx) => {
    if (!(await holdLease(tx, s))) return false
    const r = await tx.delete(kbSource).where(and(eq(kbSource.id, id), eq(kbSource.syncId, s.id))).returning({ id: kbSource.id })
    return r.length > 0
  })
}

export async function finishSyncRun(sys: Db, s: ClaimedSync, r: { status: KbSyncStatus; stats: KbSyncStats; error?: string | null; items: KbSyncRunItem[]; now?: Date }): Promise<{ ok: boolean; notify: 'reauth' | 'streak' | null }> {
  const now = r.now ?? new Date()
  return sys.transaction(async (tx) => {
    const cur = await holdLease(tx, s)
    if (!cur) return { ok: false, notify: null }
    await tx.insert(kbSyncRun).values({ orgId: s.orgId, syncId: s.id, collectionId: s.collectionId, spaceId: s.spaceId, trigger: s.trigger, status: r.status, stats: r.stats,
      error: r.error ?? null, items: r.items.slice(0, KB_SYNC_LIMITS.runItems), startedAt: s.startedAt, finishedAt: now })
    await tx.execute(sql`delete from kb_sync_run where sync_id = ${s.id} and id not in (
      select id from kb_sync_run where sync_id = ${s.id} order by started_at desc, id desc limit ${KB_SYNC_LIMITS.runsKept})`)
    // Chỉ 'ok' đặt lại chuỗi lỗi; 'partial' giữ nguyên (không tăng, không reset).
    const good = r.status === 'ok'
    const failStreak = good ? 0 : r.status === 'partial' ? cur.failStreak : cur.failStreak + 1
    let notify: 'reauth' | 'streak' | null = null
    if (!cur.notified) {
      if (r.status === 'needs_reauth') notify = 'reauth'
      else if (r.status === 'error' && failStreak >= KB_SYNC_LIMITS.failNotifyStreak) notify = 'streak'
    }
    const notified = good ? false : notify !== null ? true : cur.notified
    await tx.update(kbSync).set({ lastRunAt: s.startedAt, lastStatus: r.status, lastError: r.error ?? null, lastStats: r.stats, lockedUntil: null,
      // Yêu cầu chạy đặt sau lúc bắt đầu (vd đổi cấu hình giữa chừng) vẫn còn; lịch lấy từ hàng hiện tại, không từ bản đã nhận.
      runRequestedAt: cur.runRequestedAt && cur.runRequestedAt.getTime() > s.startedAt.getTime() ? cur.runRequestedAt : null,
      nextRunAt: nextRun(kbSyncTrigger(cur.schedule), s.timezone, now), failStreak, notified, updatedAt: now }).where(eq(kbSync.id, s.id))
    return { ok: true, notify }
  })
}
