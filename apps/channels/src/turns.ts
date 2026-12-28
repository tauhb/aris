import { and, asc, desc, eq, inArray, isNull, lte, ne, or, sql } from 'drizzle-orm'
import { CARE, CHANNEL_TEXT_MAX, GROUP_CONTEXT, isWindowKind, normalizeHandoff, replyWindow, ROOM, type GuestTurnInput, type HandoffReason, type GuestTurnResult } from '@aris/contracts/channels'
import { addChannelUsage, channelSpaceKey, openChannelText, openRoomText, ownerTimezone, roomBots, schema, type ChannelRow, type ChannelThreadRow, type GuestThreadRef } from '@aris/db'
import type { Deps } from './deps.ts'
import { openHandoff } from './handoff.ts'
import { overLimit } from './limits.ts'
import { enqueue, insertMessage, loadChannel, setThread, staffNote } from './store.ts'
import { frameGuestInput, frameRoomInput, splitText, voiceText, type FrameLine } from './text.ts'
import { roomLines } from './rooms/context.ts'
import { retryConflict, setRoomThreads } from './rooms/ingest.ts'
import { mentionText } from './rooms/keys.ts'
import { isResting, restRoom } from './rooms/rest.ts'
import { mailCapReached } from './email/cap.ts'

/**
 * Hợp đồng với runtime: `POST /internal/guest/turn` (thân `GuestTurnInput`, trả `GuestTurnResult`) và `POST /internal/guest/purge`
 * (dọn phiên khách của thread hệ thống đã xoá; ném khi runtime không chạy). Header `x-aris-internal`.
 */
export interface GuestRuntime {
  turn(p: GuestTurnInput): Promise<GuestTurnResult>
  purge(sessions: GuestThreadRef[]): Promise<void>
  /** Tóm tắt hội thoại cho người trực (NC4); ném khi runtime tắt hay lỗi. */
  brief(p: { botId: string; text: string }): Promise<{ summary: string | null; suggestedReply: string | null }>
}

/** Kiểm hình kết quả runtime trả về; sai hình coi như lượt lỗi (không gửi gì cho khách). */
export function isGuestTurnResult(x: unknown): x is GuestTurnResult {
  if (!x || typeof x !== 'object') return false
  const r = x as Record<string, unknown>
  if (r.status === 'error') return typeof r.code === 'string'
  if (r.status !== 'ok' || typeof r.text !== 'string' || !Array.isArray(r.files)) return false
  if (!r.files.every((f) => f && typeof f === 'object' && typeof (f as { fileId?: unknown }).fileId === 'string')) return false
  if (r.silent !== undefined && typeof r.silent !== 'boolean') return false
  if (r.runId !== undefined && typeof r.runId !== 'string') return false
  if (r.pass !== undefined && r.pass !== null && !(typeof r.pass === 'object' && typeof (r.pass as { botId?: unknown }).botId === 'string' && typeof (r.pass as { note?: unknown }).note === 'string')) return false
  return (r.handoff === null || typeof r.handoff === 'string' || (typeof r.handoff === 'object' && r.handoff !== undefined)) && typeof r.tokens === 'number' && Number.isFinite(r.tokens) && r.tokens >= 0
}

