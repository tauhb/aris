// NC19: bộ đọc sự kiện tin kênh (workflow_event) mỗi 15 giây, kích hoạt workflow trigger.channel.
// Bền (R35): sự kiện chỉ được đánh dấu đã xử lý trong chính giao dịch tạo lần chạy (engine.start onCreate), nên crash trước đó không mất sự kiện,
// và hai bộ đọc cùng nhận một sự kiện thì bên đến sau rollback (không chạy đôi). Sự kiện bị bỏ (workflow tắt, đổi đồ, vượt trần, lỗi vĩnh viễn, quá tuổi) thì đánh dấu ngay.
import { and, count, eq, gte, isNull } from 'drizzle-orm'
import { STEP_CONFIG, WORKFLOW_LIMITS, type TriggerChannelConfig } from '@aris/contracts/workflows'
import { claimWorkflowEvents, markWorkflowEvents, matchesChannelTrigger, notifyIn, schema, staffedChannels, WorkflowError, type Db, type Tx } from '@aris/db'
import type { WorkflowEngine } from './engine.ts'

const BATCH = 100
/** Số vòng claim tối đa mỗi tick (tick lặp tới khi lô < 100). */
const MAX_ROUNDS = 10
const HOUR = 3_600_000
/** Lỗi tạm: sự kiện giữ lại thử mỗi tick, quá tuổi này thì bỏ và báo (R40). */
const MAX_AGE_MS = HOUR
const STOP_WAIT_MS = 5000

/** onCreate ném khi sự kiện đã được bên khác nhận: rollback lần chạy vừa tạo. */
class Taken extends Error {}

const sleep = (ms: number) => new Promise<void>((res) => { setTimeout(res, ms).unref?.() })

interface Wf { id: string; orgId: string; name: string; status: string; archivedAt: Date | null; currentVersionId: string | null; runAs: string | null }
/** Trigger.channel của phiên bản hiện hành (null: không còn trigger.channel). */
type Cfg = TriggerChannelConfig | null
interface St { used: Map<string, number>; limited: Set<string>; wfs: Map<string, Wf | null>; cfgs: Map<string, Cfg>; /** Người chạy còn nối/trực kênh của trigger (theo workflow, tính một lần mỗi tick). */ staffed: Map<string, boolean>; /** Workflow vừa lỗi tạm trong tick: bỏ qua sự kiện khác của nó tới tick sau (mỗi workflow kẹt chỉ thử một lần/tick). */ stuck: Set<string> }
interface Payload { channel?: { id?: string }; conversation?: { roomId?: string | null }; from?: { guest?: boolean }; text?: string }

export class ChannelEventDispatcher {
  private timer: NodeJS.Timeout | null = null
  private current: Promise<unknown> | null = null
  private running = false
  private stopped = false
  private now: () => Date

  constructor(private o: { db: Db; master: Buffer; engine: Pick<WorkflowEngine, 'start'>; now?: () => Date }) { this.now = o.now ?? (() => new Date()) }

  /** Một tick: claim lặp tới khi lô < 100 (tối đa 10 vòng), mỗi sự kiện một lần start. Trả số lần chạy đã tạo. Tick đang chạy thì bỏ tick chồng lên. */
  async tick(): Promise<number> {
    if (this.running || this.stopped) return 0
    this.running = true
    const p = this.run()
    this.current = p
    try { return await p } finally { this.running = false; this.current = null }
  }

  private async run(): Promise<number> {
    // Trạng thái qua các vòng của một tick: số lần chạy trong giờ theo workflow, workflow đã vượt trần, đồ đã đọc.
    const st: St = { used: new Map(), limited: new Set(), wfs: new Map(), cfgs: new Map(), staffed: new Map(), stuck: new Set() }
    let started = 0
    const stuckIds: number[] = []
    for (let round = 0; round < MAX_ROUNDS && !this.stopped; round++) {
      let events
      try { events = await this.o.db.transaction((tx) => claimWorkflowEvents(tx, this.o.master, BATCH, { ids: stuckIds, workflowIds: [...st.stuck] })) } catch (e) {
        console.error('workflow: đọc sự kiện tin kênh lỗi', e)
        break
      }
      for (const ev of events) {
        if (this.stopped) break
        const r = await this.one(ev, st)
        if (r === 'started') started++
        if (r === 'kept') stuckIds.push(ev.id)
      }
      // Sự kiện/workflow kẹt đã bị loại khỏi các lần claim sau của tick nên mỗi vòng đều tiến; dừng khi hết hàng.
      if (events.length < BATCH) break
    }
    return started
  }

