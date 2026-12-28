import { ORPCError } from '@orpc/server'
import { and, asc, count, desc, eq, inArray, isNull } from 'drizzle-orm'
import {
  archiveRoutine, listRoutinePermits, reapproveRoutinePermits, removeRoutinePermit, createRoutine, describeTrigger, getRoutine, listRoutineRuns, listRoutines, nextRun, RoutineError, rotateRoutineKey, routineTimezone, schema, TriggerError, updateRoutine,
  routinePerson, validateTrigger, validTimezone, withTenant, type Routine, type RoutineRunStatus, type RoutineRunTrigger, type Tenant, type Trigger,
} from '@aris/db'
import type { AppDeps } from './app.ts'
import { redactKeys } from '@aris/contracts'
import { botOf, spaceOf } from './approvals.ts'
import { assertUsableModel } from './model-check.ts'
import { RuntimeError } from './runtime-client.ts'

type Ctx = { deps: AppDeps; tenant: Tenant; user: { id: string }; orgId: string }

const PREVIEW_RUNS = 5
const isHook = (t: Trigger) => t.kind === 'webhook' || t.kind === 'github'
const FORBID = 'Cần là chủ bot hoặc quản trị space để sửa routine'
const ARCHIVED = 'Bot đang lưu trữ, khôi phục bot trước khi bật lịch.'

/** Lỗi nghiệp vụ của routine đổi thành lỗi RPC; lời nhắn tiếng Việt, không chứa instruction hay key. */
function rpcRoutineError(e: unknown): never {
  if (e instanceof RoutineError) throw new ORPCError(e.code === 'NOT_FOUND' ? 'NOT_FOUND' : 'BAD_REQUEST', { message: e.message })
  throw e
}

type TableNames = { tables: Record<string, string> }
function view(r: Routine, bot: { name: string; mascot: string }, canEdit: boolean, last: typeof schema.routineRun.$inferSelect | undefined, by: string | null = null, names?: TableNames) {
  return {
    id: r.id, botId: r.botId, botName: bot.name, botMascot: bot.mascot, spaceId: r.spaceId, name: r.name, enabled: r.enabled, trigger: r.trigger,
    describe: describeTrigger(r.trigger, r.timezone, names), notify: r.notify, timezone: r.timezone, nextRunAt: r.nextRunAt, failCount: r.failCount,
    last: last ? { status: last.status as RoutineRunStatus, trigger: last.trigger as RoutineRunTrigger, at: last.startedAt ?? last.scheduledFor, note: last.note } : null, canEdit,
    createdByName: by,
  }
}
const detail = (r: Routine, bot: { name: string; mascot: string }, canEdit: boolean, last?: typeof schema.routineRun.$inferSelect, by: string | null = null, names?: TableNames) => ({
  ...view(r, bot, canEdit, last, by, names), instruction: r.instruction, model: r.model, hasKey: r.trigger.kind === 'webhook' ? r.hasWebhookKey : r.trigger.kind === 'github' ? r.hasGithubSecret : false,
})

/** Lượt gần nhất của từng routine. */
async function lastRuns(tx: Parameters<Parameters<typeof withTenant>[2]>[0], ids: string[]) {
  if (!ids.length) return new Map<string, typeof schema.routineRun.$inferSelect>()
  const rr = schema.routineRun
  const rows = await tx.selectDistinctOn([rr.routineId]).from(rr).where(inArray(rr.routineId, ids)).orderBy(rr.routineId, desc(rr.scheduledFor))
  return new Map(rows.map((x) => [x.routineId, x]))
}

type Tx = Parameters<Parameters<typeof withTenant>[2]>[0]
/** Tên bảng của các routine kích hoạt theo dòng mới, để mô tả lịch ("Khi có dòng mới trong bảng X"). */
async function tableNames(tx: Tx, routines: Routine[]): Promise<TableNames> {
  const ids = [...new Set(routines.flatMap((r) => (r.trigger.kind === 'table_row' ? [r.trigger.tableId] : [])))]
  const rows = ids.length ? await tx.select({ id: schema.dataTable.id, name: schema.dataTable.name }).from(schema.dataTable).where(inArray(schema.dataTable.id, ids)) : []
  return { tables: Object.fromEntries(rows.map((t) => [t.id, t.name])) }
}
/** Tên bot đã đặt routine (createdBy dạng bot:<id>), theo từng createdBy; người đặt thì không có tên. */
async function botNames(tx: Tx, createdBy: string[]) {
  const ids = [...new Set(createdBy.filter((c) => c.startsWith('bot:')).map((c) => c.slice(4)))]
  const rows = ids.length ? await tx.select({ id: schema.bot.id, name: schema.bot.name }).from(schema.bot).where(inArray(schema.bot.id, ids)) : []
  const byId = new Map(rows.map((b) => [b.id, b.name]))
  return (c: string) => (c.startsWith('bot:') ? byId.get(c.slice(4)) ?? null : null)
}

