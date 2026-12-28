// NC18: bộ phát sự kiện "dòng mới trong bảng" cho routine. Chạy trên kết nối hệ thống (aris_app không sửa được data_table_event).
import { and, count, eq, gt, isNull, ne, sql } from 'drizzle-orm'
import {
  addRoutineRun, claimRowEvents, DEFAULT_TIMEZONE, getRow, getTable, markDispatched, notifyIn, openRowUpdateBefore, ROUTINE_LIMITS, routinePerson, rowMatches, spacePeople, schema, todayIn, valuesToNames, wfKey,
  type Db, type Trigger, type Tx,
} from '@aris/db'
import { automationPaused } from '@aris/contracts/automation-paused'
import type { Column, Filter } from '@aris/contracts/tables'
import type { Chain } from '@aris/contracts/workflow-chain'
import { varsOfStep, foldName, type Graph } from '@aris/contracts/workflows'
import { fileNamesOf } from '../table-tools.ts'

const BATCH = 100
const HOUR = 3_600_000
/** Trần lượt kích hoạt mỗi routine mỗi giờ. */
export const TABLE_ROW_HOURLY_LIMIT = 60
export const TABLE_ROW_LIMIT_NOTE = 'Quá 60 lần/giờ'
export const TOO_BIG_NOTE = 'Dòng quá lớn để gửi cho routine'
/** Kích hoạt chỉ theo dõi các cột đã bị xoá (hay lưu trữ): không bắn, không coi là "mọi cột". */
export const WATCH_GONE_NOTE = 'Các cột theo dõi đã bị xoá, hãy chọn lại cột theo dõi'
const CELL_CUT = 1000
const cutAll = <T extends Record<string, unknown> | undefined>(o: T): T => (o && Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'string' && v.length > CELL_CUT ? `${v.slice(0, CELL_CUT)}…` : v])) as T)

/**
 * Nửa payload mà một routine đọc: `values` (theo tên cột) và `cols` (theo mã cột). Routine thường chỉ nhận `values`.
 * `whole`: đồ dùng `{{<kích hoạt>}}` (cả khối JSON) nên khi vừa trần thì nhận cả hai nửa; quá trần thì nửa không có biến riêng được bỏ trước khi bỏ lượt.
 */
interface Wants { values: boolean; cols: boolean; whole?: boolean }
const PLAIN_WANTS: Wants = { values: true, cols: false }

/**
 * Đồ dùng nửa nào của payload: biến `{{<kích hoạt>.values…}}` cần values, `{{<kích hoạt>.cols…}}` cần cols,
 * `{{<kích hoạt>}}` (đường dẫn rỗng, cả khối JSON) cần cả hai. Đầu biến là mã hay tên của bước kích hoạt dòng bảng.
 */
function graphWants(g: Graph): Wants {
  const trig = g.steps.filter((x) => x.kind === 'trigger.table_row')
  const is = (h: string) => trig.some((t) => t.id === h || foldName(t.name) === foldName(h))
  const out: Wants = { values: false, cols: false }
  for (const st of g.steps) for (const v of varsOfStep(st)) {
    if (v.stepId === 'run' || !is(v.stepId)) continue
    const head = v.path[0]
    if (head === undefined) out.whole = true; else if (head === 'values') out.values = true; else if (head === 'cols') out.cols = true
  }
  return out
}

/** Phần riêng của sự kiện trong payload: dòng mới hay sửa, mã cột đổi và giá trị cũ của chúng (theo mã cột, đã cắt chữ dài). */
interface EventPart { event: 'created' | 'updated'; changed: string[]; before: Record<string, unknown> }

/** `chain`: chuỗi gọi của việc đã ghi dòng (NC25); null: người sửa tay, chuỗi mới. */
interface Pending { routineId: string; payload: string; chain: Chain | null }
export interface TableRowDispatcherOptions {
  db: Db; master: Buffer
  fire: (routineId: string, trigger: 'table_row', payload: string, chain: Chain | null) => Promise<unknown>
  now?: () => Date
}

export class TableRowDispatcher {
  private now: () => Date
  constructor(private o: TableRowDispatcherOptions) { this.now = o.now ?? (() => new Date()) }

  private running = false
  /** Số lượt `skipped` đã ghi trong vòng này: mỗi lượt lệch thêm 1 ms để không đụng chỉ mục (routine, giờ hẹn). */
  private skipSeq = 0

