import { and, eq, inArray } from 'drizzle-orm'
import { SWEPT_REASONS, advanceParkedRun, dropParkedRuns, dropRunApprovals, dropRunPrompts, issueWorkBlocker, issueWorkOfRun, requestIssueWorkStop, markDenialsReported, parkedDecision, readMessage, resumableRuns, schema, settleParked, STOPPED, steeredPrompt, steerParkedRun, takeParkedOutcome, unreportedDenials, type Db, type ParkedDecision, type Tx, type WaitingCardRow } from '@aris/db'
import type { Projector } from '../projector.ts'
import { realBot, type SessionKey } from '../session-key.ts'
import { runSessionCols, sessionOfThread, threadOfKey } from '../session-thread.ts'
import type { Gate } from './gate.ts'
import { PARKED_DENIED_NOTE, parkedClosedNote, RESUME_FAILED, resumeText, type CancelReason } from './texts.ts'

/** Chờ bridge báo hết lượt sau khi đỗ; quá hạn thì huỷ phiên. */
export const PARK_WAIT_MS = 10_000

/** Thẻ đỗ dựng lại từ DB cho phần kiểm quyền của `Gate.answer`. */
export interface ParkedCard {
  runId: string; messageId?: string; session: SessionKey; botId: string; spaceId: string; orgId: string; tool: string; summary: string
  noAlways?: boolean; ruleKey?: string; onlyUser?: string; spaceAsk?: boolean
}

/**
 * Đỗ lượt: lượt đang chờ duyệt mà runtime hay runner sắp mất thì không đánh lỗi mà đỗ (`run.status = 'parked'`).
 * Thẻ vẫn chờ người trong DB; người duyệt xong thì runtime mở lượt tiếp nối cùng run, đúng một lần.
 */
export class Parking {
  /**
   * Lượt mà tiến trình này đã nhận quyền mở lượt tiếp nối (`advanceParkedRun` trả 'resume'). Ghi TRƯỚC khi transaction commit để `resumeAll` lúc khởi động
   * không thấy lượt `waiting` vừa mở của người bấm sớm hơn nó và mở thêm lần nữa.
   */
  private resuming = new Set<string>()
  /** Lượt đã được tự mở lại vì runner chết: lần thứ hai thì đánh lỗi, kẻo lượt làm chết runner lặp mãi. */
  private revived = new Set<string>()
  /** Lượt đã đóng mà ghi chú đã giao cho supervisor: không chèn hai lần khi người bấm lúc khởi động. */
  private noted = new Set<string>()

  constructor(private o: {
    db: Db; master: Buffer
    projector: Pick<Projector, 'tryPark' | 'updateCardIf' | 'endParked' | 'failRun' | 'holdText'>
    gate: Pick<Gate, 'parkRun'>
    supervisor: () => {
      whenNoTurn(session: SessionKey, ms: number): Promise<boolean>; cancel(session: SessionKey, o: { only: string }): Promise<unknown>
      prompt(p: { botId: SessionKey; runId: string; text: string; mode: 'queue'; toolset?: 'workflow' }, o?: { wait?: boolean; front?: boolean }): Promise<void>; inject(session: SessionKey, text: string, delivered?: () => void): Promise<void>
    }
    waitMs?: number
  }) {}

  /** Đỗ một lượt đang chạy. False nếu lượt không có thẻ nối lại được (nơi gọi đánh lỗi như cũ). */
  async parkLive(runId: string): Promise<boolean> {
    const [r] = await this.o.db.select({ spaceId: schema.run.spaceId, ...runSessionCols }).from(schema.run)
      .innerJoin(schema.thread, eq(schema.thread.id, schema.run.threadId)).innerJoin(schema.bot, eq(schema.bot.id, schema.run.botId)).where(eq(schema.run.id, runId))
    if (!r) return false
    if (!(await this.o.projector.tryPark(runId, r.spaceId))) return false
    // Giải lời chờ trong bộ nhớ bằng `park`: bridge dừng lượt như khi mất runtime, rồi báo turn/end.
    await this.o.gate.parkRun(runId)
    const session = sessionOfThread(r)
    const sup = this.o.supervisor()
    if (!(await sup.whenNoTurn(session, this.o.waitMs ?? PARK_WAIT_MS))) await sup.cancel(session, { only: runId }).catch(() => {})
    return true
  }

