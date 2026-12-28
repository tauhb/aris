// GĐ 4 đợt 2: bộ chạy việc nền. Chọn việc đang xếp hàng theo trần, đóng việc khi lượt kết thúc, dừng khi có dấu xin dừng.
import { and, eq, isNull, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { automationPaused } from '@aris/contracts/automation-paused'
import { ISSUE_WORK_LIMITS, type IssueWorkReason } from '@aris/contracts/issues'
import { sweptPark,
  closeIssueWork, issueWorkBlocker, issueWorkById, issueWorkOfRun, listOpenIssueWork, lockTable, notifyIn, readRunPrompt, requestIssueWorkStop, runLastBotText, schema,
  readIssueSnapshot, TURN_LIMIT_MARK, updateRow, waitingCardsOfRuns, type Db, type IssueWork, type Tx,
} from '@aris/db'
import { EXPIRED_NOTE } from './budget-parking.ts'
import type { BudgetParking } from './budget-parking.ts'
import type { Parking } from './approvals/parking.ts'
import { PARKED_DENIED_NOTE, UNKNOWN_AFTER_APPROVAL } from './approvals/texts.ts'
import { TURN_TIMEOUT_ERROR, type Projector } from './projector.ts'
import { isGroupSession, isGuestSession, personThreadOf, type SessionKey } from './session-key.ts'
import { sessionOfThread } from './session-thread.ts'
import type { PromptInput } from './supervisor.ts'

/** Người bấm tự dừng: đóng như `stopped` nhưng không báo lại chính họ. */
export const SELF_STOPPED = 'self_stopped'
const ACTIVE = new Set(['waiting', 'queued', 'running'])
const ENDED = new Set(['completed', 'failed', 'cancelled'])

/**
 * Dòng "Việc nền đang chạy" trong khối trí nhớ: chỉ phiên chat riêng của chính người giao thấy. Không có việc thì chuỗi rỗng, khối giữ nguyên từng byte.
 */
export async function runningWorkLine(db: Db, master: Buffer, o: { spaceId: string; botId: string; userId: string; session: SessionKey }): Promise<string> {
  if (isGroupSession(o.session) || isGuestSession(o.session)) return ''
  const mine = (await listOpenIssueWork(db, { spaceId: o.spaceId })).filter((x) => x.work.botId === o.botId && x.work.requestedBy === o.userId)
  if (!mine.length) return ''
  const threadId = personThreadOf(o.session)
  if (threadId) {
    const [th] = await db.select({ kind: schema.thread.kind }).from(schema.thread).where(eq(schema.thread.id, threadId))
    if (th?.kind !== 'bot') return ''
  }
  const titles = await Promise.all(mine.map(async (x) => JSON.stringify((await readIssueSnapshot(db, master, x.work.id))?.title ?? '')))
  return `Việc nền đang chạy: ${titles.join(', ')}`
}

interface Outcome { state: 'done' | 'failed' | 'cancelled'; reason: IssueWorkReason | null }

function outcomeOf(w: IssueWork, r: { error: string; endReason: string | null }, status: string): Outcome {
  if (w.stopReason && status !== 'completed') return { state: 'cancelled', reason: w.stopReason === SELF_STOPPED ? 'stopped' : w.stopReason as IssueWorkReason }
  if (status === 'completed') return { state: 'done', reason: r.error.includes(TURN_LIMIT_MARK) ? 'turn_limit' : null }
  if (r.error.includes(TURN_TIMEOUT_ERROR)) return { state: 'done', reason: 'timeout' }
  if (r.error.includes(EXPIRED_NOTE)) return { state: 'failed', reason: 'budget_expired' }
  if (status === 'failed') {
    if (r.endReason === 'budget_exceeded') return { state: 'failed', reason: 'budget_expired' }
    return { state: 'failed', reason: r.error.includes('khởi động lại') || r.error.includes(UNKNOWN_AFTER_APPROVAL) ? 'runtime_lost' : 'error' }
  }
  return { state: 'cancelled', reason: r.error.includes(PARKED_DENIED_NOTE) ? 'denied' : 'stopped' }
}

export class IssueWorkRunner {
  /** Một space chỉ chọn việc ở một chỗ một lúc, không thì hai lần kick cùng vượt trần. */
  private lanes = new Map<string, Promise<void>>()
  /** Tin nhắn thêm của việc chưa gửi đi, theo việc: giữ ở đây để không chạy trước việc. Mất khi khởi động lại, `recover` dựng lại từ run_prompt. */
  private held = new Map<string, PromptInput[]>()
  /** Việc đã nhận chỗ nhưng lời giao hay tin đang giữ còn trên đường sang supervisor: tin mới vẫn phải xếp sau. */
  private sending = new Set<string>()
  /**
   * Chưa gửi việc nào trước khi `recover` xong: lúc khởi động, việc cũ bị đánh lỗi cũng gọi `kick`. Việc gửi ở đó trông y như việc
   * mà tiến trình trước đã gửi rồi mất, nên `recover` sẽ gửi nó lần nữa. `recover` tự gửi mọi việc đang chờ khi xong.
   */
  private recovered = false

  constructor(private o: {
    db: Db; master: Buffer
    projector: Pick<Projector, 'hasLiveSubagents' | 'cancelRun' | 'endParked' | 'failRun'>
    supervisor: () => {
      prompt(p: PromptInput): Promise<void>; cancel(session: SessionKey, o: { stop: true }): Promise<unknown>
      /** Khối trí nhớ có dòng "Việc nền đang chạy" nên mở hay đóng việc là phải bỏ bản nhớ đệm. */
      memoryChanged(spaceId: string, botId: string): void
    }
    parking: Pick<Parking, 'cancelParked'>
    budgetParking: Pick<BudgetParking, 'cancel'>
  }) {}

  /** Gửi việc đang xếp hàng khi còn chỗ. Không nêu space thì xét mọi space có việc mở. */
  async kick(spaceId?: string): Promise<void> {
    if (!this.recovered || automationPaused()) return
    const spaces = spaceId ? [spaceId] : [...new Set((await listOpenIssueWork(this.o.db)).map((x) => x.work.spaceId))]
    await Promise.all(spaces.map(async (id) => {
      // Việc phải bỏ xử lý sau khi nhả hàng: đóng việc gọi kick lại, chờ trong hàng thì tự chờ chính mình.
      const dropped: Array<() => Promise<void>> = []
      const next = (this.lanes.get(id) ?? Promise.resolve()).then(() => this.fill(id, dropped)).catch((e) => console.error(`[issue-work] space ${id}:`, (e as Error).message))
      this.lanes.set(id, next)
      await next
      for (const drop of dropped) await drop().catch((e) => console.error(`[issue-work] space ${id}:`, (e as Error).message))
    }))
  }

  async onPark(runId: string): Promise<void> {
    const w = await issueWorkOfRun(this.o.db, runId)
    if (w) await this.kick(w.spaceId)
  }

  /** true: lời nhắn đã được giữ lại, supervisor gửi ngay sau khi việc của thread đó được gửi. */
  async hold(p: PromptInput): Promise<boolean> {
    const [w] = await this.o.db.select({ id: schema.issueWork.id, runId: schema.issueWork.runId, startedAt: schema.issueWork.startedAt }).from(schema.run)
      .innerJoin(schema.issueWork, and(eq(schema.issueWork.threadId, schema.run.threadId), isNull(schema.issueWork.endedAt)))
      .where(eq(schema.run.id, p.runId))
    if (!w || w.runId === p.runId || (w.startedAt && !this.sending.has(w.id))) return false
    this.held.set(w.id, [...(this.held.get(w.id) ?? []), p])
    return true
  }

  private takeHeld(workId: string): PromptInput[] {
    const list = this.held.get(workId) ?? []
    this.held.delete(workId)
    return list
  }

  private async fill(spaceId: string, dropped: Array<() => Promise<void>>) {
    const open = await listOpenIssueWork(this.o.db, { spaceId })
    // Lượt đỗ hay đang chờ thẻ không chiếm chỗ; lượt nối lại đã có `startedAt` nên chạy tiếp dù tạm vượt trần.
    const started = open.filter((x) => x.work.startedAt && ACTIVE.has(x.runStatus))
    const cards = started.length ? await this.o.db.transaction((tx) => waitingCardsOfRuns(tx, this.o.master, spaceId, started.map((x) => x.work.runId))) : []
    const onCard = new Set(cards.map((c) => c.runId))
    const active = started.filter((x) => !onCard.has(x.work.runId))
    let total = active.length
    const perBot = new Map<string, number>()
    for (const x of active) perBot.set(x.work.botId, (perBot.get(x.work.botId) ?? 0) + 1)
    for (const x of open) {
      const w = x.work
      if (w.startedAt || w.stopRequestedAt || x.runStatus !== 'waiting') continue
      if (total >= ISSUE_WORK_LIMITS.perSpace) break
      if ((perBot.get(w.botId) ?? 0) >= ISSUE_WORK_LIMITS.perBot) continue
      try {
        const blocked = await issueWorkBlocker(this.o.db, { userId: w.requestedBy, botId: w.botId })
        if (blocked) { dropped.push(() => this.stop(w.id, blocked)); continue }
        const prompt = await this.o.db.transaction((tx) => readRunPrompt(tx, this.o.master, w.runId))
        if (!prompt) { dropped.push(() => this.o.projector.cancelRun(w.runId, 'Không còn lời nhắn để chạy.')); continue }
        const claimed = await this.o.db.update(schema.issueWork).set({ startedAt: new Date() })
          .where(and(eq(schema.issueWork.id, w.id), isNull(schema.issueWork.startedAt), isNull(schema.issueWork.endedAt))).returning({ id: schema.issueWork.id })
        if (!claimed.length) continue
        total++
        perBot.set(w.botId, (perBot.get(w.botId) ?? 0) + 1)
        this.send(w, sessionOfThread({ botId: w.botId, threadId: w.threadId, threadKind: x.threadKind, threadUserId: x.threadUserId, ownerId: x.ownerId }), prompt.text)
      } catch (e) { console.error(`[issue-work] gửi việc ${w.id}:`, (e as Error).message) }
    }
  }

  /** Không chờ: supervisor có thể đánh lỗi lượt ngay khi gửi, và lỗi đó lại gọi về đây. */
  private send(w: IssueWork, session: SessionKey, text: string) {
    this.o.supervisor().memoryChanged(w.spaceId, w.botId)
    this.sending.add(w.id)
    void this.o.supervisor().prompt({ botId: session, runId: w.runId, text, mode: 'queue' }).then(() => this.sendHeld(w.id), async (e) => {
      console.error(`[issue-work] gửi việc ${w.id}:`, (e as Error).message)
      // Chưa tới runtime thì trả lại hàng chờ, vòng quét sau gửi lại.
      await this.o.db.update(schema.issueWork).set({ startedAt: null }).where(eq(schema.issueWork.id, w.id)).catch(() => {})
    }).finally(() => this.sending.delete(w.id))
  }

  /** Gửi lần lượt tin đang giữ, kể cả tin tới trong lúc đang gửi. Tin nào lỗi thì chỉ lượt của tin đó lỗi: việc đã gửi rồi. */
  private async sendHeld(workId: string) {
    for (let p = this.held.get(workId)?.shift(); p; p = this.held.get(workId)?.shift()) {
      const { runId } = p
      try { await this.o.supervisor().prompt(p) } catch (e) {
        console.error(`[issue-work] gửi tin thêm của việc ${workId}:`, (e as Error).message)
        await this.o.projector.failRun(runId, 'Chưa gửi được tin này tới bot. Hãy gửi lại.').catch((err) => console.error(`[issue-work] đánh lỗi tin thêm ${runId}:`, (err as Error).message))
      }
    }
    this.held.delete(workId)
  }

  /** Lúc khởi động: việc đã gửi mà lượt chưa chạy (hàng bộ nhớ đã mất) trở lại hàng chờ. Lượt đã chạy dở không tự chạy lại; lượt đỗ do GĐ 3 lo. */
  async recover(pending: PromptInput[] = []): Promise<PromptInput[]> {
    if (automationPaused()) { this.recovered = true; return pending }
    const rest: PromptInput[] = []
    try {
      const lost = await this.o.db.execute(sql`
        update run r set status = 'waiting' from issue_work w
        where w.run_id = r.id and w.ended_at is null and r.status in ('waiting', 'queued') and r.started_at is null
          and coalesce(r.park_reason, 'approval') = 'approval' and not exists (select 1 from approval_decision d where d.run_id = r.id and d.parked_at is not null)
        returning w.id as id`)
      for (const { id } of lost.rows as Array<{ id: string }>) await this.o.db.update(schema.issueWork).set({ startedAt: null }).where(eq(schema.issueWork.id, id))
      for (const p of pending) if (!(await this.hold(p))) rest.push(p)
    } finally { this.recovered = true }
    await this.sweep()
    return rest
  }

  /** Xin dừng một việc: ghi dấu trước, rồi dừng lượt theo trạng thái của nó. Lượt đang chạy đóng việc khi báo hết lượt. */
  async stop(id: string, reason?: string): Promise<void> {
    if (reason) await requestIssueWorkStop(this.o.db, { workId: id, reason: reason as IssueWorkReason })
    const w = await issueWorkById(this.o.db, id)
    if (!w || w.endedAt) return
    const [r] = await this.o.db.select({ status: schema.run.status, parkReason: schema.run.parkReason }).from(schema.run).where(eq(schema.run.id, w.runId))
    if (!r) return
    const session = await this.sessionOf(w)
    const note = 'Đã dừng việc nền.'
    if (r.status === 'parked') {
      if (sweptPark(r.parkReason)) await this.o.budgetParking.cancel(w.runId, 'superseded')
      else await this.o.parking.cancelParked(session, 'stopped')
    } else if (r.status === 'running' || r.status === 'queued') await this.o.supervisor().cancel(session, { stop: true })
    else if (r.status === 'waiting') await this.o.projector.cancelRun(w.runId, note)
    const [now] = await this.o.db.select({ status: schema.run.status, error: schema.run.error }).from(schema.run).where(eq(schema.run.id, w.runId))
    if (now && ENDED.has(now.status)) await this.onRunEnd(w.runId, now.status)
  }

  private async sessionOf(w: IssueWork): Promise<SessionKey> {
    const [r] = await this.o.db.select({ botId: schema.thread.botId, threadId: schema.thread.id, threadKind: schema.thread.kind, threadUserId: schema.thread.userId, ownerId: schema.bot.ownerId })
      .from(schema.thread).innerJoin(schema.bot, eq(schema.bot.id, schema.thread.botId)).where(eq(schema.thread.id, w.threadId))
    return sessionOfThread({ ...r!, botId: w.botId })
  }

  /** Lượt kết thúc: đóng việc đúng một lần, đặt trạng thái issue, báo người bấm, rồi gửi việc kế. */
  async onRunEnd(runId: string, status: string, error?: string): Promise<void> {
    const found = await issueWorkOfRun(this.o.db, runId)
    if (!found) return
    // Còn agent con thì lượt sẽ mở lại khi con xong: lần này chưa phải câu trả lời cuối.
    if (found.endedAt || this.o.projector.hasLiveSubagents(runId)) { await this.kick(found.spaceId); return }
    const [r] = await this.o.db.select({ error: schema.run.error, endReason: schema.run.endReason }).from(schema.run).where(eq(schema.run.id, runId))
    const message = (r?.error as { message?: string } | null)?.message ?? error ?? ''
    const out = outcomeOf(found, { error: message, endReason: r?.endReason ?? null }, status)
    const closed = await this.o.db.transaction(async (tx) => {
      // Khoá bảng trước dòng issue_work, cùng thứ tự với đường ghi bảng (ghi dấu dừng khi đang giữ bảng).
      await tx.select({ id: schema.dataTable.id }).from(schema.dataTable).where(eq(schema.dataTable.id, found.tableId)).for('update')
      const result = out.state === 'done' ? await runLastBotText(tx, this.o.master, runId, ISSUE_WORK_LIMITS.resultChars) : null
      if (!(await closeIssueWork(tx, this.o.master, { id: found.id, state: out.state, reason: out.reason, result }))) return false
      await this.setIssueStatus(tx, found, out.state === 'done' ? 'in_review' : 'todo')
      if (found.stopReason !== SELF_STOPPED) await this.tell(tx, found, out)
      return true
    })
    if (closed) this.o.supervisor().memoryChanged(found.spaceId, found.botId)
    // Việc đóng khi chưa kịp gửi: tin nhắn thêm cho nó cũng không chạy.
    if (closed && !this.sending.has(found.id)) for (const p of this.takeHeld(found.id)) await this.o.projector.cancelRun(p.runId, 'Đã dừng việc nền.')
    await this.kick(found.spaceId)
  }

  /** Chỉ đổi khi issue còn Đang làm: người đã tự đặt trạng thái khác thì giữ của họ. */
  private async setIssueStatus(tx: Tx, w: IssueWork, to: 'in_review' | 'todo') {
    const [live] = await tx.select({ archivedAt: schema.dataTable.archivedAt }).from(schema.dataTable).where(eq(schema.dataTable.id, w.tableId))
    if (!live || live.archivedAt) return
    const table = await lockTable(tx, w.tableId)
    const map = table.templateMap
    const [row] = await tx.select({ values: schema.dataTableRow.values }).from(schema.dataTableRow).where(eq(schema.dataTableRow.id, w.rowId)).for('update')
    if (!map || !row || row.values[map.columns.status] !== map.statuses.in_progress) return
    // Vai hỏng (cột hay lựa chọn đã mất) thì không đổi.
    const column = table.columns.find((c) => c.id === map.columns.status && !c.archived)
    if (!column?.select?.options.some((o) => o.id === map.statuses[to])) return
    await updateRow(tx, { tableId: w.tableId, rowId: w.rowId, values: { [map.columns.status]: map.statuses[to] }, actor: `bot:${w.botId}`, master: this.o.master, chain: null, originRoutineId: null })
  }

  /** Tiêu đề chỉ có tên bot: thông báo đi qua kênh ngoài, không mang tên issue. */
  private async tell(tx: Tx, w: IssueWork, out: Outcome) {
    const [b] = await tx.select({ name: schema.bot.name }).from(schema.bot).where(eq(schema.bot.id, w.botId))
    const what = out.state === 'failed' ? 'việc nền bị lỗi' : out.state === 'cancelled' ? 'việc nền đã dừng' : out.reason ? 'việc nền dừng khi chưa xong, chờ bạn xem' : 'đã làm xong, chờ bạn xem'
    await notifyIn(tx, { orgId: w.orgId, userIds: [w.requestedBy], type: 'issue.work_done', title: `${b?.name ?? 'Bot'}: ${what}`, body: '', link: `/app/${w.botId}?work=${w.threadId}`, dedupeKey: `issue-work:${w.id}`, now: new Date() })
  }

  /** Mỗi 60 giây và khi có route gọi: xử lý dấu dừng, đóng việc mà lượt đã kết thúc ngoài projector, rồi gửi việc kế. */
  async sweep(spaceId?: string): Promise<void> {
    for (const x of await listOpenIssueWork(this.o.db, spaceId ? { spaceId } : {})) {
      try {
        if (ENDED.has(x.runStatus)) await this.onRunEnd(x.work.runId, x.runStatus)
        else if (x.work.stopRequestedAt) await this.stop(x.work.id)
      } catch (e) { console.error(`[issue-work] quét việc ${x.work.id}:`, (e as Error).message) }
    }
    await this.kick(spaceId)
  }
}

/** Route nội bộ cho API: API ghi DB xong mới gọi, runtime vắng thì vòng quét nhặt phần còn lại. */
export function issueWorkRoutes(runner: IssueWorkRunner): Hono {
  const app = new Hono()
  app.post('/kick', async (c) => {
    const b = (await c.req.json()) as { spaceId?: unknown }
    // Dấu dừng ghi từ đường ghi bảng được xử lý ở đây.
    await runner.sweep(typeof b.spaceId === 'string' ? b.spaceId : undefined)
    return c.json({ ok: true })
  })
  app.post('/stop', async (c) => {
    const b = (await c.req.json()) as { workId?: unknown }
    if (typeof b.workId !== 'string') return c.json({ code: 'BAD_PARAMS', message: 'thiếu workId' }, 400)
    await runner.stop(b.workId)
    return c.json({ ok: true })
  })
  return app
}
