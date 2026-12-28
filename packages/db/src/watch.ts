import { and, count, desc, eq, isNull } from 'drizzle-orm'
import type { Db } from './client.ts'
import { open, unwrapSpaceKey } from './crypto.ts'
import { createRoutine, RoutineError, type Routine } from './routines.ts'
import type { Trigger } from './schedule.ts'
import { bot, routine, spaceKey, spaceMember, watchItem } from './schema/app.ts'
import type { Tx } from './tenant.ts'

/** NC21b: Theo dõi tài khoản (routine kind 'watch_account') và hộp "Theo dõi của tôi" (watch_item). */
export const WATCH_MAX_TURNS_DEFAULT = 3
export const WATCH_MAX_TURNS_MAX = 10
export const WATCH_PER_USER = 10
export const WATCH_REPORT_PER_RUN = 5
export const WATCH_TITLE_MAX = 120
export const WATCH_SUMMARY_MAX = 500

export const WATCH_ONLY_TEXT = 'watch_report chỉ dùng trong lượt Theo dõi.'
export const WATCH_READONLY_TEXT = 'Theo dõi chỉ được đọc, không gửi, sửa hay xoá gì.'
/** Lượt Theo dõi chỉ có bốn tool (đọc connector, báo mục, bỏ lượt); mọi tool khác bị chặn ở dispatcher runtime bằng câu này. */
export const WATCH_TOOL_DENIED_TEXT = 'Lượt Theo dõi chỉ được đọc Gmail/Lịch và gọi watch_report.'
export const WATCH_RECONNECT_TITLE = 'Theo dõi tạm dừng: cần nối lại Google'

const EVERY_3H_CRON = '0 */3 * * *'
const NAME_MAX = 60

export type WatchSchedule = { kind: 'hourly' } | { kind: 'every3h' } | { kind: 'daily'; at: string }

export function watchTrigger(s: WatchSchedule): Trigger {
  if (s.kind === 'hourly') return { kind: 'schedule', every: 'hour' }
  if (s.kind === 'every3h') return { kind: 'schedule', every: 'cron', cron: EVERY_3H_CRON }
  return { kind: 'schedule', every: 'day', at: s.at }
}

/** Ngược của watchTrigger, để API trả về cho giao diện. */
export function scheduleOfTrigger(t: Trigger): WatchSchedule {
  if (t.kind === 'schedule') {
    if (t.every === 'hour') return { kind: 'hourly' }
    if (t.every === 'cron' && t.cron === EVERY_3H_CRON) return { kind: 'every3h' }
    if (t.every === 'day' && t.at) return { kind: 'daily', at: t.at }
  }
  throw new Error('Lịch này không phải lịch Theo dõi')
}

const activeWatches = (userId: string) => and(
  eq(routine.kind, 'watch_account'), isNull(routine.archivedAt), eq(routine.createdBy, `user:${userId}`),
)

export async function createWatch(tx: Tx, master: Buffer, p: {
  spaceId: string; botId: string; userId: string; instruction: string; schedule: WatchSchedule; timezone?: string; now?: Date
}): Promise<Routine> {
  const [n] = await tx.select({ n: count() }).from(routine).where(activeWatches(p.userId))
  if ((n?.n ?? 0) >= WATCH_PER_USER) throw new RoutineError('LIMIT', `Mỗi người tối đa ${WATCH_PER_USER} Theo dõi.`)
  return createRoutine(tx, master, {
    spaceId: p.spaceId, botId: p.botId, name: p.instruction.replace(/\s+/g, ' ').trim().slice(0, NAME_MAX), instruction: p.instruction,
    trigger: watchTrigger(p.schedule), createdBy: `user:${p.userId}`, userId: p.userId, notify: 'when_new',
    kind: 'watch_account', maxTurns: WATCH_MAX_TURNS_DEFAULT, timezone: p.timezone, now: p.now,
  })
}

