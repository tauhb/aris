import { and, asc, eq, inArray, isNull, ne, type SQL, sql } from 'drizzle-orm'
import { advanceReadSeq, noteReadAuthors, appendEvent, effectiveMode, groupInherit, groupLines, groupMembers, groupOfThread, neverParked, schema, type Db, type GroupLine, type GroupWake, type Mode, type Tx, wakeSeqsOfRun } from '@aris/db'
import type { BridgeCall, BridgeResult } from '../computers/bridge-calls.ts'
import { HandError } from '../computers/hub.ts'
import type { Projector } from '../projector.ts'
import { removeGroupSession } from '../session-dirs.ts'
import { groupSession, isGroupSession, threadOfSession, type SessionKey } from '../session-key.ts'
import type { Supervisor } from '../supervisor.ts'
import { FIRST_READ, frameLines, NEXT_READ, windowOf } from './group-window.ts'

const READ_MAX_LINES = 20
const NO_NEW = '[Không có tin mới trong nhóm.]'
const DRAFT_HIDDEN = '[Phần bạn đang viết dở, nếu có, chưa hiện trong nhóm. Còn cần thì viết lại đầy đủ.]'
/** Lượt queued lúc nối lại có thể đã đẩy read_seq trước khi runtime chết: đọc lại chừng này seq cuối để tin của người không mất. */
export const RESUME_TAIL = 5
/** Chờ phiên của bot rời nhóm hết lượt tối đa chừng này trước khi xoá thư mục; quá thì lần khởi động sau quét. */
const DROP_WAIT_MS = 30_000
export const isGroupReadCall = (tool: string) => tool === 'group.read'

export type Wake = GroupWake

/**
 * Lượt còn sống: còn `queued` (drain vừa đưa ra khỏi hàng), hoặc đang chạy mà chưa ai bấm Dừng.
 * Mọi chỗ sắp đưa việc mới vào từ một lượt kiểm ở đây: lượt đã huỷ, lỗi, xong hay đang chờ huỷ thì không đọc nhóm, không giao việc.
 */
export async function runAlive(db: Pick<Db, 'select'>, projector: Pick<Projector, 'isCancelRequested'>, runId: string): Promise<boolean> {
  const [r] = await db.select({ status: schema.run.status }).from(schema.run).where(eq(schema.run.id, runId))
  return r?.status === 'queued' || (r?.status === 'running' && !projector.isCancelRequested(runId))
}

export class Groups {
  /** Lượt đã đưa vào hàng trong lúc khởi động, để resume và wake đến cùng lúc không gửi một lượt hai lần. Xong resume thì thành null, không lớn dần. */
  private woken: Set<string> | null = new Set()

  constructor(private o: {
    db: Db; master: Buffer
    projector: Pick<Projector, 'failRun' | 'isCancelRequested' | 'unskipRun'>
    supervisor: Pick<Supervisor, 'prompt' | 'cancel' | 'memoryChanged' | 'whenNoTurn' | 'closeSession'>
    /** Có thì bot rời nhóm (hay nhóm lưu trữ) bị xoá thư mục session của cặp sau khi phiên dừng. */
    dataDir?: string
  }) {}

  /** Người khởi động lượt (tên), cờ others_joined và may_pass, cho dòng nhắc trong khung tin. */
  private async serving(tx: Tx, runId: string): Promise<{ name: string | null; joined: boolean; mayPass: boolean }> {
    const [r] = await tx.select({ startedBy: schema.run.startedBy, joined: schema.run.othersJoined, mayPass: schema.run.mayPass }).from(schema.run).where(eq(schema.run.id, runId))
    if (!r?.startedBy) return { name: null, joined: !!r?.joined, mayPass: !!r?.mayPass }
    const [u] = await tx.select({ name: schema.user.name }).from(schema.user).where(eq(schema.user.id, r.startedBy))
    return { name: u?.name ?? null, joined: r.joined, mayPass: r.mayPass }
  }

  /** Nhiễm và sàn của phần vừa đọc vào lượt đang đọc. Sàn null là chưa có gì siết, giữ null để gate không coi là có sàn. */
  private async applyInherit(tx: Tx, p: { threadId: string; botId: string; runId: string; afterSeq: number; uptoSeq: number }) {
    const g = await groupInherit(tx, { threadId: p.threadId, afterSeq: p.afterSeq, uptoSeq: p.uptoSeq, readerBotId: p.botId })
    const r = schema.run
    const [cur] = await tx.select({ floor: r.approvalFloor }).from(r).where(eq(r.id, p.runId)).for('update')
    if (!cur) return
    const floor = g.floor === 'never' ? cur.floor : effectiveMode((cur.floor ?? 'never') as Mode, g.floor)
    await tx.update(r).set({ approvalFloor: floor, ...(g.tainted ? { tainted: true, taintSource: sql`coalesce(${r.taintSource}, ${g.taintSource})` } : {}) }).where(eq(r.id, p.runId))
  }

