import { and, eq, inArray } from 'drizzle-orm'
import { archiveRoutine, createRoutine, describeTrigger, filtersFromNames, findTable, getRoutine, listRoutines, personOfTurn, routinePerson, RoutineError, schema, spacePeople, TableError, threadPerson, updateRoutine, type Db, type Routine, type RoutineNotify } from '@aris/db'
import type { BridgeCall, BridgeResult } from '../computers/bridge-calls.ts'
import type { Filter } from '@aris/contracts/tables'
import { canControl } from '../computers/teach.ts'
import { HandError } from '../computers/hub.ts'
import { isGroupSession, type SessionKey } from '../session-key.ts'

const CALLS = ['routine.create', 'routine.list', 'routine.update', 'routine.cancel', 'routine.remind', 'routine.skip'] as const
export const isRoutineCall = (tool: string) => (CALLS as readonly string[]).includes(tool)

const MIN = 60_000
const REMIND_NAME = 60

export interface RoutineToolsOptions {
  db: Db; master: Buffer; now?: () => Date
  /** routine_skip: bỏ đăng kết quả của lượt routine đang chạy. */
  skip(runId: string): void
}

/** Trigger table_row của bot gọi bảng và cột bằng tên; lưu bằng mã. Kiểu khác đi qua nguyên vẹn. */
async function resolveTrigger(db: Db, spaceId: string, trigger: unknown): Promise<unknown> {
  if (!trigger || typeof trigger !== 'object') return trigger
  const t = trigger as Record<string, unknown>
  if (t.kind !== 'table_row' || typeof t.table !== 'string') return trigger
  const table = await findTable(db, spaceId, t.table)
  if (!table) throw new RoutineError('INVALID', `Không có bảng "${t.table.slice(0, 64)}" trong space này.`)
  try {
    const filters = Array.isArray(t.filters) && t.filters.length ? filtersFromNames(table.columns, t.filters as Filter[], { members: await spacePeople(db, spaceId) }) : undefined
    return { kind: 'table_row', tableId: table.id, ...(filters ? { filters } : {}) }
  } catch (e) {
    if (e instanceof TableError) throw new RoutineError('INVALID', e.message)
    throw e
  }
}

/** Tên bảng của các trigger table_row, để mô tả lịch cho bot. */
async function tableNames(db: Db, routines: Routine[]): Promise<{ tables: Record<string, string> }> {
  const ids = [...new Set(routines.flatMap((r) => (r.trigger.kind === 'table_row' ? [r.trigger.tableId] : [])))]
  const rows = ids.length ? await db.select({ id: schema.dataTable.id, name: schema.dataTable.name }).from(schema.dataTable).where(inArray(schema.dataTable.id, ids)) : []
  return { tables: Object.fromEntries(rows.map((t) => [t.id, t.name])) }
}

const view = (r: Routine, names?: { tables: Record<string, string> }) => ({
  id: r.id, name: r.name, enabled: r.enabled, describe: describeTrigger(r.trigger, r.timezone, names), notify: r.notify, nextRunAt: r.nextRunAt?.toISOString() ?? null,
})

/** Tool routine của bot: chỉ thao tác trên routine của chính bot. */
export class RoutineTools {
  private now: () => Date
  constructor(private o: RoutineToolsOptions) { this.now = o.now ?? (() => new Date()) }

  /** Luật A1: người của lượt chỉ thấy lịch của mình; chủ bot và quản trị space thấy hết; không rõ người thì chỉ lịch bot tự đặt và lịch của chủ bot. */
  private async canSee(botId: string, person: string | null): Promise<(r: Routine) => boolean> {
    if (person && (await canControl(this.o.db, botId, person))) return () => true
    const [b] = await this.o.db.select({ ownerId: schema.bot.ownerId }).from(schema.bot).where(eq(schema.bot.id, botId))
    return (r) => { const p = routinePerson(r); return person ? p === person : p === null || p === b?.ownerId }
  }

  private async mine(id: unknown, botId: string, person: string | null): Promise<Routine> {
    const r = typeof id === 'string' && id ? await this.o.db.transaction((tx) => getRoutine(tx, this.o.master, id)) : null
    // Routine của bot khác, hay của người khác mà người gọi không thấy, cũng trả như không có, để không lộ id.
    if (!r || r.kind !== 'routine' || r.botId !== botId || r.archivedAt || !(await this.canSee(botId, person))(r)) throw new RoutineError('NOT_FOUND', 'Không tìm thấy routine của bạn với id này')
    return r
  }

  /** Người bot đặt lịch hộ: người của phiên riêng đang gọi; phiên nhóm (hay không rõ phiên) thì null, lịch chạy ở thread chủ bot. */
  private async personOf(session: SessionKey | undefined, runId: string | undefined): Promise<string | null> {
    // Lịch đặt trong nhóm chạy ở thread chủ bot, không gắn người nhắn: giữ null dù lượt nhóm có started_by.
    if (session) return isGroupSession(session) ? null : personOfTurn(this.o.db, { session, runId })
    if (!runId) return null
    // Người theo thread của lượt, không theo run.userId: thread chưa gắn người là của chủ bot (như threadPerson).
    const [r] = await this.o.db.select({ userId: schema.thread.userId, kind: schema.thread.kind, ownerId: schema.bot.ownerId }).from(schema.run)
      .innerJoin(schema.thread, eq(schema.thread.id, schema.run.threadId)).innerJoin(schema.bot, eq(schema.bot.id, schema.run.botId)).where(eq(schema.run.id, runId))
    // Thread phòng (GĐ 6E3): không phải việc của một người, không đặt lịch theo chủ phòng.
    return r && r.kind !== 'group' && r.kind !== 'room' ? threadPerson(r, r.ownerId) : null
  }