  /** Đỗ mọi lượt đang chạy (hoặc của một space) có thẻ nối lại được. Trả id các lượt đã đỗ. */
  async parkAll(p: { spaceId?: string; only?: ReadonlySet<string> } = {}): Promise<string[]> {
    const rows = await this.o.db.select({ id: schema.run.id }).from(schema.run)
      .where(and(inArray(schema.run.status, ['running', 'queued']), p.spaceId ? eq(schema.run.spaceId, p.spaceId) : undefined))
    const parked = await Promise.all(rows.filter((r) => !p.only || p.only.has(r.id)).map((r) => this.parkLive(r.id).then((ok) => (ok ? r.id : null), (e) => { console.error(`[parking] đỗ lượt ${r.id}:`, (e as Error).message); return null })))
    return parked.filter((x): x is string => !!x)
  }

  /** Dựng lại thẻ đỗ cho `Gate.answer` (cùng phần kiểm quyền với thẻ chờ nóng). Undefined nếu không có thẻ đỗ nào chưa có kết quả. */
  async load(decisionId: string): Promise<ParkedCard | undefined> {
    const d = await this.o.db.transaction((tx) => parkedDecision(tx, this.o.master, decisionId))
    if (!d) return undefined
    const card = d.cardMessageId ? await this.cardOf(d.cardMessageId) : undefined
    const [pol] = await this.o.db.select({ min: schema.spaceApprovalPolicy.minMode }).from(schema.spaceApprovalPolicy).where(eq(schema.spaceApprovalPolicy.spaceId, d.spaceId))
    return {
      runId: d.runId, messageId: d.cardMessageId ?? undefined, session: sessionOfThread(d), botId: d.botId, spaceId: d.spaceId, orgId: d.orgId, tool: d.tool, summary: d.summary,
      ...(card?.noAlways ? { noAlways: true } : {}), ...(typeof card?.ruleKey === 'string' ? { ruleKey: card.ruleKey } : {}),
      ...(typeof card?.onlyUserId === 'string' ? { onlyUser: card.onlyUserId } : {}), ...((pol?.min ?? 'never') === 'ask' ? { spaceAsk: true } : {}),
    }
  }

  async cardOf(messageId: string): Promise<Record<string, unknown> | undefined> {
    const m = await this.o.db.transaction((tx) => readMessage(tx, this.o.master, messageId))
    const b = m?.blocks.find((x) => x.type === 'card')
    return b?.type === 'card' ? b.card : undefined
  }

  /** Người bấm thẻ đỗ (đã qua `authorizeAnswer`). Người bấm sau khi đã có kết quả nhận NOT_FOUND ở nơi gọi (false). */
  async answer(p: { decisionId: string; userId: string; allow: boolean; /** Chạy trong cùng giao dịch, chỉ khi người này thắng (luật "Luôn cho phép"). */ onWin?: (tx: Tx) => Promise<void> }): Promise<boolean> {
    return this.settle(p.decisionId, { verdict: p.allow ? 'allow' : 'deny', source: 'user', decidedBy: p.userId, state: p.allow ? 'allowed' : 'denied' }, p.onWin)
  }

  /** Thẻ đỗ hết hạn: từ chối theo `timeout`. False nếu không có thẻ đỗ ở tin này (nơi gọi xử lý như thẻ thường). */
  async expire(card: Pick<WaitingCardRow, 'messageId'>): Promise<boolean> {
    const [d] = await this.o.db.select({ id: schema.approvalDecision.id }).from(schema.approvalDecision)
      .where(and(eq(schema.approvalDecision.cardMessageId, card.messageId), eq(schema.approvalDecision.verdict, 'ask')))
    if (!d) return false
    return this.settle(d.id, { verdict: 'deny', source: 'timeout', decidedBy: null, state: 'timeout' })
  }