  /**
   * Đọc tin mới, tính nhiễm và đẩy read_seq trong một transaction, ngay trước khi lượt chạy: tin nhiễm đến lúc bot xếp hàng cũng có sàn duyệt.
   * Nhiễm tính trên cả dải từ tin đầu tới tin cuối đang hiện, kể cả tin ẩn hay đã đọc nằm giữa (tin đánh thức cũ kéo dải lùi lại).
   * Tin ẩn ngoài dải không tính vì chưa vào prompt; đọc lại bằng read_history thì tính lúc đó.
   * `skip`: tin bot đã nhận qua đường khác (lời giao, kết quả gom) không đưa lần nữa, nhưng read_seq vẫn đi qua nó.
   * `tail`: không có dòng mới thì đọc lại chừng này seq cuối, read_seq không lùi. Chỉ đường nối lại dùng.
   * `mustWake`: lượt mới luôn mang mọi tin đã gọi nó, vì lượt chạy trước có thể đã đọc chúng làm ngữ cảnh. Lái thì không đọc lại tin đã đọc.
   */
  async readInto(p: { threadId: string; botId: string; runId: string; wakeSeq?: number; mustWake?: boolean; skip?: (l: GroupLine) => boolean; tail?: number }): Promise<string> {
    return this.o.db.transaction(async (tx) => {
      const g = await groupOfThread(tx, p.threadId)
      if (!g || g.archivedAt) throw new HandError('NOT_FOUND', 'không có nhóm')
      const m = schema.groupMember
      const [row] = await tx.select({ readSeq: m.readSeq }).from(m).where(and(eq(m.groupId, g.id), eq(m.botId, p.botId), isNull(m.removedAt))).for('update')
      if (!row) throw new HandError('DENIED', 'bot không ở trong nhóm này')
      const first = row.readSeq === 0
      const limit = first ? FIRST_READ : NEXT_READ, selfBotId = first ? undefined : p.botId
      // Hỏi nhật ký trước khi đọc nhóm: tin gọi vừa ghi xen giữa không làm read_seq nhảy qua tin chưa đọc.
      const called = [...new Set([...(p.wakeSeq ? [p.wakeSeq] : []), ...(p.mustWake ? await wakeSeqsOfRun(tx, p.runId) : [])])].sort((a, b) => a - b)
      let got = await groupLines(tx, this.o.master, { threadId: p.threadId, afterSeq: row.readSeq, limit, selfBotId })
      if (!got.lines.length && p.tail) got = await groupLines(tx, this.o.master, { threadId: p.threadId, afterSeq: Math.max(0, row.readSeq - p.tail), limit, selfBotId })
      // Tin đánh thức ngoài cửa sổ (nhiều tin mới hơn, hoặc lượt trước đã đọc) thì lấy riêng. Lái mà đã đọc rồi thì thôi.
      const extra: GroupLine[] = []
      for (const seq of called) {
        if (got.lines.some((l) => l.seq === seq) || (!p.mustWake && seq <= row.readSeq)) continue
        extra.push(...(await groupLines(tx, this.o.master, { threadId: p.threadId, afterSeq: seq - 1, uptoSeq: seq, limit: 1 })).lines)
      }
      const lines = [...extra, ...got.lines]
      const kept = p.skip ? lines.filter((l) => !p.skip!(l)) : lines
      // Tin gọi chưa đọc đã nằm trong got.total, chỉ cộng tin đã đọc.
      const total = got.total + extra.filter((l) => l.seq <= row.readSeq).length - (lines.length - kept.length)
      const w = windowOf({ lines: kept, total, wakeSeqs: called })
      const [me] = (await groupMembers(tx, g.id)).filter((x) => x.botId === p.botId)
      const maxLine = lines.reduce((a, l) => Math.max(a, l.seq), row.readSeq)
      if (w.shown.length) await this.applyInherit(tx, { threadId: p.threadId, botId: p.botId, runId: p.runId, afterSeq: w.shown[0]!.seq - 1, uptoSeq: w.shown.at(-1)!.seq })
      await advanceReadSeq(tx, p.threadId, p.botId, maxLine)
      await noteReadAuthors(tx, p.runId, w.shown.map((l) => l.id))
      return w.shown.length ? frameLines({ group: g.name, me: me?.name ?? '', shown: w.shown, hidden: Math.max(0, w.hidden), oldestSeq: (w.shown.find((l) => !called.includes(l.seq)) ?? w.shown[0]!).seq, cut: w.cut, serving: await this.serving(tx, p.runId) }) : NO_NEW
    })
  }