/** Theo dõi chưa lưu trữ của người (instruction đã giải mã), mới nhất trước. */
export async function listWatchesOf(tx: Tx, master: Buffer, userId: string): Promise<Routine[]> {
  const rows = await tx.select().from(routine).where(activeWatches(userId)).orderBy(desc(routine.createdAt))
  const keys = new Map<string, Buffer>()
  const out: Routine[] = []
  for (const r of rows) {
    let key = keys.get(r.spaceId)
    if (!key) {
      const [k] = await tx.select().from(spaceKey).where(eq(spaceKey.spaceId, r.spaceId))
      if (!k) throw new Error(`space ${r.spaceId} chưa có data key`)
      key = unwrapSpaceKey(master, k.wrappedKey, r.spaceId); keys.set(r.spaceId, key)
    }
    out.push({
      id: r.id, orgId: r.orgId, spaceId: r.spaceId, botId: r.botId, name: r.name, instruction: open(key, r.instruction, `routine:${r.id}:${r.spaceId}`),
      enabled: r.enabled, trigger: r.trigger as Trigger, model: r.model, notify: r.notify as Routine['notify'], timezone: r.timezone,
      nextRunAt: r.nextRunAt, lastRunAt: r.lastRunAt, failCount: r.failCount, backoffUntil: r.backoffUntil, watchState: r.watchState,
      hasWebhookKey: !!r.webhookKeyHash, hasGithubSecret: !!r.githubSecret, createdBy: r.createdBy, userId: r.userId,
      kind: r.kind as Routine['kind'], maxTurns: r.maxTurns, createdAt: r.createdAt, updatedAt: r.updatedAt, archivedAt: r.archivedAt,
    })
  }
  return out
}

/** Ghi một mục Theo dõi; dedupeKey trùng (cùng người) thì bỏ qua và trả null. Owner DB ghi. */
export async function insertWatchItem(db: Db | Tx, p: {
  orgId: string; spaceId: string; userId: string; routineId: string; botId: string; runId: string | null
  title: string; summary: string; urgent: boolean; dedupeKey?: string; now?: Date
}): Promise<{ id: string } | null> {
  const [row] = await db.insert(watchItem).values({
    orgId: p.orgId, spaceId: p.spaceId, userId: p.userId, routineId: p.routineId, botId: p.botId, runId: p.runId,
    title: p.title.slice(0, WATCH_TITLE_MAX), summary: p.summary.slice(0, WATCH_SUMMARY_MAX), urgent: p.urgent,
    dedupeKey: p.dedupeKey ?? null, ...(p.now ? { createdAt: p.now } : {}),
  }).onConflictDoNothing().returning({ id: watchItem.id })
  return row ?? null
}

export async function countWatchItemsOfRun(db: Db, runId: string): Promise<number> {
  const [r] = await db.select({ n: count() }).from(watchItem).where(eq(watchItem.runId, runId))
  return r?.n ?? 0
}

/** Mục còn mở của người: gấp trước, mới trước. */
export async function openWatchItems(tx: Tx, userId: string, limit = 50) {
  return tx.select().from(watchItem).where(and(eq(watchItem.userId, userId), eq(watchItem.state, 'open')))
    .orderBy(desc(watchItem.urgent), desc(watchItem.createdAt)).limit(limit)
}

/** Đánh dấu xong; chạy trong RLS người dùng nên chỉ đụng mục của chính họ. */
export async function markWatchItemDone(tx: Tx, id: string, now: Date): Promise<boolean> {
  const done = await tx.update(watchItem).set({ state: 'done', doneAt: now })
    .where(and(eq(watchItem.id, id), eq(watchItem.state, 'open'))).returning({ id: watchItem.id })
  return done.length > 0
}

/** Chỉ tính mục của bot còn sống trong space người đó còn là thành viên (cùng bộ lọc với trang Hôm nay, huy hiệu và bản tin). */
export async function openWatchCount(db: Db, userId: string): Promise<number> {
  const [r] = await db.select({ n: count() }).from(watchItem).innerJoin(bot, eq(bot.id, watchItem.botId))
    .innerJoin(spaceMember, and(eq(spaceMember.spaceId, bot.spaceId), eq(spaceMember.userId, userId)))
    .where(and(eq(watchItem.userId, userId), eq(watchItem.state, 'open'), isNull(bot.archivedAt), isNull(bot.deletedAt)))
  return r?.n ?? 0
}