  /** Tin mới hay Dừng ở phiên: đóng mọi lượt đỗ của phiên, bỏ cả thẻ đang chờ lẫn quyền chưa dùng. Phiên không có lượt đỗ thì không làm gì. */
  async cancelParked(session: SessionKey, why: CancelReason, keep?: ReadonlySet<string>): Promise<void> {
    const threadId = await threadOfKey(this.o.db, session)
    for (const r of await this.o.db.transaction((tx) => dropParkedRuns(tx, { threadId, botId: realBot(session), reasons: why === 'new-message' ? ['approval'] : ['approval', ...SWEPT_REASONS], keepSteered: why === 'new-message', keep }))) {
      for (const m of r.cards) await this.finishCard(m, { state: 'cancelled', cancelReason: why })
      await this.close(r.runId, session)
    }
  }

  /** Lượt không chạy gì (đỗ, hay chờ trong hàng) mà mang dấu Dừng: đóng. Lệnh huỷ của API có thể không tới được đây. */
  async closeStopped(): Promise<void> {
    const where = and(eq(schema.run.endReason, STOPPED), inArray(schema.run.status, ['parked', 'waiting']))
    const rows = await this.o.db.select({ runId: schema.run.id, ...runSessionCols }).from(schema.run)
      .innerJoin(schema.thread, eq(schema.thread.id, schema.run.threadId)).innerJoin(schema.bot, eq(schema.bot.id, schema.run.botId)).where(where)
    for (const r of rows) {
      const cards = await this.o.db.transaction(async (tx) => {
        const [hit] = await tx.update(schema.run).set({ status: 'cancelled', endedAt: new Date(), parkedSince: null }).where(and(eq(schema.run.id, r.runId), where)).returning({ id: schema.run.id })
        return hit && dropRunApprovals(tx, r.runId)
      })
      if (!cards) continue
      for (const m of cards) await this.finishCard(m, { state: 'cancelled', cancelReason: 'stopped' })
      await this.close(r.runId, sessionOfThread(r))
    }
  }

  private async finishCard(messageId: string, to: { state: string; decidedBy?: string; cancelReason?: string }) {
    await this.o.projector.updateCardIf(messageId, (c) => (c.state === 'waiting' ? { ...c, ...to, parked: false, doneAt: new Date().toISOString() } : undefined)).catch((e) => console.error('[parking] cập nhật thẻ:', (e as Error).message))
  }

  private async settle(id: string, s: { verdict: 'allow' | 'deny'; source: 'user' | 'timeout'; decidedBy: string | null; state: string }, onWin?: (tx: Tx) => Promise<void>): Promise<boolean> {
    const res = await this.o.db.transaction(async (tx) => {
      const d = await parkedDecision(tx, this.o.master, id)
      if (!d || !(await settleParked(tx, { id, verdict: s.verdict, source: s.source, decidedBy: s.decidedBy }))) return null
      await onWin?.(tx)
      const step = await advanceParkedRun(tx, d.runId)
      if (step === 'resume') this.resuming.add(d.runId)
      return { d, step }
    })
    if (!res) return false
    const { d, step } = res
    if (d.cardMessageId) await this.finishCard(d.cardMessageId, { state: s.state, ...(s.decidedBy ? { decidedBy: s.decidedBy } : {}) })
    if (step === 'resume') await this.resume(d)
    else if (step === 'closed') await this.close(d.runId, sessionOfThread(d))
    return true
  }

