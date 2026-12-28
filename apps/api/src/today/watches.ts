// NC21b: Theo dõi tài khoản Google của chính người gọi (chỉ đọc), và mục Theo dõi trong Hôm nay.
import { ORPCError } from '@orpc/server'
import { and, eq, inArray } from 'drizzle-orm'
import type { WatchBot, WatchRow } from '@aris/contracts'
import { archiveRoutine, createWatch, DEFAULT_TIMEZONE, listWatchesOf, markWatchItemDone, resolveBotCapabilities, RoutineError, scheduleOfTrigger, schema, updateRoutine, usableBotsOf, validTimezone, watchTrigger, withTenant, type Routine, type Tenant, type Tx } from '@aris/db'
import type { AppDeps } from '../app.ts'

type Ctx = { deps: AppDeps; tenant: Tenant; user: { id: string }; orgId: string }
type Schedule = WatchRow['schedule']

const NOT_FOUND = 'Không tìm thấy Theo dõi.'
const NO_GOOGLE = 'Bot này chưa có Gmail hoặc Lịch dùng được cho bạn.'
const NAME_MAX = 60


/** Lỗi nghiệp vụ của routine đổi thành lỗi RPC (LIMIT, INVALID… là BAD_REQUEST; NOT_FOUND giữ nguyên). */
function rpcErr(e: unknown): never {
  if (e instanceof RoutineError) throw new ORPCError(e.code === 'NOT_FOUND' ? 'NOT_FOUND' : 'BAD_REQUEST', { message: e.message })
  throw e
}

async function timezoneOf(c: Ctx): Promise<string> {
  const [p] = await c.deps.systemDb.select({ tz: schema.userProfile.timezone }).from(schema.userProfile).where(eq(schema.userProfile.userId, c.user.id))
  return p?.tz && validTimezone(p.tz) ? p.tz : DEFAULT_TIMEZONE
}

async function botNames(tx: Tx, ids: string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map()
  const rows = await tx.select({ id: schema.bot.id, name: schema.bot.name }).from(schema.bot).where(inArray(schema.bot.id, ids))
  return new Map(rows.map((b) => [b.id, b.name]))
}

/** Lịch lạ (đổi qua đường khác, dữ liệu cũ) không được làm hỏng cả trang: coi như mỗi giờ. */
function scheduleOf(r: Routine): WatchRow['schedule'] {
  try { return scheduleOfTrigger(r.trigger) } catch { return { kind: 'hourly' } }
}

const rowOf = (r: Routine, name: Map<string, string>): WatchRow => ({
  id: r.id, name: r.name, instruction: r.instruction, botId: r.botId, botName: name.get(r.botId) ?? '',
  schedule: scheduleOf(r), enabled: r.enabled, lastRunAt: r.lastRunAt ? r.lastRunAt.toISOString() : null,
})

/** Theo dõi (đã giải mã) của người gọi, dạng hàng cho giao diện. Dùng cả cho overview. */
export async function watchRowsOf(tx: Tx, master: Buffer, userId: string): Promise<WatchRow[]> {
  const list = await listWatchesOf(tx, master, userId)
  const name = await botNames(tx, [...new Set(list.map((r) => r.botId))])
  return list.map((r) => rowOf(r, name))
}

/** Theo dõi của chính người gọi, không thì NOT_FOUND (cả khi là Theo dõi của người khác hay routine thường). */
async function mine(tx: Tx, master: Buffer, userId: string, id: string): Promise<Routine> {
  const hit = (await listWatchesOf(tx, master, userId)).find((r) => r.id === id)
  if (!hit) throw new ORPCError('NOT_FOUND', { message: NOT_FOUND })
  return hit
}

export async function watchesList(c: Ctx): Promise<{ watches: WatchRow[]; bots: WatchBot[] }> {
  const usable = await usableBotsOf(c.deps.systemDb, { orgId: c.orgId, userId: c.user.id })
  const bots: WatchBot[] = []
  for (const b of usable) {
    const caps = await resolveBotCapabilities(c.deps.systemDb, { botId: b.id, personId: c.user.id })
    const has = (kind: string) => !!caps?.connections.some((x) => x.kind === kind && x.connectionId !== null && x.status === 'ok')
    bots.push({ id: b.id, name: b.name, gmail: has('google_gmail'), calendar: has('google_calendar') })
  }
  const watches = await withTenant(c.deps.appDb, c.tenant, (tx) => watchRowsOf(tx, c.deps.env.masterKey, c.user.id))
  return { watches, bots }
}

export async function watchesCreate(c: Ctx, i: { botId: string; instruction: string; schedule: Schedule }): Promise<WatchRow> {
  const bot = (await usableBotsOf(c.deps.systemDb, { orgId: c.orgId, userId: c.user.id })).find((b) => b.id === i.botId)
  if (!bot) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy bot.' })
  const caps = await resolveBotCapabilities(c.deps.systemDb, { botId: bot.id, personId: c.user.id })
  const ok = !!caps?.connections.some((x) => (x.kind === 'google_gmail' || x.kind === 'google_calendar') && x.connectionId !== null && x.status === 'ok')
  if (!ok) throw new ORPCError('BAD_REQUEST', { message: NO_GOOGLE })
  const timezone = await timezoneOf(c)
  return withTenant(c.deps.appDb, c.tenant, async (tx) => {
    const r = await createWatch(tx, c.deps.env.masterKey, { spaceId: bot.spaceId, botId: bot.id, userId: c.user.id, instruction: i.instruction, schedule: i.schedule, timezone })
    return rowOf(r, new Map([[bot.id, bot.name]]))
  }).catch(rpcErr)
}

export async function watchesUpdate(c: Ctx, i: { id: string; enabled?: boolean; instruction?: string; schedule?: Schedule }): Promise<WatchRow> {
  const master = c.deps.env.masterKey
  return withTenant(c.deps.appDb, c.tenant, async (tx) => {
    const cur = await mine(tx, master, c.user.id, i.id)
    const r = await updateRoutine(tx, master, cur.id, {
      ...(i.enabled !== undefined ? { enabled: i.enabled } : {}),
      ...(i.instruction !== undefined ? { instruction: i.instruction, name: i.instruction.replace(/\s+/g, ' ').trim().slice(0, NAME_MAX) } : {}),
      ...(i.schedule ? { trigger: watchTrigger(i.schedule) } : {}),
    })
    return rowOf(r, await botNames(tx, [r.botId]))
  }).catch(rpcErr)
}

export async function watchesRemove(c: Ctx, i: { id: string }) {
  await withTenant(c.deps.appDb, c.tenant, async (tx) => {
    await mine(tx, c.deps.env.masterKey, c.user.id, i.id)
    await archiveRoutine(tx, i.id)
  }).catch(rpcErr)
  return { ok: true as const }
}

export async function watchItemDone(c: Ctx, i: { id: string }) {
  const hit = await withTenant(c.deps.appDb, c.tenant, (tx) => markWatchItemDone(tx, i.id, new Date()))
  if (!hit) throw new ORPCError('NOT_FOUND', { message: 'Mục này không còn.' })
  return { ok: true as const }
}