/** Lịch của người: người tự đặt, hoặc người bot đặt hộ. Lịch bot tự đặt (không có người) chỉ chủ bot và quản trị thấy. */
export const canSeeRoutine = (r: { createdBy: string; userId: string | null }, who: { me: string; control: boolean }) =>
  who.control || routinePerson(r) === who.me

/** Routine (RLS lọc theo space) kèm bot và quyền; người không được thấy lịch nhận NOT_FOUND như lịch không tồn tại. */
async function load(context: Ctx, id: string) {
  const r = await withTenant(context.deps.appDb, context.tenant, (tx) => getRoutine(tx, context.deps.env.masterKey, id))
  // Theo dõi tài khoản chỉ quản lý qua today.watches: ở đây coi như không có (kể cả với chủ bot/admin).
  if (!r || r.archivedAt || r.kind !== 'routine') throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy routine' })
  const x = await botOf(context, r.botId)
  if (!canSeeRoutine(r, { me: context.user.id, control: x.control })) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy routine' })
  return { routine: r, ...x }
}
async function control(context: Ctx, id: string) {
  const x = await load(context, id)
  if (!x.control) throw new ORPCError('FORBIDDEN', { message: FORBID })
  return x
}
const myTimezone = (context: Ctx) => context.deps.systemDb.transaction((tx) => routineTimezone(tx, `user:${context.user.id}`))

export async function routineList(context: Ctx, input: { botId?: string; spaceId?: string }) {
  const master = context.deps.env.masterKey
  let canAdd = false, spaceId = input.spaceId, admin = false
  if (input.botId) {
    const x = await botOf(context, input.botId)
    canAdd = x.control; spaceId = x.bot.spaceId
  }
  admin = (await spaceOf(context, spaceId!)).admin
  return withTenant(context.deps.appDb, context.tenant, async (tx) => {
    const rows = (await listRoutines(tx, master, { spaceId: spaceId!, botId: input.botId }))
      // Nhắc một lần đã nhắc xong thì không còn việc gì để quản lý.
      .filter((r) => !(r.trigger.kind === 'once' && r.trigger.remind && r.lastRunAt))
    const botIds = [...new Set(rows.map((r) => r.botId))]
    const bots = botIds.length ? await tx.select().from(schema.bot).where(and(inArray(schema.bot.id, botIds), isNull(schema.bot.archivedAt))) : []
    const byId = new Map(bots.map((b) => [b.id, b]))
    const last = await lastRuns(tx, rows.map((r) => r.id))
    const nameOf = await botNames(tx, rows.map((r) => r.createdBy))
    const names = await tableNames(tx, rows)
    const items = rows.flatMap((r) => {
      const b = byId.get(r.botId)
      if (!b) return []
      const control = admin || b.ownerId === context.user.id
      return canSeeRoutine(r, { me: context.user.id, control }) ? [view(r, b, canAdd || control, last.get(r.id), nameOf(r.createdBy), names)] : []
    })
    return { canAdd, items }
  })
}

export async function routineGet(context: Ctx, input: { id: string }) {
  const x = await load(context, input.id)
  return withTenant(context.deps.appDb, context.tenant, async (tx) => {
    const last = await lastRuns(tx, [input.id])
    return detail(x.routine, x.bot, x.control, last.get(input.id), (await botNames(tx, [x.routine.createdBy]))(x.routine.createdBy), await tableNames(tx, [x.routine]))
  })
}