  /** Mọi thẻ của lượt đã có kết quả và có quyền: mở lượt tiếp nối cùng run, câu nói rõ cái gì đã duyệt, cái gì không. */
  private async resume(d: Pick<ParkedDecision, 'runId' | 'threadId' | 'threadKind' | 'threadUserId' | 'ownerId' | 'botId'>, o?: { wait?: boolean; front?: boolean }) {
    // Người đã nhắn chen (`steer`, hay API tự lưu khi lượt chưa chạy): quyền và thẻ còn lại bị bỏ. Lời thật được đọc lúc gửi (`steeredText`), vì tin còn có thể tới khi lượt nằm trong hàng.
    const { out, cards } = await this.o.db.transaction(async (tx) => (await steeredPrompt(tx, this.o.master, d.runId))
      ? { out: null, cards: await dropRunApprovals(tx, d.runId) } : { out: await takeParkedOutcome(tx, d.runId), cards: [] })
    for (const m of cards) await this.finishCard(m, { state: 'cancelled', cancelReason: 'new-message' })
    const text = out ? resumeText(out) : ''
    // Routine "chỉ báo khi có gì mới": lượt nối lại vẫn giữ tin tới cuối lượt như lượt gốc (dấu giữ nằm trong bộ nhớ nên mất khi runtime khởi động lại).
    const [quiet] = await this.o.db.select({ id: schema.routineRun.id }).from(schema.routineRun).innerJoin(schema.routine, eq(schema.routine.id, schema.routineRun.routineId))
      .where(and(eq(schema.routineRun.runId, d.runId), eq(schema.routine.notify, 'when_new')))
    if (quiet) this.o.projector.holdText(d.runId)
    // Lượt do bước "Giao việc cho bot" giao: thiếu bộ tool này thì bot không nộp được kết quả (workflow_result).
    const [r] = await this.o.db.select({ trigger: schema.run.trigger, userId: schema.run.userId }).from(schema.run).where(eq(schema.run.id, d.runId))
    // Việc nền (GĐ 4): người bấm đã rời space hay bot không còn dùng được thì không chạy tiếp, dù thẻ đã được duyệt.
    if (r?.trigger === 'work' && r.userId) {
      const blocked = await issueWorkBlocker(this.o.db, { userId: r.userId, botId: d.botId })
      if (blocked) {
        const w = await issueWorkOfRun(this.o.db, d.runId)
        if (w) await requestIssueWorkStop(this.o.db, { workId: w.id, reason: blocked })
        await this.o.projector.endParked(d.runId, 'Đã dừng việc nền.')
        return
      }
    }
    await this.o.supervisor().prompt({ botId: sessionOfThread(d), runId: d.runId, text, mode: 'queue', ...(r?.trigger === 'workflow' ? { toolset: 'workflow' as const } : {}) }, ...(o ? [o] : []))
  }

  /** Người nhắn chen vào lượt từng đỗ: ghi tin xuống DB và bỏ thẻ, quyền chưa dùng của lượt. Trả id của tin đã ghi và lượt có đang chạy không; null: không phải lượt nối lại được, gửi như thường. */
  async steer(p: { runId: string; text: string; files?: Array<{ id: string; name: string }> }, lost: boolean): Promise<{ savedId: string; running: boolean } | null> {
    const got = await this.o.db.transaction((tx) => steerParkedRun(tx, this.o.master, { runId: p.runId, lost, prompt: { text: p.text, ...(p.files?.length ? { files: p.files } : {}) } }))
    for (const m of got?.cards ?? []) await this.finishCard(m, { state: 'cancelled', cancelReason: 'new-message' })
    return got
  }

  /**
   * Runner của lượt đã mất xong: lượt đỗ mang tin nhắn chen thì vào hàng ngay (khoá dòng run nên `resumeSpace` và chỗ này chỉ một bên mở).
   * False: lượt không đỗ mà vẫn chạy (runner thôi tắt) hay đã xong, tin chưa đi đâu; nơi gọi gửi như thường.
   */
  async releaseSteered(runId: string): Promise<boolean> {
    const step = await this.o.db.transaction(async (tx) => {
      const x = await advanceParkedRun(tx, runId)
      if (x === 'resume') this.resuming.add(runId)
      return x
    })
    const [r] = await this.o.db.select({ runId: schema.run.id, status: schema.run.status, ...runSessionCols }).from(schema.run)
      .innerJoin(schema.thread, eq(schema.thread.id, schema.run.threadId)).innerJoin(schema.bot, eq(schema.bot.id, schema.run.botId)).where(eq(schema.run.id, runId))
    if (!r) return true
    if (step === 'resume') { await this.resume(r, { wait: false, front: true }); return true }
    if (step === 'closed') { await this.close(runId, sessionOfThread(r)); return true }
    if (!['running', 'completed', 'failed'].includes(r.status)) return true
    await dropRunPrompts(this.o.db, runId)
    return false
  }

