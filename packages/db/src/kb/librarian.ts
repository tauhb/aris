// packages/db/src/kb/librarian.ts
// NC6b: trạng thái Thủ thư mỗi bộ (công tắc, lần chạy, chủ đề đã xoá), người phụ trách, chọn việc đêm/“Chưng cất ngay”/review tuần cho runtime.
import { departedSpaceSql } from '../departed.ts'
import { LIB_LIMITS, type LibrarianRun } from '@aris/contracts'
import { and, eq, inArray, sql } from 'drizzle-orm'
import type { Db } from '../client.ts'
import { credentialsForSpace, directlyCallable } from '../credential-scope.ts'
import { companyModelRefs } from '../org-policy.ts'
import { DEFAULT_TIMEZONE } from '../schedule.ts'
import { member, user } from '../schema/auth.ts'
import { kbCollection, kbCollectionSteward, kbLibrarian, modelCredential, orgPolicy, spaceMember } from '../schema/app.ts'
import type { Tx } from '../tenant.ts'
import { KbError } from './error.ts'

export type { LibrarianRun }
type Q = Db | Tx
export interface LibrarianView {
  collectionId: string; enabled: boolean; lastRun: LibrarianRun | null; distilledAt: Date | null; runRequestedAt: Date | null; running: boolean
  dismissedTopics: string[]; stewards: Array<{ userId: string; name: string }>
}

async function collectionOf(tx: Q, collectionId: string) {
  const [c] = await tx.select({ id: kbCollection.id, orgId: kbCollection.orgId, spaceId: kbCollection.spaceId, scope: kbCollection.scope, createdBy: kbCollection.createdBy })
    .from(kbCollection).where(and(eq(kbCollection.id, collectionId), sql`${kbCollection.archivedAt} is null`))
  if (!c) throw new KbError('NOT_FOUND', 'Không tìm thấy bộ tài liệu')
  return c
}
const ensureRow = (tx: Q, c: { id: string; orgId: string; spaceId: string | null }) =>
  tx.insert(kbLibrarian).values({ collectionId: c.id, orgId: c.orgId, spaceId: c.spaceId }).onConflictDoNothing()

export async function librarianState(tx: Q, collectionId: string, now = new Date()): Promise<LibrarianView> {
  const c = await collectionOf(tx, collectionId)
  const [l] = await tx.select().from(kbLibrarian).where(eq(kbLibrarian.collectionId, c.id))
  const stewards = c.scope === 'space'
    ? await tx.select({ userId: kbCollectionSteward.userId, name: user.name }).from(kbCollectionSteward).innerJoin(user, eq(user.id, kbCollectionSteward.userId))
      .innerJoin(spaceMember, and(eq(spaceMember.spaceId, c.spaceId!), eq(spaceMember.userId, kbCollectionSteward.userId)))
      .where(eq(kbCollectionSteward.collectionId, c.id)).orderBy(sql`lower(${user.name})`)
    : []
  return { collectionId: c.id, enabled: !!l?.enabled, lastRun: l?.lastRun ?? null, distilledAt: l?.distilledAt ?? null, runRequestedAt: l?.runRequestedAt ?? null,
    running: !!l?.lockedUntil && l.lockedUntil > now, dismissedTopics: l?.dismissedTopics ?? [], stewards }
}

export async function setLibrarian(tx: Q, input: { collectionId: string; enabled?: boolean; stewards?: string[] }): Promise<void> {
  const c = await collectionOf(tx, input.collectionId)
  await ensureRow(tx, c)
  if (input.enabled !== undefined) await tx.update(kbLibrarian).set({ enabled: input.enabled }).where(eq(kbLibrarian.collectionId, c.id))
  if (input.stewards) {
    if (c.scope !== 'space' || !c.spaceId) throw new KbError('INVALID', 'Bộ của công ty không có người phụ trách riêng')
    const want = [...new Set(input.stewards)]
    const ok = want.length ? await tx.select({ u: spaceMember.userId }).from(spaceMember).where(and(eq(spaceMember.spaceId, c.spaceId), inArray(spaceMember.userId, want))) : []
    if (ok.length !== want.length) throw new KbError('INVALID', 'Người phụ trách phải là thành viên space')
    await tx.delete(kbCollectionSteward).where(eq(kbCollectionSteward.collectionId, c.id))
    if (want.length) await tx.insert(kbCollectionSteward).values(want.map((u) => ({ collectionId: c.id, userId: u, orgId: c.orgId, spaceId: c.spaceId! })))
  }
}