  /**
   * Vì sao bot không còn nhận lượt trong nhóm của thread: nhóm đã lưu trữ hay bot đã rời. null là còn nhận, hoặc thread không phải nhóm.
   * Mọi đường sắp chạy hay sắp tạo lượt nhóm kiểm ở đây, để lượt đó được huỷ êm thay vì chạy hay báo lỗi trong nhóm.
   */
  async gone(threadId: string, botId: string): Promise<string | null> {
    return this.o.db.transaction(async (tx) => {
      const g = await groupOfThread(tx, threadId)
      if (!g) return null
      if (g.archivedAt) return 'ở trong nhóm đã lưu trữ'
      return (await groupMembers(tx, g.id)).some((m) => m.botId === botId) ? null : 'đã rời nhóm'
    })
  }

  /** Lượt sắp chạy trong nhóm mà bot không còn nhận lượt ở đó: huỷ êm. Lượt không còn chờ thì mới đánh lỗi để supervisor thấy lượt đã kết thúc. */
  private async dropIfGone(threadId: string, botId: string, runId: string): Promise<boolean> {
    const why = await this.gone(threadId, botId)
    if (!why) return false
    if (!(await this.cancelPendingRun(runId))) await this.o.projector.failRun(runId, `Bot ${why}.`)
    return true
  }

  /** Lượt mới đi qua hàng của phiên và đọc tin lúc chạy. Bot đang chạy thì lái đúng lượt của nó. `none`: lượt đang chờ sẽ tự đọc. */
  async wake(p: { threadId: string; seq: number; wakes: Wake[] }): Promise<void> {
    await Promise.all(p.wakes.map((w) => this.wakeOne(p.threadId, p.seq, w).catch(async (e) => {
      await this.o.projector.failRun(w.runId, (e as Error).message).catch((e2) => console.error('[group] failRun:', (e2 as Error).message))
    })))
  }

  private async wakeOne(threadId: string, seq: number, w: Wake, o: { tail?: number } = {}) {
    if (w.mode === 'none') return
    const session = groupSession(w.botId, threadId)
    if (w.mode === 'steer') {
      // Nhóm vừa lưu trữ hay bot vừa rời: lượt đang chạy sẽ bị changed dừng, không lái và không đánh lỗi nó.
      if (await this.gone(threadId, w.botId)) return
      const text = await this.readInto({ threadId, botId: w.botId, runId: w.runId, wakeSeq: seq })
      // Tin đã nằm ở lần lái trước: không cắt ngang lượt chỉ để báo không có gì.
      if (text === NO_NEW) return
      // Lượt còn quyền pass thì projector bỏ phần viết dở, còn bridge báo model câu trước dừng giữa chừng: không nói rõ thì model viết tiếp như thể nhóm đã đọc.
      const [r] = await this.o.db.select({ mayPass: schema.run.mayPass }).from(schema.run).where(eq(schema.run.id, w.runId))
      await this.o.supervisor.prompt({ botId: session, runId: w.runId, text: r?.mayPass ? `${text}\n${DRAFT_HIDDEN}` : text, mode: 'steer' })
      // Sau khi gửi: bot còn pass được trong lúc prompt chuẩn bị, pass đó chưa thấy tin này nên không được bỏ câu trả lời.
      this.o.projector.unskipRun(w.runId)
      return
    }
    if (this.woken?.has(w.runId)) return
    this.woken?.add(w.runId)
    await this.o.supervisor.prompt({
      botId: session, runId: w.runId, text: '', mode: 'queue',
      onStart: async () => {
        // drain đã đổi waiting→queued trước khi gọi đây: lượt không còn sống là đã bị huỷ hoặc API đã đánh lỗi (đánh thức lỗi) lúc còn chờ.
        // Chưa đọc gì nên không đẩy read_seq. Supervisor thấy lượt đã kết thúc và không gửi.
        if (!(await runAlive(this.o.db, this.o.projector, w.runId))) return ''
        if (await this.dropIfGone(threadId, w.botId, w.runId)) return ''
        try { return await this.readInto({ threadId, botId: w.botId, runId: w.runId, wakeSeq: seq, mustWake: true, tail: o.tail }) } catch (e) {
          // Bot vừa bị gỡ giữa bước kiểm ở trên và lúc đọc: vẫn huỷ êm.
          if (await this.dropIfGone(threadId, w.botId, w.runId)) return ''
          throw e
        }
      },
    })
  }

