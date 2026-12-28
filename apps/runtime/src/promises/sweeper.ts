// GĐ 4 đợt 3: lời hứa tới hạn thì đánh thức bot đúng một lần trong chat riêng của người đó; lượt ấy xong mà việc vẫn mở thì báo người.
import { eq } from 'drizzle-orm'
import { automationPaused } from '@aris/contracts/automation-paused'
import {
  bookTimezone, duePromises, duePromisePairs, ensureBotThread, listOpenWork, markNotified, markWoken, notifyIn, openAfterCheck, promiseBlocker, replaceRunPrompt, schema, wokenItems,
  type Db, type DuePromise, type Tx,
} from '@aris/db'
import { lockWake, wakeLimitHit } from '../bots/wake-limit.ts'
import { escapeFrameTags } from '../guest/turns.ts'
import type { Projector } from '../projector.ts'
import { sessionOfThread } from '../session-thread.ts'
import type { PromptInput } from '../supervisor.ts'

/** Chạm trần tự thức quá lâu sau hạn thì thôi đợi, báo người. */
const LIMIT_WAIT_MS = 2 * 3600_000
const ENDED = new Set(['completed', 'failed', 'cancelled'])

const WAKE_HEAD = '[Aris hẹn giờ]'
const WAKE_TAIL = "Làm cho xong ngay trong lượt này rồi đóng từng việc bằng open_work_update state='done'. Chưa làm được thì nói rõ với người dùng vì sao. Lượt này không dời hạn được."

const wakeText = (items: Array<{ id: string; title: string; dueAt: Date | null }>, timeZone: string) => {
  const when = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit', hourCycle: 'h23' })
  const at = (d: Date) => { const p = Object.fromEntries(when.formatToParts(d).map((x) => [x.type, x.value])); return `${p.hour}:${p.minute} ${p.day}/${p.month}` }
  return [
    `${WAKE_HEAD} Việc bạn đã hứa tới hạn mà còn mở:`,
    ...items.map((w) => `- [${w.id}] ${escapeFrameTags(w.title)} (hạn ${at(w.dueAt!)})`),
    WAKE_TAIL,
  ].join('\n')
}

export class PromiseSweeper {
  constructor(private o: {
    db: Db; master: Buffer
    projector: Pick<Projector, 'hasLiveSubagents' | 'hasRunningGoal' | 'failRun'>
    supervisor: () => { prompt(p: PromptInput): Promise<void> }
  }) {}

  async sweep(now: Date): Promise<void> {
    if (automationPaused()) return
    // Xét lượt đã đánh thức trước, để lượt vừa tạo ở vòng này không bị xét ngay.
    for (const w of await openAfterCheck(this.o.db)) {
      await this.report(w, now).catch((e) => console.error(`[promise] báo việc ${w.id}:`, (e as Error).message))
    }
    for (const pair of await duePromisePairs(this.o.db, now)) {
      await this.wake(pair, now).catch((e) => console.error(`[promise] đánh thức bot ${pair.botId}:`, (e as Error).message))
    }
  }

  private async report(w: DuePromise & { checkRunId: string | null; runStatus: string | null }, now: Date) {
    // Lượt đỗ hay đang chờ chưa kết thúc; còn agent con hay goal thì bot còn làm tiếp.
    if (w.runStatus && !ENDED.has(w.runStatus)) return
    if (this.o.projector.hasLiveSubagents(w.checkRunId!) || this.o.projector.hasRunningGoal(w.checkRunId!)) return
    await this.o.db.transaction(async (tx) => {
      // Bot CLI vẫn báo được; bot lưu trữ hay người đã rời space thì thôi.
      const silent = await promiseBlocker(tx, w) === 'gone'
      if (!(await markNotified(tx, w.id, now))) return
      if (!silent) await this.tell(tx, w, now)
    })
  }

  /**
   * Supervisor gọi ngay trước khi gửi (kể cả gửi lại sau khởi động, nối lại sau đỗ): lượt hẹn đọc lại việc của nó.
   * null: không còn gì để làm hay người đã rời, huỷ lượt. Lời nối của lượt đỗ được giữ, danh sách việc dựng lại.
   */
  async beforeSend(runId: string, text: string): Promise<string | null> {
    const [r] = await this.o.db.select({ trigger: schema.run.trigger, botId: schema.run.botId, spaceId: schema.run.spaceId, userId: schema.run.userId }).from(schema.run).where(eq(schema.run.id, runId))
    if (r?.trigger !== 'promise_check' || !r.userId) return text
    const pair = { botId: r.botId, userId: r.userId }
    if (await promiseBlocker(this.o.db, pair) === 'gone') return null
    return this.o.db.transaction(async (tx) => {
      const fresh = await this.textFor(tx, { ...pair, spaceId: r.spaceId }, await wokenItems(tx, runId))
      if (!fresh) return null
      const end = text.indexOf(WAKE_TAIL)
      return text.startsWith(WAKE_HEAD) && end >= 0 ? `${fresh}${text.slice(end + WAKE_TAIL.length)}` : `${text}\n\n${fresh}`
    })
  }

