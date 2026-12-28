import { createHash, randomBytes } from 'node:crypto'
import { and, count, desc, eq, isNull, like, lt, ne, or } from 'drizzle-orm'
import type { Chain } from '@aris/contracts/workflow-chain'
import { open, seal, unwrapSpaceKey } from './crypto.ts'
import { DEFAULT_TIMEZONE, nextRun, TriggerError, validateTrigger, validTimezone, type Trigger } from './schedule.ts'
import { bot, dataTable, routine, routineRun, spaceKey, spaceMember, userProfile } from './schema/app.ts'
import type { Tx } from './tenant.ts'

export const ROUTINE_LIMITS = { perBot: 50, perSpace: 500, name: 200, instruction: 16 * 1024, payload: 64 * 1024 } as const
export type RoutineNotify = 'always' | 'when_new'
export type RoutineRunStatus = 'queued' | 'running' | 'done' | 'tool_error' | 'skipped' | 'failed' | 'missed'
export type RoutineRunTrigger = 'schedule' | 'watch' | 'webhook' | 'github' | 'table_row' | 'manual' | 'reminder'

export interface Routine {
  id: string; orgId: string; spaceId: string; botId: string; name: string; instruction: string; enabled: boolean; trigger: Trigger
  model: string | null; notify: RoutineNotify; timezone: string; nextRunAt: Date | null; lastRunAt: Date | null; failCount: number
  backoffUntil: Date | null; watchState: string | null; hasWebhookKey: boolean; hasGithubSecret: boolean; createdBy: string
  /** Người bot đặt lịch hộ; null thì lượt chạy ở thread chủ bot (trừ lịch người tạo, xem createdBy). */
  userId: string | null
  /** 'routine' (thường) | 'watch_account' (Theo dõi tài khoản, NC21b) | 'workflow' (routine ẩn của workflow, NC19; không bao giờ hiện ở danh sách thường). */
  kind: 'routine' | 'watch_account' | 'workflow'
  /** Trần lượt model của một lần chạy; null: mặc định của runtime. */
  maxTurns: number | null
  createdAt: Date; updatedAt: Date; archivedAt: Date | null
}
export interface RoutineRunRow {
  id: string; routineId: string; runId: string | null; scheduledFor: Date; startedAt: Date | null; status: RoutineRunStatus
  trigger: RoutineRunTrigger; missedCount: number; note: string | null; createdAt: Date
}

export class RoutineError extends Error {
  constructor(readonly code: 'INVALID' | 'NOT_FOUND' | 'LIMIT' | 'BACKOFF' | 'PRECONDITION' | 'ROUTINE_CHANGED', message: string) { super(message) }
}

export const routineAad = (id: string, spaceId: string) => `routine:${id}:${spaceId}`
const runAad = (id: string, spaceId: string) => `routine_run:${id}:${spaceId}`
const secretAad = (id: string, spaceId: string) => `routine_secret:${id}:${spaceId}`

async function keyFor(tx: Tx, master: Buffer, spaceId: string): Promise<Buffer> {
  const [k] = await tx.select().from(spaceKey).where(eq(spaceKey.spaceId, spaceId))
  if (!k) throw new Error(`space ${spaceId} chưa có data key`)
  return unwrapSpaceKey(master, k.wrappedKey, spaceId)
}

function decode(key: Buffer, r: typeof routine.$inferSelect): Routine {
  return {
    id: r.id, orgId: r.orgId, spaceId: r.spaceId, botId: r.botId, name: r.name, instruction: open(key, r.instruction, routineAad(r.id, r.spaceId)),
    enabled: r.enabled, trigger: r.trigger as Trigger, model: r.model, notify: r.notify as RoutineNotify, timezone: r.timezone,
    nextRunAt: r.nextRunAt, lastRunAt: r.lastRunAt, failCount: r.failCount, backoffUntil: r.backoffUntil, watchState: r.watchState,
    hasWebhookKey: !!r.webhookKeyHash, hasGithubSecret: !!r.githubSecret, createdBy: r.createdBy, userId: r.userId, kind: r.kind as Routine['kind'], maxTurns: r.maxTurns, createdAt: r.createdAt, updatedAt: r.updatedAt, archivedAt: r.archivedAt,
  }
}