export async function routineCreate(context: Ctx, input: { botId: string; name: string; instruction: string; trigger: unknown; notify?: 'always' | 'when_new'; model?: string | null; timezone?: string }) {
  const x = await botOf(context, input.botId)
  if (!x.control) throw new ORPCError('FORBIDDEN', { message: FORBID })
  if (x.bot.archivedAt) throw new ORPCError('BAD_REQUEST', { message: ARCHIVED })
  const timezone = input.timezone ?? await myTimezone(context)
  return withTenant(context.deps.appDb, context.tenant, async (tx) => {
    const master = context.deps.env.masterKey
    const r = await createRoutine(tx, master, { spaceId: x.bot.spaceId, botId: input.botId, name: input.name, instruction: input.instruction, trigger: input.trigger, notify: input.notify, model: input.model, timezone, createdBy: `user:${context.user.id}` })
    const key = isHook(r.trigger) ? (await rotateRoutineKey(tx, master, r.id)).key : null
    const fresh = key ? await getRoutine(tx, master, r.id) : r
    return { routine: detail(fresh!, x.bot, true, undefined, null, await tableNames(tx, [fresh!])), key }
  }).catch(rpcRoutineError)
}

export async function routineUpdate(context: Ctx, input: { id: string; name?: string; instruction?: string; trigger?: unknown; notify?: 'always' | 'when_new'; model?: string | null; timezone?: string }) {
  const x = await control(context, input.id)
  const { id, ...patch } = input
  return withTenant(context.deps.appDb, context.tenant, async (tx) => {
    const master = context.deps.env.masterKey
    const r = await updateRoutine(tx, master, id, patch)
    // Vừa đổi sang webhook hoặc GitHub: cấp key mới, không dùng lại key của lần trước.
    const key = isHook(r.trigger) && r.trigger.kind !== x.routine.trigger.kind ? (await rotateRoutineKey(tx, master, id)).key : null
    const fresh = key ? await getRoutine(tx, master, id) : r
    const last = await lastRuns(tx, [id])
    return { routine: detail(fresh!, x.bot, true, last.get(id), (await botNames(tx, [fresh!.createdBy]))(fresh!.createdBy), await tableNames(tx, [fresh!])), key }
  }).catch(rpcRoutineError)
}

export async function routineDelete(context: Ctx, input: { id: string }) {
  await control(context, input.id)
  await withTenant(context.deps.appDb, context.tenant, (tx) => archiveRoutine(tx, input.id)).catch(rpcRoutineError)
  return { ok: true as const }
}

export async function routineSetEnabled(context: Ctx, input: { id: string; enabled: boolean }) {
  const x = await control(context, input.id)
  if (input.enabled && x.bot.archivedAt) throw new ORPCError('BAD_REQUEST', { message: ARCHIVED })
  return withTenant(context.deps.appDb, context.tenant, async (tx) => {
    const r = await updateRoutine(tx, context.deps.env.masterKey, input.id, { enabled: input.enabled })
    return detail(r, x.bot, true, (await lastRuns(tx, [input.id])).get(input.id), (await botNames(tx, [r.createdBy]))(r.createdBy))
  }).catch(rpcRoutineError)
}

export async function routineRunNow(context: Ctx, input: { id: string }) {
  const x = await control(context, input.id)
  if (x.bot.archivedAt) throw new ORPCError('BAD_REQUEST', { message: ARCHIVED })
  await assertUsableModel(context.deps.systemDb, x.bot)
  try {
    return await context.deps.runtime.runRoutine({ routineId: input.id, by: `user:${context.user.id}` })
  } catch (e) {
    if (e instanceof RuntimeError) throw new ORPCError(e.status === 404 ? 'NOT_FOUND' : e.status === 409 ? 'BAD_REQUEST' : 'SERVICE_UNAVAILABLE', { message: e.message })
    throw e
  }
}

export async function routineRuns(context: Ctx, input: { id: string; before?: Date; limit?: number }) {
  await load(context, input.id)
  return withTenant(context.deps.appDb, context.tenant, async (tx) => {
    const rr = schema.routineRun, m = schema.message
    const rows = await listRoutineRuns(tx, { routineId: input.id, before: input.before, limit: input.limit ?? 20 })
    const [t] = await tx.select({ n: count() }).from(rr).where(eq(rr.routineId, input.id))
    const runIds = rows.flatMap((r) => (r.runId ? [r.runId] : []))
    // Tin đầu của lượt là thẻ routine, kết quả nằm ngay sau đó.
    const msgs = runIds.length ? await tx.selectDistinctOn([m.runId], { runId: m.runId, id: m.id }).from(m).where(inArray(m.runId, runIds)).orderBy(m.runId, asc(m.seq)) : []
    const byRun = new Map(msgs.map((x) => [x.runId, x.id]))
    return {
      total: t?.n ?? 0,
      items: rows.map((r) => ({ id: r.id, scheduledFor: r.scheduledFor, startedAt: r.startedAt, status: r.status, trigger: r.trigger, missedCount: r.missedCount, note: r.note, messageId: (r.runId && byRun.get(r.runId)) || null })),
    }
  })
}

