// NC19: bộ chạy workflow lõi (spec 6.1): đi bước, chờ, đánh thức, lỗi, hạn mức.
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { and, asc, count, desc, eq, gt, inArray, isNull, lte, max, sql } from 'drizzle-orm'
import { ZodError } from 'zod'
import {
  consentCovers, countRealRunsLastHour, countRunning, countWorkflowChainRuns, finishStepRun, getWorkflow, graphOfRun, insertRun, insertStepRun, linkToken, lockRun, outputsOfTree, parseConsent, parkStepRun,
  readStepState, resolveNotificationExact, resolveNotifications, runInput, schema, setRunStatus, waitingStepOf, wfKey, WorkflowError, writesOf, writeStepState,
  type ConsentItem, type Db, type RunRow, type StepRunRow, type Tx, type WorkflowRow,
} from '@aris/db'
import { CHAIN_LIMITS, chainBlock, nextChain, type Chain } from '@aris/contracts/workflow-chain'
import {
  alwaysBefore, canRetry, hasErrorPort, idsToNames, nextStep, regionsOf, RETRY_DELAYS_MS, sideEffectOf, triggerOf, validateGraph, varsOfStep, WORKFLOW_LIMITS,
  type Alert, type Graph, type RunStatus, type RunTrigger, type Step, type StepErrorCode, type StepKind, type WaitReason,
} from '@aris/contracts/workflows'
import { legacyErrorCode, upgradeLegacyItem } from '@aris/contracts'
import { STEP_HANDLERS } from './steps/index.ts'
import { branchStopping, JOIN_PORT } from './steps/flow-parallel.ts'
import { ChildBlocked, childApi, ENDED_RUN, kidsOf, newTouch, pendingRevives, reviveMarks, settleTouch, withKids, type KidsTouch, type Revive } from './children.ts'
import type { RunEnd } from '../projector.ts'
import { forEachLimit, Limiter } from './pool.ts'
import type { StepCtx, StepHandler, StepResult, StepServices, WakeEvent } from './types.ts'
import { resolveConfig, VarMissing } from './vars.ts'
import { isSqlError, transientSql } from './sql-errors.ts'

export { isSqlError, transientSql }

export interface EngineDeps { db: Db; master: Buffer; svc: StepServices; now?: () => Date; handlers?: Partial<Record<StepKind, StepHandler>>
  /** Hạn của `call` (mặc định 120 giây); tiêm để test. */ callTimeoutMs?: number
  /** Đang đóng tiến trình: kết quả `call` của bước không SIDE_EFFECT bị bỏ (bước giữ running/waiting cho recover) và không bắt đầu đoạn mới. */ closing?: AbortSignal
  /** Chỉ cho test: gọi trong mỗi giao dịch vừa khoá dòng lần chạy (đoạn, huỷ, hồi sinh) để dò khoá đang giữ. */ lockProbe?: (where: string) => Promise<void> }

/** Gốc link công khai của workflow: cùng công thức với API (appOrigin ?? baseUrl, bỏ dấu gạch cuối) để resume_link khớp linkUrl. */
export const publicOriginOf = (o: { appOrigin?: string; baseUrl?: string }): string => (o.appOrigin ?? o.baseUrl ?? '').replace(/\/+$/, '')
export const runVarsOf = (runId: string, svc: Pick<StepServices, 'publicUrl' | 'linkSecret'>) => ({ id: runId, resume_link: `${svc.publicUrl}/w/resume/${linkToken(runId, svc.linkSecret)}` })

const MAX_STEPS_PER_PASS = 60
const FAIL_STREAK_NOTIFY = 5
const ALERT_BUCKET_MS = 10 * 60_000
type FailAt = { stepName?: string; code: string }
const CALL_GUARD_MS = 5 * 60_000
const CALL_TIMEOUT_MS = 120_000
const MAX_ERROR_CHARS = 2000
const RECOVER_PARALLEL = 5
const STALE_STEP_MS = 5 * 60_000
const TOO_BIG = 'Dữ liệu của bước quá lớn (tối đa 64 KB)'
const RETRIES = RETRY_DELAYS_MS.length

/**
 * Tuỳ chọn khi tạo lần chạy. `onCreate` chạy trong chính giao dịch tạo lần chạy (sau khi chèn): ném thì cả lần chạy rollback (dùng để nhận quyền chạy đúng một lần).
 * `background`: trả ngay sau khi trạng thái đã ghi, vòng đi bước chạy nền.
 */
/** `dedupeKey`: gọi lại với cùng khoá (cùng workflow) trả lần chạy cũ, không tạo mới và không tính trần (biểu mẫu công khai gửi lại an toàn). */
/** `expectVersionId`: chạy tay chỉ khi bản hiện hành đúng bản người bấm đang xem (khác → STALE, không tạo lần chạy). */
/** `expectRevision`: chạy thử (cả workflow hoặc một bước) chỉ khi bản nháp còn đúng revision người bấm thấy lúc chụp snapshot (lệch → STALE). */
export interface StartOpts { onCreate?: (tx: Tx) => Promise<void>; background?: boolean; dedupeKey?: string; expectVersionId?: string; expectRevision?: number; /** NC24/NC25: mục đồng ý (khoá, chữ ký) của người bấm (chạy tay), ghi vào lần chạy. */ consent?: ConsentItem[]
  /** NC25: chuỗi của việc gây ra lần chạy này (lần chạy/lượt bot/routine đã ghi bảng...). Bỏ trống: sự kiện mới, mở chuỗi mới. Workflow đã có trong chuỗi, chuỗi quá sâu hay đủ 100 lần chạy thì lần chạy bị chặn. */
  chain?: Chain | null
  /** NC25b: người bấm hay người của lượt chat (bot gọi), ghi `triggered_by`; khác `runAs` khi trang App gọi. */
  triggeredBy?: string | null }
/** `dup`: lần gọi lặp (cùng dedupeKey, cùng đầu vào) trả lại lần chạy cũ, không tạo mới. */
export type StartResult = { runId: string; status: RunStatus; dup?: true }

type Pending = Array<() => Promise<void>>
type Resolved = { config: unknown; err?: undefined } | { config?: undefined; err: Extract<StepResult, { error: unknown }> }
type CallFn = Extract<StepResult, { call: unknown }>['call']
type Applier = Awaited<ReturnType<CallFn>>
type Produced = { apply: Applier; err?: undefined; timedOut?: undefined } | { apply?: undefined; err: Extract<StepResult, { error: unknown }>; timedOut?: undefined } | { apply?: undefined; err?: undefined; timedOut: true }
type Outcome = 'continue' | 'stop' | { call: CallFn; guardDue: number | null }
const TIMED_OUT = Symbol('call-timed-out')
type Mode =
  | { kind: 'advance' } | { kind: 'walk' } | { kind: 'redo' } | { kind: 'side'; stepRunId: string } | { kind: 'wake'; stepRunId: string; ev: WakeEvent }
  | { kind: 'apply'; stepRunId: string; resume: boolean; guardDue: number | null; produced: Produced; pure?: boolean }
interface Seg { /** Sự kiện đánh thức đã được áp dụng cho bước (không bị bỏ vì bước không còn chờ, chưa tới hạn...). */ applied: boolean; after: Pending; side: string | null; cont: boolean; call: { stepRunId: string; fn: CallFn; resume: boolean; guardDue: number | null; effect: boolean } | null; defer: Promise<void> | null }

/** Đầu ra niêm phong ghi trước khi đổi mã lỗi sang tiếng Anh còn mang `error_code` tên cũ: nâng khi nạp lại (SQL không sửa được cột niêm phong). */
function upgradeOutputs(outputs: Map<string, unknown>, graph: Graph): Map<string, unknown> {
  for (const s of graph.steps) if (s.kind === 'trigger.call' && outputs.has(s.id)) outputs.set(s.id, upgradeLegacyItem(outputs.get(s.id)))
  for (const [id, o] of outputs) {
    const code = o && typeof o === 'object' ? (o as { error_code?: unknown }).error_code : undefined
    if (typeof code === 'string') outputs.set(id, { ...(o as object), error_code: legacyErrorCode(code) })
  }
  return outputs
}

interface State { run: RunRow; wf: WorkflowRow; graph: Graph; input: unknown; outputs: Map<string, unknown>; after: Pending; budget: { left: number }; mine: Set<string> }
/** Đủ để kết thúc lần chạy (failRun/succeedRun) khi chưa đọc được đồ: `after` nhận việc báo cha của lần chạy con. */
type EndState = Pick<State, 'run' | 'wf' | 'after'>
const CHAIN_ALERT_BUCKET_MS = 3600_000
const BLOCKED_RETRY = 'Lần chạy bị chặn vòng nên không chạy lại được; sửa chuỗi gọi rồi chạy mới'

const TAINT_TRIGGERS: StepKind[] = ['trigger.webhook', 'trigger.form', 'trigger.channel', 'trigger.table_row', 'trigger.email']
/**
 * Lần chạy thử có đụng dữ liệu từ ngoài không: kích hoạt nhận dữ liệu người lạ (webhook, biểu mẫu, kênh, dòng bảng), hoặc có bước chờ thư/link
 * (trả lời của người ngoài) hoặc bước giao bot (kết quả có thể mang dữ liệu ngoài) đứng trước bước được thử (cả đồ nếu chạy thử cả workflow) thì tính tainted.
 */
