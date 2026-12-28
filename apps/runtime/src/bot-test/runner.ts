import { and, eq, inArray, sql } from 'drizzle-orm'
import { BOT_TEST_LIMITS, type BotSpec } from '@aris/contracts'
import { createTestThread, finishTestRun, getBotVersion, listTestCases, readTestRunCandidate, runBotOutput, saveTestResult, schema, type Db, type TestCaseView } from '@aris/db'
import { personSession, type SessionKey } from '../session-key.ts'
import type { Supervisor } from '../supervisor.ts'
import { budgetBlocks } from '../usage.ts'
import { grade, type AskDeps } from './grade.ts'
import type { TestSessions } from './spec-source.ts'

type Body = { name: string; description: string; body: string }
type Side = 'candidate' | 'baseline'
type Job = { c: TestCaseView; side: Side }
type Live = { runId: string; /** Bot của lần chạy (tra ngay lúc start). */ botP: Promise<string | undefined>; abort: AbortController; keys: Set<SessionKey>; botId?: string; /** Xong hẳn (kể cả đóng phiên và dọn thread). */ done: Promise<void>; /** Lượt thử (kể cả lời gọi chấm ghi theo các lượt này) để cộng chi phí. */ runIds: string[] }

/**
 * Chạy bộ câu thử (NC16): mỗi câu × mỗi phía (ứng viên, bản nền) trong một phiên thử mới (thread loại 'test', ép Hỏi, tự từ chối tool cần duyệt),
 * chấm cụm chữ và tiêu chí, lưu từng kết quả. Dừng khi người dùng dừng, bị thay bằng lần chạy mới, hoặc chạm trần chi tiêu; kết quả đã có được giữ.
 * `db` là db hệ thống (R5); API đã kiểm quyền.
 */
/**
 * Khởi động lại runtime: lần chạy còn `running` không còn ai chạy, đánh dấu hỏng (lý do 'restart'); xoá thread thử của bộ câu thử (purpose 'run') còn sót.
 * Thread của nháp (purpose 'draft') giữ nguyên.
 */
export async function recoverBotTestRuns(db: Db): Promise<{ runs: number; threads: number }> {
  const runs = await db.update(schema.botTestRun).set({ status: 'failed', stopReason: 'restart', finishedAt: new Date() }).where(eq(schema.botTestRun.status, 'running')).returning({ id: schema.botTestRun.id })
  const left = await db.select({ id: schema.botTestThread.threadId }).from(schema.botTestThread).where(eq(schema.botTestThread.purpose, 'run'))
  if (left.length) await db.delete(schema.thread).where(inArray(schema.thread.id, left.map((x) => x.id)))
  return { runs: runs.length, threads: left.length }
}

export class BotTestRunner {
  private live = new Map<string, Live>()
  constructor(private o: { db: Db; master: Buffer; supervisor: Pick<Supervisor, 'prompt' | 'cancel' | 'dropQueue' | 'closeSession'>; tests: Pick<TestSessions, 'drop'>; ask: AskDeps; caseTimeoutMs?: number; pollMs?: number }) {}

  /** Bắt đầu ở nền (trả ngay). Lần chạy không còn `running` hay đang chạy rồi thì bỏ qua. */
  start(runId: string): void {
    if (this.live.has(runId)) return
    // Chụp các lần chạy trước ngay lúc này (đồng bộ, trước mọi await): lần mới chỉ chờ lần cũ, không bao giờ ngược lại.
    const before = [...this.live.values()]
    const botP = this.o.db.select({ botId: schema.botTestRun.botId }).from(schema.botTestRun).where(eq(schema.botTestRun.id, runId)).then((r) => r[0]?.botId)
    botP.catch(() => {}) // lỗi vẫn lan ra ở supersede của chính lần này (đánh dấu failed); không để unhandled rejection
    const live: Live = { runId, botP, abort: new AbortController(), keys: new Set(), runIds: [], done: Promise.resolve() }
    this.live.set(runId, live)
    live.done = (async () => { await this.supersede(live, before); await this.execute(runId, live) })()
      .catch(async (e: unknown) => {
        // Một việc ném lỗi: dừng các việc còn lại và huỷ phiên đang chạy trước khi đánh dấu hỏng.
        live.abort.abort()
        await Promise.all([...live.keys].map((k) => this.o.supervisor.cancel(k, { stop: true }).catch(() => {})))
        await this.saveCost(runId, live).catch(() => {})
        await finishTestRun(this.o.db, { runId, status: 'failed', stopReason: String(e instanceof Error ? e.message : e).slice(0, 200) }).catch(() => {})
      })
      .finally(() => this.live.delete(runId))
  }