export async function routineRotateKey(context: Ctx, input: { id: string }) {
  await control(context, input.id)
  return withTenant(context.deps.appDb, context.tenant, (tx) => rotateRoutineKey(tx, context.deps.env.masterKey, input.id)).catch(rpcRoutineError)
}

export async function routinePreview(context: Ctx, input: { trigger: unknown; timezone?: string }) {
  const timezone = input.timezone ?? await myTimezone(context)
  if (!validTimezone(timezone)) throw new ORPCError('BAD_REQUEST', { message: 'Múi giờ không hợp lệ' })
  let trigger: Trigger
  try { trigger = validateTrigger(input.trigger) } catch (e) {
    if (e instanceof TriggerError) throw new ORPCError('BAD_REQUEST', { message: `Lịch không hợp lệ: ${e.message}` })
    throw e
  }
  const runs: Date[] = []
  for (let d = nextRun(trigger, timezone, new Date()); d && runs.length < PREVIEW_RUNS; d = nextRun(trigger, timezone, d)) runs.push(d)
  return { describe: describeTrigger(trigger, timezone), timezone, runs }
}


const permitsOf = (context: Ctx, routineId: string) => withTenant(context.deps.appDb, context.tenant, (tx) => listRoutinePermits(tx, context.deps.env.masterKey, routineId))
/** Quyền kết nối gắn với người sở hữu kết nối: chỉ chính người đã cấp duyệt lại. Còn lại: ai điều khiển bot cũng được. */
const mayReapprove = (p: { tool: string; createdBy: string }, me: string, control: boolean) => (p.tool === 'use_tool' ? p.createdBy === me : control)

export async function permitList(context: Ctx, routineId: string) {
  const { control } = await load(context, routineId)
  const [r] = await context.deps.systemDb.select({ epoch: schema.routine.permitEpoch }).from(schema.routine).where(eq(schema.routine.id, routineId))
  const rows = await permitsOf(context, routineId)
  const users = rows.length ? await context.deps.systemDb.select({ id: schema.user.id, name: schema.user.name }).from(schema.user).where(inArray(schema.user.id, rows.map((x) => x.createdBy))) : []
  return {
    epoch: r!.epoch, canManage: control,
    items: rows.map((x) => ({
      id: x.id, tool: x.tool, label: redactKeys(x.label), createdByName: users.find((u) => u.id === x.createdBy)?.name ?? '', createdAt: x.createdAt,
      suspended: x.suspendedAt !== null, lastUsedAt: x.lastUsedAt,
      canRemove: control || x.createdBy === context.user.id, canReapprove: mayReapprove(x, context.user.id, control),
    })),
  }
}

export async function permitRemove(context: Ctx, id: string) {
  const [x] = await context.deps.systemDb.select({ routineId: schema.routinePermit.routineId, createdBy: schema.routinePermit.createdBy }).from(schema.routinePermit).where(eq(schema.routinePermit.id, id))
  if (!x) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy quyền' })
  const { control } = await load(context, x.routineId)
  if (!control && x.createdBy !== context.user.id) throw new ORPCError('FORBIDDEN', { message: FORBID })
  await context.deps.systemDb.transaction((tx) => removeRoutinePermit(tx, id))
  return { ok: true as const }
}

export async function permitReapprove(context: Ctx, input: { routineId: string; epoch: number; ids: string[] }) {
  const { control } = await load(context, input.routineId)
  const rows = await permitsOf(context, input.routineId)
  // Một dòng không được phép thì từ chối cả lời gọi.
  if (!input.ids.every((id) => { const p = rows.find((x) => x.id === id); return p && mayReapprove(p, context.user.id, control) })) throw new ORPCError('FORBIDDEN', { message: FORBID })
  try {
    return { count: await context.deps.systemDb.transaction((tx) => reapproveRoutinePermits(tx, { ...input, userId: context.user.id })) }
  } catch (e) {
    if (e instanceof RoutineError && e.code === 'ROUTINE_CHANGED') throw new ORPCError('CONFLICT', { message: e.message })
    throw e
  }
}