  /** Lời nhắn cho các việc `ids` (theo đúng thứ tự); không còn việc nào thì null. */
  private async textFor(tx: Tx, p: { botId: string; userId: string; spaceId: string }, ids: string[]) {
    if (!ids.length) return null
    const open = await listOpenWork(tx, this.o.master, { ...p, state: 'open' })
    const items = ids.flatMap((id) => open.filter((w) => w.id === id))
    return items.length ? wakeText(items, await bookTimezone(tx as unknown as Db, { spaceId: p.spaceId, scope: 'bot', userId: p.userId })) : null
  }

  /** Tiêu đề chỉ có tên bot: chữ này đi ra email và tin nhắn. */
  private async tell(tx: Tx, w: DuePromise, now: Date) {
    const [b] = await tx.select({ name: schema.bot.name }).from(schema.bot).where(eq(schema.bot.id, w.botId))
    await notifyIn(tx, { orgId: w.orgId, userIds: [w.userId], type: 'promise.overdue', title: `${b?.name ?? 'Bot'}: trễ hẹn với bạn`, body: '', link: '/app/today', dedupeKey: `promise:${w.id}`, now })
  }

  /** Mọi lời hứa tới hạn của một cặp bot và người gom một lượt; tạo lượt, lưu lời nhắn và đánh dấu trong một giao dịch dưới khoá tự thức của bot. */
  private async wake(pair: { botId: string; userId: string }, now: Date) {
    const sent = await this.o.db.transaction(async (tx) => {
      await lockWake(tx, pair.botId)
      const due = await duePromises(tx, { ...pair, now })
      if (!due.length) return null
      const tellAll = async (items: DuePromise[]) => { for (const w of items) if (await markNotified(tx, w.id, now)) await this.tell(tx, w, now) }
      const blocked = await promiseBlocker(tx, pair)
      if (blocked === 'gone') { for (const w of due) await markNotified(tx, w.id, now); return null }
      if (blocked) { await tellAll(due); return null }
      if (await wakeLimitHit(tx, pair.botId, now)) { await tellAll(due.filter((w) => now.getTime() - w.dueAt.getTime() >= LIMIT_WAIT_MS)); return null }

      const th = await ensureBotThread(tx, pair)
      const [bot] = await tx.select({ orgId: schema.bot.orgId, spaceId: schema.bot.spaceId, ownerId: schema.bot.ownerId }).from(schema.bot).where(eq(schema.bot.id, pair.botId))
      // Dấu của các lượt đã ghi việc đi theo lượt đánh thức: nhiễm, đã đọc dữ liệu riêng, xuất phát từ việc nền.
      const marks: { tainted?: true; taintSource?: string | null; readPrivate?: true; fromWork?: true } = {}
      for (const d of due) {
        if (!d.runId) continue
        const [from] = await tx.select({ tainted: schema.run.tainted, source: schema.run.taintSource, readPrivate: schema.run.readPrivate, fromWork: schema.run.fromWork, trigger: schema.run.trigger }).from(schema.run).where(eq(schema.run.id, d.runId))
        if (!from) continue
        if (from.tainted && !marks.tainted) Object.assign(marks, { tainted: true, taintSource: from.source })
        if (from.readPrivate) marks.readPrivate = true
        if (from.fromWork || from.trigger === 'work') marks.fromWork = true
      }
      const [r] = await tx.insert(schema.run).values({
        orgId: bot!.orgId, spaceId: bot!.spaceId, threadId: th.id, botId: pair.botId, userId: pair.userId, startedBy: pair.userId,
        trigger: 'promise_check', status: 'waiting', approvalFloor: 'risky', ...marks,
      }).returning({ id: schema.run.id })
      const text = (await this.textFor(tx, { ...pair, spaceId: bot!.spaceId }, due.map((d) => d.id)))!
      await replaceRunPrompt(tx, this.o.master, { runId: r!.id, orgId: bot!.orgId, spaceId: bot!.spaceId, prompt: { text } })
      await markWoken(tx, due.map((d) => d.id), r!.id)
      const session = sessionOfThread({ botId: pair.botId, threadId: th.id, threadKind: th.kind, threadUserId: th.userId, ownerId: bot!.ownerId })
      return { botId: session, runId: r!.id, text, mode: 'queue' as const }
    })
    if (!sent) return
    // Không chờ: supervisor có thể xếp hàng lâu. Không tới runtime thì đánh lỗi lượt, vòng sau báo người.
    void this.o.supervisor().prompt(sent).catch(async (e) => {
      console.error(`[promise] gửi lượt ${sent.runId}:`, (e as Error).message)
      await this.o.projector.failRun(sent.runId, 'Chưa gửi được lời hẹn tới bot.').catch(() => {})
    })
  }
}