  /** Runtime khởi động lại: lượt của người trong nhóm còn trong hàng được gửi lại, cũ trước. Hàng run là hàng đánh thức bền, nội dung đọc lúc chạy. */
  async resume(): Promise<void> {
    const r = schema.run
    const rows = await this.o.db.select({ id: r.id, botId: r.botId, threadId: r.threadId, status: r.status }).from(r).innerJoin(schema.thread, eq(schema.thread.id, r.threadId))
      .where(and(eq(schema.thread.kind, 'group'), eq(r.trigger, 'user'), inArray(r.status, ['waiting', 'queued']), neverParked())).orderBy(asc(r.createdAt))
    for (const x of rows) {
      if (this.woken?.has(x.id)) continue
      // Có điều kiện: lượt vừa bị huỷ hay vừa chạy sau lúc chụp danh sách thì giữ nguyên, không gửi lại.
      const back = await this.o.db.update(r).set({ status: 'waiting' }).where(and(eq(r.id, x.id), inArray(r.status, ['waiting', 'queued']))).returning({ id: r.id })
      if (!back.length) continue
      // seq 0: không biết tin đánh thức ở đây, readInto lấy từ nhật ký chọn bot. Trạng thái lấy từ ảnh chụp, trước khi đổi về waiting.
      await this.wakeOne(x.threadId, 0, { botId: x.botId, runId: x.id, mode: 'new' }, { tail: x.status === 'queued' ? RESUME_TAIL : undefined }).catch((e) => this.o.projector.failRun(x.id, (e as Error).message).catch(() => {}))
    }
    this.woken = null
  }

  /** Nút ở ô nhắn dừng mọi bot trong nhóm, nút của từng bot chỉ dừng bot đó (mục 12). */
  async stop(p: { threadId: string; botId?: string; /** Mốc của lần Dừng (supervisor.cancel). */ runIds?: string[] }) {
    const g = await this.o.db.transaction((tx) => groupOfThread(tx, p.threadId))
    if (!g) throw new HandError('NOT_FOUND', 'không có nhóm')
    const ids = p.botId ? [p.botId] : (await this.o.db.transaction((tx) => groupMembers(tx, g.id))).map((m) => m.botId)
    const out = await Promise.all(ids.map((b) => this.o.supervisor.cancel(groupSession(b, p.threadId), { stop: true, ...(p.runIds ? { runIds: p.runIds } : {}) })))
    // API đã huỷ lượt chờ trước khi gọi đây, nhưng bot đang chạy có thể vừa ghi thêm lượt chờ (message_bot) trong khe đó.
    // Huỷ sau cancel: từ lúc này lượt của phiên đã có yêu cầu huỷ nên không ghi thêm được nữa.
    // Lượt của người còn chờ ở đây là tin gửi sau khi bấm Dừng (tin trước đó API đã huỷ): để nó chạy. Lượt từng đỗ được duyệt đã do cancel đóng.
    if (ids.length) await this.cancelPending(and(inArray(schema.run.botId, ids), eq(schema.run.threadId, p.threadId), ne(schema.run.trigger, 'user')))
    return { liveSubagents: out.reduce((n, x) => n + x.liveSubagents, 0), failedStale: out.reduce((n, x) => n + x.failedStale, 0) }
  }

  /** Huỷ lượt chưa chạy của bot trong các thread đó, kèm sự kiện cho màn hình. Lượt còn trong hàng của supervisor sẽ bị bỏ lúc tới lượt. */
  private async cancelQueued(botIds: string[], threadIds: string[]) {
    if (!botIds.length || !threadIds.length) return
    await this.cancelPending(and(inArray(schema.run.botId, botIds), inArray(schema.run.threadId, threadIds)))
  }

  /** Xoá hẳn bot: huỷ mọi lượt chưa chạy của bot ở mọi thread (riêng lẫn nhóm), như `cancelQueued`. Trả số lượt đã huỷ. */
  async cancelPendingOfBot(botId: string): Promise<number> {
    return this.cancelPending(eq(schema.run.botId, botId))
  }

