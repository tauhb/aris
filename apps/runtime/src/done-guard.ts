import { and, eq, gt, inArray, ne } from 'drizzle-orm'
import { redactKeys } from '@aris/contracts'
import { asksOfRun, hasFollowUp, runLastBotText, schema, type Db } from '@aris/db'
import { normalize } from './bots/chain-guard.ts'
import { escapeFrameTags } from './guest/turns.ts'
import type { HelperDeps } from './helper-model.ts'
import { botDocsOnly } from './kb/docs-only.ts'
import { askPromise, mayPromise, type PromiseFound } from './promises/detect.ts'
import type { Projector } from './projector.ts'
import { isGuestSession } from './session-key.ts'
import { isRoomSession, isSealedSession, sessionOfRunId } from './session-thread.ts'
import { ROOM_TRIGGER } from './approvals/room.ts'

const DONE = /(^| )(xong|hoàn tất|hoàn thành|đã làm xong|đã xong|done|completed|finished)( |$)/u
const NEGATED = /(chưa|không|đang|chờ|khi nào|bao giờ|not|not yet) (\p{L}+ )?(xong|hoàn tất|hoàn thành|done|finished|completed)/u
/** Xong một phần: câu còn nói việc phía sau, hoặc nói rõ là một phần. */
const PARTIAL = /(^| )(còn (lại|phần|việc|bước)|bước tiếp|phần tiếp|tiếp theo|làm tiếp|một nửa|một phần(?! mềm)|bước đầu|phần 1)( |$)/u

/** Lời báo xong (theo mẫu từ, thô). Tách câu (. ! ? ; xuống dòng): có ít nhất một câu chứa từ báo xong mà không phủ định và không nói xong một phần thì là báo xong. Câu hỏi và câu rỗng không tính. Chỉ dùng để gắn nhãn và nhắc, không bao giờ chặn tin. */
export function claimsDone(text: string): boolean {
  const raw = text.trim()
  if (!raw || /\?\s*$/.test(raw)) return false
  return raw.split(/[.!?;\n]+/u).some((s) => {
    const t = normalize(s)
    return DONE.test(t) && !NEGATED.test(t) && !PARTIAL.test(t)
  })
}

export type Unverified = { kind: 'asks'; peers: string[] } | { kind: 'error' }
/** Lời báo xong mà việc giao chưa về, hoặc tool cuối lỗi. */
export function unverifiedOf(i: { text: string; pendingAsks: string[]; lastToolError: boolean }): Unverified | null {
  if (!claimsDone(i.text)) return null
  if (i.pendingAsks.length) return { kind: 'asks', peers: i.pendingAsks }
  return i.lastToolError ? { kind: 'error' } : null
}

export const noticeText = (u: Unverified) => (u.kind === 'asks' ? `Chưa có kết quả từ ${u.peers.join(', ')}` : 'Lệnh cuối chưa chạy được')
export const NUDGE_TEXT = (u: Unverified) => `[Aris nhắc] Bạn vừa báo xong nhưng ${u.kind === 'asks' ? `chưa có kết quả từ ${u.peers.join(', ')}` : 'lệnh cuối đã lỗi'}. Hãy nói rõ phần nào chưa xong, đừng báo xong.`

export const PROMISE_NUDGE_TEXT = (f: PromiseFound) => `[Aris nhắc] Bạn vừa hứa làm sau: "${escapeFrameTags(f.task)}"${f.due ? ` (hạn ${f.due})` : ''}. Lượt đã kết thúc mà chưa có gì bảo đảm việc đó được làm. Chọn một: làm ngay trong lượt này; đặt lịch; ghi việc kèm hạn bằng open_work_update (due) rồi báo hạn cho người dùng; hoặc nói rõ là bạn không làm.`

type Nudger = { nudge(runId: string, text: string): Promise<string | null> }

/**
 * NC5 cơ chế C: khi lượt kết thúc bình thường, nếu tin cuối báo xong mà việc giao chưa về hoặc tool cuối lỗi thì: gắn nhãn, nhắc model một lần,
 * và nếu lượt nhắc vẫn báo xong thì báo người bằng thẻ `unverified`. Bỏ qua lượt `quiet` và lượt tự nhắc (done_check) cho lần hai.
 * GĐ 4: không báo xong sai thì xét tiếp lời hứa suông của chat riêng, chạy nền (projector chờ từng hàm onFinish, gọi model ở đó giữ phiên lại).
 */
export class DoneGuard {
  private jobs = new Map<string, Promise<void>>()
  private closed = false
  constructor(private o: Omit<HelperDeps, 'db' | 'master'> & {
    db: Db; master: Buffer; bots: Nudger; timeoutMs?: number; now?: () => Date
    projector: Pick<Projector, 'onFinish' | 'postSystem' | 'hasLiveSubagents' | 'hasRunningGoal'>
    /** Bộ che của bot (redactors.forBot); chữ gửi Model phụ phải qua đây. */
    redact?: (botId: string) => Promise<(t: string) => string>
  }) {}

  /** Runtime đóng: không nhận lượt mới, chờ lượt đang xét. */
  async close(): Promise<void> { this.closed = true; await this.idle() }

  async idle(): Promise<void> { while (this.jobs.size) await Promise.allSettled([...this.jobs.values()]) }

  private watchPromise(run: typeof schema.run.$inferSelect, text: string) {
    if (this.closed || this.o.signal?.aborted || this.jobs.has(run.id) || run.trigger !== 'user' || !mayPromise(text)) return
    const job = this.checkPromise(run, text).catch((e) => console.error('[promise]', (e as Error).message)).finally(() => { this.jobs.delete(run.id) })
    this.jobs.set(run.id, job)
  }