  private async one(ev: { id: number; workflowId: string; payload: unknown; createdAt: Date }, st: St): Promise<'started' | 'dropped' | 'kept'> {
    let w: Wf | null | undefined
    try {
      if (st.stuck.has(ev.workflowId)) return 'kept'
      w = st.wfs.get(ev.workflowId)
      if (w === undefined) { w = await this.loadWorkflow(ev.workflowId); st.wfs.set(ev.workflowId, w) }
      // Quá tuổi: bỏ và báo ngay, không gọi start kể cả khi engine khoẻ (R40).
      if (this.now().getTime() - ev.createdAt.getTime() > MAX_AGE_MS) {
        await this.drop(ev.id)
        if (w && w.status === 'on' && !w.archivedAt) await this.notify(w, 'stuck', `Quy trình "${w.name}" có tin kênh đã quá 1 giờ chưa xử lý được nên tin đó bị bỏ qua.`)
        return 'dropped'
      }
      if (st.limited.has(ev.workflowId)) { await this.drop(ev.id); return 'dropped' }
      if (!w || w.status !== 'on' || w.archivedAt || !w.currentVersionId || !w.runAs) { await this.drop(ev.id); return 'dropped' }
      // Chạy lại bộ lọc theo đồ của phiên bản hiện hành: workflow đã đổi kênh/phòng/từ khoá hoặc bỏ trigger.channel từ lúc tin tới thì bỏ.
      let cfg = st.cfgs.get(w.id)
      if (cfg === undefined) { cfg = await this.loadConfig(w.currentVersionId); st.cfgs.set(w.id, cfg) }
      const pl = (ev.payload ?? {}) as Payload
      if (!cfg || cfg.channelId !== pl.channel?.id || !matchesChannelTrigger(cfg, { text: pl.text ?? '', roomId: pl.conversation?.roomId ?? null, fromGuest: pl.from?.guest !== false })) { await this.drop(ev.id); return 'dropped' }
      // C1: tin kênh chỉ kích hoạt dưới tên người còn nối/trực kênh (và còn trong space); không thì bỏ và báo người chạy.
      let ok = st.staffed.get(w.id)
      if (ok === undefined) { ok = (await staffedChannels(this.o.db, { orgId: w.orgId, userId: w.runAs, channelIds: [cfg.channelId] })).has(cfg.channelId); st.staffed.set(w.id, ok) }
      if (!ok) {
        await this.drop(ev.id)
        await this.notify(w, 'staff', `Quy trình "${w.name}" chưa nhận tin kênh vì anh/chị không còn là người nối hoặc trực kênh đó. Hãy nhờ quản trị thêm lại vào người trực rồi bật lại quy trình.`)
        return 'dropped'
      }
      let n = st.used.get(w.id)
      if (n === undefined) { n = await this.runsLastHour(w.id); st.used.set(w.id, n) }
      if (n >= WORKFLOW_LIMITS.channelPerHour) { await this.limitHit(w); st.limited.add(w.id); return 'dropped' }
      try {
        await this.o.engine.start({
          workflowId: w.id, mode: 'real', trigger: 'channel', input: ev.payload, tainted: true, runAs: w.runAs, background: true,
          onCreate: async (tx) => {
            const r = await tx.update(schema.workflowEvent).set({ dispatchedAt: this.now() })
              .where(and(eq(schema.workflowEvent.id, ev.id), isNull(schema.workflowEvent.dispatchedAt))).returning({ id: schema.workflowEvent.id })
            if (!r.length) throw new Taken()
          },
        })
        st.used.set(w.id, n + 1)
        return 'started'
      } catch (e) {
        if (e instanceof Taken) return 'dropped'
        if (e instanceof WorkflowError) {
          console.warn(`workflow: bỏ sự kiện tin kênh ${ev.id}: ${e.message}`)
          await this.drop(ev.id)
          // Chạm trần 200 lần/giờ của engine: người chạy workflow cần biết (một lần mỗi giờ).
          if (e.code === 'LIMIT') await this.notify(w, 'limit200', `Quy trình "${w.name}" đã chạy ${WORKFLOW_LIMITS.realRunsPerHour} lần trong một giờ nên tin kênh mới bị bỏ qua tới giờ sau.`)
          return 'dropped'
        }
        throw e
      }
    } catch (e) {
      // Lỗi tạm: giữ lại thử ở tick sau (workflow này không thử thêm trong tick); quá tuổi thì bỏ ở lần sau (đầu one()).
      console.error(`workflow: sự kiện tin kênh ${ev.id} lỗi`, e)
      st.stuck.add(ev.workflowId)
      return 'kept'
    }
  }