  /**
   * Một vòng: lấy tối đa 100 sự kiện, gom việc cần gọi, đánh dấu đã xử lý cả lô, rồi gọi `fire` ngoài giao dịch. Trả số lần gọi.
   * Mỗi sự kiện chạy trong một savepoint: một sự kiện lỗi chỉ mất phần của nó, không kẹt cả lô. Vòng đang chạy thì bỏ vòng chồng lên.
   */
  async tick(): Promise<number> {
    // Tạm dừng sau khôi phục: sự kiện chờ tới `arisctl resume`.
    if (this.running || automationPaused()) return 0
    this.running = true
    try { return await this.run() } finally { this.running = false }
  }

  private async run(): Promise<number> {
    const now = this.now()
    this.skipSeq = 0
    const calls = await this.o.db.transaction(async (tx) => {
      // Có `now`: lấy thêm sự kiện dòng sửa đã tới hạn (gộp 10 giây).
      const events = await claimRowEvents(tx, BATCH, now)
      if (!events.length) return []
      const out: Pending[] = []
      const byTable = new Map<string, typeof events>()
      for (const e of events) byTable.set(e.tableId, [...(byTable.get(e.tableId) ?? []), e])
      for (const [tableId, list] of byTable) {
        try {
          await tx.transaction((sp) => this.table(sp, tableId, list, now, out))
        } catch (e) { console.warn(`[bảng] bỏ qua bảng ${tableId}: ${(e as Error).message}`) }
      }
      await markDispatched(tx, events.map((e) => e.id), now)
      return out
    })
    for (const c of calls) {
      try { await this.o.fire(c.routineId, 'table_row', c.payload, c.chain) } catch (e) { console.warn(`[bảng] không kích hoạt được routine ${c.routineId}: ${(e as Error).message}`) }
    }
    return calls.length
  }

  private async table(tx: Tx, tableId: string, list: Array<typeof schema.dataTableEvent.$inferSelect>, now: Date, out: Pending[]): Promise<void> {
    const r = schema.routine
    const table = await getTable(tx, tableId, { includeArchived: false })
    if (!table) return
    // Gồm cả routine ẩn của workflow (kind 'workflow'): `fire` của scheduler chuyển thành workflows.start. Dòng do chính workflow đó ghi mang origin_routine_id của nó nên bị bỏ ở dưới.
    const routines = await tx.select().from(r).where(and(eq(r.enabled, true), isNull(r.archivedAt), eq(r.spaceId, table.spaceId),
      sql`${r.trigger}->>'kind' = 'table_row'`, sql`${r.trigger}->>'tableId' = ${tableId}`))
    if (!routines.length) return
    const members = await spacePeople(tx, table.spaceId)
    const today = todayIn(DEFAULT_TIMEZONE, now)
    const used = new Map<string, number>()
    const needs = new Map<string, Wants>()
    for (const rt of routines) {
      const [c] = await tx.select({ n: count() }).from(schema.routineRun)
        .where(and(eq(schema.routineRun.routineId, rt.id), eq(schema.routineRun.trigger, 'table_row'), ne(schema.routineRun.status, 'skipped'), gt(schema.routineRun.createdAt, new Date(now.getTime() - HOUR))))
      used.set(rt.id, c?.n ?? 0)
    }
    for (const e of list) {
      try {
        const got: Pending[] = []
        await tx.transaction(async (sp) => {
          const row = await getRow(sp, tableId, e.rowId)
          if (!row) return
          const updated = e.kind === 'row_updated'
          const live = new Set(table.columns.filter((c) => !c.archived).map((c) => c.id))
          const changed = updated ? (e.changed ?? []).filter((c) => live.has(c)) : []
          const before = updated ? openRowUpdateBefore(await wfKey(sp, this.o.master, e.spaceId), e) : {}
          for (const rt of routines) {
            if (e.originRoutineId === rt.id) continue
            const trig = rt.trigger as Extract<Trigger, { kind: 'table_row' }>
            const on = trig.on ?? 'created'
            if (updated ? on === 'created' : on === 'updated') continue
            if (updated) {
              // Cột theo dõi đã xoá thì bỏ qua; xoá hết thì không bắn (không thành "mọi cột") và ghi lượt bỏ qua để người dùng thấy.
              const watch = (trig.watch ?? []).filter((w) => live.has(w))
              if (trig.watch?.length && !watch.length) { await this.limitHit(sp, rt, now, WATCH_GONE_NOTE, e.id, true); continue }
              if (!(watch.length ? changed.some((c) => watch.includes(c)) : changed.length)) continue
            }
            const filters = trig.filters ?? []
            if (!this.matches(table.columns, filters, row.values, today)) continue
            if ((used.get(rt.id) ?? 0) >= TABLE_ROW_HOURLY_LIMIT) { await this.limitHit(sp, rt, now, TABLE_ROW_LIMIT_NOTE); continue }
            const fileNames = await fileNamesOf(sp, tableId, table.columns, [row])
            const part: EventPart = { event: updated ? 'updated' : 'created', changed, before: updated ? Object.fromEntries(changed.filter((c) => Object.hasOwn(before, c)).map((c) => [c, before[c]])) : {} }
            const payload = this.payload(table.name, row.id, table.columns, row.values, members, fileNames, await this.wants(sp, rt, needs), part)
            if (payload === null) { await this.limitHit(sp, rt, now, TOO_BIG_NOTE, e.id); continue }
            got.push({ routineId: rt.id, payload, chain: e.chain ?? null })
          }
        })
        for (const g of got) { used.set(g.routineId, (used.get(g.routineId) ?? 0) + 1); out.push(g) }
      } catch (err) { console.warn(`[bảng] bỏ qua sự kiện ${e.id} của bảng ${tableId}: ${(err as Error).message}`) }
    }
  }