  /** Lời gửi cho bot của lượt đang mang tin nhắn chen, thay lời "đã duyệt". null: lượt không mang tin nào. */
  async steeredText(runId: string): Promise<{ text: string; savedIds: string[]; files?: Array<{ id: string; name: string }> } | null> {
    const s = await this.o.db.transaction((tx) => steeredPrompt(tx, this.o.master, runId))
    if (!s) return null
    return { savedIds: s.savedIds, text: s.denied.length ? `${parkedClosedNote(s.denied)}\n\n${s.prompt.text}` : s.prompt.text, ...(s.prompt.files?.length ? { files: s.prompt.files } : {}) }
  }

  /** Lời kể thao tác không được chạy đã tới runner: không kể lại ở lần sau. */
  steeredSent(runId: string): void {
    void this.o.db.transaction((tx) => markDenialsReported(tx, runId)).catch((e) => console.error(`[parking] đánh dấu đã báo ${runId}:`, (e as Error).message))
  }

  /** Không còn quyền nào: lượt đã `cancelled` ở DB; kết thúc cho đủ sự kiện rồi để lại ghi chú cho phiên. */
  private async close(runId: string, session: SessionKey) {
    await this.o.projector.endParked(runId, PARKED_DENIED_NOTE)
    await this.note(runId, session)
  }

  /** Ghi chú về thẻ bị từ chối của lượt đã đóng, `reported_at` chỉ đặt khi ghi chú đã xuống runner, nên khởi động lại trước lượt sau vẫn còn. Không có gì chưa báo thì thôi. */
  private async note(runId: string, session: SessionKey) {
    if (this.noted.has(runId)) return
    this.noted.add(runId)
    const rows = await this.o.db.transaction((tx) => unreportedDenials(tx))
    const tools = [...new Set(rows.filter((r) => r.runId === runId).map((r) => r.tool))]
    if (!tools.length) return
    await this.o.supervisor().inject(session, parkedClosedNote(tools), () => {
      void this.o.db.transaction((tx) => markDenialsReported(tx, runId)).catch((e) => console.error(`[parking] đánh dấu đã báo ${runId}:`, (e as Error).message))
    })
  }

  /**
   * Mở lại một lượt bị lỗi: không để đứt vòng lặp của nơi gọi. Đã nhận quyền (`waiting`, mọi thẻ đã bấm) thì không còn ai mở nó nên đánh lỗi;
   * chưa nhận thì lượt vẫn `parked`, quyền còn nguyên, chỉ ghi log.
   */
  private async resumeError(runId: string, e: unknown, claimed: boolean) {
    console.error(`[parking] mở lại lượt ${runId}:`, (e as Error).message)
    if (claimed) await this.o.projector.failRun(runId, RESUME_FAILED).catch((x) => console.error(`[parking] đánh lỗi lượt ${runId}:`, (x as Error).message))
  }

