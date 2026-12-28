// NC19: bộ quét đồng hồ của workflow (spec 6.2): đánh thức bước chờ đã tới hạn, định kỳ xếp lại lần chạy queued và đón lần chạy mồ côi.
import { decidedApprovalSteps, dueStepRuns, emptyApprovalSteps, waitingParents, type Db } from '@aris/db'
import type { WorkflowEngine } from './engine.ts'
import { Limiter } from './pool.ts'
import type { WakeEvent } from './types.ts'

const DUE_BATCH = 50
const HOUSEKEEP_EVERY = 20
const PARALLEL = 5
const BAD_BACKOFF_MS = 5 * 60_000
const GRACE_MS = 1000
/** Thẻ vừa quyết: đường chính (API gọi approval) còn đang đánh thức, bộ quét chỉ nhặt thẻ quyết từ trước mốc này. */
const DECIDED_DELAY_MS = 10_000
const STOP_WAIT_MS = 5000

const sleep = (ms: number) => new Promise<void>((res) => { setTimeout(res, ms).unref?.() })

export class WorkflowSweeper {
  private timer: NodeJS.Timeout | null = null
  private ticks = 0
  private limiter = new Limiter(PARALLEL)
  private active = new Set<Promise<void>>()
  /** Bước đang được đánh thức (một lần chạy chậm không bị đánh thức lặp). */
  private waking = new Set<string>()
  /** Bước vừa lỗi: tạm bỏ khỏi lượt lấy để 50 bước luôn ném không chặn các bước sau. id → mốc được thử lại. */
  private bad = new Map<string, number>()
  private housekeeping = false
  /** stop() đã gọi: việc còn trong hàng Limiter và tick dở không giao thêm. */
  private stopped = false

  constructor(private o: { db: Db; engine: WorkflowEngine; now?: () => Date; graceMs?: number; stopWaitMs?: number }) {}

  private now() { return (this.o.now ?? (() => new Date()))() }

  /** Chạy f ngoài lượt tick (tối đa 5 việc cùng lúc), theo dõi để stop() chờ. Việc chưa kịp bắt đầu mà đã stop() thì bỏ (chạy `skip`). */
  private spawn(f: () => Promise<void>, skip?: () => void): Promise<void> {
    const p: Promise<void> = this.limiter.run(async () => { if (this.stopped) { skip?.(); return } await f() }).finally(() => { this.active.delete(p) })
    this.active.add(p)
    return p
  }