  /**
   * Nửa payload mà routine đọc. Routine thường: chỉ `values` (hình payload cũ). Workflow: theo bản đang chạy; không thấy bản thì cần `values`, không cần `cols`.
   * Nửa không cần được bỏ khi payload quá trần.
   */
  private async wants(tx: Tx, rt: typeof schema.routine.$inferSelect, cache: Map<string, Wants>): Promise<Wants & { plain: boolean }> {
    if (rt.kind !== 'workflow' || !rt.workflowId) return { ...PLAIN_WANTS, plain: true }
    let w = cache.get(rt.id)
    if (!w) {
      const [v] = await tx.select({ graph: schema.workflowVersion.graph }).from(schema.workflow)
        .innerJoin(schema.workflowVersion, eq(schema.workflowVersion.id, schema.workflow.currentVersionId)).where(eq(schema.workflow.id, rt.workflowId))
      w = v ? graphWants(v.graph as Graph) : PLAIN_WANTS
      cache.set(rt.id, w)
    }
    return { ...w, plain: false }
  }

  /**
   * Payload gửi routine. Routine thường: `{table,rowId,values}`. Workflow: thêm `cols` theo mã cột.
   * Quá trần thì lần lượt: bỏ nửa workflow không đọc (trước khi cắt chữ), cắt chữ dài ở phần còn lại; đồ chỉ cần nửa đó vì `{{<kích hoạt>}}` (cả khối)
   * thì bỏ một nửa không có biến riêng (cols trước, values sau; không bao giờ bỏ cả hai) rồi thử lại như trên; vẫn quá thì null (ghi lượt skipped).
   */
  private payload(table: string, rowId: string, columns: Column[], values: Record<string, unknown>, members: Parameters<typeof valuesToNames>[2]['members'], fileNames: Awaited<ReturnType<typeof fileNamesOf>>, w: Wants & { plain: boolean } = { ...PLAIN_WANTS, plain: true }, part?: EventPart): string | null {
    const ctx = { members, fileNames }
    const named = valuesToNames(columns, values, ctx)
    // Theo mã: gọi từng cột để hai cột trùng tên không đè nhau. Ô trống thành '' (không bỏ khoá) để `{{Kích hoạt.cols.<mã>}}` và
    // `{{Kích hoạt.before.cols.<mã>}}` không bao giờ thiếu biến (VarMissing làm hỏng cả lần chạy, kể cả bước Nếu).
    const byCol = (src: Record<string, unknown>, list: Column[]) => {
      const out: Record<string, unknown> = {}
      for (const col of list) {
        const one = valuesToNames([col], src, ctx)
        out[col.id] = Object.hasOwn(one, col.name) ? one[col.name] : ''
      }
      return out
    }
    const byId: Record<string, unknown> = w.plain ? {} : byCol(values, columns.filter((c) => !c.archived))
    // `before.cols` của workflow có đủ mọi cột còn dùng: cột đã đổi lấy giá trị cũ, cột không đổi lấy giá trị hiện tại, dòng mới mọi cột ''.
    const beforeCols = (): Record<string, unknown> => {
      const live = columns.filter((c) => !c.archived)
      if (part?.event !== 'updated') return byCol({}, live)
      return { ...byCol(values, live), ...byCol(part.before, live.filter((c) => part.changed.includes(c.id))) }
    }
    // Workflow luôn nhận event/changed/before (dòng mới: changed rỗng) để một kích hoạt "cả hai" có hình payload ổn định.
    // Routine thường giữ hình cũ (kích hoạt dòng sửa chỉ do workflow ghi `on`).
    let extra: Record<string, unknown> = w.plain || !part ? {} : { event: part.event, changed: part.changed, before: { cols: cutAll(beforeCols()) } }
    const fits = (t: string) => Buffer.byteLength(t) <= ROUTINE_LIMITS.payload
    const make = (v: Record<string, unknown> | undefined, c: Record<string, unknown> | undefined) => JSON.stringify({ table, rowId, ...extra, ...(v ? { values: v } : {}), ...(c ? { cols: c } : {}) })
    let text = make(named, w.plain ? undefined : byId)
    if (fits(text)) return text
    // Quá trần: bỏ `before` trước (giá trị cũ là phần phụ), rồi mới tới các bước bỏ nửa và cắt chữ.
    if ('before' in extra) {
      const { before: _drop, ...rest } = extra
      extra = rest
      text = make(named, byId)
      if (fits(text)) return text
    }
    const keepV = w.values || w.whole ? named : undefined, keepC = w.plain || !(w.cols || w.whole) ? undefined : byId
    const attempt = (v: Record<string, unknown> | undefined, c: Record<string, unknown> | undefined, uncut: boolean) => {
      if (uncut) { const t = make(v, c); if (fits(t)) return t }
      const t = make(cutAll(v), cutAll(c))
      return fits(t) ? t : null
    }
    const kept = attempt(keepV, keepC, !w.plain && (keepV !== named || keepC !== byId))
    if (kept || w.plain || !w.whole || !keepV || !keepC) return kept
    // Cả khối mà cả hai nửa vẫn quá: bỏ nửa không có biến riêng.
    if (!w.cols) return attempt(keepV, undefined, true)
    if (!w.values) return attempt(undefined, keepC, true)
    return null
  }