  /**
   * Lúc khởi động (sau khi đỗ hoặc đánh lỗi lượt sót): mở lại lượt có quyền đã duyệt mà chưa ai gọi lại, và nạp lại ghi chú của lượt đã đóng mà bot chưa được báo.
   * Lượt `parked` nhận quyền qua `advanceParkedRun` (khoá dòng run) nên chỉ một bên mở lượt tiếp nối; lượt `waiting` không thuộc tiến trình này là lượt tiến trình trước đã nhận quyền rồi chết.
   */
  async resumeAll(): Promise<void> {
    for (const runId of await this.o.db.transaction((tx) => resumableRuns(tx))) {
      let claimed = false
      try {
        if (this.resuming.has(runId)) continue
        const [r] = await this.o.db.select({ runId: schema.run.id, status: schema.run.status, ...runSessionCols }).from(schema.run)
          .innerJoin(schema.thread, eq(schema.thread.id, schema.run.threadId)).innerJoin(schema.bot, eq(schema.bot.id, schema.run.botId)).where(eq(schema.run.id, runId))
        if (!r) continue
        // Lượt tiếp nối đã rời hàng mà chưa chạy (`queued`) khi process trước chết: về lại `waiting` rồi gửi lại như lượt chưa gửi.
        if (r.status === 'queued') await this.o.db.update(schema.run).set({ status: 'waiting' }).where(and(eq(schema.run.id, runId), eq(schema.run.status, 'queued')))
        // `waiting`: process trước đã nhận quyền mở lượt rồi chết trước khi gửi. `parked` (kể cả lượt vừa bị đánh dấu lại lúc khởi động): nhận quyền ở đây, một lần.
        const step = r.status !== 'parked' ? 'resume' : await this.o.db.transaction(async (tx) => {
          const x = await advanceParkedRun(tx, runId)
          if (x === 'resume') this.resuming.add(runId)
          return x
        })
        if (step === 'resume') { claimed = true; this.resuming.add(runId); await this.resume(r) }
        else if (step === 'closed') await this.close(runId, sessionOfThread(r))
      } catch (e) { await this.resumeError(runId, e, claimed) }
    }
    const rows = await this.o.db.transaction((tx) => unreportedDenials(tx))
    for (const runId of new Set(rows.map((r) => r.runId))) {
      const [r] = await this.o.db.select({ ...runSessionCols }).from(schema.run).innerJoin(schema.thread, eq(schema.thread.id, schema.run.threadId)).innerJoin(schema.bot, eq(schema.bot.id, schema.run.botId)).where(eq(schema.run.id, runId))
      if (r) await this.note(runId, sessionOfThread(r)).catch((e) => console.error(`[parking] ghi chú lượt ${runId}:`, (e as Error).message))
    }
  }

  /**
   * Runner của space chết hay bị tắt khi runtime còn sống: lượt vừa đỗ lại mà mọi thẻ đã có kết quả thì không còn ai bấm gì để mở nó, nên mở ngay ở đây.
   * Runner tự chết (`crashed`) thì mỗi lượt chỉ được tự mở một lần trong một tiến trình; lại chết trước khi bot dùng quyền thì đánh lỗi. Tắt có chủ ý (đổi model) không tính.
   */
  async resumeSpace(spaceId: string, crashed = true): Promise<void> {
    for (const runId of await this.o.db.transaction((tx) => resumableRuns(tx))) {
      let claimed = false
      try {
        const [r] = await this.o.db.select({ runId: schema.run.id, ...runSessionCols }).from(schema.run)
          .innerJoin(schema.thread, eq(schema.thread.id, schema.run.threadId)).innerJoin(schema.bot, eq(schema.bot.id, schema.run.botId))
          .where(and(eq(schema.run.id, runId), eq(schema.run.spaceId, spaceId), eq(schema.run.status, 'parked')))
        if (!r) continue
        const step = await this.o.db.transaction(async (tx) => {
          const x = await advanceParkedRun(tx, runId)
          if (x === 'resume') this.resuming.add(runId)
          return x
        })
        if (step === 'closed') await this.close(runId, sessionOfThread(r))
        if (step !== 'resume') continue
        claimed = true
        const said = await this.o.db.transaction((tx) => steeredPrompt(tx, this.o.master, runId))
        // Lượt mang tin người nhắn chen được tính riêng: đã tự mở lại vì quyền thì tin tới sau vẫn còn một lần.
        const once = said ? `${runId}:steered` : runId
        if (crashed && this.revived.has(once)) { await this.o.projector.failRun(runId, RESUME_FAILED); continue }
        if (crashed) this.revived.add(once)
        // Đứng trước các lượt đang đợi của phiên, và không chờ gửi: nơi gọi xả hàng ngay sau đây.
        await this.resume(r, { wait: false, front: true })
      } catch (e) { await this.resumeError(runId, e, claimed) }
    }
  }
}
