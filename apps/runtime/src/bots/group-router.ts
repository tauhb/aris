import { fallbackBot, withCardWaitNote, type GroupRouteT, type GroupWakeMember, type RouteReason } from '@aris/contracts'
import { appendEvent, appendMessage, groupLines, groupMembers, groupOfThread, hasOpenCardOfRun, openWake, schema, usableChain, type Db, type GroupWake, type Tx } from '@aris/db'
import { and, asc, eq, inArray, isNull } from 'drizzle-orm'
import { routeContext, type RouteAnswer, type RouteAsk } from './group-route-model.ts'

/** Tin chờ quá chừng này thì thôi: không trả lời muộn vào cuộc nói chuyện đã trôi qua. */
export const PENDING_MS = 2 * 60_000
/** groupLines tải và giải mã mọi tin trong dải rồi mới cắt: chỉ lùi chừng này seq, đủ cho ngữ cảnh. */
const READ_BACK = 200
type Row = typeof schema.groupRoute.$inferSelect

/** GĐ 2: tin không gọi ai, hay gọi nhiều bot, chờ Model phụ chọn bot. Dòng `pending` là hàng đợi bền; mỗi nhóm xử lý lần lượt. */
export class GroupRouter {
  private chains = new Map<string, Promise<void>>()

  constructor(private o: {
    db: Db; master: Buffer
    /** Runtime đang tắt: dòng chưa chốt để nguyên `pending` cho lần khởi động sau. */
    signal: AbortSignal
    groups: { wake(p: { threadId: string; seq: number; wakes: GroupWake[] }): Promise<void> }
    /** Che bí mật đã lưu của space trước khi gửi ra ngoài. */
    redact(spaceId: string): Promise<(t: string) => string>
    ask(p: RouteAsk): Promise<RouteAnswer>
    /** Tin gọi nhiều bot: bot nào được nhờ làm. */
    judge(p: RouteAsk): Promise<RouteAnswer>
  }) {}

  async route(messageId: string): Promise<void> {
    const [row] = await this.o.db.select().from(schema.groupRoute).where(eq(schema.groupRoute.messageId, messageId))
    if (row?.status === 'pending') await this.enqueue(row.threadId)
  }

  /** Lúc khởi động và mỗi phút: làm tiếp dòng còn chờ (API gọi hỏng, hay runtime vừa bật lại). Nhóm khác nhau chạy song song. */
  async sweep(): Promise<void> {
    const r = schema.groupRoute
    const rows = await this.o.db.selectDistinct({ threadId: r.threadId }).from(r).where(eq(r.status, 'pending'))
    await Promise.all(rows.map((x) => this.enqueue(x.threadId)))
  }

  private async enqueue(threadId: string) {
    const p = (this.chains.get(threadId) ?? Promise.resolve()).then(() => this.drain(threadId)).catch((e) => console.error('[nhóm] chọn bot:', (e as Error).message))
    this.chains.set(threadId, p)
    await p
    if (this.chains.get(threadId) === p) this.chains.delete(threadId)
  }

  /** Mọi tin còn chờ của nhóm, theo thứ tự tin. Một tin lỗi không giữ các tin sau; vòng quét thử lại nó. */
  private async drain(threadId: string) {
    const r = schema.groupRoute, m = schema.message
    const rows = await this.o.db.select({ id: r.messageId }).from(r).innerJoin(m, eq(m.id, r.messageId)).where(and(eq(r.threadId, threadId), eq(r.status, 'pending'))).orderBy(asc(m.seq))
    for (const x of rows) await this.decide(x.id).catch((e) => console.error('[nhóm] chọn bot:', (e as Error).message))
  }