  private async loadWorkflow(id: string): Promise<Wf | null> {
    const W = schema.workflow
    const [w] = await this.o.db.select({ id: W.id, orgId: W.orgId, name: W.name, status: W.status, archivedAt: W.archivedAt, currentVersionId: W.currentVersionId, runAs: W.runAs }).from(W).where(eq(W.id, id))
    return w ?? null
  }

  private async loadConfig(versionId: string): Promise<Cfg> {
    const [v] = await this.o.db.select({ graph: schema.workflowVersion.graph }).from(schema.workflowVersion).where(eq(schema.workflowVersion.id, versionId))
    const step = v?.graph.steps.find((x) => x.kind === 'trigger.channel')
    const c = step ? STEP_CONFIG['trigger.channel'].safeParse(step.config) : null
    return c?.success ? c.data : null
  }

  private async runsLastHour(workflowId: string): Promise<number> {
    const R = schema.workflowRun
    const [r] = await this.o.db.select({ n: count() }).from(R)
      .where(and(eq(R.workflowId, workflowId), eq(R.mode, 'real'), eq(R.trigger, 'channel'), gte(R.createdAt, new Date(this.now().getTime() - HOUR))))
    return r?.n ?? 0
  }

  private async drop(id: number): Promise<void> {
    await this.o.db.transaction((tx) => markWorkflowEvents(tx, [id], this.now()))
  }

  private async notify(w: Wf, kind: string, body: string, tx?: Tx): Promise<void> {
    if (!w.runAs) return
    const now = this.now()
    const send = (t: Tx) => notifyIn(t, {
      orgId: w.orgId, userIds: [w.runAs!], type: 'workflow.failing', title: `Quy trình "${w.name}" bị chặn kích hoạt tin kênh`, body,
      link: `/app/workflow/${w.id}`, dedupeKey: `workflow-channel-${kind}:${w.id}:${Math.floor(now.getTime() / HOUR)}`, now,
    })
    if (tx) await send(tx); else await this.o.db.transaction(send)
  }

  /** Vượt trần 60/giờ: bỏ hàng loạt mọi sự kiện chưa xử lý của workflow này (kể cả chưa claim) và báo một lần mỗi giờ. */
  private async limitHit(w: Wf): Promise<void> {
    await this.o.db.transaction(async (tx) => {
      await tx.update(schema.workflowEvent).set({ dispatchedAt: this.now() }).where(and(eq(schema.workflowEvent.workflowId, w.id), isNull(schema.workflowEvent.dispatchedAt)))
      await this.notify(w, 'limit',
        `Quy trình "${w.name}" đã chạy ${WORKFLOW_LIMITS.channelPerHour} lần trong một giờ từ tin kênh. Quá ${WORKFLOW_LIMITS.channelPerHour} lần/giờ nên các tin sau đó bị bỏ qua tới giờ sau.`, tx)
    })
  }

  start(ms: number): void {
    if (this.timer) return
    this.stopped = false
    this.timer = setInterval(() => { void this.tick() }, ms)
    this.timer.unref?.()
  }

  /** Dừng hẹn giờ và chờ tick đang dở, tối đa 5 giây. */
  async stop(): Promise<void> {
    this.stopped = true
    if (this.timer) { clearInterval(this.timer); this.timer = null }
    if (this.current) await Promise.race([this.current.catch(() => {}), sleep(STOP_WAIT_MS)])
  }
}