export function checkTrigger(t: unknown, now?: Date): Trigger {
  try { return validateTrigger(t, { now }) } catch (e) {
    if (e instanceof TriggerError) throw new RoutineError('INVALID', `Lịch không hợp lệ: ${e.message}`)
    throw e
  }
}

/** Trigger table_row: bảng phải còn dùng và cùng space với routine. Sai space trả y hệt không có. */
export async function checkTableTrigger(tx: Tx, spaceId: string, t: Trigger): Promise<void> {
  if (t.kind !== 'table_row') return
  const [r] = await tx.select({ id: dataTable.id }).from(dataTable).where(and(eq(dataTable.id, t.tableId), eq(dataTable.spaceId, spaceId), isNull(dataTable.archivedAt)))
  if (!r) throw new RoutineError('INVALID', 'Lịch không hợp lệ: không tìm thấy bảng dữ liệu trong space này')
}

function checkText(name: string | undefined, instruction: string | undefined) {
  if (name !== undefined && (!name.trim() || name.length > ROUTINE_LIMITS.name)) throw new RoutineError('INVALID', `Tên routine trống hoặc quá ${ROUTINE_LIMITS.name} ký tự`)
  if (instruction !== undefined && (!instruction.trim() || instruction.length > ROUTINE_LIMITS.instruction)) throw new RoutineError('INVALID', 'Chỉ dẫn routine trống hoặc quá dài')
}

/** Người của lượt lịch: người tự tạo ('user:<id>'), không thì người bot đặt hộ (user_id); null: thread chủ bot. */
export const routinePerson = (r: { createdBy: string; userId: string | null }): string | null =>
  r.createdBy.startsWith('user:') ? r.createdBy.slice(5) : r.userId

export const PERSON_LEFT_TEXT = 'Người đặt đã rời space; hãy bật lại sau khi thêm họ'

/** Người của lịch (khác chủ bot) không còn trong space. Lịch không có người, hoặc của chủ bot: false. */
export async function routinePersonLeft(tx: Tx, r: { botId: string; spaceId: string; createdBy: string; userId: string | null }): Promise<boolean> {
  const person = routinePerson(r)
  if (!person) return false
  const [b] = await tx.select({ ownerId: bot.ownerId }).from(bot).where(eq(bot.id, r.botId))
  if (!b || b.ownerId === person) return false
  const [m] = await tx.select({ u: spaceMember.userId }).from(spaceMember).where(and(eq(spaceMember.spaceId, r.spaceId), eq(spaceMember.userId, person)))
  return !m
}

/** Tắt (không xoá) mọi lịch của người trong space: lịch người tự tạo và lịch bot đặt hộ họ. Trả số lịch đã tắt. */
export async function disableRoutinesOfPerson(tx: Tx, p: { spaceId: string; userId: string }): Promise<number> {
  const done = await tx.update(routine).set({ enabled: false, updatedAt: new Date() }).where(and(
    eq(routine.spaceId, p.spaceId), eq(routine.enabled, true), isNull(routine.archivedAt),
    or(eq(routine.createdBy, `user:${p.userId}`), and(like(routine.createdBy, 'bot:%'), eq(routine.userId, p.userId))),
  )).returning({ id: routine.id })
  return done.length
}

/** Múi giờ của người tạo ('user:<id>' hoặc 'bot:<id>' thì lấy của chủ bot); mặc định Asia/Ho_Chi_Minh. */
export async function routineTimezone(tx: Tx, createdBy: string): Promise<string> {
  let userId = createdBy.startsWith('user:') ? createdBy.slice(5) : null
  if (createdBy.startsWith('bot:')) {
    const [b] = await tx.select({ ownerId: bot.ownerId }).from(bot).where(eq(bot.id, createdBy.slice(4)))
    userId = b?.ownerId ?? null
  }
  if (!userId) return DEFAULT_TIMEZONE
  const [p] = await tx.select({ tz: userProfile.timezone }).from(userProfile).where(eq(userProfile.userId, userId))
  return p?.tz && validTimezone(p.tz) ? p.tz : DEFAULT_TIMEZONE
}