  private async decide(messageId: string) {
    if (this.o.signal.aborted) return
    const [row] = await this.o.db.select().from(schema.groupRoute).where(eq(schema.groupRoute.messageId, messageId))
    if (row?.status !== 'pending') return
    if (Date.now() - row.createdAt.getTime() > PENDING_MS) return this.expire(messageId)
    const ask = await this.askOf(row)
    const answer = await (row.reason === 'multi_direct' ? this.o.judge(ask) : this.o.ask(ask))
    // Tắt runtime cũng cắt lời gọi model và trông như quá giờ: không phải lý do để bot chính trả lời.
    if (this.o.signal.aborted) return
    const out = await this.o.db.transaction((tx) => this.commit(tx, messageId, ask.userId, answer))
    // Vừa tắt sau khi chốt: lượt nằm ở waiting, groups.resume nhặt lại khi khởi động.
    // Không chờ: runner khởi động có thể cả phút, tin sau của nhóm vẫn phải được chọn bot trong hạn.
    if (out?.wakes.length && !this.o.signal.aborted) void this.o.groups.wake(out).catch((e) => console.error('[nhóm] đánh thức bot:', (e as Error).message))
  }

  private async expire(messageId: string) {
    const R = schema.groupRoute
    await this.o.db.transaction(async (tx) => {
      const [row] = await tx.update(R).set({ status: 'expired', stage: 'fallback', reason: 'expired', decidedAt: new Date() }).where(and(eq(R.messageId, messageId), eq(R.status, 'pending'))).returning()
      if (row) await this.emit(tx, row)
    })
  }

  private async askOf(row: Row): Promise<RouteAsk> {
    const M = schema.message, B = schema.bot
    const [msg] = await this.o.db.select({ seq: M.seq, authorId: M.authorId }).from(M).where(eq(M.id, row.messageId))
    const redact = await this.o.redact(row.spaceId)
    const read = await this.o.db.transaction((tx) => groupLines(tx, this.o.master, { threadId: row.threadId, afterSeq: Math.max(0, msg!.seq - READ_BACK), uptoSeq: msg!.seq, limit: 13 }))
    // Che trước khi routeContext cắt: bí mật vắt qua mốc cắt thì phần còn lại không khớp bộ che.
    const lines = read.lines.map((l) => ({ ...l, text: redact(l.text) }))
    const times = new Map((await this.o.db.select({ id: M.id, at: M.createdAt }).from(M).where(inArray(M.id, lines.map((l) => l.id)))).map((x) => [x.id, x.at]))
    const bots = await this.o.db.select({ id: B.id, name: B.name, description: B.description }).from(B).where(inArray(B.id, row.candidateBotIds))
    return {
      orgId: row.orgId, spaceId: row.spaceId, userId: msg!.authorId!, text: lines.find((l) => l.id === row.messageId)?.text ?? '',
      lines: routeContext(lines.filter((l) => l.id !== row.messageId), new Date(), (l) => times.get(l.id)!),
      // Giữ thứ tự ứng viên của dòng log.
      candidates: row.candidateBotIds.flatMap((id) => { const b = bots.find((x) => x.id === id); return b ? [{ botId: b.id, name: b.name, description: redact(b.description) }] : [] }),
    }
  }