export async function requestRun(tx: Q, input: { collectionId: string; now?: Date; gapMs?: number }): Promise<void> {
  const now = input.now ?? new Date()
  const c = await collectionOf(tx, input.collectionId)
  const [l] = await tx.select().from(kbLibrarian).where(eq(kbLibrarian.collectionId, c.id)).for('update')
  if (!l?.enabled) throw new KbError('INVALID', 'Bật Thủ thư trước khi chưng cất')
  if (l.lockedUntil && l.lockedUntil > now) throw new KbError('CONFLICT', 'Thủ thư đang chạy')
  // gapMs chỉ khác mặc định ở stack e2e (ARIS_KB_RUN_NOW_GAP_MS), để chạy trọn luồng hai lần chưng cất trong vài giây.
  if (l.runRequestedAt && now.getTime() - l.runRequestedAt.getTime() < (input.gapMs ?? LIB_LIMITS.runNowGapMs)) throw new KbError('CONFLICT', 'Vừa chưng cất, anh đợi 10 phút rồi bấm lại')
  await tx.update(kbLibrarian).set({ runRequestedAt: now }).where(eq(kbLibrarian.collectionId, c.id))
}

export async function restoreTopic(tx: Q, input: { collectionId: string; topicKey: string }): Promise<void> {
  const c = await collectionOf(tx, input.collectionId)
  await tx.update(kbLibrarian).set({ dismissedTopics: sql`array_remove(${kbLibrarian.dismissedTopics}, ${input.topicKey})` }).where(eq(kbLibrarian.collectionId, c.id))
}

export interface ClaimedLibrarian {
  collectionId: string; orgId: string; spaceId: string | null; scope: 'space' | 'org'; name: string; tz: string; enabled: boolean
  distill: boolean; lint: boolean; review: { week: string; thisWeek: string; from: Date; to: Date } | null; lockedUntil: Date
}

/**
 * Chọn và giữ chỗ tối đa `limit` bộ tới lượt (spec 5.1, 7.1). Giờ địa phương: bộ space theo chủ space, bộ công ty theo chủ công ty, không có thì DEFAULT_TIMEZONE.
 * Đêm: giờ ≥ 2 và linted_at chưa thuộc đêm này (ngày của mốc trừ 2 giờ). "Chưng cất ngay": run_requested_at mới hơn distilled_at.
 * Review: thứ Hai từ 8 giờ, reviewed_week cũ hơn thứ Hai tuần này. Bộ chưa có dòng kb_librarian được tạo trước (lint chạy cho mọi bộ).
 */
export async function claimLibrarians(sys: Db, o: { now: Date; limit?: number; leaseMs?: number }): Promise<ClaimedLibrarian[]> {
  const until = new Date(o.now.getTime() + (o.leaseMs ?? LIB_LIMITS.leaseMs))
  const now = sql`${o.now.toISOString()}::timestamptz`
  const H = LIB_LIMITS.nightHour, R = LIB_LIMITS.reviewHour
  await sys.execute(sql`insert into kb_librarian (collection_id, org_id, space_id) select id, org_id, space_id from kb_collection where archived_at is null on conflict do nothing`)
  return sys.transaction(async (tx) => {
    // Các điều kiện "đến hạn" tính một lần ở lateral d, dùng chung cho SELECT và WHERE.
    const rows = (await tx.execute(sql`
      select l.collection_id, k.org_id, k.space_id, k.scope, k.name, l.enabled, z.tz,
        d.night_lint, d.night_distill, d.run_due, d.review_due,
        to_char(date_trunc('week', t.lt) - interval '7 days', 'YYYY-MM-DD') as prev_week, to_char(date_trunc('week', t.lt), 'YYYY-MM-DD') as this_week,
        ((date_trunc('week', t.lt) - interval '7 days') at time zone z.tz) as review_from, (date_trunc('week', t.lt) at time zone z.tz) as review_to
      from kb_librarian l
      join kb_collection k on k.id = l.collection_id
      cross join lateral (select coalesce((select n.name from pg_timezone_names n where n.name = (select up.timezone from user_profile up where up.user_id =
          (case when k.scope = 'space' then (select s.owner_id from space s where s.id = k.space_id)
                else (select m.user_id from member m where m.organization_id = k.org_id and m.role = 'owner' order by m.created_at limit 1) end))), ${DEFAULT_TIMEZONE}) as tz) z
      cross join lateral (select (${now} at time zone z.tz) as lt) t
      cross join lateral (select
        (extract(hour from t.lt) >= ${H} and (l.linted_at is null or ((l.linted_at at time zone z.tz) - make_interval(hours => ${H}))::date < (t.lt - make_interval(hours => ${H}))::date)) as night_lint,
        (l.enabled and extract(hour from t.lt) >= ${H} and (l.distilled_at is null or ((l.distilled_at at time zone z.tz) - make_interval(hours => ${H}))::date < (t.lt - make_interval(hours => ${H}))::date)) as night_distill,
        (l.enabled and l.run_requested_at is not null and (l.distilled_at is null or l.run_requested_at > l.distilled_at)) as run_due,
        (extract(isodow from t.lt) = 1 and extract(hour from t.lt) >= ${R} and (l.reviewed_week is null or l.reviewed_week < date_trunc('week', t.lt)::date)) as review_due) d
      where k.archived_at is null and not ${departedSpaceSql(sql`k.space_id`)} and (l.locked_until is null or l.locked_until < ${now})
        and (d.night_lint or d.run_due or d.review_due)
      order by l.linted_at asc nulls first, l.collection_id
      limit ${o.limit ?? LIB_LIMITS.perTick}
      for update of l skip locked`)).rows as Array<Record<string, unknown>>
    if (!rows.length) return []
    await tx.update(kbLibrarian).set({ lockedUntil: until }).where(inArray(kbLibrarian.collectionId, rows.map((r) => String(r.collection_id))))
    return rows.map((r) => ({
      collectionId: String(r.collection_id), orgId: String(r.org_id), spaceId: (r.space_id as string | null) ?? null, scope: r.scope as 'space' | 'org', name: String(r.name), tz: String(r.tz),
      enabled: !!r.enabled, distill: !!r.enabled && (!!r.night_distill || !!r.run_due), lint: !!r.night_lint,
      review: r.review_due ? { week: String(r.prev_week), thisWeek: String(r.this_week), from: new Date(r.review_from as string), to: new Date(r.review_to as string) } : null,
      lockedUntil: until,
    }))
  })
}