  /**
   * Một lượt quét: lấy tối đa 50 bước tới hạn (trừ bước đang đánh thức hoặc vừa lỗi; giao dịch commit xong mới đánh thức, để khoá run luôn đi trước khoá bước),
   * cùng bước của cha đợi con mà không còn con sống (NC25, `wakeParent`), giao cho tối đa 5 việc song song gọi wake 'due' (lỗi chỉ ghi log và tạm bỏ bước đó 5 phút). Tick chờ các việc của mình tối đa `graceMs` rồi trả về,
   * nên một lần chạy chậm không chặn tick sau; tick sau vẫn lấy bước mới. Cứ 20 lượt chạy nền promoteQueued, khôi phục bước running bỏ dở quá 5 phút, đón lần chạy mồ côi và huỷ bù lần chạy của workflow đã lưu trữ hoặc người chạy đã rời. Trả số bước đã giao.
   */
  async tick(): Promise<number> {
    const nowMs = this.now().getTime()
    for (const [id, until] of this.bad) if (until <= nowMs) this.bad.delete(id)
    const exclude = [...this.waking, ...this.bad.keys()]
    let due: Array<{ id: string }> = []
    let gone: string[] = []
    try {
      if (this.stopped) return 0
      due = await this.o.db.transaction((tx) => dueStepRuns(tx, { now: this.now(), limit: DUE_BATCH, exclude }))
    } catch (e) { console.error('workflow: quét bước tới hạn lỗi', e) }
    try {
      if (!this.stopped) gone = (await emptyApprovalSteps(this.o.db, DUE_BATCH, exclude)).filter((id) => !due.some((d) => d.id === id))
    } catch (e) { console.error('workflow: quét thẻ duyệt hết người lỗi', e) }
    let decided: Array<{ stepRunId: string; choice: string; by: string }> = []
    try {
      if (!this.stopped) {
        decided = (await decidedApprovalSteps(this.o.db, { before: new Date(nowMs - DECIDED_DELAY_MS), limit: DUE_BATCH, exclude }))
          .filter((d) => !due.some((x) => x.id === d.stepRunId) && !gone.includes(d.stepRunId))
      }
    } catch (e) { console.error('workflow: quét thẻ duyệt đã quyết lỗi', e) }
    // NC25: bước của cha đợi con mà không còn con sống (sập ngay sau khi con commit, con bị xoá, sập giữa lúc hồi sinh con).
    let parents: string[] = []
    try {
      if (!this.stopped) {
        const taken = new Set([...due.map((d) => d.id), ...gone, ...decided.map((d) => d.stepRunId)])
        parents = (await this.o.db.transaction((tx) => waitingParents(tx, { limit: DUE_BATCH, exclude }))).map((p) => p.stepRunId).filter((id) => !taken.has(id))
      }
    } catch (e) { console.error('workflow: quét bước đợi con lỗi', e) }
    if (this.stopped) return 0
    const mine = [
      ...due.map((s) => ({ id: s.id, ev: { kind: 'due' } as WakeEvent })),
      ...gone.map((id) => ({ id, ev: { kind: 'approvers_gone' } as WakeEvent })),
      ...decided.map((d) => ({ id: d.stepRunId, ev: { kind: 'approval', choice: d.choice, proposal: '', by: d.by } as WakeEvent })),
      ...parents.map((id) => ({ id, ev: { kind: 'child_done' } as WakeEvent })),
    ].map((s) => {
      this.waking.add(s.id)
      return this.spawn(async () => {
        // Bước đợi con: còn con chờ hồi sinh thì hồi sinh nốt thay vì để handler kết luận.
        try { await (s.ev.kind === 'child_done' ? this.o.engine.wakeParent(s.id) : this.o.engine.wake(s.id, s.ev)) } catch (e) {
          this.bad.set(s.id, this.now().getTime() + BAD_BACKOFF_MS)
          console.error(`workflow: đánh thức bước ${s.id} lỗi`, e)
        } finally { this.waking.delete(s.id) }
      }, () => { this.waking.delete(s.id) })
    })
    if (++this.ticks % HOUSEKEEP_EVERY === 0 && !this.housekeeping) {
      this.housekeeping = true
      mine.push(this.spawn(async () => {
        try {
          // Mỗi việc một khối try: một việc lỗi không làm mất các việc sau. Huỷ bù đứng đầu vì nó giải phóng chỗ cho phần còn lại.
          const e = this.o.engine
          for (const [what, f] of [['huỷ bù', () => e.cancelStrays()], ['xếp lại lần chạy queued', () => e.promoteQueued()], ['khôi phục bước dở', () => e.recoverStaleSteps()], ['đón lần chạy mồ côi', () => e.recoverOrphans()]] as const) {
            try { await f() } catch (err) { console.error(`workflow: ${what} lỗi`, err) }
          }
        } catch (e) { console.error('workflow: bảo trì lỗi', e) } finally { this.housekeeping = false }
      }, () => { this.housekeeping = false }))
    }
    await Promise.race([Promise.allSettled(mine), sleep(this.o.graceMs ?? GRACE_MS)])
    return due.length
  }

  start(ms: number): void {
    if (this.timer) return
    this.stopped = false
    this.timer = setInterval(() => { void this.tick() }, ms)
    this.timer.unref?.()
  }

  /** Dừng hẹn giờ và chờ các việc đang chạy, tối đa `stopWaitMs` (việc treo không giữ tiến trình lại). */
  async stop(): Promise<void> {
    this.stopped = true
    if (this.timer) { clearInterval(this.timer); this.timer = null }
    await Promise.race([Promise.allSettled([...this.active]), sleep(this.o.stopWaitMs ?? STOP_WAIT_MS)])
  }
}