  /**
   * Lần chạy cũ của cùng bot (đã bị thay hay dừng trong DB) có thể còn đang đóng phiên: huỷ và chờ nó đóng hẳn trước khi lần mới mở phiên,
   * để không vượt số phiên thử đồng thời. Chỉ chờ lần không còn `running`, nên hai lần không chờ nhau.
   */
  private async supersede(live: Live, before: Live[]): Promise<void> {
    const botId = await live.botP
    if (!botId) return
    live.botId = botId
    const olds: Live[] = []
    for (const l of before) if ((await l.botP.catch(() => undefined)) === botId && !(await this.isRunning(l.runId))) olds.push(l)
    for (const l of olds) {
      l.abort.abort()
      await Promise.all([...l.keys].map((k) => this.o.supervisor.cancel(k, { stop: true }).catch(() => {})))
    }
    await Promise.all(olds.map((l) => l.done))
  }

  /** Đánh dấu dừng (người dùng), huỷ các phiên đang chạy của lần đó. Lần chạy đã xong thì không đổi gì. */
  async stop(runId: string): Promise<void> {
    await finishTestRun(this.o.db, { runId, status: 'stopped', stopReason: 'user' })
    const live = this.live.get(runId)
    if (!live) return
    live.abort.abort()
    await Promise.all([...live.keys].map((k) => this.o.supervisor.cancel(k, { stop: true }).catch(() => {})))
  }

  private async isRunning(runId: string): Promise<boolean> {
    const [r] = await this.o.db.select({ status: schema.botTestRun.status }).from(schema.botTestRun).where(eq(schema.botTestRun.id, runId))
    return r?.status === 'running'
  }

  private async execute(runId: string, live: Live): Promise<void> {
    const { db, master } = this.o
    const [run] = await db.select().from(schema.botTestRun).where(eq(schema.botTestRun.id, runId))
    if (!run || run.status !== 'running') return
    const [bot] = await db.select().from(schema.bot).where(eq(schema.bot.id, run.botId))
    if (!bot || bot.archivedAt || bot.deletedAt) { await finishTestRun(db, { runId, status: 'failed', stopReason: 'Không có bot' }); return }
    const cand = await readTestRunCandidate(db, master, runId)
    const base = await getBotVersion(db, master, { botId: run.botId, version: run.baselineVersion })
    if (!cand || !base) { await finishTestRun(db, { runId, status: 'failed', stopReason: 'Không đọc được bản chạy thử' }); return }
    const sides: Record<Side, { spec: BotSpec; skills: Record<string, Body> } | null> = {
      candidate: cand,
      // Ứng viên là chính bản nền: chỉ chạy một phía.
      baseline: run.candidateKind === 'version' && run.candidateVersion === run.baselineVersion ? null : { spec: base.spec, skills: base.bodies },
    }
    const userId = run.by.startsWith('user:') ? run.by.slice(5) : bot.ownerId
    const jobs: Job[] = []
    for (const c of await listTestCases(db, master, run.botId)) for (const side of ['candidate', 'baseline'] as const) if (sides[side]) jobs.push({ c, side })

    const runIds = live.runIds
    let stopReason: string | null = null
    const halt = (why: string) => { stopReason ??= why; live.abort.abort() }
    const worker = async () => {
      for (;;) {
        const job = jobs.shift()
        if (!job || live.abort.signal.aborted) return
        // Dừng, thay bằng lần chạy mới hay lỗi nơi khác: không chạy tiếp.
        if (!(await this.isRunning(runId))) { live.abort.abort(); return }
        await this.runJob(job, { runId, bot, userId, side: sides[job.side]!, live, runIds, halt })
      }
    }
    try { await Promise.all(Array.from({ length: BOT_TEST_LIMITS.parallel }, worker)) } finally { await this.saveCost(runId, live) }
    if (stopReason) await finishTestRun(db, { runId, status: 'stopped', stopReason })
    else if (!live.abort.signal.aborted) await finishTestRun(db, { runId, status: 'done' })
  }

  /** Chi phí: mọi lượt thử và lời gọi chấm của lần này (ghi cả khi lần chạy đã dừng hay hỏng). Sổ usage_record không mất khi thread thử bị xoá. */
  private async saveCost(runId: string, live: Live): Promise<void> {
    if (!live.runIds.length) return
    const { db } = this.o
    const [u] = await db.select({ micros: sql<number>`coalesce(round(sum(${schema.usageRecord.costUsd}) * 1000000), 0)::float8` }).from(schema.usageRecord).where(inArray(schema.usageRecord.runId, live.runIds))
    await db.update(schema.botTestRun).set({ costMicros: Math.round(u?.micros ?? 0) }).where(eq(schema.botTestRun.id, runId))
  }