  private async run(tool: string, botId: string, spaceId: string, session: SessionKey | undefined, runId: string | undefined, a: Record<string, unknown>): Promise<unknown> {
    const now = this.now()
    const db = this.o.db, master = this.o.master
    switch (tool) {
      case 'routine.create': {
        const userId = await this.personOf(session, runId)
        const trigger = await resolveTrigger(db, spaceId, a.trigger)
        const r = await db.transaction((tx) => createRoutine(tx, master, {
          spaceId, botId, name: String(a.name ?? ''), instruction: String(a.instruction ?? ''), trigger, notify: a.notify as RoutineNotify | undefined,
          createdBy: `bot:${botId}`, userId, now,
        }))
        return { id: r.id, describe: describeTrigger(r.trigger, r.timezone, await tableNames(db, [r])), nextRunAt: r.nextRunAt?.toISOString() ?? null }
      }
      case 'routine.list': {
        const see = await this.canSee(botId, await this.personOf(session, runId))
        const list = (await db.transaction((tx) => listRoutines(tx, master, { spaceId, botId }))).filter(see)
        const names = await tableNames(db, list)
        return list.map((r) => view(r, names))
      }
      case 'routine.update': {
        const cur = await this.mine(a.id, botId, await this.personOf(session, runId))
        // Lịch do bot khác đặt đã qua thẻ và giới hạn của bot đó: đổi trigger ở đây sẽ bỏ qua sàn 30 phút.
        if (a.trigger !== undefined && cur.createdBy.startsWith('bot:') && cur.createdBy !== `bot:${botId}`) throw new HandError('DENIED', 'Lịch này do bot khác đặt nên bạn không đổi được thời gian chạy. Nhờ người dùng đổi ở màn Routine.')
        const trigger = a.trigger === undefined ? undefined : await resolveTrigger(db, spaceId, a.trigger)
        const r = await db.transaction((tx) => updateRoutine(tx, master, cur.id, {
          name: a.name as string | undefined, instruction: a.instruction as string | undefined, trigger,
          notify: a.notify as RoutineNotify | undefined, enabled: typeof a.enabled === 'boolean' ? a.enabled : undefined, now,
        }))
        return view(r, await tableNames(db, [r]))
      }
      case 'routine.cancel': {
        const cur = await this.mine(a.id, botId, await this.personOf(session, runId))
        await db.transaction((tx) => archiveRoutine(tx, cur.id))
        return { id: cur.id, cancelled: true }
      }
      case 'routine.remind': {
        const text = String(a.text ?? '').trim()
        if (!text) throw new RoutineError('INVALID', 'thiếu text')
        const at = typeof a.inMinutes === 'number' ? new Date(now.getTime() + a.inMinutes * MIN).toISOString() : a.at
        const name = `Nhắc: ${text.length > REMIND_NAME ? `${text.slice(0, REMIND_NAME)}…` : text}`
        const userId = await this.personOf(session, runId)
        const r = await db.transaction((tx) => createRoutine(tx, master, {
          spaceId, botId, name, instruction: text, trigger: { kind: 'once', at, remind: true }, createdBy: `bot:${botId}`, userId, now,
        }))
        return { id: r.id, describe: describeTrigger(r.trigger, r.timezone), nextRunAt: r.nextRunAt?.toISOString() ?? null }
      }
      case 'routine.skip': {
        const [rr] = runId ? await db.select({ notify: schema.routine.notify }).from(schema.routineRun)
          .innerJoin(schema.routine, eq(schema.routine.id, schema.routineRun.routineId))
          .where(and(eq(schema.routineRun.runId, runId), inArray(schema.routineRun.status, ['queued', 'running']))) : []
        if (!rr || !runId) throw new HandError('BAD_PARAMS', 'routine_skip chỉ dùng trong lượt chạy của routine')
        // "Luôn đăng" nghĩa là mỗi lần chạy đều có tin; model gọi nhầm cũng không được làm mất kết quả.
        if (rr.notify !== 'when_new') throw new HandError('BAD_PARAMS', 'Routine này luôn đăng kết quả nên không bỏ đăng được; hãy trả lời như bình thường')
        this.o.skip(runId)
        return { skipped: true }
      }
    }
    throw new HandError('BAD_PARAMS', `không có tool ${tool}`)
  }

  async handleCall(scope: string, m: BridgeCall | (Omit<BridgeCall, 'tool'> & { tool: string })): Promise<BridgeResult> {
    try {
      const [b] = await this.o.db.select({ spaceId: schema.bot.spaceId }).from(schema.bot).where(eq(schema.bot.id, m.botId))
      if (!b || `space:${b.spaceId}` !== scope) throw new HandError('DENIED', 'bot không thuộc runner này')
      // Routine chỉ gắn với bot và chạy ở phiên riêng có memory riêng, không đăng được vào nhóm.
      if (m.session && isGroupSession(m.session) && m.tool !== 'routine.skip') throw new HandError('DENIED', 'Trong nhóm chưa đặt được lịch hay lời nhắc. Bảo người dùng nhắn ở chat riêng của bot này.')
      const out = await this.run(m.tool, m.botId, b.spaceId, m.session, m.runId, (m.args ?? {}) as Record<string, unknown>)
      return { type: 'computer.result', callId: m.callId, ok: true, text: JSON.stringify(out) }
    } catch (e) {
      const code = e instanceof HandError || e instanceof RoutineError ? e.code : 'INTERNAL'
      return { type: 'computer.result', callId: m.callId, ok: false, text: `[${code}] ${(e as Error).message}` }
    }
  }
}
