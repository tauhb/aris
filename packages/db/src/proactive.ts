import { and, asc, desc, eq, gte, inArray, isNull, lt, ne, notInArray, or, sql } from 'drizzle-orm'
import type { Db } from './client.ts'
import { DEFAULT_TIMEZONE } from './schedule.ts'
import { assistantSuggestion, bot, dailyReport, orgPolicy, proactiveNight, routine, routineRun, run, space, spaceMember, thread, usageRecord } from './schema/app.ts'
import { REPORT_THREAD_KINDS } from './threads.ts'

export const PROACTIVE_HOUR = 3
export const PROACTIVE_MINUTE = 30
export const NIGHT_RUNNING_STALE_MS = 3_600_000
export const SUGGESTION_OPEN_DAYS = 7
export const DISMISSED_KEEP_DAYS = 90
export const STALE_WORK_DAYS = 7

const DAY_MS = 86_400_000

export interface ClaimedNight { orgId: string; userId: string; night: string; tz: string }

/**
 * Nhận người đã qua 3:30 theo múi giờ cá nhân mà đêm đó chưa chạy (spec 3.1). Khoá là PK (user_id, night).
 * Chỉ nhận lại dòng `running` quá NIGHT_RUNNING_STALE_MS; dòng đã done/skipped_budget/failed hay running còn mới thì giữ nguyên.
 * Nhận lại thì giữ nguyên `turns` (trần lượt tính cho cả đêm, không cho lần nhận mới làm lại từ 0).
 */
export async function claimNights(db: Db, now: Date, limit = 50): Promise<ClaimedNight[]> {
  const nowTs = now.toISOString()
  const staleBefore = new Date(now.getTime() - NIGHT_RUNNING_STALE_MS).toISOString()
  const res = await db.execute(sql`
    WITH cand AS (
      SELECT DISTINCT ON (m.user_id) m.organization_id AS org_id, m.user_id,
        coalesce((SELECT name FROM pg_timezone_names WHERE name = up.timezone), ${DEFAULT_TIMEZONE}) AS tz
      FROM member m
      JOIN org_policy op ON op.org_id = m.organization_id AND op.proactive_enabled
      LEFT JOIN user_profile up ON up.user_id = m.user_id
      LEFT JOIN proactive_pref pp ON pp.user_id = m.user_id
      WHERE coalesce(pp.enabled, true)
      ORDER BY m.user_id, m.created_at
    ), local AS (
      SELECT org_id, user_id, tz, (${nowTs}::timestamptz AT TIME ZONE tz) AS lt FROM cand
    ), due AS (
      SELECT org_id, user_id, tz, lt::date AS night FROM local
      WHERE lt::time >= make_time(${PROACTIVE_HOUR}::int, ${PROACTIVE_MINUTE}::int, 0)
        AND NOT EXISTS (
          SELECT 1 FROM proactive_night pn WHERE pn.user_id = local.user_id AND pn.night = local.lt::date
            AND NOT (pn.state = 'running' AND pn.updated_at < ${staleBefore}::timestamptz))
      ORDER BY user_id
      LIMIT ${limit}
    ), ins AS (
      INSERT INTO proactive_night (org_id, user_id, night, state, updated_at)
      SELECT org_id, user_id, night, 'running', ${nowTs}::timestamptz FROM due
      ON CONFLICT (user_id, night) DO UPDATE SET state = 'running', updated_at = excluded.updated_at, note = NULL, org_id = excluded.org_id
        WHERE proactive_night.state = 'running' AND proactive_night.updated_at < ${staleBefore}::timestamptz
      RETURNING user_id, night::text AS night
    )
    SELECT due.org_id, ins.user_id, ins.night, due.tz FROM ins JOIN due ON due.user_id = ins.user_id
    ORDER BY ins.user_id`)
  return (res.rows as Array<{ org_id: string; user_id: string; night: string; tz: string }>)
    .map((r) => ({ orgId: r.org_id, userId: r.user_id, night: r.night, tz: r.tz }))
}

export async function finishNight(db: Db, p: { userId: string; night: string; state: 'done' | 'skipped_budget' | 'failed'; turns: number; note?: string | null }): Promise<void> {
  await db.update(proactiveNight).set({ state: p.state, turns: p.turns, note: p.note ?? null, updatedAt: new Date() })
    .where(and(eq(proactiveNight.userId, p.userId), eq(proactiveNight.night, p.night)))
}

/** Nhịp sống của đêm đang chạy: cập nhật updated_at để người cuối lô không bị coi là chết. */
export async function touchNight(db: Db, p: { userId: string; night: string }): Promise<void> {
  await db.update(proactiveNight).set({ updatedAt: new Date() })
    .where(and(eq(proactiveNight.userId, p.userId), eq(proactiveNight.night, p.night), eq(proactiveNight.state, 'running')))
}