/** Kết thúc lần chọn việc: chỉ ghi khi giữ chỗ còn nguyên; nối lần chạy vào history (giữ 20). */
export async function finishLibrarian(sys: Db, input: { collectionId: string; lockedUntil: Date; run?: LibrarianRun; distilledAt?: Date; lintedAt?: Date; reviewedWeek?: string }): Promise<boolean> {
  return sys.transaction(async (tx) => {
    const [l] = await tx.select({ history: kbLibrarian.history }).from(kbLibrarian)
      .where(and(eq(kbLibrarian.collectionId, input.collectionId), sql`${kbLibrarian.lockedUntil} = ${input.lockedUntil.toISOString()}::timestamptz`)).for('update')
    if (!l) return false
    const set: Partial<typeof kbLibrarian.$inferInsert> = { lockedUntil: null }
    if (input.run) { set.lastRun = input.run; set.history = [...l.history, input.run].slice(-LIB_LIMITS.historyKept) }
    if (input.distilledAt) set.distilledAt = input.distilledAt
    if (input.lintedAt) set.lintedAt = input.lintedAt
    if (input.reviewedWeek) set.reviewedWeek = input.reviewedWeek
    await tx.update(kbLibrarian).set(set).where(eq(kbLibrarian.collectionId, input.collectionId))
    return true
  })
}

/** Người nhận review tuần (spec 7.3): bộ space: người phụ trách, không còn ai thì người tạo bộ (nếu còn ở space), rồi chủ space; bộ công ty: mọi owner/admin. */
export async function reviewRecipients(sys: Db, collectionId: string): Promise<string[]> {
  const c = await collectionOf(sys, collectionId)
  if (c.scope === 'org') return (await sys.select({ u: member.userId }).from(member).where(and(eq(member.organizationId, c.orgId), inArray(member.role, ['owner', 'admin'])))).map((r) => r.u)
  // Người phụ trách đã rời space thì bỏ (không còn mở được bộ).
  const st = (await sys.select({ u: kbCollectionSteward.userId }).from(kbCollectionSteward)
    .innerJoin(spaceMember, and(eq(spaceMember.spaceId, c.spaceId!), eq(spaceMember.userId, kbCollectionSteward.userId)))
    .where(eq(kbCollectionSteward.collectionId, c.id))).map((r) => r.u)
  if (st.length) return st
  const [creator] = await sys.select({ u: spaceMember.userId }).from(spaceMember).where(and(eq(spaceMember.spaceId, c.spaceId!), eq(spaceMember.userId, c.createdBy)))
  if (creator) return [creator.u]
  const [owner] = await sys.execute(sql`select owner_id from space where id = ${c.spaceId}`).then((r) => r.rows as Array<{ owner_id: string }>)
  return owner ? [owner.owner_id] : []
}

/** Model phụ của công ty mà Thủ thư gọi thẳng được (khoá công ty, api_key, còn dùng được). null: tab Thủ thư báo chọn model phụ. */
export async function librarianHelper(db: Db, orgId: string): Promise<{ ref: string; cred: typeof modelCredential.$inferSelect; model: string } | null> {
  const [p] = await db.select({ ref: orgPolicy.helperModel }).from(orgPolicy).where(eq(orgPolicy.orgId, orgId))
  const ref = p?.ref
  if (!ref) return null
  // spaceId rỗng: chỉ khoá cấp công ty (usableBySpace nhận spaceId null).
  const creds = (await credentialsForSpace(db, orgId, '')).filter(directlyCallable)
  if (!companyModelRefs(creds).some((m) => m.ref === ref)) return null
  const at = ref.indexOf('/')
  const cred = creds.find((c) => c.id === ref.slice(0, at))
  return cred ? { ref, cred, model: ref.slice(at + 1) } : null
}