  /** Khoá nhóm rồi khoá dòng: Dừng nhóm, gỡ bot hay tắt cờ trong lúc chờ model đều được thấy. Trả null nếu dòng đã đóng. */
  private async commit(tx: Tx, messageId: string, userId: string, a: RouteAnswer) {
    const R = schema.groupRoute, M = schema.message, S = schema.spaceMember
    const [head] = await tx.select({ threadId: R.threadId }).from(R).where(eq(R.messageId, messageId))
    if (!head) return null
    await tx.select({ id: schema.botGroup.id }).from(schema.botGroup).where(eq(schema.botGroup.threadId, head.threadId)).for('update')
    const [row] = await tx.select().from(R).where(eq(R.messageId, messageId)).for('update')
    if (row?.status !== 'pending') return null
    const g = await groupOfThread(tx, row.threadId)
    const [inSpace] = await tx.select({ u: S.userId }).from(S).where(and(eq(S.spaceId, row.spaceId), eq(S.userId, userId)))
    const members = g && !g.archivedAt && inSpace ? await this.members(tx, g.id) : []
    const pick = this.pick(row, a, members, g?.mainBotId ?? null)
    const wakes: GroupWake[] = [], cardWaits: string[] = []
    for (const botId of pick.botIds) {
      const { waitsCard, ...wake } = await openWake(tx, { orgId: row.orgId, spaceId: row.spaceId, threadId: row.threadId, botId, userId, direct: pick.direct, mayPass: pick.mayPass, hasOpenCard: (runId) => hasOpenCardOfRun(tx, runId) })
      wakes.push(wake)
      if (waitsCard) cardWaits.push(members.find((m) => m.botId === botId)!.name)
    }
    const runIds = wakes.map((w) => w.runId)
    const [done] = await tx.update(R).set({ status: 'decided', stage: a.ok ? 'model' : 'fallback', reason: pick.reason, selectedBotIds: pick.botIds, runIds, model: a.model, latencyMs: a.latencyMs, errorCode: a.ok ? null : a.error, decidedAt: new Date() })
      .where(eq(R.messageId, messageId)).returning()
    const [msg] = await tx.select({ seq: M.seq }).from(M).where(eq(M.id, messageId))
    // Tiêu đề lượt và việc tự nhớ tìm tin theo run_id, như khi API tạo lượt.
    if (runIds[0]) await tx.update(M).set({ runId: runIds[0] }).where(and(eq(M.id, messageId), isNull(M.runId)))
    await this.emit(tx, done!)
    const note = withCardWaitNote(pick.note, cardWaits)
    if (note) {
      const m = await appendMessage(tx, this.o.master, { threadId: row.threadId, role: 'system', blocks: [{ type: 'text', text: note }] })
      await appendEvent(tx, this.o.master, { threadId: row.threadId, event: { type: 'thread.message.created', message: m } })
    }
    return { threadId: row.threadId, seq: msg!.seq, wakes }
  }

  private pick(row: Row, a: RouteAnswer, members: GroupWakeMember[], mainBotId: string | null): { botIds: string[]; reason: RouteReason; direct: boolean; mayPass: boolean; note: string | null } {
    const stale = { botIds: [], reason: 'stale' as const, direct: false, mayPass: true, note: null }
    if (row.reason === 'multi_direct') {
      // Gọi đích danh nên không xét cờ tự trả lời. Judge hỏng: mọi bot được gọi đều chạy.
      // Lọc trên candidateBotIds để giữ thứ tự thành viên như groups.send, không theo thứ tự model trả.
      const botIds = row.candidateBotIds.filter((id) => (!a.ok || a.botIds.includes(id)) && members.some((m) => m.botId === id && m.usable))
      return botIds.length ? { botIds, reason: 'multi_direct', direct: true, mayPass: !a.ok, note: null } : stale
    }
    if (!a.ok) {
      const f = fallbackBot(members, mainBotId)
      return f ? { botIds: [f.botId], reason: 'needs_model', direct: false, mayPass: true, note: f.note } : stale
    }
    const ok = members.length > 0 && a.botIds.every((id) => members.some((m) => m.botId === id && m.usable && m.autoReply))
    return ok ? { botIds: a.botIds, reason: a.reason, direct: false, mayPass: true, note: null } : stale
  }

  /** Cùng điều kiện nhận việc với groupMemberRows của API. */
  private async members(tx: Tx, groupId: string): Promise<GroupWakeMember[]> {
    const out = []
    for (const m of await groupMembers(tx, groupId)) {
      const [b] = await tx.select().from(schema.bot).where(eq(schema.bot.id, m.botId))
      out.push({ botId: m.botId, name: m.name, autoReply: m.autoReply, usable: !!b && !b.archivedAt && b.engine !== 'agent' && (await usableChain(tx, b)).length > 0 })
    }
    return out
  }

  private async emit(tx: Tx, r: Row) {
    const route: GroupRouteT = { messageId: r.messageId, status: r.status, reason: r.reason, botIds: r.selectedBotIds, runIds: r.runIds }
    await appendEvent(tx, this.o.master, { threadId: r.threadId, event: { type: 'group.routed', route } })
  }
}