  /** Huỷ đúng một lượt chưa chạy, như `cancelQueued`. Lượt đã chạy hay đã kết thúc thì không đổi; trả true nếu đã huỷ. */
  async cancelPendingRun(runId: string): Promise<boolean> {
    return (await this.cancelPending(eq(schema.run.id, runId))) > 0
  }

  private async cancelPending(where: SQL | undefined): Promise<number> {
    const r = schema.run
    const stale = await this.o.db.update(r).set({ status: 'cancelled', endedAt: new Date() })
      .where(and(where, inArray(r.status, ['waiting', 'queued']))).returning({ id: r.id, threadId: r.threadId })
    for (const s of stale) await this.o.db.transaction((tx) => appendEvent(tx, this.o.master, { threadId: s.threadId, runId: s.id, event: { type: 'run.cancelled', runId: s.id } }))
    return stale.length
  }

  /** Lưu trữ bot: huỷ lượt còn trong hàng, dừng mọi phiên nhóm của bot rồi xoá thư mục session của các cặp đó. Phiên riêng: xoá hẳn thì purgeBotSessions dừng. */
  async stopBot(botId: string) {
    const m = schema.groupMember
    const rows = await this.o.db.select({ threadId: schema.botGroup.threadId }).from(m).innerJoin(schema.botGroup, eq(schema.botGroup.id, m.groupId)).where(eq(m.botId, botId))
    if (!rows.length) return
    await this.cancelQueued([botId], rows.map((x) => x.threadId))
    await Promise.all(rows.map((x) => this.o.supervisor.cancel(groupSession(botId, x.threadId), { stop: true }).catch((e) => console.error('[group] stopBot:', (e as Error).message))))
    for (const x of rows) this.queueDrop(botId, x.threadId)
  }

  /** Thành viên hay tên nhóm đổi: khối thông tin nhóm của mọi bot phải đọc lại, bot rời thì dừng rồi xoá thư mục session của cặp. Lưu trữ nhóm gửi mọi thành viên trong `removed`. */
  async changed(p: { threadId: string; removed: string[] }) {
    const g = await this.o.db.transaction((tx) => groupOfThread(tx, p.threadId))
    if (!g) return
    for (const m of await this.o.db.transaction((tx) => groupMembers(tx, g.id))) this.o.supervisor.memoryChanged(g.spaceId, m.botId)
    await Promise.all(p.removed.map(async (b) => {
      try {
        await this.cancelQueued([b], [p.threadId])
        await this.o.supervisor.cancel(groupSession(b, p.threadId), { stop: true })
      } catch (e) { console.error('[group] changed:', (e as Error).message); return }
      this.queueDrop(b, p.threadId)
    }))
    // Như stop: bot đang chạy có thể vừa ghi thêm lượt chờ trong khe giữa lần huỷ đầu và cancel.
    await this.cancelQueued(p.removed, [p.threadId]).catch((e) => console.error('[group] changed:', (e as Error).message))
  }

  /** Chạy nền: runner còn đang huỷ lượt (dsh ghi session lúc dừng), xoá thư mục lúc đó làm turn/end không bao giờ tới. */
  private queueDrop(botId: string, threadId: string) {
    this.dropping = this.dropping.then(() => this.dropDir(botId, threadId)).catch((e) => console.error('[group] xoá thư mục session:', (e as Error).message))
  }

  /**
   * Việc xoá thư mục chạy nền, lần lượt từng cặp (lưu trữ nhóm có N bot đang bận có thể mất tới N×30 giây); test chờ ở đây.
   */
  dropping: Promise<void> = Promise.resolve()

  /** Bot chưa lưu trữ vẫn là thành viên chưa rời của nhóm chưa lưu trữ (đã được thêm lại): không đụng phiên của nó. */
  private async stillMember(botId: string, threadId: string) {
    const g = await this.o.db.transaction((tx) => groupOfThread(tx, threadId))
    return !!g && !g.archivedAt && (await this.o.db.transaction((tx) => groupMembers(tx, g.id))).some((m) => m.botId === botId && !m.archivedAt)
  }