async function assertRoom(tx: Tx, spaceId: string, botId: string) {
  // Routine ẩn của workflow (kind 'workflow') không tính vào hạn mức routine của bot và space.
  const active = and(eq(routine.enabled, true), isNull(routine.archivedAt), ne(routine.kind, 'workflow'))
  const [b] = await tx.select({ n: count() }).from(routine).where(and(eq(routine.botId, botId), active))
  if ((b?.n ?? 0) >= ROUTINE_LIMITS.perBot) throw new RoutineError('LIMIT', `Mỗi bot tối đa ${ROUTINE_LIMITS.perBot} routine đang bật`)
  const [s] = await tx.select({ n: count() }).from(routine).where(and(eq(routine.spaceId, spaceId), active))
  if ((s?.n ?? 0) >= ROUTINE_LIMITS.perSpace) throw new RoutineError('LIMIT', `Mỗi space tối đa ${ROUTINE_LIMITS.perSpace} routine đang bật`)
}

export async function createRoutine(tx: Tx, master: Buffer, p: {
  spaceId: string; botId: string; name: string; instruction: string; trigger: unknown; createdBy: string
  /** Người bot đặt lịch hộ (phiên riêng của người đó). */
  userId?: string | null
  notify?: RoutineNotify; model?: string | null; timezone?: string; enabled?: boolean; now?: Date
  /** NC21b: loại routine (mặc định 'routine') và trần lượt model mỗi lần chạy (1 tới 10). */
  kind?: 'routine' | 'watch_account'; maxTurns?: number | null
}): Promise<Routine> {
  checkText(p.name, p.instruction)
  if (p.maxTurns != null && !(Number.isInteger(p.maxTurns) && p.maxTurns >= 1 && p.maxTurns <= 10)) throw new RoutineError('INVALID', 'Trần lượt phải từ 1 tới 10')
  const trigger = checkTrigger(p.trigger, p.now)
  if (p.notify && p.notify !== 'always' && p.notify !== 'when_new') throw new RoutineError('INVALID', 'Chế độ báo không hợp lệ')
  await checkTableTrigger(tx, p.spaceId, trigger)
  const [b] = await tx.select({ id: bot.id, orgId: bot.orgId }).from(bot).where(and(eq(bot.id, p.botId), eq(bot.spaceId, p.spaceId)))
  if (!b) throw new RoutineError('NOT_FOUND', 'Không tìm thấy bot trong space')
  const timezone = p.timezone ?? await routineTimezone(tx, p.createdBy)
  if (!validTimezone(timezone)) throw new RoutineError('INVALID', 'Múi giờ không hợp lệ')
  const enabled = p.enabled ?? true
  if (enabled) await assertRoom(tx, p.spaceId, p.botId)
  const key = await keyFor(tx, master, p.spaceId)
  const id = crypto.randomUUID()
  const [row] = await tx.insert(routine).values({
    id, orgId: b.orgId, spaceId: p.spaceId, botId: p.botId, name: p.name.trim(), instruction: seal(key, p.instruction, routineAad(id, p.spaceId)),
    enabled, trigger, model: p.model ?? null, notify: p.notify ?? 'always', timezone, createdBy: p.createdBy, userId: p.userId ?? null,
    kind: p.kind ?? 'routine', maxTurns: p.maxTurns ?? null,
    nextRunAt: enabled ? nextRun(trigger, timezone, p.now ?? new Date()) : null,
  }).returning()
  return decode(key, row!)
}

export async function getRoutine(tx: Tx, master: Buffer, id: string): Promise<Routine | null> {
  const [r] = await tx.select().from(routine).where(eq(routine.id, id))
  return r ? decode(await keyFor(tx, master, r.spaceId), r) : null
}

/**
 * Routine chưa lưu trữ của space (hoặc của một bot), mới nhất trước. Mặc định chỉ routine thường (kind 'routine'): Theo dõi tài khoản là việc
 * riêng của một người, chỉ quản lý qua today.watches nên không lọt vào màn routine, nhân bản bot hay xuất tệp.
 */