/** Cộng một lượt model; trả số lượt sau khi cộng (không có dòng thì vô cực để người gọi dừng). */
export async function bumpTurns(db: Db, p: { userId: string; night: string }): Promise<number> {
  const [r] = await db.update(proactiveNight).set({ turns: sql`${proactiveNight.turns} + 1`, updatedAt: new Date() })
    .where(and(eq(proactiveNight.userId, p.userId), eq(proactiveNight.night, p.night))).returning({ turns: proactiveNight.turns })
  return r?.turns ?? Number.POSITIVE_INFINITY
}

export function suggestionKey(botId: string, title: string): string {
  return `${botId}:${title.normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim()}`
}

/** Đề xuất open quá 7 ngày hoặc của bot đã lưu trữ/xoá thành expired; đã đóng quá 90 ngày thì xoá. Trả số đề xuất vừa hết hạn. */
export async function expireSuggestions(db: Db, p: { userId: string; now: Date }): Promise<number> {
  const open = new Date(p.now.getTime() - SUGGESTION_OPEN_DAYS * DAY_MS)
  const keep = new Date(p.now.getTime() - DISMISSED_KEEP_DAYS * DAY_MS)
  const a = await db.update(assistantSuggestion).set({ state: 'expired', decidedAt: p.now })
    .where(and(eq(assistantSuggestion.userId, p.userId), eq(assistantSuggestion.state, 'open'), or(
      lt(assistantSuggestion.createdAt, open),
      notInArray(assistantSuggestion.botId, db.select({ id: bot.id }).from(bot).where(and(isNull(bot.archivedAt), isNull(bot.deletedAt)))))))
    .returning({ id: assistantSuggestion.id })
  await db.delete(assistantSuggestion).where(and(eq(assistantSuggestion.userId, p.userId),
    inArray(assistantSuggestion.state, ['dismissed', 'expired', 'accepted']), lt(assistantSuggestion.createdAt, keep)))
  return a.length
}

export async function suggestionMemory(db: Db, p: { userId: string; now: Date }): Promise<{ openKeys: string[]; dismissed: Array<{ title: string; reason: string | null; key: string }> }> {
  const keep = new Date(p.now.getTime() - DISMISSED_KEEP_DAYS * DAY_MS)
  const rows = await db.select({ title: assistantSuggestion.title, reason: assistantSuggestion.dismissReason, key: assistantSuggestion.dedupeKey, state: assistantSuggestion.state })
    .from(assistantSuggestion).where(and(eq(assistantSuggestion.userId, p.userId), gte(assistantSuggestion.createdAt, keep)))
  return {
    openKeys: rows.filter((r) => r.state === 'open').map((r) => r.key),
    dismissed: rows.filter((r) => r.state === 'dismissed').map((r) => ({ title: r.title, reason: r.reason, key: r.key })),
  }
}

export async function saveSuggestions(db: Db, rows: Array<typeof assistantSuggestion.$inferInsert>): Promise<number> {
  if (!rows.length) return 0
  return (await db.insert(assistantSuggestion).values(rows).returning({ id: assistantSuggestion.id })).length
}

/** Bot người dùng được: bot còn sống trong các space người đó là thành viên. */
export async function usableBotsOf(db: Db, p: { orgId: string; userId: string }): Promise<Array<{ id: string; spaceId: string; name: string }>> {
  return db.select({ id: bot.id, spaceId: bot.spaceId, name: bot.name }).from(bot)
    .innerJoin(spaceMember, and(eq(spaceMember.spaceId, bot.spaceId), eq(spaceMember.userId, p.userId)))
    .where(and(eq(bot.orgId, p.orgId), isNull(bot.archivedAt), isNull(bot.deletedAt)))
}

/** Bot hạch toán (spec 3.3 bước 0): bot có nhiều lượt nhất 7 ngày của người đó, không có thì bot cũ nhất trong space cá nhân. */
export async function accountingBot(db: Db, p: { orgId: string; userId: string; now: Date }): Promise<typeof bot.$inferSelect | null> {
  const since = new Date(p.now.getTime() - 7 * DAY_MS)
  const [top] = await db.select({ botId: run.botId }).from(run)
    .innerJoin(bot, eq(bot.id, run.botId))
    .where(and(eq(run.userId, p.userId), eq(run.orgId, p.orgId), gte(run.createdAt, since), isNull(bot.archivedAt), isNull(bot.deletedAt)))
    .groupBy(run.botId).orderBy(desc(sql`count(*)`), asc(run.botId)).limit(1)
  if (top) {
    const [b] = await db.select().from(bot).where(eq(bot.id, top.botId))
    if (b) return b
  }
  const [b] = await db.select({ b: bot }).from(bot).innerJoin(space, eq(space.id, bot.spaceId))
    .where(and(eq(space.ownerId, p.userId), eq(space.isPersonal, true), eq(bot.orgId, p.orgId), isNull(bot.archivedAt), isNull(bot.deletedAt)))
    .orderBy(asc(bot.createdAt), asc(bot.id)).limit(1)
  return b?.b ?? null
}