  private async runJob(job: Job, x: { runId: string; bot: typeof schema.bot.$inferSelect; userId: string; side: { spec: BotSpec; skills: Record<string, Body> }; live: Live; runIds: string[]; halt(why: string): void }): Promise<void> {
    const { db, master, supervisor, tests } = this.o
    const head = x.side.spec.models[0]
    const model = head ? `${head.credentialId}/${head.modelId}` : `${x.bot.modelProvider ?? ''}/${x.bot.modelId ?? ''}`
    if (await budgetBlocks(db, { orgId: x.bot.orgId, botId: x.bot.id, model })) { x.halt('budget'); return }
    const threadId = await createTestThread(db, master, { botId: x.bot.id, userId: x.userId, purpose: 'run', runId: x.runId, spec: x.side.spec, skillOverrides: x.side.skills, autoDeny: true })
    const key = personSession(x.bot.id, threadId)
    x.live.keys.add(key)
    let finished = false
    try {
      const [th] = await db.select({ orgId: schema.thread.orgId, spaceId: schema.thread.spaceId }).from(schema.thread).where(eq(schema.thread.id, threadId))
      const [r] = await db.insert(schema.run).values({ orgId: th!.orgId, spaceId: th!.spaceId, threadId, botId: x.bot.id, userId: x.userId, status: 'queued', trigger: 'test', approvalFloor: 'ask' }).returning({ id: schema.run.id })
      const turnId = r!.id
      x.runIds.push(turnId)
      await supervisor.prompt({ botId: key, runId: turnId, text: job.c.message, mode: 'queue' })
      const status = await this.waitEnd(turnId, x.runId, x.live)
      let result: { passed: boolean | null; reasons: string[]; reply: string }
      if (status === 'aborted') {
        await this.closeRun(key, turnId)
        return
      } else if (status === 'timeout') {
        await this.closeRun(key, turnId)
        result = { passed: false, reasons: ['Quá thời gian'], reply: '' }
      } else if (status !== 'completed') {
        const [er] = await db.select({ endReason: schema.run.endReason }).from(schema.run).where(eq(schema.run.id, turnId))
        if (er?.endReason === 'budget_exceeded') { x.halt('budget'); return }
        result = { passed: false, reasons: ['Lượt chạy thử bị lỗi'], reply: '' }
      } else {
        const out = await db.transaction((tx) => runBotOutput(tx, master, turnId))
        const g = await grade(this.o.ask, x.bot, job.c, out.text, turnId)
        result = { ...g, reply: out.text }
      }
      // Dừng hay thay lần chạy trong lúc chấm: không ghi thêm (saveTestResult tự kiểm trạng thái trong cùng giao dịch).
      if (x.live.abort.signal.aborted) return
      finished = status === 'completed' || status === 'failed'
      if (!(await saveTestResult(db, master, { runId: x.runId, caseId: job.c.id, side: job.side, passed: result.passed, reply: result.reply, reasons: result.reasons }))) x.live.abort.abort()
    } finally {
      x.live.keys.delete(key)
      tests.drop(key)
      await supervisor.closeSession(key).catch(() => false)
      // Lượt bị cắt (quá giờ, dừng) còn sự kiện kết thúc đang về từ runner: chờ một nhịp để projector ghi xong trước khi thread biến mất.
      if (!finished) await new Promise((r) => setTimeout(r, 300))
      // Xoá thread thử: cascade bot_test_thread, lượt chạy, tin nhắn.
      await db.delete(schema.thread).where(eq(schema.thread.id, threadId)).catch(() => {})
    }
  }

  /** Quá giờ hay dừng giữa chừng: dừng phiên, bỏ lượt trong hàng, đóng lượt trong DB nếu chưa kết thúc. */
  private async closeRun(key: SessionKey, runId: string): Promise<void> {
    await this.o.supervisor.cancel(key, { stop: true }).catch(() => {})
    this.o.supervisor.dropQueue(key)
    await this.o.db.update(schema.run).set({ status: 'cancelled', endedAt: new Date() }).where(and(eq(schema.run.id, runId), sql`${schema.run.status} not in ('completed','failed','cancelled')`))
  }

  /** Chờ lượt thử xong. Lần chạy bị dừng hay thay bằng lần mới (đổi trong DB) cũng cắt chờ. */
  private async waitEnd(runId: string, testRunId: string, live: Live): Promise<'completed' | 'failed' | 'cancelled' | 'timeout' | 'aborted'> {
    const end = Date.now() + (this.o.caseTimeoutMs ?? BOT_TEST_LIMITS.caseTimeoutMs)
    while (Date.now() < end) {
      if (live.abort.signal.aborted) return 'aborted'
      if (!(await this.isRunning(testRunId))) { live.abort.abort(); return 'aborted' }
      const [r] = await this.o.db.select({ status: schema.run.status }).from(schema.run).where(eq(schema.run.id, runId))
      if (r?.status === 'completed' || r?.status === 'failed' || r?.status === 'cancelled') return r.status
      await new Promise((done) => setTimeout(done, this.o.pollMs ?? 200))
    }
    return 'timeout'
  }
}