export async function listRoutines(tx: Tx, master: Buffer, p: { spaceId: string; botId?: string; kind?: Routine['kind'] }): Promise<Routine[]> {
  const rows = await tx.select().from(routine)
    .where(and(eq(routine.spaceId, p.spaceId), p.botId ? eq(routine.botId, p.botId) : undefined, eq(routine.kind, p.kind ?? 'routine'), isNull(routine.archivedAt)))
    .orderBy(desc(routine.createdAt))
  if (!rows.length) return []
  const key = await keyFor(tx, master, p.spaceId)
  return rows.map((r) => decode(key, r))
}

/** Sửa routine; đổi trigger, múi giờ hay bật lại thì tính lại lần chạy tới và xoá backoff. */
export async function updateRoutine(tx: Tx, master: Buffer, id: string, patch: {
  name?: string; instruction?: string; trigger?: unknown; notify?: RoutineNotify; model?: string | null; enabled?: boolean; timezone?: string; now?: Date
}): Promise<Routine> {
  const [cur] = await tx.select().from(routine).where(and(eq(routine.id, id), isNull(routine.archivedAt))).for('update')
  if (!cur) throw new RoutineError('NOT_FOUND', 'Không tìm thấy routine')
  checkText(patch.name, patch.instruction)
  const trigger = patch.trigger !== undefined ? checkTrigger(patch.trigger, patch.now) : (cur.trigger as Trigger)
  if (patch.notify && patch.notify !== 'always' && patch.notify !== 'when_new') throw new RoutineError('INVALID', 'Chế độ báo không hợp lệ')
  if (patch.trigger !== undefined) await checkTableTrigger(tx, cur.spaceId, trigger)
  const timezone = patch.timezone ?? cur.timezone
  if (!validTimezone(timezone)) throw new RoutineError('INVALID', 'Múi giờ không hợp lệ')
  const enabled = patch.enabled ?? cur.enabled
  if (enabled && !cur.enabled) {
    if (await routinePersonLeft(tx, cur)) throw new RoutineError('PRECONDITION', PERSON_LEFT_TEXT)
    await assertRoom(tx, cur.spaceId, cur.botId)
  }
  const key = await keyFor(tx, master, cur.spaceId)
  const reschedule = patch.trigger !== undefined || patch.timezone !== undefined || enabled !== cur.enabled
  const [row] = await tx.update(routine).set({
    ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
    // Niêm với nonce mới mỗi lần: chỉ ghi khi chỉ dẫn thật sự đổi, nếu không sửa tên cũng làm ngưng quyền duyệt trước.
    ...(patch.instruction !== undefined && patch.instruction !== open(key, cur.instruction, routineAad(id, cur.spaceId)) ? { instruction: seal(key, patch.instruction, routineAad(id, cur.spaceId)) } : {}),
    ...(patch.notify ? { notify: patch.notify } : {}),
    ...(patch.model !== undefined ? { model: patch.model } : {}),
    ...(reschedule ? { nextRunAt: enabled ? nextRun(trigger, timezone, patch.now ?? new Date()) : null, backoffUntil: null, failCount: enabled ? 0 : cur.failCount } : {}),
    ...(patch.trigger !== undefined ? { trigger, watchState: null } : {}),
    enabled, timezone, updatedAt: new Date(),
  }).where(eq(routine.id, id)).returning()
  return decode(key, row!)
}

/** Xoá mềm: giữ lịch sử chạy, tắt lịch. */
export async function archiveRoutine(tx: Tx, id: string): Promise<void> {
  const done = await tx.update(routine).set({ archivedAt: new Date(), enabled: false, nextRunAt: null, updatedAt: new Date() })
    .where(and(eq(routine.id, id), isNull(routine.archivedAt))).returning({ id: routine.id })
  if (!done.length) throw new RoutineError('NOT_FOUND', 'Không tìm thấy routine')
}

export const webhookKeyHash = (key: string) => createHash('sha256').update(key).digest('hex')