export function httpGuestRuntime(url: string, secret: string, f: typeof fetch = fetch): GuestRuntime {
  return {
    async turn(p) {
      let r: Response
      try {
        r = await f(`${url}/internal/guest/turn`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-aris-internal': secret }, body: JSON.stringify(p), signal: AbortSignal.timeout(330_000) })
      } catch { return { status: 'error', code: 'TIMEOUT' } }
      if (!r.ok) return { status: 'error', code: 'RUN_FAILED' }
      const body = await r.json().catch(() => null)
      return isGuestTurnResult(body) ? body : { status: 'error', code: 'RUN_FAILED' }
    },
    async purge(sessions) {
      if (!sessions.length) return
      const r = await f(`${url}/internal/guest/purge`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-aris-internal': secret }, body: JSON.stringify({ sessions }), signal: AbortSignal.timeout(60_000) })
      if (!r.ok) throw new Error(`runtime trả ${r.status}`)
    },
    async brief(p) {
      const r = await f(`${url}/internal/guest/brief`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-aris-internal': secret }, body: JSON.stringify(p), signal: AbortSignal.timeout(60_000) })
      if (!r.ok) throw new Error(`runtime trả ${r.status}`)
      const b = await r.json().catch(() => null) as { summary?: unknown; suggestedReply?: unknown } | null
      if (!b || (b.summary !== null && typeof b.summary !== 'string') || (b.suggestedReply !== null && typeof b.suggestedReply !== 'string')) throw new Error('runtime trả sai hình')
      return { summary: b.summary, suggestedReply: b.suggestedReply }
    },
  }
}

/** Lượt đang chạy quá chừng này coi như tiến trình đã chết giữa chừng: tiến trình khác nhận lại. */
export const STALE_MS = 10 * 60_000
/** NC15b: câu gửi khách khi lượt dừng vì chạm trần; không nhắc trần hay tiền. */
export const BUDGET_GUEST_TEXT = 'Hiện chưa trả lời được, nhân viên sẽ liên hệ lại.'
const CONCURRENCY = 4

export class TurnWorker {
  private timer: NodeJS.Timeout | null = null
  private inflight = new Set<Promise<void>>()
  private draining = false
  constructor(private d: Deps) {}

  start(ms = 1000) { this.timer = setInterval(() => { void this.drain() }, ms) }
  async stop() { if (this.timer) clearInterval(this.timer); this.timer = null; await Promise.all(this.inflight) }

  private async drain() {
    if (this.draining) return
    this.draining = true
    try {
      while (this.inflight.size < CONCURRENCY) {
        const id = await this.claim()
        if (!id) return
        const p: Promise<void> = this.run(id).finally(() => { this.inflight.delete(p) })
        this.inflight.add(p)
      }
    } catch (e) {
      console.error(`[channels] nhận lượt khách lỗi: ${(e as Error).name}`)
    } finally { this.draining = false }
  }

  /** Chạy hết các lượt tới hẹn, tuần tự (test gọi). true nếu đã chạy ít nhất một lượt. */
  async tick(): Promise<boolean> {
    let any = false
    for (let id = await this.claim(); id; id = await this.claim()) { any = true; await this.run(id) }
    return any
  }

  /**
   * Nhận một hội thoại tới hẹn bằng FOR UPDATE SKIP LOCKED: hai tiến trình không chạy cùng một lượt.
   * Nhận cả lượt kẹt: turn_started_at quá STALE_MS dù turn_due_at đã bị xoá lúc nhận (tiến trình chết giữa lượt, tin khách chưa được đọc).
   */
  private async claim(): Promise<string | null> {
    const now = this.d.now()
    const t = schema.channelThread
    const stale = new Date(now.getTime() - STALE_MS)
    return this.d.sys.transaction(async (tx) => {
      const [row] = await tx.select({ id: t.id }).from(t)
        .where(and(
          or(and(lte(t.turnDueAt, now), isNull(t.turnStartedAt)), lte(t.turnStartedAt, stale)),
          // NC4: người trực đang soạn trong hộp thư thì bot chờ, trừ khi tin đầu của loạt đã quá typingMaxDeferMs.
          or(isNull(t.staffTypingUntil), lte(t.staffTypingUntil, now), lte(t.turnFirstAt, new Date(now.getTime() - CARE.typingMaxDeferMs))),
        ))
        .orderBy(asc(t.turnDueAt)).limit(1).for('update', { skipLocked: true })
      if (!row) return null
      await tx.update(t).set({ turnDueAt: null, turnStartedAt: now }).where(eq(t.id, row.id))
      return row.id
    })
  }

  /** Lỗi ném ra giữa lượt (DB, giải mã…): chuyển Cần người để tin khách không bị bỏ rơi. */
  private async run(threadId: string): Promise<void> {
    try {
      await this.runTurn(threadId)
    } catch (e) {
      console.error(`[channels] lượt khách lỗi (hội thoại ${threadId}): ${(e as Error).name}`)
      try {
        const t = schema.channelThread
        const [cur] = await this.d.sys.select().from(t).where(and(eq(t.id, threadId), inArray(t.state, ['bot', 'limited'])))
        const ch = cur ? await loadChannel(this.d.sys, cur.channelId) : null
        // Phòng: Cần người áp mọi hội thoại của phòng (khoá dòng phòng trước, như ingest).
        if (cur?.roomId) await this.roomNeedsHuman(cur.roomId, ch ?? undefined, cur, 'error')
        else if (cur && ch) await this.needsHuman(ch, cur, 'error')
      } catch (e2) { console.error(`[channels] chuyển Cần người lỗi (hội thoại ${threadId}): ${(e2 as Error).name}`) }
    } finally {
      await setThread(this.d.sys, threadId, { turnStartedAt: null, turnFirstAt: null }).catch(() => console.error(`[channels] bỏ khoá lượt lỗi (hội thoại ${threadId})`))
    }
  }

  private async runTurn(threadId: string): Promise<void> {
    const d = this.d
    const [th] = await d.sys.select().from(schema.channelThread).where(eq(schema.channelThread.id, threadId))
    if (!th || !th.botId || (th.state !== 'bot' && th.state !== 'limited')) return
    const ch = await loadChannel(d.sys, th.channelId)
    if (!ch) return
    // NC4: công tắc Chăm sóc khách tắt thì không chạy lượt (đặt trước khi cập nhật seenByBot: tin vẫn chưa đọc).
    if (!(await d.features.on(ch.orgId, 'customer_care'))) return
    if (th.roomId && th.kind === 'group') return await this.runRoomTurn(th, ch)
    // GĐ 6E2: kênh có thời hạn, bot chỉ trả lời trong khoảng miễn phí; ngoài khoảng: Cần người, không gọi runtime.
    if (isWindowKind(ch.kind) && th.kind === 'direct') {
      const K = schema.channelContact
      const [k] = th.contactId ? await d.sys.select({ lastInboundAt: K.lastInboundAt, freeSent: K.freeSent }).from(K).where(eq(K.id, th.contactId)) : []
      if (replyWindow(ch.kind, { lastInboundAt: k?.lastInboundAt ?? null, freeSent: k?.freeSent ?? 0 }, d.now()).state !== 'free') return await this.needsHuman(ch, th, 'window')
    }
    // NC4 Email: bot trả lời quá EMAIL.capPerHour thư trong một giờ ở một hội thoại: Cần người, không gọi runtime (chặn vòng thư qua lại).
    if (ch.kind === 'email' && await mailCapReached(d.sys, th.id, d.now())) return await this.needsHuman(ch, th, 'mail_cap')
    const [b] = await d.sys.select({ engine: schema.bot.engine, archivedAt: schema.bot.archivedAt }).from(schema.bot).where(eq(schema.bot.id, th.botId))
    if (!b || b.archivedAt || b.engine === 'agent') return await this.needsHuman(ch, th, 'error')
    const lines = await this.unseen(ch.spaceId, th)
    // NC4: tin thoại còn chờ phiên âm (chưa quá mediaWaitMs): hẹn lại 2 giây, tin vẫn chưa đọc.
    if (lines.some((l) => l.pending)) return await setThread(d.sys, th.id, { turnDueAt: new Date(d.now().getTime() + 2000) })
    const inbound = lines.filter((l) => l.who === 'contact')
    if (!inbound.length) return
    const now = d.now()
    const tz = await ownerTimezone(d.sys, ch.ownerId)
    if (await overLimit(d.sys, ch, th, now, tz, inbound.length)) {
      // Chạm giới hạn: tin này không được trả lời dồn về sau.
      await this.markSeen(lines.map((l) => l.id))
      if (th.state !== 'limited') { await setThread(d.sys, th.id, { state: 'limited' }); await d.notifier.thread({ channel: ch, thread: th, kind: 'limited' }) }
      return
    }
    if (th.state === 'limited') await setThread(d.sys, th.id, { state: 'bot' })
    const text = frameGuestInput({ channel: ch.name, kind: th.kind as 'direct' | 'group', title: th.title, lines: lines.map(({ id: _id, pending: _p, ...l }) => l) })
    const res = await d.runtime.turn({ botId: th.botId, channelThreadId: th.id, docsOnly: ch.docsOnly, text })
    // Chữ rỗng, không tệp, không handoff mà runtime không báo im có chủ đích (silent, bot viết "[im lặng]" cho tin rác): lượt hỏng, như lỗi.
    const failed = res.status !== 'ok' || (!res.silent && !res.text.trim() && !res.files.length && !normalizeHandoff(res.handoff))
    const at = d.now()
    let handoffReason: HandoffReason | null = null
    const delivered = await d.sys.transaction(async (tx) => {
      // Khoá lại hội thoại (và khách nếu riêng): trong lúc bot chạy, người trực có thể đã tiếp quản, chặn khách hay xoá nhóm.
      const [cur] = await tx.select().from(schema.channelThread).where(eq(schema.channelThread.id, th.id)).for('update')
      if (!cur) return false
      const [contact] = cur.kind === 'direct' && cur.contactId ? await tx.select({ state: schema.channelContact.state }).from(schema.channelContact).where(eq(schema.channelContact.id, cur.contactId)).for('update') : []
      await tx.update(schema.channelMessage).set({ seenByBot: true }).where(inArray(schema.channelMessage.id, lines.map((l) => l.id)))
      await addChannelUsage(tx, { orgId: ch.orgId, channelId: ch.id, threadId: th.id, contactId: th.kind === 'group' ? null : th.contactId, messages: inbound.length, tokens: res.status === 'ok' ? res.tokens : 0, at })
      if (failed) return false
      if (cur.state !== 'bot' || cur.botId !== th.botId || contact?.state === 'blocked') return false
      const draft = ch.approveBeforeSend
      // Thứ tự đoạn (chữ trước tệp): mỗi đoạn lệch 1 ms, hàng đợi gửi theo đúng thứ tự này.
      let i = 0
      const put = async (m: { text?: string; fileId?: string }) => {
        const t = new Date(at.getTime() + i++)
        // NC20: tin trả lời của bot mang mã lượt (để phản ứng của khách trên kênh về được đúng lượt).
        const id = await insertMessage(tx, d.master, { ch, threadId: th.id, direction: 'out', sender: 'bot', ...m, runId: res.runId ?? null, draft, seenByBot: true, at: t })
        if (id && !draft) await enqueue(tx, ch, id, t)
      }
      for (const part of splitText(res.text, CHANNEL_TEXT_MAX[ch.kind as keyof typeof CHANNEL_TEXT_MAX] ?? 4000)) await put({ text: part })
      for (const f of res.files) await put({ fileId: f.fileId })
      // NC6: khách không thấy nguồn thì để lại ghi chú nội bộ (không gửi) cho nhân viên xem bot dựa vào đâu.
      if (res.status === 'ok' && res.sources) await staffNote(tx, d.master, ch, th.id, res.sources, new Date(at.getTime() + i++))
      const ho = res.status === 'ok' ? normalizeHandoff(res.handoff) : null
      if (ho) { await openHandoff(tx, d, ch, cur, { reason: ho.reason, source: 'bot', summary: ho.summary, suggestedReply: ho.suggestedReply }, at); handoffReason = ho.reason }
      return true
    })
    // Lỗi lượt chạy (cả chữ rỗng không lý do): không gửi gì cho khách, chuyển người. handoff: báo người trực.
    if (failed) {
      // NC15b: chạm trần chi tiêu: khách chỉ nhận câu trung tính (không nhắc trần hay tiền), người trực thấy lý do budget.
      if (res.status === 'error' && res.code === 'BUDGET_EXCEEDED') return await this.budgetHold(ch, th)
      return await this.needsHuman(ch, th, 'error')
    }
    if (delivered && res.status === 'ok' && handoffReason) await d.notifier.thread({ channel: ch, thread: th, kind: 'needs', reason: handoffReason })
  }

  /**
   * GĐ 6E3: lượt của một bot trong phòng (chỉ tin có target = kênh này). Ngữ cảnh ROOM.context tin của phòng có tên người gửi, hướng dẫn phòng,
   * giới hạn đếm cả phòng (ngưỡng theo kênh này), chuyển lượt có trần. Thứ tự khoá như ingest: dòng phòng → hội thoại này → hội thoại bot được chuyển.
   */
  private async runRoomTurn(th: ChannelThreadRow, ch: ChannelRow): Promise<void> {
    const d = this.d, T = schema.channelThread, R = schema.channelRoom, M = schema.channelMessage
    const [room] = await d.sys.select().from(R).where(eq(R.id, th.roomId!))
    if (!room) return
    const [b] = await d.sys.select({ engine: schema.bot.engine, archivedAt: schema.bot.archivedAt, name: schema.bot.name }).from(schema.bot).where(eq(schema.bot.id, th.botId!))
    if (!b || b.archivedAt || b.engine === 'agent') return await this.roomNeedsHuman(room.id, ch, th, 'error')
    const ctx = await roomLines(d, room, ch.id)
    if (!ctx.fresh.length) return
    const bots = await roomBots(d.sys, room.id)
    const incoming = ctx.lines.filter((l) => l.fresh && (l.who === 'contact' || l.who === 'auto')).length
    const now = d.now()
    // Bot nghỉ ngoài giờ: không chạy lượt. Chỉ có tin tự động thì im (không gửi câu báo cho bot khác, không gọi người).
    if (await isResting(d.sys, ch, now)) {
      if (ctx.lines.every((l) => !l.fresh || l.who === 'auto')) return await this.markSeen(ctx.fresh)
      const rested = await retryConflict(() => d.sys.transaction(async (tx) => {
        await tx.select({ id: R.id }).from(R).where(eq(R.id, room.id)).for('update')
        // Bot khác vừa giành tin, hay người trực vừa tiếp quản: thôi.
        const [cur] = await tx.select().from(T).where(eq(T.id, th.id)).for('update')
        if (!cur || cur.roomId !== room.id || (cur.state !== 'bot' && cur.state !== 'limited')) return false
        const [left] = await tx.select({ id: M.id }).from(M).where(and(inArray(M.id, ctx.fresh), eq(M.targetChannelId, ch.id))).limit(1)
        if (!left) return false
        await restRoom(tx, d, room.id, await roomBots(tx, room.id), ch, cur, now)
        return true
      }))
      if (rested) await d.notifier.thread({ channel: ch, thread: th, kind: 'needs', reason: 'after_hours' })
      return
    }
    const tz = await ownerTimezone(d.sys, ch.ownerId)
    if (await overLimit(d.sys, ch, th, now, tz, incoming, bots.map((x) => x.thread.id))) {
      // Giới hạn áp cả phòng: mọi hội thoại đang ở "bot" sang "limited" (khoá dòng phòng trước như ingest).
      await this.markSeen(ctx.fresh)
      const moved = await retryConflict(() => d.sys.transaction(async (tx) => {
        await tx.select({ id: R.id }).from(R).where(eq(R.id, room.id)).for('update')
        return tx.update(T).set({ state: 'limited' }).where(and(eq(T.roomId, room.id), eq(T.state, 'bot'))).returning({ id: T.id })
      }))
      if (moved.length) await d.notifier.thread({ channel: ch, thread: th, kind: 'limited' })
      return
    }
    // Bot đang chạy lượt còn dưới ngưỡng của kênh mình nên vẫn trả lời tin của mình. Phòng chỉ hết "limited" khi MỌI bot của phòng còn nhận thêm
    // được một tin theo ngưỡng kênh mình (hay hội thoại đã được "Cho tiếp hôm nay"); một bot vượt giữ cả phòng "limited" (nhãn không lật theo từng tin).
    if (th.state === 'limited') {
      let clear = true
      for (const x of bots) {
        if (x.channel.id === ch.id || !x.thread.botId) continue
        if (await overLimit(d.sys, x.channel, x.thread, now, await ownerTimezone(d.sys, x.channel.ownerId), 1, bots.map((y) => y.thread.id))) { clear = false; break }
      }
      if (clear) {
        await retryConflict(() => d.sys.transaction(async (tx) => {
          await tx.select({ id: R.id }).from(R).where(eq(R.id, room.id)).for('update')
          await tx.update(T).set({ state: 'bot' }).where(and(eq(T.roomId, room.id), eq(T.state, 'limited')))
        }))
      }
    }
    const key = await channelSpaceKey(d.sys, d.master, room.spaceId)
    const botIds = bots.flatMap((x) => (x.thread.botId ? [x.thread.botId] : []))
    const names = new Map((await d.sys.select({ id: schema.bot.id, name: schema.bot.name }).from(schema.bot).where(inArray(schema.bot.id, botIds.length ? botIds : ['']))).map((x) => [x.id, x.name]))
    // Một bot gắn ở hai kênh cùng phòng: không tự chuyển lượt cho chính mình (loại mọi kênh có cùng bot).
    const others = bots.filter((x) => x.channel.id !== ch.id && x.thread.botId && x.thread.botId !== th.botId)
    const peers = await Promise.all(others.map(async (x) => ({ botId: x.thread.botId!, name: names.get(x.thread.botId!) ?? x.channel.name, available: x.thread.state === 'bot' && !(await isResting(d.sys, x.channel, now)) })))
    const text = frameRoomInput({ channel: ch.name, title: room.title, me: b.name, instructions: room.instructions ? openRoomText(key, room.id, room.instructions) : null, lines: ctx.lines })
    const res = await d.runtime.turn({ botId: th.botId!, channelThreadId: th.id, docsOnly: ch.docsOnly, text, ...(peers.length ? { room: { peers } } : {}) })
    const ok = res.status === 'ok' ? res : null
    const failed = !ok || (!ok.silent && !ok.text.trim() && !ok.files.length && !ok.handoff && !ok.pass)
    const at = d.now()
    // Tranh khoá với thao tác hộp thư theo phòng (40P01/40001): chạy lại giao dịch một lần, không mất câu trả lời đã tốn token.
    const out = await retryConflict(() => d.sys.transaction(async (tx) => {
      await tx.select({ id: R.id }).from(R).where(eq(R.id, room.id)).for('update')
      const [cur] = await tx.select().from(T).where(eq(T.id, th.id)).for('update')
      if (!cur) return null
      await tx.update(M).set({ seenByBot: true }).where(inArray(M.id, ctx.fresh))
      await addChannelUsage(tx, { orgId: ch.orgId, channelId: ch.id, threadId: th.id, contactId: null, messages: incoming, tokens: ok?.tokens ?? 0, at })
      // Người trực tiếp quản, hội thoại rời phòng hay đổi bot trong lúc bot chạy: không gửi gì.
      // "limited" của phòng do bot khác vượt ngưỡng: bot này (dưới ngưỡng kênh mình) vẫn gửi.
      if (failed || !ok || (cur.state !== 'bot' && cur.state !== 'limited') || cur.botId !== th.botId || cur.roomId !== room.id) return null
      const draft = ch.approveBeforeSend
      // Chuyển lượt chỉ khi tin đi ngay (duyệt trước khi gửi: tin còn là nháp nên không chuyển) và bot được chuyển còn trong phòng, đang ở "bot", không nghỉ ngoài giờ.
      const peer = ok.pass && !draft ? others.find((x) => x.thread.botId === ok.pass!.botId) : undefined
      const [tt] = peer ? await tx.select().from(T).where(eq(T.id, peer.thread.id)).for('update') : []
      const target = peer && tt && tt.roomId === room.id && tt.botId === peer.thread.botId && tt.state === 'bot' && !(await isResting(tx, peer.channel, at)) ? peer : undefined
      const targetName = target ? names.get(target.thread.botId!) ?? target.channel.name : ''
      let reply = ok.text
      // Im có chủ đích (hoặc chữ rỗng) kèm chuyển lượt: không gửi gì vào nhóm, vẫn tạo lượt cho bot đích qua ghi chú chuyển lượt.
      if (target && reply.trim()) {
        // Tin chuyển lượt phải nhắc bot kia: thêm @tài khoản ở đầu khi chữ chưa có @tài khoản hay @tên bot.
        const tag = mentionText(target.channel, targetName)
        if (!reply.toLowerCase().includes(tag.toLowerCase()) && !reply.includes(`@${targetName}`)) reply = `${tag} ${reply}`.trim()
      }
      let i = 0
      let first: string | null = null
      const put = async (m: { text?: string; fileId?: string }) => {
        const t = new Date(at.getTime() + i++)
        const id = await insertMessage(tx, d.master, { ch, threadId: th.id, direction: 'out', sender: 'bot', ...m, runId: ok.runId ?? null, draft, seenByBot: true, at: t, roomId: room.id })
        if (id && !first) first = id
        if (id && !draft) await enqueue(tx, ch, id, t)
      }
      for (const part of splitText(reply, CHANNEL_TEXT_MAX[ch.kind as keyof typeof CHANNEL_TEXT_MAX] ?? 4000)) await put({ text: part })
      for (const f of ok.files) await put({ fileId: f.fileId })
      if (ok.sources) await staffNote(tx, d.master, ch, th.id, ok.sources, new Date(at.getTime() + i++))
      if (ok.handoff) {
        await setRoomThreads(tx, room.id, { state: 'needs_human', turnDueAt: null })
        const ho = normalizeHandoff(ok.handoff)
        await openHandoff(tx, d, ch, cur, { reason: ho?.reason ?? 'unknown', source: 'bot', summary: ho?.summary, suggestedReply: ho?.suggestedReply }, at)
      }
      if (!target || ok.handoff) return { cap: false }
      const [r] = await tx.update(R).set({ passCount: sql`${R.passCount} + 1` }).where(eq(R.id, room.id)).returning({ n: R.passCount })
      // Tối đa ROOM.maxPasses lần chuyển liên tiếp đều tạo lượt; lần thứ maxPasses + 1 bị chặn: không tạo lượt, cả phòng Cần người.
      if ((r?.n ?? 0) > ROOM.maxPasses) { await setRoomThreads(tx, room.id, { state: 'needs_human', turnDueAt: null }); await openHandoff(tx, d, ch, cur, { reason: 'room_cap', source: 'system' }, at); return { cap: true } }
      if (first) await tx.update(M).set({ targetChannelId: target.channel.id, seenByBot: false }).where(eq(M.id, first))
      await insertMessage(tx, d.master, { ch, threadId: th.id, direction: 'out', sender: 'system', text: `${b.name} chuyển cho ${targetName}: ${ok.pass!.note}`.slice(0, 600),
        at: new Date(at.getTime() + i++), roomId: room.id, targetChannelId: target.channel.id })
      await setThread(tx, target.thread.id, { turnDueAt: at })
      return { cap: false }
    }))
    if (failed) return await this.roomNeedsHuman(room.id, ch, th, res.status === 'error' && res.code === 'BUDGET_EXCEEDED' ? 'budget' : 'error')
    if (out && (ok?.handoff || out.cap)) await d.notifier.thread({ channel: ch, thread: th, kind: 'needs', reason: out.cap ? 'room_cap' : normalizeHandoff(ok?.handoff)?.reason ?? 'unknown' })
  }

  /** Phòng sang Cần người (mọi hội thoại đang ở bot/giới hạn), khoá dòng phòng trước như ingest; báo người trực khi có hội thoại đổi trạng thái. */
  private async roomNeedsHuman(roomId: string, ch?: ChannelRow, th?: ChannelThreadRow, reason: HandoffReason = 'error') {
    const T = schema.channelThread
    const moved = await this.d.sys.transaction(async (tx) => {
      await tx.select({ id: schema.channelRoom.id }).from(schema.channelRoom).where(eq(schema.channelRoom.id, roomId)).for('update')
      const rows = await tx.update(T).set({ state: 'needs_human', turnDueAt: null }).where(and(eq(T.roomId, roomId), inArray(T.state, ['bot', 'limited']))).returning({ id: T.id })
      // Chỉ hội thoại đang chạy lượt có thẻ chuyển người; các hội thoại còn lại của phòng đổi trạng thái như cũ.
      if (rows.length && ch && th && rows.some((r) => r.id === th.id)) await openHandoff(tx, this.d, ch, th, { reason, source: 'system' }, this.d.now())
      return rows
    })
    if (moved.length && ch && th) await this.d.notifier.thread({ channel: ch, thread: th, kind: 'needs', reason })
  }

  private async markSeen(ids: string[]) {
    if (ids.length) await this.d.sys.update(schema.channelMessage).set({ seenByBot: true }).where(inArray(schema.channelMessage.id, ids))
  }

  /** NC15b: lượt khách chạm trần: một câu trung tính cho khách (như bot gửi), rồi Cần người lý do budget. */
  private async budgetHold(ch: ChannelRow, th: ChannelThreadRow) {
    const d = this.d, t = schema.channelThread
    const moved = await d.sys.transaction(async (tx) => {
      const [cur] = await tx.select().from(t).where(eq(t.id, th.id)).for('update')
      if (!cur || (cur.state !== 'bot' && cur.state !== 'limited')) return false
      const at = d.now()
      const id = await insertMessage(tx, d.master, { ch, threadId: th.id, direction: 'out', sender: 'bot', text: BUDGET_GUEST_TEXT, draft: ch.approveBeforeSend, seenByBot: true, at })
      if (id && !ch.approveBeforeSend) await enqueue(tx, ch, id, at)
      await openHandoff(tx, d, ch, cur, { reason: 'budget', source: 'system' }, at)
      return true
    })
    if (moved) await d.notifier.thread({ channel: ch, thread: th, kind: 'needs', reason: 'budget' })
  }

  private async needsHuman(ch: ChannelRow, th: ChannelThreadRow, reason: HandoffReason) {
    const t = schema.channelThread
    const moved = await this.d.sys.transaction(async (tx) => {
      const [cur] = await tx.select().from(t).where(eq(t.id, th.id)).for('update')
      if (!cur || (cur.state !== 'bot' && cur.state !== 'limited')) return false
      await openHandoff(tx, this.d, ch, cur, { reason, source: 'system' }, this.d.now())
      return true
    })
    if (moved) await this.d.notifier.thread({ channel: ch, thread: th, kind: 'needs', reason })
  }

  /** Tin bot chưa đọc (khách, người trực, câu cố định), tối đa 50 tin gần nhất. Tin của thành viên bị chặn: đánh đã đọc, không bao giờ vào ngữ cảnh. */
  private async unseen(spaceId: string, th: ChannelThreadRow): Promise<Array<FrameLine & { id: string; pending: boolean }>> {
    const m = schema.channelMessage, k = schema.channelContact
    const blocked = this.d.sys.select({ id: k.id }).from(k).where(and(eq(k.channelId, th.channelId), eq(k.state, 'blocked')))
    await this.d.sys.update(m).set({ seenByBot: true }).where(and(eq(m.threadId, th.id), eq(m.seenByBot, false), inArray(m.contactId, blocked)))
    const rows = await this.d.sys.select({ id: m.id, sender: m.sender, text: m.text, fileId: m.fileId, voiceState: m.voiceState, transcript: m.transcript, voiceSec: m.voiceSec, createdAt: m.createdAt, contactName: k.displayName, staffName: schema.user.name })
      .from(m).leftJoin(k, eq(k.id, m.contactId)).leftJoin(schema.user, eq(schema.user.id, m.staffId))
      .where(and(eq(m.threadId, th.id), eq(m.seenByBot, false), eq(m.draft, false), or(isNull(k.state), ne(k.state, 'blocked'))))
      .orderBy(desc(m.createdAt)).limit(GROUP_CONTEXT)
    const key = await channelSpaceKey(this.d.sys, this.d.master, spaceId)
    const now = this.d.now().getTime()
    return rows.reverse().map((r) => ({
      id: r.id,
      who: r.sender as FrameLine['who'],
      name: r.sender === 'contact' ? r.contactName ?? 'Khách' : r.sender === 'staff' ? r.staffName ?? 'Nhân viên' : '',
      // Tin thoại: chữ phiên âm (khi xong) hoặc chữ giữ chỗ; đi qua cùng đường bọc chữ khách (thoát thẻ) ở frameGuestInput.
      text: r.voiceState ? voiceText(r.voiceState === 'done' && r.transcript ? { text: openChannelText(key, r.id, r.transcript), seconds: r.voiceSec } : null)
        : r.text ? openChannelText(key, r.id, r.text) : '[Tệp]',
      pending: r.voiceState === 'pending' && now - r.createdAt.getTime() < CARE.mediaWaitMs,
    }))
  }
}