  /** Bộ lọc sai (cột đã xoá, `me` khi không có người xem...) coi như không khớp. */
  private matches(columns: Column[], filters: Filter[], values: Record<string, unknown>, today: string): boolean {
    try { return rowMatches(columns, filters, values, { viewerId: null, today }) } catch { return false }
  }

  /** Ghi một lượt `skipped`. Không có `slot`: chặn trần giờ, báo người tạo mỗi giờ một lần. Có `slot` (mã sự kiện): lượt bỏ qua riêng của sự kiện đó, không báo (`oncePerHour`: mỗi giờ chỉ ghi một lượt cùng lời). */
  private async limitHit(tx: Tx, rt: typeof schema.routine.$inferSelect, now: Date, note: string, slot?: number, oncePerHour = false): Promise<void> {
    const notify = slot === undefined
    const rr = schema.routineRun
    if (notify || oncePerHour) {
      const [seen] = await tx.select({ id: rr.id }).from(rr)
        .where(and(eq(rr.routineId, rt.id), eq(rr.trigger, 'table_row'), eq(rr.status, 'skipped'), eq(rr.note, note), gt(rr.createdAt, new Date(now.getTime() - HOUR))))
      if (seen) return
    }
    // Ghi lượt bỏ qua không được làm mất lượt gọi của routine khác trong cùng sự kiện: lỗi thì chỉ cảnh báo, và trùng giờ hẹn thì bỏ qua êm.
    try {
      await tx.transaction((sp) => addRoutineRun(sp, this.o.master, { routineId: rt.id, scheduledFor: new Date(now.getTime() + ++this.skipSeq), trigger: 'table_row', status: 'skipped', note }))
    } catch (e) { console.warn(`[bảng] không ghi được lượt bỏ qua của routine ${rt.id}: ${(e as Error).message}`) }
    if (!notify) return
    const [b] = await tx.select({ ownerId: schema.bot.ownerId }).from(schema.bot).where(eq(schema.bot.id, rt.botId))
    const person = routinePerson(rt) ?? b?.ownerId
    if (!person) return
    // Routine ẩn của workflow có tên nội bộ "workflow:<id>": báo bằng tên quy trình và dẫn tới trang quy trình.
    let wfName: string | null = null
    if (rt.kind === 'workflow' && rt.workflowId) {
      const [w] = await tx.select({ name: schema.workflow.name }).from(schema.workflow).where(eq(schema.workflow.id, rt.workflowId))
      wfName = w?.name ?? null
    }
    const wf = rt.kind === 'workflow'
    await notifyIn(tx, {
      orgId: rt.orgId, userIds: [person], type: 'routine.table_rate_limited',
      title: wf ? 'Quy trình bị chặn: quá nhiều dòng mới' : 'Routine bị chặn: quá nhiều dòng mới',
      body: wf ? `Quy trình "${wfName ?? 'chưa đặt tên'}" đã chạy 60 lần trong một giờ nên các dòng mới sau đó bị bỏ qua tới giờ sau.` : `"${rt.name}" đã chạy 60 lần trong một giờ nên các dòng mới sau đó bị bỏ qua tới giờ sau.`,
      link: wf && rt.workflowId ? `/app/workflow/${rt.workflowId}` : '/app/routines', dedupeKey: `routine-table-limit:${rt.id}:${Math.floor(now.getTime() / HOUR)}`, now,
    })
  }
}