/** Sinh key webhook hoặc secret GitHub mới (32 byte), chỉ trả một lần. Webhook lưu hash; GitHub lưu mã hoá vì cần bản rõ để tính HMAC. */
export async function rotateRoutineKey(tx: Tx, master: Buffer, id: string): Promise<{ key: string }> {
  const [r] = await tx.select().from(routine).where(and(eq(routine.id, id), isNull(routine.archivedAt))).for('update')
  if (!r) throw new RoutineError('NOT_FOUND', 'Không tìm thấy routine')
  const kind = (r.trigger as Trigger).kind
  if (kind !== 'webhook' && kind !== 'github') throw new RoutineError('INVALID', 'Routine này không nhận webhook')
  const key = randomBytes(32).toString('base64url')
  await tx.update(routine).set(kind === 'webhook' ? { webhookKeyHash: webhookKeyHash(key), updatedAt: new Date() }
    : { githubSecret: seal(await keyFor(tx, master, r.spaceId), key, secretAad(id, r.spaceId)), updatedAt: new Date() }).where(eq(routine.id, id))
  return { key }
}

export async function openGithubSecret(tx: Tx, master: Buffer, row: { id: string; spaceId: string; githubSecret: string | null }): Promise<string | null> {
  return row.githubSecret == null ? null : open(await keyFor(tx, master, row.spaceId), row.githubSecret, secretAad(row.id, row.spaceId))
}

/** Thêm lượt chạy; (routineId, scheduledFor) đã có thì trả null. */
export async function addRoutineRun(tx: Tx, master: Buffer, p: {
  routineId: string; scheduledFor: Date; trigger: RoutineRunTrigger; status?: RoutineRunStatus; missedCount?: number
  note?: string | null; payload?: string | null; runId?: string | null; startedAt?: Date | null
  /** NC25: chuỗi gọi mà lượt này kế thừa (routine thường đứng giữa vẫn chuyển tiếp chuỗi). */
  chain?: Chain | null
}): Promise<{ id: string } | null> {
  const [r] = await tx.select({ orgId: routine.orgId, spaceId: routine.spaceId }).from(routine).where(eq(routine.id, p.routineId))
  if (!r) throw new RoutineError('NOT_FOUND', 'Không tìm thấy routine')
  if (p.payload && Buffer.byteLength(p.payload) > ROUTINE_LIMITS.payload) throw new RoutineError('INVALID', 'Dữ liệu kèm lượt chạy quá 64 KiB')
  const id = crypto.randomUUID()
  const payload = p.payload == null ? null : seal(await keyFor(tx, master, r.spaceId), p.payload, runAad(id, r.spaceId))
  const done = await tx.insert(routineRun).values({
    id, orgId: r.orgId, spaceId: r.spaceId, routineId: p.routineId, scheduledFor: p.scheduledFor, trigger: p.trigger,
    status: p.status ?? 'queued', missedCount: p.missedCount ?? 0, note: p.note ?? null, payload, runId: p.runId ?? null, startedAt: p.startedAt ?? null, chain: p.chain ?? null,
  }).onConflictDoNothing().returning({ id: routineRun.id })
  return done[0] ?? null
}

export async function openRunPayload(tx: Tx, master: Buffer, row: { id: string; spaceId: string; payload: string | null }): Promise<string | null> {
  return row.payload == null ? null : open(await keyFor(tx, master, row.spaceId), row.payload, runAad(row.id, row.spaceId))
}

/** Lịch sử chạy, mới nhất trước; `before` là scheduledFor của trang trước. */
export async function listRoutineRuns(tx: Tx, p: { routineId: string; limit?: number; before?: Date }): Promise<RoutineRunRow[]> {
  const rows = await tx.select().from(routineRun)
    .where(and(eq(routineRun.routineId, p.routineId), p.before ? lt(routineRun.scheduledFor, p.before) : undefined))
    .orderBy(desc(routineRun.scheduledFor)).limit(Math.min(p.limit ?? 50, 200))
  return rows.map((r) => ({
    id: r.id, routineId: r.routineId, runId: r.runId, scheduledFor: r.scheduledFor, startedAt: r.startedAt, status: r.status as RoutineRunStatus,
    trigger: r.trigger as RoutineRunTrigger, missedCount: r.missedCount, note: r.note, createdAt: r.createdAt,
  }))
}