  /** Chỉ chat riêng: nhóm không đặt lịch hay ghi việc được. Đã có cơ chế (hay đã nhắc) thì thôi, hỏi Model phụ rồi kiểm lại. */
  private async checkPromise(run: typeof schema.run.$inferSelect, text: string) {
    const { db, projector } = this.o
    const [th] = await db.select({ kind: schema.thread.kind, userId: schema.thread.userId, ownerId: schema.bot.ownerId, kbDocsOnly: schema.bot.kbDocsOnly })
      .from(schema.thread).innerJoin(schema.bot, eq(schema.bot.id, run.botId)).where(eq(schema.thread.id, run.threadId))
    if (th?.kind !== 'bot' || await botDocsOnly(db, run.botId, th.kbDocsOnly)) return
    const person = th.userId ?? th.ownerId
    const covered = async () => projector.hasLiveSubagents(run.id) || projector.hasRunningGoal(run.id)
      || await hasFollowUp(db, { runId: run.id, botId: run.botId, userId: person, since: run.createdAt })
    if (await covered()) return
    const redact = this.o.redact ? await this.o.redact(run.botId) : (t: string) => t
    const found = await askPromise(this.o, { orgId: run.orgId, spaceId: run.spaceId, runId: run.id, userId: person, botText: redact(redactKeys(text)), now: this.o.now?.() ?? new Date() })
    if (!found?.promise) return
    // Người có thể đã nhắn tiếp, hay bot vừa đặt cơ chế, trong lúc chờ.
    const [newer] = await db.select({ id: schema.run.id }).from(schema.run).where(and(eq(schema.run.threadId, run.threadId), ne(schema.run.id, run.id), gt(schema.run.createdAt, run.createdAt))).limit(1)
    if (newer || await covered()) return
    await this.o.bots.nudge(run.id, PROMISE_NUDGE_TEXT(found))
  }

  watch() {
    this.o.projector.onFinish((runId, status) => {
      if (status !== 'completed') return Promise.resolve()
      return this.after(runId)
    })
  }

  private async after(runId: string) {
    const { db, master, projector } = this.o
    const [run] = await db.select().from(schema.run).where(eq(schema.run.id, runId))
    if (!run || run.quiet || run.skipped) return
    // Phiên khách: không thẻ, không nhắc (thread của khách không phải chỗ của Aris nhắc việc).
    const session = await sessionOfRunId(db, runId)
    if (!session || isGuestSession(session)) return
    // Lượt và phiên phòng (GĐ 6E3): lượt `done_check` là lượt mới, không mang trigger `room` nên Gate sẽ không áp danh sách trắng của phòng. Bỏ qua hẳn thay vì kế thừa ràng buộc.
    if (run.trigger === ROOM_TRIGGER || await isRoomSession(db, session)) return
    // Việc nền (GĐ 4): lượt nhắc nằm ngoài issue_work, mà kết quả đã ghi lúc lượt này xong.
    if (run.trigger === 'work') return
    // Trò chuyện mật (GĐ 3 đợt 4): không đọc câu trả lời, không tạo lượt nhắc.
    if (await isSealedSession(db, session)) return
    // Bot chạy bằng CLI không nhận lượt tự động (Supervisor.prompt đánh lỗi lượt), nên nhắc chỉ sinh lỗi đỏ giả; bỏ qua hẳn (không nhãn, không nhắc, không thẻ).
    const [bot] = await db.select({ engine: schema.bot.engine }).from(schema.bot).where(eq(schema.bot.id, run.botId))
    if (bot?.engine === 'agent') return
    const origin = run.nudgeOf ?? undefined
    const text = await db.transaction((tx) => runLastBotText(tx, master, runId, 4000))
    if (!text) return
    // Việc giao nằm ở LƯỢT GỐC: lượt nhắc không tự giao gì, nên phải tính việc còn treo theo lượt gốc.
    const asks = await db.transaction((tx) => asksOfRun(tx, master, origin ?? runId))
    const names = await this.names(asks.filter((a) => !a.finishedAt).map((a) => a.toBotId))
    const u = unverifiedOf({ text, pendingAsks: names, lastToolError: run.hadToolError })
    if (!u) { if (!origin) this.watchPromise(run, text); return }
    if (origin) { await this.escalate(runId, run.botId, u); return }
    // Lượt nhắc không bao giờ tự nhắc tiếp (chỉ một lần mỗi lượt gốc).
    if (run.trigger === 'done_check') return
    await projector.postSystem(run.botId, runId, [{ type: 'card', card: { kind: 'unverified-note', state: 'open', text: noticeText(u), runId } }])
    await this.o.bots.nudge(runId, NUDGE_TEXT(u))
  }

  /** Thẻ riêng, không dùng thẻ "Dừng giao việc" (thẻ đó cần tên bot bị dừng). */
  private async escalate(runId: string, botId: string, u: Unverified) {
    await this.o.projector.postSystem(botId, runId, [{ type: 'card', card: { kind: 'unverified', text: `Bot báo xong nhưng chưa có kết quả, cần bạn xem · ${noticeText(u)}`, runId } }])
  }

  private async names(botIds: string[]) {
    if (!botIds.length) return []
    const rows = await this.o.db.select({ id: schema.bot.id, name: schema.bot.name }).from(schema.bot).where(inArray(schema.bot.id, botIds))
    return botIds.map((id) => rows.find((r) => r.id === id)?.name ?? 'bot khác')
  }
}