  /**
   * Hết lượt, đóng hẳn phiên trong runner, rồi mới xoá. Agent còn mở mà thư mục mất thì lần ghi sau của dsh lỗi ENOENT,
   * và bot được thêm lại sẽ dùng agent cũ đó vì supervisor tưởng phiên còn mở. Bước nào không xong thì để lần quét lúc khởi động.
   * Lượt runner tự mở (vòng goal, cha được con đánh thức) không có mục lượt nên whenNoTurn không thấy; session.close huỷ và chờ chúng.
   */
  private async dropDir(botId: string, threadId: string) {
    if (!this.o.dataDir) return
    const session = groupSession(botId, threadId)
    if (!(await this.o.supervisor.whenNoTurn(session, DROP_WAIT_MS))) {
      console.warn(`[group] phiên ${botId} ở nhóm ${threadId} còn lượt sau ${DROP_WAIT_MS / 1000}s: chưa xoá thư mục, để lần khởi động sau quét`)
      return
    }
    if (await this.stillMember(botId, threadId)) return
    if (!(await this.o.supervisor.closeSession(session))) {
      console.warn(`[group] không đóng được phiên ${botId} ở nhóm ${threadId}: chưa xoá thư mục, để lần khởi động sau quét`)
      return
    }
    // Kiểm lại: bot có thể vừa được thêm lại trong lúc đóng.
    if (await this.stillMember(botId, threadId)) return
    removeGroupSession(this.o.dataDir, botId, threadId)
  }

  /** read_history dạng g:<seq> trong phiên nhóm: đọc tin cũ của thread và nhận nhiễm của phần vừa đọc. */
  private async readOld(session: SessionKey | undefined, botId: string, runId: string | undefined, a: { seq?: unknown; before?: unknown; after?: unknown }) {
    if (!session || !isGroupSession(session) || !runId) throw new HandError('DENIED', 'chỉ đọc được trong phiên nhóm')
    const threadId = threadOfSession(session)!
    const seq = Number(a.seq)
    if (!Number.isInteger(seq) || seq < 1) throw new HandError('BAD_PARAMS', 'eventId sai, dạng g:<số>')
    const clamp = (v: unknown, d: number) => (typeof v === 'number' && v >= 0 ? Math.min(Math.floor(v), READ_MAX_LINES) : d)
    const before = clamp(a.before, 5), after = clamp(a.after, 5)
    return this.o.db.transaction(async (tx) => {
      // Nhiễm ghi lên lượt gọi: lượt phải đúng của bot này và ở đúng thread của phiên, như BotMessages.send.
      const [run] = await tx.select({ botId: schema.run.botId, threadId: schema.run.threadId }).from(schema.run).where(eq(schema.run.id, runId))
      if (!run || run.botId !== botId || run.threadId !== threadId) throw new HandError('DENIED', 'lượt không thuộc bot này hoặc không ở nhóm này')
      const g = await groupOfThread(tx, threadId)
      if (!g || !(await groupMembers(tx, g.id)).some((m) => m.botId === botId)) throw new HandError('DENIED', 'bot không ở trong nhóm này')
      const older = await groupLines(tx, this.o.master, { threadId, afterSeq: 0, uptoSeq: seq - 1, limit: before })
      const newer = (await groupLines(tx, this.o.master, { threadId, afterSeq: seq - 1, limit: 100_000 })).lines.slice(0, after + 1)
      const lines = [...older.lines, ...newer]
      if (lines.length) await this.applyInherit(tx, { threadId, botId, runId, afterSeq: lines[0]!.seq - 1, uptoSeq: lines.at(-1)!.seq })
      await noteReadAuthors(tx, runId, lines.map((l) => l.id))
      return frameLines({ group: g.name, me: '', shown: lines, hidden: 0, oldestSeq: lines[0]?.seq ?? seq, cut: [], serving: await this.serving(tx, runId) })
    })
  }

  async handleCall(scope: string, m: BridgeCall | (Omit<BridgeCall, 'tool'> & { tool: string })): Promise<BridgeResult> {
    try {
      const [b] = await this.o.db.select({ spaceId: schema.bot.spaceId }).from(schema.bot).where(eq(schema.bot.id, m.botId))
      if (!b || `space:${b.spaceId}` !== scope) throw new HandError('DENIED', 'bot không thuộc runner này')
      return { type: 'computer.result', callId: m.callId, ok: true, text: await this.readOld(m.session, m.botId, m.runId, (m.args ?? {}) as { seq?: unknown; before?: unknown; after?: unknown }) }
    } catch (e) {
      return { type: 'computer.result', callId: m.callId, ok: false, text: `[${e instanceof HandError ? e.code : 'INTERNAL'}] ${(e as Error).message}` }
    }
  }
}