export function testTaint(graph: Graph, testedStepId?: string): boolean {
  const trigger = triggerOf(graph)
  if (trigger && TAINT_TRIGGERS.includes(trigger.kind as StepKind)) return true
  const scope = testedStepId ? alwaysBefore(graph, testedStepId) : null
  // Thử một bước: bot.task đứng trước cũng tính (lượt bot có thể đã đọc dữ liệu ngoài, nhưng bước này không chạy bot nên không biết), coi như wait.email.
  // Thử cả đồ: bot chạy thật và taint được ghi lúc chạy (`finish`), nên không tính sẵn bot.task.
  // table.read và connector.call làm nhiễm (dữ liệu bảng, kết quả kết nối) như thư trả lời và link.
  return graph.steps.some((x) => (x.kind === 'wait.email' || x.kind === 'wait.link' || x.kind === 'table.read' || x.kind === 'connector.call' || (scope !== null && x.kind === 'bot.task')) && (!scope || scope.has(x.id)))
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const isLimit = (e: unknown) => e instanceof WorkflowError && e.code === 'LIMIT'

/** Chạy f trong savepoint: lỗi thì rollback phần của f, giao dịch ngoài vẫn dùng được. */
const sp = <T>(tx: Tx, f: (x: Tx) => Promise<T>): Promise<T> => tx.transaction((x) => f(x as unknown as Tx))

/** Chuẩn hoá qua JSON (cùng dạng sẽ đọc lại từ DB). undefined thành null; vòng tham chiếu/BigInt thì lỗi. */
function jsonOf(v: unknown): unknown {
  try {
    const s = JSON.stringify(v)
    return s === undefined ? null : JSON.parse(s)
  } catch { throw new WorkflowError('INVALID', 'Đầu ra của bước không chuyển được sang JSON') }
}

/** `inEach`: lỗi của bước Lặp, nên biến `{{item.…}}` hiện là `{{Phần tử.…}}`. */
function errorOf(e: unknown, graph?: Graph, inEach = false): Extract<StepResult, { error: unknown }> {
  if (e instanceof ChildBlocked) return { error: { code: 'LOOP_BLOCKED', message: `Không tạo được lần chạy con: ${e.message}` } }
  if (e instanceof VarMissing) return { error: { code: 'VAR_MISSING', message: `Biến ${graph ? idsToNames(graph, e.ref, inEach) : e.ref} chưa có giá trị` } }
  if (e instanceof ZodError) return { error: { code: 'INVALID_VALUE', message: 'Cấu hình của bước không hợp lệ sau khi thay biến' } }
  console.error('workflow: bước gặp lỗi bất ngờ', e)
  return { error: { code: 'OTHER_ERROR', message: e instanceof WorkflowError ? e.message : 'Bước gặp lỗi bất ngờ, xem nhật ký hệ thống' } }
}

export class WorkflowEngine {
  private handlers: Partial<Record<StepKind, StepHandler>>
  /** Bước đang chờ kết quả của `call` (resume) trong tiến trình này: wake khác không được chen vào. */
  private inFlight = new Map<string, Promise<void>>()
  /** Dòng step_run mà một vòng loop của tiến trình này đang làm (đăng ký trước commit 'running'); recover không được đụng. */
  private live = new Set<string>()
  /** Vòng chạy nền đang dở (route trả ngay). */
  private bg = new Set<Promise<void>>()
  /** Lần chạy có vòng loop đang chạy trong tiến trình này. */
  private liveRuns = new Map<string, number>()
  /** Vòng loop do promoteQueued chạy: tối đa 5 cùng lúc trên toàn hệ (không nhân theo số space). */
  private promoteLoops = new Limiter(RECOVER_PARALLEL)
  constructor(private d: EngineDeps) { this.handlers = { ...STEP_HANDLERS, ...d.handlers } }

  /** NC25b: người đang chờ một lần chạy dừng (tool run_workflow chờ tối đa 60 giây, không giữ giao dịch). */
  private enders = new Map<string, Set<() => void>>()
  /**
   * Gọi `fn` một lần khi lần chạy kết thúc, hoặc vòng đi bước đầu tiên dừng lại (đã kết thúc hay đang chờ), trong tiến trình này, sau commit. Trả hàm huỷ đăng ký.
   * Lần chạy dừng ở tiến trình khác thì không báo: người chờ tự đọc lại trạng thái.
   */
  onRunSettled(runId: string, fn: () => void): () => void {
    const set = this.enders.get(runId) ?? new Set<() => void>()
    set.add(fn)
    this.enders.set(runId, set)
    return () => { set.delete(fn); if (!set.size && this.enders.get(runId) === set) this.enders.delete(runId) }
  }
  private emitSettled(runId: string): void {
    const set = this.enders.get(runId)
    if (!set) return
    this.enders.delete(runId)
    for (const fn of set) { try { fn() } catch (e) { console.error('workflow: người chờ kết thúc lỗi', e) } }
  }

  private now() { return (this.d.now ?? (() => new Date()))() }

  /**
   * Tạo lần chạy rồi đi bước. Khoá advisory theo space để kiểm trần (20 running/space, 200 lần thật/giờ/workflow) không bị đua.
   * Đã đủ 20 running thì lần chạy ở trạng thái 'queued' và chưa đi bước.
   * Chạy thử cả workflow (mode 'test'): kiểm đồ như khi xuất bản, có lỗi thì INVALID; không tính trần giờ, không tính failStreak.
   */
  async start(p: { workflowId: string; mode: 'real' | 'test'; trigger: RunTrigger; input: unknown; tainted: boolean; runAs: string; graph?: Graph } & StartOpts): Promise<StartResult> {
    return this.begin(p)
  }

  /** Việc chạy nền (route trả ngay sau khi trạng thái đã ghi): theo dõi để đóng tiến trình chờ được; lỗi chỉ ghi log. */
  private track(p: Promise<unknown>, what: string): void {
    const t: Promise<void> = p.then(() => {}, (e) => { console.error(`workflow: ${what} lỗi khi chạy nền`, e) }).finally(() => { this.bg.delete(t) })
    this.bg.add(t)
  }

  /** Chờ các vòng chạy nền đang dở (đóng tiến trình, test). */
  async idle(): Promise<void> {
    while (this.bg.size) await Promise.allSettled([...this.bg])
  }

  private async begin(p: { workflowId: string; mode: 'real' | 'test'; trigger: RunTrigger; input: unknown; tainted: boolean; runAs: string; graph?: Graph; testedStepId?: string; seed?: (tx: Tx, run: RunRow) => Promise<void> } & StartOpts): Promise<StartResult> {
    const now = this.now()
    const started = await this.d.db.transaction(async (tx) => {
      const w0 = await getWorkflow(tx, p.workflowId)
      await this.advisory(tx, w0.spaceId)
      const w = await getWorkflow(tx, p.workflowId)
      if (p.dedupeKey) {
        const [old] = await tx.select().from(schema.workflowRun)
          .where(and(eq(schema.workflowRun.workflowId, w.id), eq(schema.workflowRun.dedupeKey, p.dedupeKey)))
        if (old) {
          // Khoá chống trùng gắn với đầu vào: cùng mã mà dữ liệu khác thì không được lặng lẽ trả lần cũ (người dùng tưởng dữ liệu mới đã chạy).
          if (!isDeepStrictEqual(jsonOf(await runInput(tx, this.d.master, old)), jsonOf(p.input))) throw new WorkflowError('CONFLICT', 'Lần trước đã được tạo với dữ liệu khác, xem Lịch sử chạy')
          return { runId: old.id, status: old.status as RunStatus, dup: true as const }
        }
      }
      if (w.archivedAt) throw new WorkflowError('INVALID', 'Quy trình đã lưu trữ')
      let versionId: string | null = null
      let snapshot: Graph | null = null
      let tainted = p.tainted
      if (p.mode === 'real') {
        if (!w.currentVersionId) throw new WorkflowError('INVALID', 'Quy trình chưa xuất bản')
        // Kích hoạt tự động (lịch, webhook, dòng bảng, kênh, biểu mẫu) chỉ khi đang bật; chạy tay thì tắt cũng được.
        if (p.trigger !== 'manual' && w.status !== 'on') throw new WorkflowError('INVALID', 'Quy trình đang tắt')
        versionId = w.currentVersionId
        if (p.expectVersionId && p.expectVersionId !== w.currentVersionId) throw new WorkflowError('STALE', 'Workflow vừa có bản mới, xem lại rồi chạy')
        if (p.trigger === 'manual') {
          const [v] = await tx.select({ graph: schema.workflowVersion.graph }).from(schema.workflowVersion).where(eq(schema.workflowVersion.id, w.currentVersionId))
          if (triggerOf(v!.graph as Graph)?.kind !== 'trigger.manual') throw new WorkflowError('INVALID', 'Bản đã xuất bản không có kích hoạt thủ công nên không chạy tay được')
        }
        // NC25b: bot và trang App chỉ chạy được bản hiện hành có kích hoạt Được gọi.
        if (p.trigger === 'bot' || p.trigger === 'app') {
          const [v] = await tx.select({ graph: schema.workflowVersion.graph }).from(schema.workflowVersion).where(eq(schema.workflowVersion.id, w.currentVersionId))
          if (triggerOf(v!.graph as Graph)?.kind !== 'trigger.call') throw new WorkflowError('INVALID', 'Bản đã xuất bản không có kích hoạt Được gọi')
        }
        // NC25b: thư tới chỉ chạy bản hiện hành còn kích hoạt Email tới (người sửa có thể vừa xuất bản kích hoạt khác giữa lúc quét).
        if (p.trigger === 'email') {
          const [v] = await tx.select({ graph: schema.workflowVersion.graph }).from(schema.workflowVersion).where(eq(schema.workflowVersion.id, w.currentVersionId))
          if (triggerOf(v!.graph as Graph)?.kind !== 'trigger.email') throw new WorkflowError('INVALID', 'Bản đã xuất bản không có kích hoạt Email tới')
        }
        // Biểu mẫu có trần riêng (200/giờ) để người lạ điền form không chặn được chạy tay, lịch, webhook; các kích hoạt còn lại chung một trần 200/giờ.
        if (p.trigger === 'form') {
          if (await countRealRunsLastHour(tx, w.id, now, 'form') >= WORKFLOW_LIMITS.formPerHour) throw new WorkflowError('LIMIT', `Biểu mẫu đã nhận ${WORKFLOW_LIMITS.formPerHour} lượt trong một giờ, hãy thử lại sau`)
        } else if (await countRealRunsLastHour(tx, w.id, now, 'other') >= WORKFLOW_LIMITS.realRunsPerHour) {
          throw new WorkflowError('LIMIT', `Quy trình đã chạy ${WORKFLOW_LIMITS.realRunsPerHour} lần trong một giờ, hãy thử lại sau`)
        }
      } else {
        if (p.expectRevision !== undefined && w.draftRevision !== p.expectRevision) throw new WorkflowError('STALE', 'Bản nháp vừa được lưu bản mới, tải bản mới rồi chạy lại')
        snapshot = p.graph ?? w.draft
        tainted = tainted || testTaint(snapshot, p.testedStepId)
        if (!p.testedStepId) {
          const issues = validateGraph(snapshot)
          if (issues.length) throw new WorkflowError('INVALID', `Quy trình chưa hợp lệ: ${issues[0]!.message}`)
        }
      }
      // NC25: chuỗi gọi. Bị chặn thì vẫn ghi một lần chạy 'failed' (lịch sử thấy "Bị chặn"), chỉ bước kích hoạt lỗi LOOP_BLOCKED, không cộng fail_streak.
      const chain = p.chain ? nextChain(p.chain, w.id, randomUUID) : undefined
      const blocked = p.chain ? chainBlock(p.chain, w.id) ?? (await countWorkflowChainRuns(tx, p.chain.id, { orgId: w.orgId, spaceId: w.spaceId }) >= CHAIN_LIMITS.runs ? `Chuỗi gọi đã có ${CHAIN_LIMITS.runs} lần chạy` : null) : null
      if (blocked) {
        const r = await this.blockRun(tx, { w, versionId, snapshot, p, tainted, chain: chain!, why: blocked, now })
        await p.onCreate?.(tx) // sự kiện vẫn được nhận (đánh dấu đã xử lý), không bị phát lại thành chuỗi lần chạy bị chặn
        return r
      }
      const queued = await countRunning(tx, w.spaceId) >= WORKFLOW_LIMITS.runningPerSpace
      const run = await insertRun(tx, this.d.master, {
        workflow: w, versionId, graphSnapshot: snapshot, mode: p.mode, trigger: p.trigger, input: p.input, tainted, runAs: p.runAs,
        testedStepId: p.testedStepId ?? null, status: queued ? 'queued' : 'running', dedupeKey: p.dedupeKey ?? null, consent: p.consent, chain, triggeredBy: p.triggeredBy ?? null,
      })
      await p.seed?.(tx, run)
      await p.onCreate?.(tx)
      return { runId: run.id, status: run.status as RunStatus }
    })
    if ('dup' in started) return { runId: started.runId, status: started.status, dup: true }
    if (started.status !== 'running') return started
    // Vòng đầu dừng (xong hay đang chờ): báo người đang chờ (bot gọi) đọc lại trạng thái.
    if (p.background) { this.track(this.loop(started.runId, { kind: 'walk' }).finally(() => this.emitSettled(started.runId)), `lần chạy ${started.runId}`); return started }
    try { await this.loop(started.runId, { kind: 'walk' }) } catch (e) { console.error(`workflow: lần chạy ${started.runId} lỗi khi đi bước`, e) }
    try {
      const [r] = await this.d.db.select({ status: schema.workflowRun.status }).from(schema.workflowRun).where(eq(schema.workflowRun.id, started.runId))
      return { runId: started.runId, status: (r?.status ?? started.status) as RunStatus }
    } catch (e) {
      console.error(`workflow: không đọc được trạng thái lần chạy ${started.runId}`, e)
      return started
    }
  }

  /**
   * Lần chạy bị chặn chuỗi: dòng 'failed' "Bị chặn: …" mang chuỗi (đã gồm workflow này), bước kích hoạt lỗi LOOP_BLOCKED, không bước nào khác.
   * Báo chủ (người tạo và người chạy của workflow còn trong space) tối đa một tin mỗi giờ mỗi workflow. Không cộng fail_streak.
   */
  private async blockRun(tx: Tx, a: { w: WorkflowRow; versionId: string | null; snapshot: Graph | null; p: { mode: 'real' | 'test'; trigger: RunTrigger; input: unknown; runAs: string; dedupeKey?: string; consent?: ConsentItem[]; triggeredBy?: string | null }; tainted: boolean; chain: Chain; why: string; now: Date }): Promise<StartResult> {
    const { w, p, now } = a
    const message = `Bị chặn: ${a.why}`
    const run = await insertRun(tx, this.d.master, {
      workflow: w, versionId: a.versionId, graphSnapshot: a.snapshot, mode: p.mode, trigger: p.trigger, input: p.input, tainted: a.tainted, runAs: p.runAs,
      status: 'queued', dedupeKey: p.dedupeKey ?? null, consent: p.consent, chain: a.chain, triggeredBy: p.triggeredBy ?? null,
    })
    const trigger = triggerOf(a.snapshot ?? await graphOfRun(tx, run))
    if (trigger) {
      const sr = await insertStepRun(tx, this.d.master, { run, stepId: trigger.id, input: null })
      await finishStepRun(tx, this.d.master, { stepRun: sr, status: 'failed', errorCode: 'LOOP_BLOCKED', error: message, now })
    }
    await setRunStatus(tx, { runId: run.id, status: 'failed', error: message, now })
    try {
      await sp(tx, async (x) => {
        const want = [...new Set([w.createdBy, w.runAs].filter((u): u is string => !!u))]
        if (!want.length) return
        const members = await x.select({ u: schema.spaceMember.userId }).from(schema.spaceMember).where(and(eq(schema.spaceMember.spaceId, w.spaceId), inArray(schema.spaceMember.userId, want)))
        if (!members.length) return
        await this.d.svc.notify(x, {
          orgId: w.orgId, userIds: members.map((m) => m.u), type: 'workflow.failing', link: `/app/workflow/${w.id}`, now,
          dedupeKey: `workflow-chain:${w.id}:${Math.floor(now.getTime() / CHAIN_ALERT_BUCKET_MS)}`,
          title: `Quy trình "${w.name}" bị chặn vòng`,
          body: `${a.why}. Lần chạy bị dừng ngay từ đầu để tránh vòng vô tận. Mở lịch sử chạy để xem chuỗi.`,
        })
      })
    } catch (e) { console.error('workflow: không gửi được thông báo bị chặn chuỗi', e) }
    return { runId: run.id, status: 'failed' }
  }

  async advance(runId: string): Promise<void> {
    await this.loop(runId, { kind: 'advance' })
  }

  /**
   * Đánh thức bước chờ. Trả `true` nếu sự kiện đã được áp dụng cho bước (đoạn đầu đã commit), `false` nếu bị bỏ (bước không còn chờ, chưa tới hạn...).
   * `background`: trả ngay khi đoạn đầu commit, phần đi tiếp chạy nền (được theo dõi, lỗi nền chỉ log); đoạn đầu lỗi thì ném như thường.
   */
  async wake(stepRunId: string, ev: WakeEvent, o?: { background?: boolean }): Promise<boolean> {
    const [s] = await this.d.db.select({ runId: schema.workflowStepRun.runId }).from(schema.workflowStepRun).where(eq(schema.workflowStepRun.id, stepRunId))
    if (!s) return false
    const mode: Mode = { kind: 'wake', stepRunId, ev }
    if (!o?.background) {
      let applied = false
      await this.loop(s.runId, mode, { firstDone: (a) => { applied = a } })
      return applied
    }
    return new Promise<boolean>((resolve, reject) => {
      let fired = false
      this.track(this.loop(s.runId, mode, { firstDone: (a) => { fired = true; resolve(a) } }).catch((e) => { if (fired) throw e; reject(e) }), `bước ${stepRunId}`)
    })
  }

  /** Đọc đồ, đầu vào, đầu ra các bước (trong savepoint). Người gọi đã gọi wfKey (thiếu khoá space thì ném, không nằm trong lỗi dữ liệu). */
  private loadState(tx: Tx, run: RunRow, wf: WorkflowRow, after: Pending, budget = { left: MAX_STEPS_PER_PASS }, mine = new Set<string>()): Promise<State> {
    return sp(tx, async (x) => {
      const graph = await graphOfRun(x, run), raw = await runInput(x, this.d.master, run)
      const input = graph.steps.some((s) => s.kind === 'trigger.call') ? upgradeLegacyItem(raw) : raw
      return { run, wf, graph, input, outputs: upgradeOutputs(await outputsOfTree(x, this.d.master, run), graph), after, budget, mine }
    })
  }

  private advisory(tx: Tx, spaceId: string) {
    return tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`wf-run:${spaceId}`}, 0))`)
  }

  private async runAfter(after: Pending): Promise<void> {
    for (const fn of after) {
      try { await fn() } catch (e) { console.error('workflow: afterCommit lỗi', e) }
    }
  }

  /**
   * Huỷ lần chạy chưa kết thúc: bước đang chờ gọi handler.cancel (nếu có) rồi chuyển cancelled, bước running chuyển cancelled, lần chạy cancelled.
   * Chờ khoá lần chạy (handler đang chạy thì huỷ sau khi nó xong). Đã kết thúc thì không làm gì. `by` chỉ để API ghi nhật ký, runtime không lưu.
   * handler.cancel ném lỗi thường: vẫn huỷ (afterCommit của nó bị bỏ); lỗi SQL thì ném và rollback cả việc huỷ.
   * NC25: lần chạy con chỉ dừng qua cha (`internal`); API công khai gọi thẳng con thì INVALID. Huỷ cha: sau commit mới huỷ từng con (mỗi con một giao dịch).
   */
  async cancel(runId: string, by: string | null, o?: { /** Engine tự huỷ (con theo cha, huỷ bù): nhận cả lần chạy con. */ internal?: boolean
    /** Huỷ bù: kiểm lại điều kiện "lạc" dưới khoá, không còn đúng thì thôi. */ stray?: boolean
    /** NC25 (nhánh Song song): lần chạy đang làm dở một bước thì không huỷ; nó tự dừng trước bước kế (`branchStopping`). */ drain?: boolean }): Promise<void> {
    void by
    const after: Pending = []
    await this.d.db.transaction(async (tx) => {
      const run = await this.lockRunWait(tx, runId)
      if (!run) throw new WorkflowError('NOT_FOUND', 'Không tìm thấy lần chạy')
      if (run.parentRunId && !o?.internal) throw new WorkflowError('INVALID', 'Lần chạy con chỉ dừng được qua lần chạy cha')
      if (o?.stray) {
        const R = schema.workflowRun, W = schema.workflow
        const [still] = await tx.select({ id: R.id }).from(R).innerJoin(W, eq(W.id, R.workflowId)).where(and(eq(R.id, runId), this.strayCond()))
        if (!still) return
      }
      if (o?.drain) {
        const [busy] = await tx.select({ id: schema.workflowStepRun.id }).from(schema.workflowStepRun)
          .where(and(eq(schema.workflowStepRun.runId, runId), eq(schema.workflowStepRun.status, 'running'))).limit(1)
        if (busy) return
      }
      await this.cancelLocked(tx, run, after)
    })
    await this.runAfter(after)
    this.kickPromote(runId)
  }

  /** Thân của huỷ (người gọi đã khoá `run`). Việc sau commit vào `after`: hiệu ứng của handler.cancel, huỷ từng con, báo cha (nếu là con). */
  private async cancelLocked(tx: Tx, run: RunRow, after: Pending): Promise<void> {
    const runId = run.id
    if (run.status !== 'queued' && run.status !== 'running' && run.status !== 'waiting') return
    await this.d.lockProbe?.('huỷ')
    const open = await tx.select().from(schema.workflowStepRun)
      .where(and(eq(schema.workflowStepRun.runId, runId), inArray(schema.workflowStepRun.status, ['running', 'waiting']))).orderBy(asc(schema.workflowStepRun.seq)).for('update')
    const wf = await getWorkflow(tx, run.workflowId)
    let st: State | null = null
    for (const sr of open) {
      // Dòng chờ thử lại: bước chưa làm gì ở lần thử kế, không có gì để handler huỷ.
      if (sr.status === 'waiting' && sr.waitReason !== 'retry') {
        const handlerAfter: Pending = []
        try {
          await wfKey(tx, this.d.master, run.spaceId)
          st ??= await this.loadState(tx, run, wf, [])
          const step = st.graph.steps.find((x) => x.id === sr.stepId)
          const h = step && this.handlers[step.kind as StepKind]
          if (step && h?.cancel) {
            let config: unknown = null
            try { config = resolveConfig(step, { outputs: st.outputs, runVars: runVarsOf(run.id, this.d.svc) }) } catch { /* config hỏng thì handler.cancel nhận null */ }
            const ctx = this.ctxFor(st, step, sr, config, handlerAfter)
            await sp(tx, (x) => h.cancel!(ctx(x)))
            after.push(...handlerAfter)
          }
        } catch (e) {
          if (isSqlError(e)) throw e
          console.error(`workflow: handler.cancel của lần chạy ${runId} lỗi, vẫn huỷ`, e)
        }
      }
      await this.markWas(tx, sr)
      await finishStepRun(tx, this.d.master, { stepRun: sr, status: 'cancelled', now: this.now() })
    }
    await setRunStatus(tx, { runId, status: 'cancelled', now: this.now() })
    after.push(async () => { this.emitSettled(runId) })
    after.push(() => this.cancelChildren(runId))
    if (run.parentRunId) after.push(async () => { this.notifyParent(run) })
  }

  /** NC25: ghi vào state của dòng sắp bị huỷ nó đang 'running' hay 'waiting' (hồi sinh con cần biết: dừng giữa bước có tác dụng thì INTERRUPTED). */
  private async markWas(tx: Tx, sr: StepRunRow): Promise<void> {
    let prev: unknown = null
    try { prev = await readStepState(tx, this.d.master, sr) } catch { /* state hỏng: chỉ ghi was */ }
    const base = isObj(prev) ? prev : {}
    await writeStepState(tx, this.d.master, sr, { ...base, was: sr.status })
  }

  /** Sau commit: huỷ các con còn sống của lần chạy (mỗi con một giao dịch, con huỷ tiếp cây của nó). Con còn giữ (chưa chạy) huỷ cả lô một lần. */
  private async cancelChildren(runId: string): Promise<void> {
    await this.dropHeld(runId)
    const kids = await this.d.db.select({ id: schema.workflowRun.id }).from(schema.workflowRun)
      .where(and(eq(schema.workflowRun.parentRunId, runId), inArray(schema.workflowRun.status, ['queued', 'running', 'waiting']))).orderBy(asc(schema.workflowRun.childIndex))
    for (const k of kids) {
      try { await this.cancel(k.id, null, { internal: true }) } catch (e) { console.error(`workflow: huỷ lần chạy con ${k.id} lỗi`, e) }
    }
  }

  /**
   * NC25: con vừa kết thúc (đã commit): đánh thức bước của cha đang đợi con. Đọc bước cha KHÔNG khoá, đánh thức chạy nền (không await trong after của con).
   * Mất (sập ngay sau commit con) thì bộ quét nhặt cha đợi mà không còn con sống.
   */
  private notifyParent(child: Pick<RunRow, 'id' | 'parentRunId' | 'parentStepId'>): void {
    if (!child.parentRunId || !child.parentStepId) return
    const parentRunId = child.parentRunId, stepId = child.parentStepId
    this.track((async () => {
      const [s] = await this.d.db.select({ id: schema.workflowStepRun.id }).from(schema.workflowStepRun)
        .where(and(eq(schema.workflowStepRun.runId, parentRunId), eq(schema.workflowStepRun.stepId, stepId), eq(schema.workflowStepRun.status, 'waiting'), eq(schema.workflowStepRun.waitReason, 'children')))
        .orderBy(desc(schema.workflowStepRun.seq)).limit(1)
      if (s) await this.wake(s.id, { kind: 'child_done' })
    })(), `báo cha của lần chạy ${child.id}`)
  }

  /**
   * NC25: hồi sinh một lần chạy con đã kết thúc (cha gọi qua ChildApi.revive sau commit, hoặc bộ quét làm tiếp). Không bao giờ khoá dòng cha.
   * - failed: như chạy lại (không đổi cấu hình), bỏ qua chặn "con không chạy lại riêng".
   * - cancelled: bước cuối có tác dụng ngoài bị dừng khi đang chạy HAY đang chờ (wait.email, bot.task, send.message, ghi bảng, connector ghi)
   *   → con lỗi INTERRUPTED (không đoán, người xem rồi quyết). Ngoại lệ: Chờ duyệt bị dừng khi chờ thì đi tiếp;
   *   còn lại (giữa hai bước, khi chưa chạy, bước không có tác dụng như chờ hẹn giờ) → về queued và đi tiếp (bước dở chạy lại ở dòng mới).
   * - con đang sống, hoặc mốc không khớp mốc lúc yêu cầu (đã được hồi sinh rồi): không làm gì.
   */
  async reviveChild(runId: string, o?: { /** Mốc của con lúc cha yêu cầu (`reviveMarks`); khác thì coi như đã hồi sinh. */ mark?: string }): Promise<void> {
    const after: Pending = []
    // Kiểm mốc và chuyển trạng thái của con trong CÙNG giao dịch (dưới khoá con): hai đường (cha, bộ quét) cùng hồi sinh thì chỉ một đường qua.
    const what = await this.d.db.transaction(async (tx) => {
      const [r0] = await tx.select().from(schema.workflowRun).where(eq(schema.workflowRun.id, runId))
      if (!r0) throw new WorkflowError('NOT_FOUND', 'Không tìm thấy lần chạy')
      if (!r0.parentRunId) throw new WorkflowError('INVALID', 'Chỉ hồi sinh được lần chạy con')
      await this.advisory(tx, r0.spaceId)
      const run = await this.lockRunWait(tx, runId)
      if (!run) throw new WorkflowError('NOT_FOUND', 'Không tìm thấy lần chạy')
      await this.d.lockProbe?.('hồi sinh con')
      if (o?.mark !== undefined && (await reviveMarks(tx, [runId])).get(runId) !== o.mark) return 'skip' as const
      if (run.status !== 'failed' && run.status !== 'cancelled') return 'skip' as const
      // Workflow con (call/item) đã tắt hay lưu trữ: không hồi sinh (handler của cha thấy con vẫn lỗi/dừng và kết luận). Nhánh là workflow của cha.
      const w = await getWorkflow(tx, run.workflowId)
      if (w.archivedAt || (run.childKind !== 'branch' && run.mode === 'real' && w.status !== 'on')) throw new WorkflowError('INVALID', 'Workflow con đã tắt hoặc đã lưu trữ nên không chạy tiếp được')
      await this.syncBranch(tx, run)
      const last = await this.lastStepOf(tx, runId, true)
      if (run.status === 'failed' && last?.status === 'failed') return (await this.retryLocked(tx, run, last, { useCurrentConfig: false })) ? 'run' as const : 'queued' as const
      if (run.status === 'cancelled' && last?.status === 'cancelled') {
        let was: unknown = null
        try { was = (await readStepState<{ was?: unknown }>(tx, this.d.master, last))?.was } catch { /* không rõ: coi như đang chạy */ was = 'running' }
        let step: Step | undefined
        try { step = (await graphOfRun(tx, run)).steps.find((x) => x.id === last.stepId) } catch { /* không đọc được đồ: không dám chạy lại */ }
        // Spec mục 5: dừng giữa bước có tác dụng (đang chạy HAY đang chờ: wait.email đã gửi thư, bot.task đã giao việc) → INTERRUPTED, không làm lại.
        // Ngoại lệ: Chờ duyệt đang chờ (chưa làm gì ra ngoài ngoài việc hỏi, hỏi lại an toàn) và bước không có tác dụng thì đi tiếp từ chỗ dở.
        if (!step || (sideEffectOf(step) && !(was === 'waiting' && step.kind === 'wait.approval'))) {
          const message = 'Bị gián đoạn khi đang làm, chưa rõ đã làm xong chưa. Xem rồi chạy lại nếu cần'
          await tx.update(schema.workflowStepRun).set({ status: 'failed', errorCode: 'INTERRUPTED', error: message, endedAt: this.now() }).where(eq(schema.workflowStepRun.id, last.id))
          await this.failRun(tx, { run, wf: w, after }, message, { stepName: step?.name, code: 'INTERRUPTED' })
          return 'ended' as const
        }
      }
      // Đi tiếp từ chỗ dở: về queued, hàng đợi của space đưa lên (walk 'redo' chạy lại bước dở ở dòng mới). Con của Lặp bị huỷ khi còn giữ: nhả luôn.
      await tx.update(schema.workflowStepRun).set({ retryLeft: null }).where(and(eq(schema.workflowStepRun.runId, runId), eq(schema.workflowStepRun.status, 'cancelled')))
      await setRunStatus(tx, { runId, status: 'queued', now: this.now() })
      if (run.held) await tx.update(schema.workflowRun).set({ held: false }).where(eq(schema.workflowRun.id, runId))
      return 'queued' as const
    })
    if (what === 'run') this.track(this.loop(runId, { kind: 'redo' }), `hồi sinh con ${runId}`)
    if (what === 'queued') { const [r] = await this.d.db.select({ s: schema.workflowRun.spaceId }).from(schema.workflowRun).where(eq(schema.workflowRun.id, runId)); if (r) this.track(this.promoteSpace(r.s), `xếp hàng con ${runId}`) }
    if (what === 'ended') await this.runAfter(after)
  }

  /**
   * NC25: nhánh chạy chính đồ của cha. Trước khi nhánh chạy tiếp (hồi sinh), chép đồ, phiên bản cấu hình và đồng ý của cha sang nhánh: "Dùng cấu hình mới"
   * cho bước trong nhánh chỉ ghi vào dòng của cha (dưới khoá cha), rồi từng nhánh nhận khi được hồi sinh, trong giao dịch chỉ khoá nhánh (đọc cha không khoá).
   * Không giao dịch nào giữ khoá cả cha lẫn nhánh.
   */
  private async syncBranch(tx: Tx, run: RunRow): Promise<void> {
    if (run.childKind !== 'branch' || !run.parentRunId) return
    const R = schema.workflowRun
    const [up] = await tx.select({ graphSnapshot: R.graphSnapshot, configFromVersion: R.configFromVersion, consent: R.consent }).from(R).where(eq(R.id, run.parentRunId))
    if (!up || (isDeepStrictEqual(up.graphSnapshot, run.graphSnapshot) && up.configFromVersion === run.configFromVersion && isDeepStrictEqual(up.consent, run.consent))) return
    await tx.update(R).set(up).where(eq(R.id, run.id))
    await this.d.lockProbe?.('đồng bộ nhánh')
    Object.assign(run, up)
  }

  /**
   * Bước lỗi mà "chạy lại" xét cấu hình: bước lỗi cuối; Song song lỗi vì nhánh (BRANCH_FAILED): bước lỗi cuối của từng nhánh lỗi (nhánh chạy chính đồ của cha).
   */
  private async retryTargets(tx: Tx, run: RunRow, last: StepRunRow): Promise<string[]> {
    if (last.errorCode !== 'BRANCH_FAILED') return [last.stepId]
    const R = schema.workflowRun, S = schema.workflowStepRun
    const kids = await tx.select({ id: R.id }).from(R).where(and(eq(R.parentRunId, run.id), eq(R.parentStepId, last.stepId), eq(R.childKind, 'branch'), eq(R.status, 'failed')))
    const ids = new Set<string>()
    for (const k of kids) {
      const [l] = await tx.select({ stepId: S.stepId, status: S.status }).from(S).where(eq(S.runId, k.id)).orderBy(desc(S.seq)).limit(1)
      if (l?.status === 'failed') ids.add(l.stepId)
    }
    return ids.size ? [...ids] : [last.stepId]
  }

  /**
   * NC25 (bộ quét): bước của cha đợi con mà không còn con sống. Còn con chờ hồi sinh (sập giữa lúc hồi sinh) thì hồi sinh nốt rồi đánh thức;
   * không thì đánh thức `child_done` để handler kết luận. Hồi sinh hỏng tạm thời thì ném (bộ quét tạm bỏ bước này).
   */
  async wakeParent(stepRunId: string): Promise<void> {
    const [sr] = await this.d.db.select().from(schema.workflowStepRun).where(eq(schema.workflowStepRun.id, stepRunId))
    if (!sr || sr.status !== 'waiting' || sr.waitReason !== 'children') return
    const pending = await this.d.db.transaction((tx) => pendingRevives(tx, this.d.master, sr))
    if (pending.length) await this.reviveAll(stepRunId, pending, true)
    else await this.wake(stepRunId, { kind: 'child_done' })
  }

  /**
   * Hồi sinh lần lượt các con rồi đánh thức bước cha (con hồi sinh xong sớm bị bỏ qua đánh thức khi còn con chờ hồi sinh).
   * Con không hồi sinh được vì lý do cố định (WorkflowError: lưu trữ, tắt, người chạy rời space...) thì bỏ khỏi danh sách chờ để cha kết luận;
   * lỗi khác (SQL, sập) thì giữ trong danh sách, bộ quét làm lại.
   */
  private async reviveAll(stepRunId: string, list: Revive[], raise = false): Promise<void> {
    let bad: unknown = null
    const dropped: string[] = []
    for (const k of list) {
      try { await this.reviveChild(k.id, { mark: k.mark }) } catch (e) {
        if (e instanceof WorkflowError && !isSqlError(e)) dropped.push(k.id)
        else bad ??= e
        console.error(`workflow: hồi sinh lần chạy con ${k.id} lỗi`, e)
      }
    }
    if (dropped.length) {
      try { await this.dropRevives(stepRunId, dropped) } catch (e) { bad ??= e; console.error(`workflow: không bỏ được con khỏi danh sách hồi sinh của bước ${stepRunId}`, e) }
    }
    if (bad && raise) throw bad
    if (!bad) this.track(this.wake(stepRunId, { kind: 'child_done' }), `bước ${stepRunId} sau khi hồi sinh con`)
  }

  /** Bỏ các con khỏi danh sách chờ hồi sinh trong state của bước cha (khoá dòng cha, không khoá con). */
  private async dropRevives(stepRunId: string, ids: string[]): Promise<void> {
    await this.d.db.transaction(async (tx) => {
      const [s0] = await tx.select({ runId: schema.workflowStepRun.runId }).from(schema.workflowStepRun).where(eq(schema.workflowStepRun.id, stepRunId))
      if (!s0) return
      await this.lockRunWait(tx, s0.runId)
      await this.d.lockProbe?.('bỏ hồi sinh')
      const [sr] = await tx.select().from(schema.workflowStepRun).where(eq(schema.workflowStepRun.id, stepRunId)).for('update')
      if (!sr || sr.status !== 'waiting' || sr.waitReason !== 'children') return
      const state = await readStepState(tx, this.d.master, sr)
      const kids = kidsOf(state)
      if (!kids?.revive?.length) return
      await writeStepState(tx, this.d.master, sr, withKids(state, { ...kids, revive: kids.revive.filter((r) => !ids.includes(r.id)) }))
    })
  }

  /** Đồ "mới" để lấy config bước: bản nháp với lần chạy thử, phiên bản hiện hành với lần chạy thật (version null với bản nháp). */
  private async currentGraphOf(tx: Tx, run: RunRow, w: WorkflowRow): Promise<{ graph: Graph; version: number | null } | null> {
    if (run.mode === 'test') return { graph: w.draft, version: null }
    if (!w.currentVersionId) return null
    const [v] = await tx.select({ graph: schema.workflowVersion.graph, version: schema.workflowVersion.version }).from(schema.workflowVersion).where(eq(schema.workflowVersion.id, w.currentVersionId))
    return v ?? null
  }

  private async lastStepOf(tx: Tx, runId: string, lock = false): Promise<StepRunRow | null> {
    const q = tx.select().from(schema.workflowStepRun).where(eq(schema.workflowStepRun.runId, runId)).orderBy(desc(schema.workflowStepRun.seq)).limit(1)
    const [last] = await (lock ? q.for('update') : q)
    return last ?? null
  }

  /**
   * Chạy lại từ bước lỗi cuối (chỉ lần chạy failed): attempt + 1, lịch sử giữ nguyên. `useCurrentConfig`: lấy config của bước cùng id ở đồ hiện hành
   * (không có hoặc đổi loại thì INVALID), lưu vào graph_snapshot của lần chạy (để các lần chờ/đi tiếp sau dùng đúng) và đặt run.config_from_version.
   * Đã đủ 20 running trong space thì lần chạy về 'queued', promoteQueued sẽ chạy lại sau. Từ chối sớm (đọc không khoá) trước khi lấy advisory;
   * rồi khoá: advisory space, lần chạy, bước, workflow, và kiểm lại.
   */
  async retry(runId: string, o: { useCurrentConfig: boolean; background?: boolean; /** NC25: đồng ý của người chạy cho thao tác ghi của cấu hình mới (API đã so với `retryConsentNeeded`); thêm vào đồng ý của lần chạy. */ consent?: ConsentItem[]
    /** NC25: engine hồi sinh con (lần chạy con không chạy lại riêng qua API). */ internal?: boolean }): Promise<void> {
    const go = await this.d.db.transaction(async (tx) => {
      const [r0] = await tx.select().from(schema.workflowRun).where(eq(schema.workflowRun.id, runId))
      if (!r0) throw new WorkflowError('NOT_FOUND', 'Không tìm thấy lần chạy')
      if (r0.parentRunId && !o.internal) throw new WorkflowError('INVALID', 'Lần chạy con chỉ chạy lại được qua lần chạy cha')
      if (r0.status !== 'failed') throw new WorkflowError('INVALID', 'Chỉ chạy lại được lần chạy đã lỗi')
      const l0 = await this.lastStepOf(tx, runId)
      if (!l0 || l0.status !== 'failed') throw new WorkflowError('INVALID', 'Lần chạy này không có bước lỗi để chạy lại')
      if (l0.errorCode === 'LOOP_BLOCKED') throw new WorkflowError('INVALID', BLOCKED_RETRY)
      await this.advisory(tx, r0.spaceId)
      const run = await this.lockRunWait(tx, runId)
      if (!run) throw new WorkflowError('NOT_FOUND', 'Không tìm thấy lần chạy')
      if (run.status !== 'failed') throw new WorkflowError('INVALID', 'Chỉ chạy lại được lần chạy đã lỗi')
      const last = await this.lastStepOf(tx, runId, true)
      if (!last || last.status !== 'failed') throw new WorkflowError('INVALID', 'Lần chạy này không có bước lỗi để chạy lại')
      return this.retryLocked(tx, run, last, o)
    })
    if (!go) return
    if (o.background) { this.track(this.loop(runId, { kind: 'redo' }), `chạy lại ${runId}`); return }
    try { await this.loop(runId, { kind: 'redo' }) } catch (e) { console.error(`workflow: lần chạy ${runId} lỗi khi chạy lại`, e) }
  }

  /**
   * Thân của chạy lại, dưới khoá advisory của space, khoá lần chạy (status failed) và khoá bước lỗi cuối `last`. Trả true nếu lần chạy về running
   * (người gọi đi bước sau commit), false nếu về queued. Ném WorkflowError khi không chạy lại được (lưu trữ, người chạy rời space, bị chặn vòng...).
   */
  private async retryLocked(tx: Tx, run: RunRow, last: StepRunRow, o: { useCurrentConfig: boolean; consent?: ConsentItem[] }): Promise<boolean> {
      const runId = run.id
      // NC25: lần chạy bị chặn chuỗi (bước kích hoạt lỗi LOOP_BLOCKED) chạy lại sẽ né được chặn; chặn khi tạo con cũng sẽ chặn lại y hệt.
      if (last.errorCode === 'LOOP_BLOCKED') throw new WorkflowError('INVALID', BLOCKED_RETRY)
      const w = await getWorkflow(tx, run.workflowId)
      if (w.archivedAt) throw new WorkflowError('INVALID', 'Quy trình đã lưu trữ')
      // B1: chạy lại là chạy tiếp dưới tên người chạy cũ: người đó phải còn (run_as không trống) và còn trong space.
      const [member] = run.runAs ? await tx.select({ u: schema.spaceMember.userId }).from(schema.spaceMember).where(and(eq(schema.spaceMember.spaceId, run.spaceId), eq(schema.spaceMember.userId, run.runAs))) : []
      if (!member) throw new WorkflowError('INVALID', 'Không chạy lại được vì người chạy đã rời space hoặc không còn, hãy chạy mới bằng tên anh/chị')
      // Chỉ useCurrentConfig mới đổi graph_snapshot/config_from_version; chạy lại thường giữ nguyên cả hai (config mới của lần trước vẫn là config đang dùng).
      let patch: { graphSnapshot?: Graph; configFromVersion?: number | null; consent?: unknown } = {}
      if (o.useCurrentConfig) {
        const cur = await this.currentGraphOf(tx, run, w)
        const old = await graphOfRun(tx, run)
        const callee = (x: Step) => (x.config as { workflowId?: unknown } | null)?.workflowId
        // NC25: bước lỗi trong nhánh Song song: đổi cấu hình của các bước đó trong đồ của cha; nhánh nhận đồ mới khi được hồi sinh (`syncBranch`).
        const pairs: Array<{ was: Step; now: Step }> = []
        for (const id of await this.retryTargets(tx, run, last)) {
          const was = old.steps.find((x) => x.id === id)
          const now = cur?.graph.steps.find((x) => x.id === id)
          if (!cur || !was || !now || now.kind !== was.kind) throw new WorkflowError('INVALID', 'Bước này không còn trong phiên bản hiện hành, không thể dùng cấu hình mới')
          // NC25: bước Gọi/Lặp đổi workflow con: con cũ và bản ghim của lần chạy là của workflow khác, không chạy tiếp được.
          if ((now.kind === 'flow.call' || now.kind === 'flow.each') && callee(now) !== callee(was)) throw new WorkflowError('INVALID', 'Đã đổi workflow con ở bước này nên không dùng cấu hình mới được; hãy chạy lần mới')
          pairs.push({ was, now })
        }
        const fresh = new Map(pairs.map((p) => [p.now.id, p.now]))
        patch = { graphSnapshot: { ...old, steps: old.steps.map((x) => { const n = fresh.get(x.id); return n ? { ...x, config: n.config, retry: n.retry } : x }) }, configFromVersion: cur!.version }
        // Đồng ý của lần chạy sau khi đổi cấu hình: mục dạng cũ (chỉ theo khoá, phủ theo phiên bản) đổi thành mục có chữ ký theo ĐỒ CŨ của lần chạy
        // (bước khác vẫn chạy tiếp, còn bước đổi cấu hình không còn được phủ); cộng đồng ý mới trong lời gọi. Dạng cũ không bao giờ tính cho cấu hình mới.
        if (run.mode !== 'test') {
          const was0 = parseConsent(run.consent)
          const mine = was0 && run.runAs && was0.userId === run.runAs ? was0 : null
          const items: ConsentItem[] = []
          const add = (i: ConsentItem) => { if (!items.some((x) => x.key === i.key && x.sig === i.sig)) items.push(i) }
          for (const i of mine?.items ?? []) {
            if (i.sig !== null) add(i)
            else if (mine!.versionId && mine!.versionId === run.versionId) for (const w of writesOf(old)) if (w.key === i.key) add({ key: w.key, sig: w.sig })
          }
          if (run.runAs) for (const n of o.consent ?? []) add(n)
          const missing = writesOf({ steps: pairs.map((p) => p.now), edges: [] }).filter((w) => !items.some((i) => i.key === w.key && i.sig === w.sig))
          if (missing.length) throw new WorkflowError('INVALID', 'Cấu hình mới có thao tác ghi chưa được đồng ý', { code: 'NEED_CONSENT', writes: missing })
          if (run.runAs && (mine || items.length)) patch.consent = { userId: run.runAs, items }
        }
      }
      // Chạy lại tay: 3 lượt thử lại mới (kể cả khi lần chạy phải xếp hàng rồi mới đi redo).
      await tx.update(schema.workflowStepRun).set({ retryLeft: null }).where(eq(schema.workflowStepRun.id, last.id))
      if (Object.keys(patch).length) await tx.update(schema.workflowRun).set(patch).where(eq(schema.workflowRun.id, runId))
      const queued = await countRunning(tx, run.spaceId) >= WORKFLOW_LIMITS.runningPerSpace
      await setRunStatus(tx, { runId, status: queued ? 'queued' : 'running', now: this.now() })
      return !queued
  }

  /** Lần chạy failed có bước lỗi mà config của bước đó ở đồ hiện hành khác config trong đồ của lần chạy (web hỏi "Dùng cấu hình mới?"). */
  async retryNeedsConfig(runId: string): Promise<boolean> {
    return this.d.db.transaction(async (tx) => {
      const [run] = await tx.select().from(schema.workflowRun).where(eq(schema.workflowRun.id, runId))
      if (!run || run.status !== 'failed') return false
      const last = await this.lastStepOf(tx, runId)
      if (!last || last.status !== 'failed') return false
      const w = await getWorkflow(tx, run.workflowId)
      const cur = await this.currentGraphOf(tx, run, w)
      const graph = await graphOfRun(tx, run)
      return (await this.retryTargets(tx, run, last)).some((id) => {
        const was = graph.steps.find((x) => x.id === id)
        const now = cur?.graph.steps.find((x) => x.id === id)
        return !!was && !!now && now.kind === was.kind && (!isDeepStrictEqual(was.config, now.config) || (was.retry !== false) !== (now.retry !== false))
      })
    })
  }

  /**
   * "Dùng cấu hình mới" khi chạy lại: thao tác ghi của bước lỗi (Song song lỗi vì nhánh: các bước lỗi trong nhánh) ở đồ hiện hành mà lần chạy chưa đồng ý. Không đổi gì.
   * Đồng ý dạng cũ không tính ở đây: cấu hình mới có thể từ phiên bản khác với bản lần chạy đã đồng ý. Trả cả bước mới (đồ một bước) để API ghi nhãn.
   */
  async retryConsentNeeded(runId: string): Promise<{ writes: ReturnType<typeof writesOf>; graph: Graph | null }> {
    return this.d.db.transaction(async (tx) => {
      const none = { writes: [], graph: null }
      const [run] = await tx.select().from(schema.workflowRun).where(eq(schema.workflowRun.id, runId))
      if (!run || run.status !== 'failed' || run.mode === 'test') return none
      const last = await this.lastStepOf(tx, runId)
      if (!last || last.status !== 'failed') return none
      const cur = await this.currentGraphOf(tx, run, await getWorkflow(tx, run.workflowId))
      const ids = await this.retryTargets(tx, run, last)
      const steps = (cur?.graph.steps ?? []).filter((x) => ids.includes(x.id) && x.kind === 'connector.call' && sideEffectOf(x))
      if (!steps.length) return none
      const graph: Graph = { steps, edges: [] }
      const writes = writesOf(graph).filter((w) => !consentCovers({ consent: run.consent, runAs: run.runAs, versionId: null }, w, w.sig))
      return { writes, graph: writes.length ? graph : null }
    })
  }

  /** Bỏ qua chờ: chỉ lần chạy thử. Đánh thức bước đang chờ bằng sự kiện 'skip'. */
  async skipWait(runId: string, o?: { background?: boolean; /** Bước chờ người dùng đang thấy: bước đang chờ hiện giờ khác thì CONFLICT (không bỏ qua nhầm bước kế tiếp). */ stepRunId?: string }): Promise<boolean> {
    const [r] = await this.d.db.select({ mode: schema.workflowRun.mode, parent: schema.workflowRun.parentRunId }).from(schema.workflowRun).where(eq(schema.workflowRun.id, runId))
    if (r?.parent) throw new WorkflowError('INVALID', 'Lần chạy con chỉ bỏ qua chờ được qua lần chạy cha')
    if (!r || r.mode !== 'test') return false
    const s = await this.d.db.transaction((tx) => waitingStepOf(tx, runId))
    if (o?.stepRunId && s?.id !== o.stepRunId) throw new WorkflowError('CONFLICT', 'Lần chạy đã đi tiếp khỏi bước chờ này, xem lại rồi bỏ qua chờ')
    return s ? this.wake(s.id, { kind: 'skip' }, o) : false
  }

  /**
   * Thử đúng một bước (spec 7.2). Đầu ra các bước luôn đứng trước lấy: ghim, rồi kết quả lần thử gần nhất; ghi thành dòng skipped để lịch sử hiện nguồn.
   * Thiếu dữ liệu của bước mà biến của bước được thử dùng tới, hoặc dữ liệu có nhưng thiếu trường được dùng, thì INVALID, không tạo lần chạy.
   * Ngoại lệ: Tính toán không bị chặn vì thiếu trường (công thức tự đọc biến lúc chạy, trường thiếu ra rỗng hoặc lỗi công thức), chỉ bị chặn khi cả bước nguồn không có dữ liệu.
   * Tainted theo `testTaint` (kích hoạt nhận dữ liệu ngoài, hoặc có bước chờ thư/link đứng trước).
   */
  async testStep(p: { workflowId: string; stepId: string; runAs: string; pins: Record<string, unknown>; lastOutputs: Map<string, unknown>; graph: Graph; background?: boolean; expectRevision?: number }): Promise<{ runId: string }> {
    const step = p.graph.steps.find((x) => x.id === p.stepId)
    if (!step) throw new WorkflowError('INVALID', 'Không tìm thấy bước cần thử')
    const before = alwaysBefore(p.graph, p.stepId)
    const used = new Set<string>()
    for (const r of varsOfStep(step)) used.add(r.stepId)
    const data = new Map<string, unknown>()
    for (const s of p.graph.steps) {
      if (!before.has(s.id)) continue
      const v = p.pins[s.id] ?? p.lastOutputs.get(s.id)
      if (v !== undefined && v !== null) data.set(s.id, v)
    }
    for (const s of p.graph.steps) {
      if (before.has(s.id) && used.has(s.id) && !data.has(s.id)) throw new WorkflowError('INVALID', `Thiếu dữ liệu thử cho bước "${s.name}"`)
    }
    try { resolveConfig(step, { outputs: data, runVars: runVarsOf('dry-run', this.d.svc) }) } catch (e) {
      if (e instanceof VarMissing) throw new WorkflowError('INVALID', `Bước "${step.name}" dùng biến ${idsToNames(p.graph, e.ref, step.kind === 'flow.each')} nhưng dữ liệu thử chưa có trường đó. Hãy ghim dữ liệu có trường này`)
    }
    const trigger = triggerOf(p.graph)
    const r = await this.begin({
      background: p.background, expectRevision: p.expectRevision, workflowId: p.workflowId, mode: 'test', trigger: 'test_step', input: (trigger && data.get(trigger.id)) ?? {}, tainted: false, runAs: p.runAs, graph: p.graph, testedStepId: p.stepId,
      seed: async (tx, run) => {
        for (const s of p.graph.steps) {
          if (!data.has(s.id)) continue
          const sr = await insertStepRun(tx, this.d.master, { run, stepId: s.id, input: null })
          await finishStepRun(tx, this.d.master, { stepRun: sr, status: 'skipped', output: data.get(s.id), now: this.now() })
        }
      },
    })
    return { runId: r.runId }
  }

  /**
   * Đưa lần chạy queued lên running khi space còn chỗ (cũ trước). Dùng CÙNG khoá advisory `wf-run:<spaceId>` với start/retry,
   * bao cả việc đếm lẫn cập nhật nên không vượt trần. Giao dịch commit trước khi đi bước; các lần chạy được đưa lên đi bước song song (tối đa 5).
   */
  async promoteQueued(spaceId?: string): Promise<void> {
    const spaces = spaceId ? [spaceId] : (await this.d.db.selectDistinct({ s: schema.workflowRun.spaceId }).from(schema.workflowRun).where(eq(schema.workflowRun.status, 'queued'))).map((r) => r.s)
    // Các space chạy song song (tối đa 5): một space chậm không làm space khác trễ.
    await forEachLimit(spaces, RECOVER_PARALLEL, async (space) => {
      const ids = await this.claimQueued(space)
      await Promise.all(ids.map((id) => this.walkPromoted(id)))
    })
  }

  /** Giao dịch nhận việc: đưa tối đa số chỗ trống lần queued lên running (đã commit khi trả về). Lỗi thì ghi log và coi như không nhận được gì. */
  private async claimQueued(space: string): Promise<string[]> {
    try {
      return await this.d.db.transaction(async (tx) => {
        await this.advisory(tx, space)
        const free = WORKFLOW_LIMITS.runningPerSpace - await countRunning(tx, space)
        if (free <= 0) return []
        const rows = await tx.select({ id: schema.workflowRun.id }).from(schema.workflowRun)
          .where(and(eq(schema.workflowRun.spaceId, space), eq(schema.workflowRun.status, 'queued'), eq(schema.workflowRun.held, false))).orderBy(asc(schema.workflowRun.createdAt), asc(schema.workflowRun.id)).limit(free).for('update')
        for (const r of rows) await setRunStatus(tx, { runId: r.id, status: 'running', now: this.now() })
        return rows.map((r) => r.id)
      })
    } catch (e) { console.error(`workflow: không xếp lại được lần chạy queued của space ${space}`, e); return [] }
  }

  private walkPromoted(id: string): Promise<void> {
    return this.promoteLoops.run(async () => {
      if (this.d.closing?.aborted) return // đang đóng: lần chạy còn 'running', recover đón lúc khởi động
      try { await this.loop(id, { kind: 'redo' }) } catch (e) { console.error(`workflow: lần chạy ${id} lỗi khi đi bước sau khi xếp hàng`, e) }
    })
  }

  /**
   * Lần chạy 'running' mồ côi (không còn bước running/waiting, không có vòng loop nào của tiến trình này, và đã im lặng quá `minAgeMs` tính từ bước
   * kết thúc cuối hoặc lúc bắt đầu) thì đi tiếp bằng redo. Trả số lần chạy đã đẩy.
   */
  async recoverOrphans(minAgeMs = 60_000): Promise<number> {
    const runs = await this.d.db.select({ id: schema.workflowRun.id, at: schema.workflowRun.startedAt, created: schema.workflowRun.createdAt }).from(schema.workflowRun).where(eq(schema.workflowRun.status, 'running'))
    if (!runs.length) return 0
    const ids = runs.map((r) => r.id)
    const open = new Set((await this.d.db.select({ runId: schema.workflowStepRun.runId }).from(schema.workflowStepRun)
      .where(and(inArray(schema.workflowStepRun.runId, ids), inArray(schema.workflowStepRun.status, ['running', 'waiting'])))).map((r) => r.runId))
    const ended = new Map((await this.d.db.select({ runId: schema.workflowStepRun.runId, at: max(schema.workflowStepRun.endedAt) }).from(schema.workflowStepRun)
      .where(inArray(schema.workflowStepRun.runId, ids)).groupBy(schema.workflowStepRun.runId)).map((r) => [r.runId, r.at]))
    const cutoff = this.now().getTime() - minAgeMs
    const orphans = runs.filter((r) => {
      if (open.has(r.id) || this.liveRuns.has(r.id)) return false
      const last = ended.get(r.id) ?? r.at ?? r.created
      return minAgeMs <= 0 || last.getTime() <= cutoff
    })
    await forEachLimit(orphans, RECOVER_PARALLEL, async (r) => {
      try { await this.loop(r.id, { kind: 'redo' }) } catch (e) { console.error(`workflow: khôi phục lần chạy ${r.id} lỗi`, e) }
    })
    return orphans.length
  }

  /**
   * Khôi phục khi khởi động: bước running có SIDE_EFFECT thành INTERRUPTED (lần chạy failed, không đoán), bước không có thì xoá dòng để đi lại;
   * bước bot waiting mà lượt bot đã kết thúc thì đánh thức; lần chạy running không còn bước dở thì đi tiếp; cuối cùng xếp lại hàng queued.
   * Bước đang được vòng loop của tiến trình này làm (call đang chạy…) thì không đụng, nên gọi lại giữa chừng cũng an toàn.
   */
  async recover(): Promise<void> {
    const guard = async (what: string, f: () => Promise<void>) => { try { await f() } catch (e) { console.error(`workflow: khôi phục ${what} lỗi`, e) } }
    const running = await this.d.db.select({ id: schema.workflowStepRun.id, runId: schema.workflowStepRun.runId }).from(schema.workflowStepRun).where(eq(schema.workflowStepRun.status, 'running'))
    for (const s of running) if (!this.live.has(s.id)) await guard(`bước ${s.id}`, () => this.recoverRunningStep(s.runId, s.id))

    const bots = await this.d.db.select({ id: schema.workflowStepRun.id, botRunId: schema.workflowStepRun.botRunId }).from(schema.workflowStepRun)
      .where(and(eq(schema.workflowStepRun.status, 'waiting'), eq(schema.workflowStepRun.waitReason, 'bot')))
    await forEachLimit(bots.filter((s) => s.botRunId), RECOVER_PARALLEL, (s) => guard(`bước bot ${s.id}`, async () => {
      const [b] = await this.d.db.select({ status: schema.run.status, error: schema.run.error }).from(schema.run).where(eq(schema.run.id, s.botRunId!))
      if (!b || (b.status !== 'completed' && b.status !== 'failed' && b.status !== 'cancelled')) return
      const msg = (b.error as { message?: unknown } | null)?.message
      await this.wake(s.id, { kind: 'bot_done', status: b.status as RunEnd, ...(typeof msg === 'string' ? { error: msg } : {}) })
    }))

    await this.recoverOrphans(0)
    await this.promoteQueued()
  }

  /**
   * B2: huỷ bù lần chạy dở (queued/running/waiting) mà lẽ ra đã phải huỷ: workflow đã lưu trữ, hoặc người chạy (run_as) trống/đã rời space của lần chạy,
   * hoặc (NC25) lần chạy con còn sống mà cha đã kết thúc.
   * API huỷ ngay lúc lưu trữ/gỡ người nhưng là việc best-effort (runtime chết lúc đó thì sót); bộ quét gọi định kỳ làm lưới an toàn. Trả số lần chạy đã huỷ.
   */
  async cancelStrays(limit = 50): Promise<number> {
    const R = schema.workflowRun, W = schema.workflow
    const rows = await this.d.db.select({ id: R.id }).from(R).innerJoin(W, eq(W.id, R.workflowId))
      .where(this.strayCond())
      // Gốc trước con: huỷ cha kéo cả cây theo; huỷ con trước sẽ đánh thức cha và cha kết luận lỗi thay vì bị huỷ.
      .orderBy(sql`${R.parentRunId} is not null`, asc(R.createdAt)).limit(limit)
    let n = 0
    for (const r of rows) {
      try { await this.cancel(r.id, null, { internal: true, stray: true }); n++ } catch (e) { console.error(`workflow: huỷ bù lần chạy ${r.id} lỗi`, e) }
    }
    return n
  }

  /** Điều kiện "lần chạy lạc" của huỷ bù (truy vấn có join `workflow`). */
  private strayCond() {
    const R = schema.workflowRun, W = schema.workflow, M = schema.spaceMember
    return and(inArray(R.status, ['queued', 'running', 'waiting']),
      sql`(${W.archivedAt} is not null or ${R.runAs} is null or not exists (select 1 from ${M} where ${M.spaceId} = ${R.spaceId} and ${M.userId} = ${R.runAs})
        -- Space Cá nhân giữ cả chủ lẫn thành viên sau khi người đó bị gỡ khỏi công ty.
        or not exists (select 1 from member om where om.organization_id = ${W.orgId} and om.user_id = ${R.runAs})
        or (${R.parentRunId} is not null and exists (select 1 from workflow_run up where up.id = ${R.parentRunId} and up.status in ('succeeded','failed','cancelled'))))`)
  }

  /**
   * Bước 'running' không còn vòng loop nào của tiến trình này làm và đã bắt đầu quá `minAgeMs` (mặc định 5 phút): xử lý như lúc khởi động
   * (SIDE_EFFECT thành INTERRUPTED, bước khác xoá để đi lại). Bộ quét gọi định kỳ để bước mồ côi giữa chừng không kẹt tới lần khởi động sau. Trả số bước đã xét.
   */
  async recoverStaleSteps(minAgeMs = STALE_STEP_MS): Promise<number> {
    const cutoff = new Date(this.now().getTime() - minAgeMs)
    const rows = await this.d.db.select({ id: schema.workflowStepRun.id, runId: schema.workflowStepRun.runId }).from(schema.workflowStepRun)
      .where(and(eq(schema.workflowStepRun.status, 'running'), lte(schema.workflowStepRun.startedAt, cutoff)))
    const stale = rows.filter((s) => !this.live.has(s.id))
    await forEachLimit(stale, RECOVER_PARALLEL, async (s) => {
      try { await this.recoverRunningStep(s.runId, s.id) } catch (e) { console.error(`workflow: khôi phục bước ${s.id} lỗi`, e) }
    })
    return stale.length
  }

  private async recoverRunningStep(runId: string, stepRunId: string): Promise<void> {
    const after: Pending = []
    await this.d.db.transaction(async (tx) => {
      const run = await this.lockRunWait(tx, runId)
      const [sr] = await tx.select().from(schema.workflowStepRun).where(eq(schema.workflowStepRun.id, stepRunId)).for('update')
      if (!run || run.status !== 'running' || !sr || sr.status !== 'running' || this.live.has(sr.id)) return
      const wf = await getWorkflow(tx, run.workflowId)
      let effect = true // không biết loại bước thì không dám chạy lại
      let stepName: string | undefined
      try { const found = (await graphOfRun(tx, run)).steps.find((x) => x.id === sr.stepId); effect = found ? sideEffectOf(found) : true; stepName = found?.name } catch { /* giữ true */ }
      if (!effect) { await tx.delete(schema.workflowStepRun).where(eq(schema.workflowStepRun.id, sr.id)); return }
      const message = 'Bị gián đoạn, chưa rõ đã làm xong chưa. Xem rồi chạy lại nếu cần'
      await finishStepRun(tx, this.d.master, { stepRun: sr, status: 'failed', errorCode: 'INTERRUPTED', error: message, now: this.now() })
      await this.failRun(tx, { run, wf, after }, message, { stepName, code: 'INTERRUPTED' })
    })
    await this.runAfter(after)
  }

  /**
   * Mỗi đoạn là một giao dịch. Kết quả của bước SIDE_EFFECT, của resume và của `call` được commit ngay (kèm afterCommit),
   * đoạn sau (khoá chờ) mới đi tiếp, nên bước sau hỏng không làm mất kết quả đã làm thật.
   */
  private async loop(runId: string, first: Mode, o?: { /** Gọi một lần ngay sau khi đoạn đầu commit (trước phần còn lại). */ firstDone?: (applied: boolean) => void }): Promise<void> {
    try { await this.loopSegments(runId, first, o) } finally { this.kickPromote(runId) }
  }

  /**
   * I2: vòng đi bước xong (kết thúc hoặc đang chờ) là nhả một chỗ running của space; lần queued của space được xếp ngay ở nền thay vì chờ bộ quét (cách ~5 phút).
   * Không await trong vòng; lỗi chỉ ghi log (bộ quét vẫn là lưới an toàn). Đang đóng thì thôi.
   */
  private kickPromote(runId: string): void {
    if (this.d.closing?.aborted) return
    this.track((async () => {
      const [r] = await this.d.db.select({ spaceId: schema.workflowRun.spaceId, status: schema.workflowRun.status }).from(schema.workflowRun).where(eq(schema.workflowRun.id, runId))
      if (r && r.status !== 'running' && r.status !== 'queued') await this.promoteSpace(r.spaceId)
    })(), `xếp hàng sau lần chạy ${runId}`)
  }

  /** Mỗi space một lượt xếp hàng tại một thời điểm; yêu cầu đến giữa chừng làm lượt đó lặp lại một lần nữa (chống trùng mà không bỏ sót). */
  private promoting = new Map<string, boolean>()
  private async promoteSpace(spaceId: string): Promise<void> {
    if (this.promoting.has(spaceId)) { this.promoting.set(spaceId, true); return }
    try {
      // Cờ chỉ bọc giao dịch nhận việc; vòng đi bước (có thể treo ở handler) chạy nền qua track nên không chặn lần xếp hàng kế (N1).
      do {
        this.promoting.set(spaceId, false)
        if (this.d.closing?.aborted) return
        for (const id of await this.claimQueued(spaceId)) this.track(this.walkPromoted(id), `lần chạy ${id} sau khi xếp hàng`)
      } while (this.promoting.get(spaceId))
    } finally { this.promoting.delete(spaceId) }
  }

  private async loopSegments(runId: string, first: Mode, o?: { firstDone?: (applied: boolean) => void }): Promise<void> {
    const budget = { left: MAX_STEPS_PER_PASS }
    const held = new Map<string, () => void>()
    const mine = new Set<string>()
    this.liveRuns.set(runId, (this.liveRuns.get(runId) ?? 0) + 1)
    let mode = first
    try {
      for (;;) {
        const r = await this.d.db.transaction((tx) => this.segment(tx, runId, mode, budget, held, mine))
        if (o?.firstDone) { const f = o.firstDone; o = undefined; f(r.applied) }
        // Nhả đánh dấu đang gọi ngay sau commit, trước afterCommit: afterCommit có await wake của chính bước này cũng không kẹt.
        if (mode.kind === 'apply') { held.get(mode.stepRunId)?.(); held.delete(mode.stepRunId) }
        for (const fn of r.after) {
          try { await fn() } catch (e) { console.error('workflow: afterCommit lỗi', e) }
        }
        if (r.defer) { await r.defer; continue } // wake chờ lượt `call` đang chạy rồi xử lý lại từ đầu
        if (r.call) {
          const c = r.call
          let produced: Produced
          try {
            const v = await this.withCallTimeout(c.fn())
            produced = v === TIMED_OUT ? { timedOut: true } : { apply: v }
          } catch (e) { produced = { err: errorOf(e) } }
          // Đang đóng: bỏ kết quả của bước không SIDE_EFFECT (lỗi do bị huỷ cũng không được ghi thành bước hỏng); recover/bộ quét đi lại sau. SIDE_EFFECT đã làm thật thì vẫn ghi.
          if (this.d.closing?.aborted && !c.effect) return
          mode = { kind: 'apply', stepRunId: c.stepRunId, resume: c.resume, guardDue: c.guardDue, produced, pure: (c.fn as { pure?: boolean }).pure === true }
        } else if (r.side) mode = { kind: 'side', stepRunId: r.side }
        else if (r.cont) { if (this.d.closing?.aborted) return; mode = { kind: 'walk' } }
        else return
      }
    } finally {
      for (const release of held.values()) release()
      for (const id of mine) this.live.delete(id)
      const n = (this.liveRuns.get(runId) ?? 1) - 1
      if (n > 0) this.liveRuns.set(runId, n); else this.liveRuns.delete(runId)
    }
  }

  /** Quá hạn thì trả TIMED_OUT (kết quả muộn của call bị bỏ, lỗi muộn được nuốt). */
  private withCallTimeout<T>(p: Promise<T>): Promise<T | typeof TIMED_OUT> {
    let timer: NodeJS.Timeout
    const limit = new Promise<typeof TIMED_OUT>((res) => { timer = setTimeout(() => res(TIMED_OUT), this.d.callTimeoutMs ?? CALL_TIMEOUT_MS) })
    p.catch(() => {})
    return Promise.race([p, limit]).finally(() => clearTimeout(timer))
  }

  /** Đánh dấu bước đang chờ `call` (còn giữ khoá, trước commit). Nhả ở loop sau khi áp xong (hoặc khi lỗi). */
  private hold(id: string, held: Map<string, () => void>): void {
    let release!: () => void
    const p = new Promise<void>((res) => { release = res })
    this.inFlight.set(id, p)
    held.set(id, () => { if (this.inFlight.get(id) === p) this.inFlight.delete(id); release() })
  }

  private async segment(tx: Tx, runId: string, mode: Mode, budget: { left: number }, held: Map<string, () => void>, mine: Set<string>): Promise<Seg> {
    const after: Pending = []
    const seg = (o: Partial<Omit<Seg, 'after'>> = {}): Seg => ({ applied: false, after, side: null, cont: false, call: null, defer: null, ...o })
    // advance: người khác đang giữ khoá thì họ đang đi, bỏ qua. Các chế độ còn lại chờ khoá (không được làm rơi sự kiện / bước đã commit).
    const run = mode.kind === 'advance' ? await lockRun(tx, runId) : await this.lockRunWait(tx, runId)
    if (!run) return seg()
    await this.d.lockProbe?.(`đoạn ${mode.kind}`)

    let stepRow: StepRunRow | null = null
    if (mode.kind === 'side' || mode.kind === 'wake' || mode.kind === 'apply') {
      const [s] = await tx.select().from(schema.workflowStepRun).where(eq(schema.workflowStepRun.id, mode.stepRunId))
      stepRow = s && s.runId === runId ? s : null
      if (!stepRow) return seg()
    }
    const cancelRunning = async () => {
      // Lần chạy bị huỷ giữa các đoạn: bước chưa/không còn làm gì có hiệu lực, đóng lại, bỏ kết quả.
      if (stepRow!.status === 'running') { await this.markWas(tx, stepRow!); await finishStepRun(tx, this.d.master, { stepRun: stepRow!, status: 'cancelled', now: this.now() }) }
      return seg()
    }
    // NC25: con đi bước mà cha đã kết thúc (huỷ cha chưa kịp tới con, sập giữa chừng): tự huỷ. Đọc cha KHÔNG khoá.
    if (run.parentRunId && !ENDED_RUN.includes(run.status)) {
      const [up] = await tx.select({ status: schema.workflowRun.status }).from(schema.workflowRun).where(eq(schema.workflowRun.id, run.parentRunId))
      if (!up || ENDED_RUN.includes(up.status)) { await this.cancelLocked(tx, run, after); return seg({ applied: mode.kind === 'wake' }) }
      // Nhánh Song song mà bước Song song của cha đang dừng các nhánh: tự dừng giữa hai bước (bước dở vừa làm xong ở đoạn trước).
      if (run.status === 'running' && (mode.kind === 'walk' || mode.kind === 'advance' || mode.kind === 'redo') && await branchStopping({ tx, master: this.d.master }, run)) {
        await this.cancelLocked(tx, run, after)
        return seg()
      }
    }
    switch (mode.kind) {
      case 'advance': case 'walk': case 'redo': if (run.status !== 'running') return seg(); break
      case 'side': if (run.status !== 'running') return cancelRunning(); if (stepRow!.status !== 'running') return seg(); break
      case 'wake': {
        const flying = this.inFlight.get(mode.stepRunId)
        if (flying) return mode.ev.kind === 'due' || mode.ev.kind === 'skip' ? seg() : seg({ defer: flying, applied: true }) // sự kiện của người (duyệt, link, bot) không được rơi
        if (run.status !== 'waiting' || stepRow!.status !== 'waiting') return seg()
        if (mode.ev.kind === 'skip' && run.mode !== 'test') return seg()
        if (mode.ev.kind === 'due' && stepRow!.dueAt && stepRow!.dueAt.getTime() > this.now().getTime()) return seg() // chưa tới hạn (hoặc hạn đã dời vì đang gọi ngoài)
        // NC25: còn con chờ hồi sinh thì chưa cho handler kết luận (con vừa hồi sinh xong sớm không được làm cha tưởng các con kia đã lỗi hẳn).
        if (mode.ev.kind === 'child_done' && (await pendingRevives(tx, this.d.master, stepRow!)).length) return seg()
        break
      }
      case 'apply':
        // Chỉ áp khi bước còn đúng như lúc commit: còn waiting và hạn đúng bằng hạn đã đặt (không ai chen vào park lại).
        if (mode.resume) { if (run.status !== 'waiting' || stepRow!.status !== 'waiting' || stepRow!.dueAt?.getTime() !== mode.guardDue) return seg() }
        else { if (run.status !== 'running') return cancelRunning(); if (stepRow!.status !== 'running') return seg() }
        break
    }

    // call của resume quá hạn: giữ waiting (hạn đã dời +5 phút), bộ quét sẽ đánh thức thử lại.
    if (mode.kind === 'apply' && mode.resume && mode.produced.timedOut) return seg()

    // Lỗi SQL, thiếu/hỏng khoá space: tạm thời, ném để thử lại sau (không failed vĩnh viễn). Chỉ lỗi dữ liệu (giải mã, parse) mới failed.
    const wf = await getWorkflow(tx, run.workflowId)
    await wfKey(tx, this.d.master, run.spaceId)
    let st: State
    try {
      st = await this.loadState(tx, run, wf, after, budget, mine)
    } catch (e) {
      if (isSqlError(e)) throw e
      console.error(`workflow: dữ liệu lần chạy ${runId} hỏng`, e)
      const msg = 'Không đọc được dữ liệu của lần chạy'
      if (stepRow && (stepRow.status === 'running' || stepRow.status === 'waiting')) {
        await tx.update(schema.workflowStepRun).set({ status: 'failed', errorCode: 'OTHER_ERROR', error: msg, endedAt: this.now(), waitReason: null, dueAt: null }).where(eq(schema.workflowStepRun.id, stepRow.id))
      }
      await this.failRun(tx, { run, wf, after }, msg, { code: 'OTHER_ERROR' })
      return seg({ applied: true })
    }

    if (mode.kind === 'advance' || mode.kind === 'walk') return this.walk(tx, st, seg, false)
    if (mode.kind === 'redo') return this.walk(tx, st, seg, true)

    const step = st.graph.steps.find((x) => x.id === stepRow!.stepId)
    if (!step) {
      await tx.update(schema.workflowStepRun).set({ status: 'failed', errorCode: 'OTHER_ERROR', error: 'Bước không còn trong quy trình', endedAt: this.now(), waitReason: null, dueAt: null }).where(eq(schema.workflowStepRun.id, stepRow!.id))
      await this.failRun(tx, st, 'Bước không còn trong quy trình', { code: 'OTHER_ERROR' })
      return seg({ applied: true })
    }
    // Dòng chờ thử lại tới hạn: chốt dòng cũ, mở dòng mới (không qua handler.resume).
    if (mode.kind === 'wake' && stepRow!.waitReason === 'retry') return this.retryDue(tx, st, step, stepRow!, mode.ev, seg)
    if (mode.kind === 'wake' || (mode.kind === 'apply' && mode.resume)) await setRunStatus(tx, { runId, status: 'running', now: this.now() })

    let outcome: Outcome
    if (mode.kind === 'apply') outcome = await this.applyCall(tx, st, step, stepRow!, mode.produced, mode.pure === true)
    else outcome = await this.exec(tx, st, step, stepRow!, this.resolve(st, step), mode.kind === 'wake' ? mode.ev : null)
    if (outcome === 'stop') return seg({ applied: true })
    if (outcome === 'continue') return seg({ cont: true, applied: true })
    if (mode.kind === 'wake') {
      // resume trả `call`: bước đã được park lại (hạn +5 phút) trong attempt; run về waiting, đánh dấu đang gọi trước khi commit.
      await setRunStatus(tx, { runId, status: 'waiting', now: this.now() })
      this.hold(stepRow!.id, held)
      return seg({ applied: true, call: { stepRunId: stepRow!.id, fn: outcome.call, resume: true, guardDue: outcome.guardDue, effect: sideEffectOf(step) } })
    }
    return seg({ applied: true, call: { stepRunId: stepRow!.id, fn: outcome.call, resume: false, guardDue: null, effect: sideEffectOf(step) } })
  }

  private async lockRunWait(tx: Tx, runId: string): Promise<RunRow | null> {
    const [r] = await tx.select().from(schema.workflowRun).where(eq(schema.workflowRun.id, runId)).for('update')
    return r ?? null
  }

  private resolve(st: State, step: Step): Resolved {
    try {
      return { config: resolveConfig(step, { outputs: st.outputs, runVars: runVarsOf(st.run.id, this.d.svc) }) }
    } catch (e) { return { err: errorOf(e, st.graph, step.kind === 'flow.each') } }
  }

  /**
   * Đi các bước tuần tự tới khi kết thúc, chờ, lỗi, hoặc gặp bước SIDE_EFFECT / `call` (commit riêng).
   * `redo`: chạy lại bước lỗi cuối (attempt + 1), dùng một lần ở vòng đầu.
   * Lần chạy 'test_step' chỉ chạy đúng bước được thử (các bước trước là dòng skipped mang dữ liệu ghim); xong bước đó là kết thúc, mọi nhánh.
   */
  private async walk(tx: Tx, st: State, seg: (o?: Partial<Omit<Seg, 'after'>>) => Seg, redo0: boolean): Promise<Seg> {
    let redo = redo0
    for (;;) {
      const [last] = await tx.select().from(schema.workflowStepRun).where(eq(schema.workflowStepRun.runId, st.run.id)).orderBy(desc(schema.workflowStepRun.seq)).limit(1)
      let step: Step | null
      let attempt = 1
      let retryLeft: number | undefined
      // NC25: hồi sinh con bị dừng: bước dở ('cancelled') chạy lại ở dòng mới như bước lỗi.
      if (last && (last.status === 'failed' || last.status === 'cancelled') && redo) {
        step = st.graph.steps.find((x) => x.id === last.stepId) ?? null
        if (!step) { await this.failRun(tx, st, 'Bước không còn trong quy trình', { code: 'OTHER_ERROR' }); return seg() }
        attempt = last.attempt + 1
        // Đi lại từ khôi phục/xếp hàng: lượt thử lại tiếp tục từ dòng trước (trừ 1). Chạy lại tay đã xoá retry_left của dòng trước (retry()).
        if (last.retryLeft !== null) retryLeft = Math.max(last.retryLeft - 1, 0)
      } else if (st.run.trigger === 'test_step') {
        if (last?.status === 'succeeded') { await this.succeedRun(tx, st); return seg() }
        if (last && last.status !== 'skipped') return seg()
        step = st.graph.steps.find((x) => x.id === st.run.testedStepId) ?? null
        if (!step) { await this.failRun(tx, st, 'Bước cần thử không còn trong quy trình', { code: 'OTHER_ERROR' }); return seg() }
      } else if (!last) {
        // NC25: nhánh bắt đầu ở bước đầu của nhánh, không qua kích hoạt.
        step = st.run.entryStepId ? st.graph.steps.find((x) => x.id === st.run.entryStepId) ?? null : triggerOf(st.graph)
        if (!step) { await this.failRun(tx, st, st.run.entryStepId ? 'Bước đầu của nhánh không còn trong quy trình' : 'Quy trình không có bước kích hoạt', { code: 'OTHER_ERROR' }); return seg() }
      } else if (last.status === 'succeeded') {
        // NC25: Trả kết quả xong là lần chạy xong (không có cổng); nhánh dừng trước bước gộp (stop_step_id).
        if (st.graph.steps.find((x) => x.id === last.stepId)?.kind === 'flow.return') { await this.succeedRun(tx, st); return seg() }
        // NC25: Song song xong mọi nhánh (cổng nội bộ): bước kế là Gộp của vùng; không có Gộp thì lần chạy xong.
        if (last.port === JOIN_PORT) {
          const joinId = regionsOf(st.graph).regions.find((r) => r.parallelId === last.stepId)?.joinId
          step = joinId ? st.graph.steps.find((x) => x.id === joinId) ?? null : null
        } else step = nextStep(st.graph, last.stepId, last.port ?? 'next')
        if (!step || (st.run.stopStepId !== null && step.id === st.run.stopStepId)) { await this.succeedRun(tx, st); return seg() }
      } else return seg() // đang chạy/chờ (người khác lo) hoặc đã lỗi/huỷ
      redo = false

      if (st.budget.left-- <= 0) { await this.failRun(tx, st, `Lần chạy vượt quá ${MAX_STEPS_PER_PASS} bước trong một lượt`, { code: 'OTHER_ERROR' }); return seg() }

      const { sr, resolved } = await this.openRow(tx, st, step, attempt, retryLeft)
      if (sideEffectOf(step) && !resolved.err) return seg({ side: sr.id }) // commit 'running' trước khi làm thật
      const outcome = await this.exec(tx, st, step, sr, resolved, null)
      if (outcome === 'stop') return seg()
      if (outcome !== 'continue') return seg({ call: { stepRunId: sr.id, fn: outcome.call, resume: false, guardDue: null, effect: sideEffectOf(step) } })
    }
  }

  /**
   * Mở dòng mới của bước: giải biến, ghi đầu vào (quá 64 KB thì ghi null và lỗi INVALID_VALUE), đăng ký trước commit để recover không đụng.
   * `resolved.err` có thì bước lỗi ngay (không chạy handler). `retryLeft`: lượt thử lại còn lại của dòng (null nếu không truyền).
   */
  private async openRow(tx: Tx, st: State, step: Step, attempt: number, retryLeft?: number): Promise<{ sr: StepRunRow; resolved: Resolved }> {
    const resolved = this.resolve(st, step)
    let sr: StepRunRow
    let err = resolved.err
    try {
      sr = await insertStepRun(tx, this.d.master, { run: st.run, stepId: step.id, attempt, input: resolved.config ?? null, retryLeft })
    } catch (e) {
      if (!isLimit(e)) throw e
      sr = await insertStepRun(tx, this.d.master, { run: st.run, stepId: step.id, attempt, input: null, retryLeft })
      err = { error: { code: 'INVALID_VALUE', message: TOO_BIG } }
    }
    st.mine.add(sr.id); this.live.add(sr.id) // đăng ký trước commit: recover không được đụng bước đang làm
    return { sr, resolved: err ? { err } : resolved }
  }

  /**
   * Thử lại tới hạn (wake 'due' của dòng wait_reason 'retry'). Người gọi đã khoá lần chạy, nên hai wake song song chỉ một cái qua (cái sau thấy dòng đã failed).
   * Chốt dòng cũ failed (giữ mã và lời lỗi lúc đó), mở dòng attempt + 1 với một lượt ít hơn, giải biến lại, rồi đi như bước mới:
   * bước có tác dụng commit 'running' trước (sập giữa chừng thì khôi phục báo INTERRUPTED, không làm lại). Kiểm duyệt (nếu có) chạy lại như mọi lần chạy bước.
   */
  private async retryDue(tx: Tx, st: State, step: Step, sr: StepRunRow, ev: WakeEvent, seg: (o?: Partial<Omit<Seg, 'after'>>) => Seg): Promise<Seg> {
    if (ev.kind !== 'due') return seg() // bỏ qua chờ, bot, duyệt… không áp cho dòng thử lại
    await finishStepRun(tx, this.d.master, { stepRun: sr, status: 'failed', errorCode: sr.errorCode, error: sr.error, now: this.now() })
    await setRunStatus(tx, { runId: st.run.id, status: 'running', now: this.now() })
    const { sr: nr, resolved } = await this.openRow(tx, st, step, sr.attempt + 1, Math.max((sr.retryLeft ?? 1) - 1, 0))
    if (sideEffectOf(step) && !resolved.err) return seg({ applied: true, side: nr.id })
    const outcome = await this.exec(tx, st, step, nr, resolved, null)
    if (outcome === 'stop') return seg({ applied: true })
    if (outcome === 'continue') return seg({ applied: true, cont: true })
    return seg({ applied: true, call: { stepRunId: nr.id, fn: outcome.call, resume: false, guardDue: null, effect: sideEffectOf(step) } })
  }

  private async succeedRun(tx: Tx, st: State): Promise<void> {
    await setRunStatus(tx, { runId: st.run.id, status: 'succeeded', now: this.now() })
    st.after.push(async () => { this.emitSettled(st.run.id) })
    // NC25: con không đụng fail_streak/thông báo của workflow con; sau commit báo cha.
    // Cha kết thúc mà còn con sống (handler kết luận sớm): huỷ con sau commit, không đợi huỷ bù.
    st.after.push(() => this.cancelChildren(st.run.id))
    if (st.run.parentRunId) { st.after.push(async () => { this.notifyParent(st.run) }); return }
    if (st.run.mode !== 'real') return
    await tx.update(schema.workflow).set({ failStreak: 0 }).where(eq(schema.workflow.id, st.wf.id))
    // Xong thì đóng thông báo lỗi, không phụ thuộc chuỗi đã về 0 từ trước (lần chạy khác có thể đã đặt lại): khớp đúng khoá, chuỗi lỗi sau sẽ mở lại.
    try {
      await sp(tx, async (x) => {
        await resolveNotificationExact(x, { orgId: st.wf.orgId, dedupeKey: `workflow-failing:${st.wf.id}`, now: this.now() })
        await resolveNotifications(x, { orgId: st.wf.orgId, dedupeKeyPrefix: `workflow-fail:${st.wf.id}:`, now: this.now() })
      })
    } catch (e) { console.error('workflow: không đóng được thông báo lỗi liên tiếp', e) }
  }

  /** Ngữ cảnh của handler, gắn vào giao dịch (savepoint) của lượt chạy. `touch` gom việc với lần chạy con của lượt này (ghi state, việc sau commit). */
  private ctxFor(st: State, step: Step, sr: StepRunRow, config: unknown, stepAfter: Pending, touch: KidsTouch = newTouch()): (tx: Tx) => StepCtx {
    const now = this.now()
    const base = {
      master: this.d.master, now, run: st.run, workflow: st.wf, graph: st.graph, step, stepRun: sr, config, input: st.input,
      outputs: st.outputs, runVars: runVarsOf(st.run.id, this.d.svc), svc: this.d.svc, afterCommit: (fn: () => Promise<void>) => { stepAfter.push(fn) },
    }
    return (tx) => ({ ...base, tx, children: childApi({ tx, master: this.d.master, now, run: st.run, stepRun: sr, touch }) })
  }

  /**
   * NC25: huỷ cả lô con còn giữ (`held`, đang queued, chưa chạy bước nào) của lần chạy (chỉ trong `ids` và bước `stepId` nếu có). Không khoá cha;
   * chỉ ghi dòng con. Con vừa được nhả (held=false) thì không khớp, người gọi huỷ nó như thường. Trả id đã huỷ.
   */
  private async dropHeld(runId: string, o: { stepId?: string; ids?: string[] } = {}): Promise<Set<string>> {
    const R = schema.workflowRun
    if (o.ids && !o.ids.length) return new Set()
    const rows = await this.d.db.update(R).set({ status: 'cancelled', endedAt: this.now() })
      .where(and(eq(R.parentRunId, runId), o.stepId ? eq(R.parentStepId, o.stepId) : undefined, o.ids ? inArray(R.id, o.ids) : undefined, eq(R.held, true), eq(R.status, 'queued')))
      .returning({ id: R.id })
    return new Set(rows.map((r) => r.id))
  }

  /** NC25: nhả con đang giữ của bước (held=false), chỉ con còn queued. Lặp lại an toàn. Không khoá cha. Tiêm lại được trong test (giả lập sập trước khi nhả). */
  private async releaseKids(runId: string, stepId: string, ids: string[]): Promise<void> {
    const R = schema.workflowRun
    await this.d.db.update(R).set({ held: false })
      .where(and(inArray(R.id, ids), eq(R.parentRunId, runId), eq(R.parentStepId, stepId), eq(R.held, true), eq(R.status, 'queued')))
  }

  /** Việc sau commit của lượt chạy handler với lần chạy con: xếp hàng con mới, nhả con giữ, dừng con, hồi sinh con rồi đánh thức lại bước. */
  private kidsAfter(st: State, sr: StepRunRow, touch: KidsTouch): Pending {
    const out: Pending = []
    const release = [...new Set(touch.release)]
    if (touch.spawned || release.length) {
      out.push(async () => {
        // Nhả hỏng (sập, SQL): con vẫn giữ; handler nhả lại ở lần đánh thức sau (bộ quét đánh thức bước chỉ còn con giữ).
        if (release.length) { try { await this.releaseKids(st.run.id, sr.stepId, release) } catch (e) { console.error(`workflow: nhả con của ${st.run.id} lỗi`, e) } }
        if (!this.d.closing?.aborted) this.track(this.promoteSpace(st.run.spaceId), `xếp hàng con của ${st.run.id}`)
      })
    }
    if (touch.stop.length) {
      const ids = [...new Set(touch.stop)]
      out.push(async () => {
        this.track((async () => {
          // Con giữ: huỷ cả lô (không qua từng giao dịch, không đánh thức cha từng con); rồi đánh thức bước một lần. Con khác huỷ từng con.
          let dropped = new Set<string>()
          try { dropped = await this.dropHeld(st.run.id, { stepId: sr.stepId, ids }) } catch (e) { console.error(`workflow: huỷ con giữ của ${st.run.id} lỗi`, e) }
          for (const id of ids) {
            if (dropped.has(id)) continue
            try { await this.cancel(id, null, { internal: true, drain: touch.drain.includes(id) }) } catch (e) { console.error(`workflow: dừng lần chạy con ${id} lỗi`, e) }
          }
          if (dropped.size) await this.wake(sr.id, { kind: 'child_done' })
        })(), `dừng con của ${st.run.id}`)
      })
    }
    if (touch.revive.length) { const list = touch.revive; out.push(async () => { this.track(this.reviveAll(sr.id, list), `hồi sinh con của ${st.run.id}`) }) }
    return out
  }

  /** Chạy run/resume của bước. */
  private async exec(tx: Tx, st: State, step: Step, sr: StepRunRow, resolved: Resolved, ev: WakeEvent | null): Promise<Outcome> {
    if (resolved.err) return this.failStep(tx, st, step, sr, resolved.err.error)
    const handler = this.handlers[step.kind as StepKind]
    if (!handler) return this.failStep(tx, st, step, sr, { code: 'OTHER_ERROR', message: 'Loại bước này chưa được hỗ trợ' })
    const stepAfter: Pending = []
    const touch = newTouch()
    const ctx = this.ctxFor(st, step, sr, resolved.config, stepAfter, touch)
    const produce = async (x: Tx): Promise<StepResult> => {
      if (!ev) return handler.run(ctx(x))
      if (!handler.resume) return { error: { code: 'OTHER_ERROR', message: 'Bước này không thể tiếp tục sau khi chờ' } }
      return handler.resume(ctx(x), ev)
    }
    return this.attempt(tx, st, step, sr, produce, stepAfter, ev ? new Date(this.now().getTime() + CALL_GUARD_MS) : null, false, touch)
  }

  /** Áp hàm do `call` trả về (hoặc lỗi của `call`). */
  private async applyCall(tx: Tx, st: State, step: Step, sr: StepRunRow, produced: Produced, pure = false): Promise<Outcome> {
    if (produced.err) return this.failStep(tx, st, step, sr, produced.err.error)
    if (produced.timedOut) {
      const effect = sideEffectOf(step)
      return this.failStep(tx, st, step, sr, effect
        ? { code: 'INTERRUPTED', message: 'Bị gián đoạn: việc gọi ra ngoài quá 120 giây, chưa rõ đã làm xong chưa. Xem rồi chạy lại nếu cần' }
        : { code: 'OTHER_ERROR', message: 'Việc gọi ra ngoài quá 120 giây nên bước bị dừng', retryable: true }) // bước chỉ đọc: thử lại được
    }
    const resolved = this.resolve(st, step)
    if (resolved.err) return this.failStep(tx, st, step, sr, resolved.err.error)
    const stepAfter: Pending = []
    const touch = newTouch()
    const ctx = this.ctxFor(st, step, sr, resolved.config, stepAfter, touch)
    const apply = produced.apply
    const produce = async (x: Tx): Promise<StepResult> => {
      const r = await apply(ctx(x))
      if (r && typeof r === 'object' && 'call' in r) throw new WorkflowError('INVALID', 'Bước trả kết quả không hợp lệ')
      return r
    }
    return this.attempt(tx, st, step, sr, produce, stepAfter, null, !pure, touch)
  }

  /**
   * Chạy handler VÀ ghi kết quả (finish/park) trong cùng một savepoint: ghi hỏng thì việc handler đã làm trong giao dịch cũng rollback,
   * rồi bước thành lỗi. Kết quả không hợp lệ, đầu ra không chuyển được sang JSON, quá 64 KB: đều thành lỗi bước.
   */
  private async attempt(tx: Tx, st: State, step: Step, sr: StepRunRow, produce: (x: Tx) => Promise<StepResult>, stepAfter: Pending, callGuard: Date | null, applying = false, touch: KidsTouch = newTouch()): Promise<Outcome> {
    const master = this.d.master
    const now = this.now()
    let result: StepResult
    try {
      result = await sp(tx, async (x) => {
        const r = await produce(x)
        if (!r || typeof r !== 'object') throw new WorkflowError('INVALID', 'Bước trả kết quả không hợp lệ')
        if ('port' in r) {
          const output = jsonOf(r.output)
          await finishStepRun(x, master, { stepRun: sr, status: 'succeeded', port: r.port, output, now })
          return { port: r.port, output }
        }
        if ('wait' in r) {
          let state = r.wait.state === undefined ? undefined : jsonOf(r.wait.state)
          // Giải mã state cũ một lần (chỉ khi có).
          const cur = sr.state === null ? null : await readStepState(x, master, sr).catch(() => null)
          // NC25: phần `__kids` (số con đã tạo, con chờ hồi sinh) đi cùng state của handler: mới đổi ở lượt này, hoặc giữ lại khi handler ghi state mới.
          let kids = await settleTouch(x, master, { run: st.run, stepRun: sr, touch })
          if (!kids && state !== undefined) kids = kidsOf(cur)
          if (kids) state = withKids(state !== undefined ? state : cur, kids)
          await parkStepRun(x, master, { stepRun: sr, reason: r.wait.reason, dueAt: r.wait.dueAt, state, botRunId: r.wait.botRunId })
          await setRunStatus(x, { runId: st.run.id, status: 'waiting', now })
          return r
        }
        if ('call' in r && typeof r.call === 'function') {
          // Ghi state (nếu có) cùng lúc với việc dời hạn (resume), để handler lưu sự kiện/hạn gốc trước khi gọi ngoài.
          const state = r.state === undefined ? undefined : jsonOf(r.state)
          if (callGuard) await parkStepRun(x, master, { stepRun: sr, reason: sr.waitReason as WaitReason, dueAt: callGuard, state })
          else if (state !== undefined) await writeStepState(x, master, sr, state)
          return r
        }
        if ('error' in r && r.error && typeof r.error === 'object') return r
        throw new WorkflowError('INVALID', 'Bước trả kết quả không hợp lệ')
      })
    } catch (e) {
      // SQL tạm thời ở đường chạy handler: savepoint đã hoàn tác nên chưa làm gì, thử lại được. Đường áp kết quả của bước có tác dụng thì việc ngoài đã làm: không.
      if (!isLimit(e) && transientSql(e) && !(applying && sideEffectOf(step))) result = { error: { code: 'TRANSIENT', message: 'Cơ sở dữ liệu đang bận, bước chưa làm xong', retryable: true } }
      else if (applying && sideEffectOf(step)) {
        // Việc ngoài đã làm nhưng ghi kết quả hỏng (quá lớn, không sang JSON được...): không biết đã xong hay chưa, không phải lỗi thường.
        console.error('workflow: ghi kết quả của bước có tác dụng bị hỏng', e)
        result = { error: { code: 'INTERRUPTED', message: 'Bị gián đoạn: đã gọi ra ngoài nhưng ghi kết quả bị hỏng, chưa rõ đã làm xong chưa. Xem rồi chạy lại nếu cần' } }
      } else result = isLimit(e) ? { error: { code: 'OTHER_ERROR', message: TOO_BIG } } : errorOf(e, st.graph, step.kind === 'flow.each')
    }
    if (!('error' in result)) stepAfter.push(...this.kidsAfter(st, sr, touch))
    // Bước lỗi: việc của handler trong giao dịch đã hoàn tác (không con mới), nhưng lệnh dừng con vẫn phải làm.
    else if (touch.stop.length) st.after.push(...this.kidsAfter(st, sr, { ...newTouch(), stop: touch.stop, drain: touch.drain }))
    if ('port' in result) { st.outputs.set(step.id, result.output); st.after.push(...stepAfter); return 'continue' }
    if ('wait' in result) { st.after.push(...stepAfter); return 'stop' }
    if ('call' in result) { st.after.push(...stepAfter); return { call: result.call, guardDue: callGuard ? callGuard.getTime() : null } }
    return this.failStep(tx, st, step, sr, result.error)
  }

  /** Lỗi của bước: đi cổng `error` nếu đã nối, không thì bước và lần chạy failed. */
  private async failStep(tx: Tx, st: State, step: Step, sr: StepRunRow, err0: { code: StepErrorCode; message: string; output?: unknown; retryable?: boolean }): Promise<'continue' | 'stop'> {
    const master = this.d.master
    const now = this.now()
    // Thử lại chỉ khi handler nói chắc chắn chưa làm (retryable), lần chạy thật, bước không tắt, và loại bước thuộc nhóm thử lại được.
    const retryable = err0.retryable === true && st.run.mode === 'real' && step.retry !== false && canRetry(step.kind as StepKind)
    const left = Math.min(sr.retryLeft ?? RETRIES, RETRIES)
    // NUL làm Postgres từ chối cột text; lời lỗi dài làm phình lịch sử. Lỗi tạm thời không có mã riêng thì TRANSIENT.
    const base = String(err0.message ?? '').replaceAll('\0', '')
    const spent = retryable && sr.retryLeft === 0 ? ` (đã thử lại ${RETRIES} lần)` : ''
    const err = { ...err0, code: retryable && err0.code === 'OTHER_ERROR' ? 'TRANSIENT' as const : err0.code, message: base.slice(0, MAX_ERROR_CHARS - spent.length) + spent }
    if (retryable && left > 0) {
      try {
        await sp(tx, async (x) => {
          await parkStepRun(x, master, { stepRun: sr, reason: 'retry', dueAt: new Date(now.getTime() + RETRY_DELAYS_MS[RETRIES - left]!), retryLeft: left, errorCode: err.code, error: err.message })
          await setRunStatus(x, { runId: st.run.id, status: 'waiting', now })
        })
        return 'stop'
      } catch (e) { console.error('workflow: không ghi được lịch thử lại, bước thành lỗi', e) }
    }
    if (hasErrorPort(step.kind as StepKind) && st.graph.edges.some((e) => e.from === step.id && e.port === 'error')) {
      const output = { ...(err.output && typeof err.output === 'object' && !Array.isArray(err.output) ? err.output as Record<string, unknown> : {}), error_code: err.code, error: err.message }
      try {
        await sp(tx, (x) => finishStepRun(x, master, { stepRun: sr, status: 'succeeded', port: 'error', output, now }))
        st.outputs.set(step.id, output)
        return 'continue'
      } catch (e) { console.error('workflow: không ghi được đầu ra cổng lỗi, chuyển bước thành lỗi', e) }
    }
    try {
      await sp(tx, (x) => finishStepRun(x, master, { stepRun: sr, status: 'failed', errorCode: err.code, error: err.message, output: err.output === undefined ? undefined : jsonOf(err.output), now }))
    } catch {
      await finishStepRun(tx, master, { stepRun: sr, status: 'failed', errorCode: err.code, error: err.message, now })
    }
    await this.failRun(tx, st, err.message, { stepName: step.name, code: err.code })
    return 'stop'
  }

  /** `at`: mã lỗi và (nếu biết) tên bước làm hỏng lần chạy. Không có lời lỗi: lời lỗi có thể chứa dữ liệu khách. */
  private async failRun(tx: Tx, st: EndState, message: string, at?: FailAt): Promise<void> {
    await setRunStatus(tx, { runId: st.run.id, status: 'failed', error: message, now: this.now() })
    st.after.push(async () => { this.emitSettled(st.run.id) })
    st.after.push(() => this.cancelChildren(st.run.id))
    // NC25: con lỗi không tự báo, không cộng fail_streak (cha báo một tin); sau commit báo cha.
    if (st.run.parentRunId) { st.after.push(async () => { this.notifyParent(st.run) }); return }
    if (st.run.mode !== 'real') return
    const [w] = await tx.update(schema.workflow).set({ failStreak: sql`${schema.workflow.failStreak} + 1` }).where(eq(schema.workflow.id, st.wf.id)).returning({ n: schema.workflow.failStreak, alert: schema.workflow.alert })
    try {
      await sp(tx, (x) => this.alertFailure(x, st, w?.n ?? 0, w?.alert ?? null, at))
    } catch (e) { console.error('workflow: không gửi được thông báo lỗi', e) }
  }

  /** Báo lỗi theo cấu hình `alert` (rỗng = first). Gửi cho người chạy và người được chọn, chỉ ai còn trong space lúc này. */
  private async alertFailure(tx: Tx, st: EndState, streak: number, alert: Alert | null, at?: FailAt): Promise<void> {
    const mode = alert?.mode ?? 'first'
    if (mode === 'off') return
    if (mode === 'first' && streak !== 1 && streak !== FAIL_STREAK_NOTIFY) return
    const want = [...new Set([...(st.run.runAs ? [st.run.runAs] : []), ...(alert?.userIds ?? [])])]
    if (!want.length) return
    const members = await tx.select({ u: schema.spaceMember.userId }).from(schema.spaceMember).where(and(eq(schema.spaceMember.spaceId, st.run.spaceId), inArray(schema.spaceMember.userId, want)))
    const userIds = members.map((m) => m.u)
    if (!userIds.length) return
    const now = this.now()
    const where = at ? (at.stepName ? ` Bước "${at.stepName}" lỗi, mã ${at.code}.` : ` Mã lỗi ${at.code}.`) : ''
    const base = { orgId: st.wf.orgId, userIds, type: 'workflow.failing' as const, link: `/app/workflow/${st.wf.id}`, now }
    if (mode === 'first') {
      const dedupeKey = `workflow-failing:${st.wf.id}`
      // Luôn đóng khoá cũ trước: tin lần 1 hay lần trước chưa ai đóng vẫn phải hiện lại với nội dung mới.
      await resolveNotificationExact(tx, { orgId: st.wf.orgId, dedupeKey, now })
      await this.d.svc.notify(tx, {
        ...base, dedupeKey,
        title: streak === 1 ? `Quy trình "${st.wf.name}" vừa lỗi` : `Quy trình "${st.wf.name}" lỗi liên tiếp`,
        body: `${streak === 1 ? 'Lần chạy vừa rồi bị lỗi.' : `Đã lỗi ${streak} lần chạy liên tiếp.`}${where} Mở lịch sử chạy để xem nguyên nhân.`,
      })
      return
    }
    // every: tối đa một tin mỗi ô 10 phút (đã có dòng của ô này, kể cả đã đóng, thì thôi).
    const prefix = `workflow-fail:${st.wf.id}:`
    const bucket = Math.floor(now.getTime() / ALERT_BUCKET_MS)
    const [dup] = await tx.select({ id: schema.notification.id }).from(schema.notification)
      .where(and(eq(schema.notification.orgId, st.wf.orgId), eq(schema.notification.dedupeKey, `${prefix}${bucket}`))).limit(1)
    if (dup) return
    // Gộp số lần chỉ khi có tin ở đúng ô liền trước; không thì đây là tin đầu của chuỗi báo.
    const [last] = await tx.select({ at: schema.notification.createdAt }).from(schema.notification)
      .where(and(eq(schema.notification.orgId, st.wf.orgId), eq(schema.notification.dedupeKey, `${prefix}${bucket - 1}`))).orderBy(desc(schema.notification.createdAt)).limit(1)
    let n = 1
    if (last) {
      const [cnt] = await tx.select({ n: count() }).from(schema.workflowRun)
        .where(and(eq(schema.workflowRun.workflowId, st.wf.id), eq(schema.workflowRun.mode, 'real'), eq(schema.workflowRun.status, 'failed'), isNull(schema.workflowRun.parentRunId), gt(schema.workflowRun.endedAt, last.at)))
      n = cnt?.n ?? 1
    }
    await this.d.svc.notify(tx, {
      ...base, dedupeKey: `${prefix}${bucket}`,
      title: `Quy trình "${st.wf.name}" bị lỗi`,
      body: `${n > 1 ? `Đã lỗi ${n} lần kể từ lần báo trước.` : 'Lần chạy vừa rồi bị lỗi.'}${where} Mở lịch sử chạy để xem nguyên nhân.`,
    })
  }
}