/** Độ lệch (ms) của múi giờ tz so với UTC tại thời điểm t; không phụ thuộc múi giờ tiến trình Node. */
function tzOffsetMs(t: number, tz: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
  }).formatToParts(new Date(t))
  const g = (type: string) => Number(parts.find((x) => x.type === type)!.value)
  return Date.UTC(g('year'), g('month') - 1, g('day'), g('hour'), g('minute'), g('second')) - Math.floor(t / 1000) * 1000
}

/** Khoảng [from, to) của ngày 'YYYY-MM-DD' theo múi giờ tz (đúng cả ngày chuyển giờ mùa hè). */
export function dayRange(day: string, tz: string): { from: Date; to: Date } {
  const at = (d: string) => {
    const local = new Date(`${d}T00:00:00Z`).getTime()
    // Độ lệch phải lấy tại đúng 00:00 địa phương: ước lượng từ 12:00Z, rồi lặp cho hội tụ qua mốc chuyển giờ.
    let u = local - tzOffsetMs(local + 12 * 3_600_000, tz)
    for (let i = 0; i < 2; i++) u = local - tzOffsetMs(u, tz)
    return new Date(u)
  }
  const next = new Date(`${day}T00:00:00Z`)
  next.setUTCDate(next.getUTCDate() + 1)
  return { from: at(day), to: at(next.toISOString().slice(0, 10)) }
}

export async function costOfDay(db: Db, p: { orgId: string; userId: string; day: string; tz: string }): Promise<number> {
  const { from, to } = dayRange(p.day, p.tz)
  const [r] = await db.select({ usd: sql<string>`coalesce(sum(${usageRecord.costUsd}), 0)` }).from(usageRecord)
    .where(and(eq(usageRecord.orgId, p.orgId), eq(usageRecord.userId, p.userId), gte(usageRecord.createdAt, from), lt(usageRecord.createdAt, to)))
  return Number(r?.usd ?? 0)
}

export async function runsOfDay(db: Db, p: { userId: string; day: string; tz: string }): Promise<Array<{ botId: string; botName: string; runs: number; failed: number }>> {
  const { from, to } = dayRange(p.day, p.tz)
  return db.select({
    botId: run.botId, botName: bot.name, runs: sql<number>`count(*)::int`,
    failed: sql<number>`(count(*) filter (where ${run.status} = 'failed'))::int`,
  }).from(run).innerJoin(bot, eq(bot.id, run.botId)).innerJoin(thread, eq(thread.id, run.threadId))
    .where(and(eq(run.userId, p.userId), gte(run.createdAt, from), lt(run.createdAt, to), inArray(thread.kind, [...REPORT_THREAD_KINDS])))
    .groupBy(run.botId, bot.name).orderBy(desc(sql`count(*)`), asc(run.botId))
}

export async function routinesOfDay(db: Db, p: { userId: string; day: string; tz: string }): Promise<{ runs: number; failed: number; failedList: Array<{ routineId: string; name: string }> }> {
  const { from, to } = dayRange(p.day, p.tz)
  const rows = await db.select({ routineId: routine.id, name: routine.name, status: routineRun.status }).from(routineRun)
    .innerJoin(routine, eq(routine.id, routineRun.routineId))
    .where(and(ne(routine.kind, 'workflow'), sql`(CASE WHEN ${routine.createdBy} LIKE 'user:%' THEN substr(${routine.createdBy}, 6) ELSE ${routine.userId} END) = ${p.userId}`, gte(routineRun.createdAt, from), lt(routineRun.createdAt, to)))
  const failedRows = rows.filter((r) => r.status === 'failed' || r.status === 'tool_error')
  const failedList = [...new Map(failedRows.map((r) => [r.routineId, { routineId: r.routineId, name: r.name }])).values()]
  return { runs: rows.filter((r) => r.status !== 'skipped' && r.status !== 'missed').length, failed: failedRows.length, failedList }
}

export async function saveReport(db: Db, p: { orgId: string; userId: string; day: string; body: Record<string, unknown> }): Promise<void> {
  await db.insert(dailyReport).values({ orgId: p.orgId, userId: p.userId, day: p.day, body: p.body })
    .onConflictDoUpdate({ target: [dailyReport.userId, dailyReport.day], set: { body: p.body, createdAt: new Date() } })
}
