import { and, desc, eq, gte, inArray, isNotNull, isNull, lt, notExists, sql } from 'drizzle-orm'
import { costLine, formatMoney, isMemberKind, type MoneyPolicy } from '@aris/contracts'
import { liveFile, addChannelUsage, channelSpaceKey, listEvents, listMessages, openChannelText, schema, sealChannelText, type ChannelRow, type ProductEvent, type Tx } from '@aris/db'
import type { Deps } from '../deps.ts'
import { enqueue, insertMessage, loadChannel } from '../store.ts'
import { cardFromBlock, type MemberCard, type StoredCard } from './cards.ts'
import { mentionText } from '../rooms/keys.ts'
import { memberReplyText } from './room.ts'
import { withSources } from '../text.ts'
import { digestFailed, memberDigestSettled, roomOfDigestNonce } from '../rooms/digest.ts'

export const RELAY_POLL_MS = 5_000
/** Dòng mở quá chừng này mà lượt không còn mở: coi như xong, thôi đẩy. */
export const RUN_GRACE_MS = 24 * 3_600_000
const PAGE = 200

/** Kết nối LISTEN riêng (pg.Client hay PoolClient). */
export interface ListenClient {
  query(sql: string): Promise<unknown>
  on(e: 'notification', fn: (n: { payload?: string }) => void): unknown
  on(e: 'error', fn: (e: Error) => void): unknown
  end?(): Promise<void>
}
type RunRow = typeof schema.channelMemberRun.$inferSelect

/**
 * Đẩy câu trả lời của lượt thành viên ra Slack/Lark. Đánh thức bằng LISTEN aris_events (payload = id thread, appendEvent đã notify) và quét mỗi 5 giây.
 * Mỗi thread aris: khoá các dòng channel_member_run còn mở bằng FOR UPDATE SKIP LOCKED (nhiều tiến trình không gửi trùng), đọc sự kiện sau con trỏ nhỏ nhất;
 * sự kiện của đúng lượt → tin/thẻ vào channel_message + channel_outbox trong cùng transaction với việc dời con trỏ. Sự kiện của lượt khác: chỉ dời con trỏ.
 */
export class MemberRelay {
  private timer: NodeJS.Timeout | null = null
  private listen: ListenClient | null = null
  private connect: (() => Promise<ListenClient>) | null = null
  private pending = new Set<string>()
  private draining: Promise<void> | null = null
  private polling: Promise<unknown> | null = null
  private stopped = false
  constructor(private d: Deps) {}

  async start(connect: () => Promise<ListenClient>, pollMs = RELAY_POLL_MS) {
    this.connect = connect
    await this.ensureListen()
    this.timer = setInterval(() => {
      if (this.polling) return
      this.polling = (async () => { await this.ensureListen(); await this.tick() })()
        .catch((e) => console.error(`[channels] relay quét lỗi (${(e as Error).name})`)).finally(() => { this.polling = null })
    }, pollMs)
    this.timer.unref?.()
  }

  /** Mở lại LISTEN nếu chưa có / đã mất (vòng quét vẫn chạy trong lúc mất). */
  private async ensureListen() {
    if (this.listen || !this.connect || this.stopped) return
    let c: ListenClient | null = null
    try {
      c = await this.connect()
      const me = c
      me.on('error', () => { if (this.listen === me) this.listen = null; void me.end?.().catch(() => {}) })
      me.on('notification', (n) => { if (n.payload) this.wake(n.payload) })
      await me.query('LISTEN aris_events')
      this.listen = me
    } catch (e) {
      console.error(`[channels] LISTEN aris_events lỗi (${(e as Error).name}), chỉ quét định kỳ`)
      await c?.end?.().catch(() => {})
    }
  }

  async stop() {
    this.stopped = true
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    await this.draining; await this.polling
    const l = this.listen; this.listen = null
    await l?.end?.().catch(() => {})
  }

  /** Đánh thức cho một thread aris (thông báo LISTEN, hay vừa ghi channel_member_run). */
  wake(threadId: string) {
    if (this.stopped) return
    this.pending.add(threadId)
    if (this.draining) return
    this.draining = (async () => {
      while (this.pending.size) {
        const id = this.pending.values().next().value!
        this.pending.delete(id)
        await this.tick(id).catch((e) => console.error(`[channels] relay lỗi (${(e as Error).name})`))
      }
    })().finally(() => { this.draining = null })
  }

  /** Không có threadId: mọi thread có lượt mở (quét định kỳ). Trả số tin/thẻ đã đưa vào hàng đợi. */
  async tick(threadId?: string): Promise<number> {
    const d = this.d, r = schema.channelMemberRun
    const threads = threadId ? [threadId] : (await d.sys.selectDistinct({ id: r.arisThreadId }).from(r).where(isNull(r.doneAt))).map((x) => x.id)
    let n = 0
    for (const t of threads) {
      try { n += await this.relayThread(t) } catch (e) { console.error(`[channels] relay thread lỗi (${(e as Error).name})`); if (threadId) throw e }
    }
    if (!threadId) {
      // Lượt còn mở (đang đỗ có thể tới 7 ngày) thì giữ dòng, để tin kết thúc vẫn tới người nhắn.
      await d.sys.update(r).set({ doneAt: d.now() }).where(and(isNull(r.doneAt), lt(r.createdAt, new Date(d.now().getTime() - RUN_GRACE_MS)),
        notExists(d.sys.select({ one: sql`1` }).from(schema.run).where(and(eq(schema.run.id, r.runId), inArray(schema.run.status, ['parked', 'waiting', 'queued', 'running']))))))
        .catch((e) => console.error(`[channels] dọn lượt treo lỗi (${(e as Error).name})`))
    }
    return n
  }

  private async relayThread(arisThreadId: string): Promise<number> {
    const d = this.d, r = schema.channelMemberRun
    const failedDigests: string[] = []
    const n = await d.sys.transaction(async (tx) => {
      failedDigests.length = 0
      const runs = await tx.select().from(r).where(and(eq(r.arisThreadId, arisThreadId), isNull(r.doneAt))).for('update', { skipLocked: true })
      if (!runs.length) return 0
      const byRun = new Map(runs.map((x) => [x.runId, { ...x, outcome: null as null | 'run.completed' | 'run.failed' | 'run.cancelled' }]))
      const ctx = new EmitCtx(d, tx)
      let after = Math.min(...runs.map((x) => x.afterSeq))
      let n = 0
      for (;;) {
        const events = await listEvents(tx, d.master, { threadId: arisThreadId, afterSeq: after, limit: PAGE })
        for (const e of events) {
          const ev = e.event
          const runId = 'runId' in ev ? ev.runId : (ev.type === 'thread.message.created' || ev.type === 'thread.message.updated') ? ev.message.runId : null
          const run = runId ? byRun.get(runId) : undefined
          if (run && !run.doneAt && e.seq > run.afterSeq) {
            n += await ctx.emit(run, ev)
            if (ev.type === 'run.completed' || ev.type === 'run.cancelled' || ev.type === 'run.failed') { run.doneAt = d.now(); run.outcome = ev.type }
          }
          after = e.seq
        }
        if (events.length < PAGE) break
      }
      // Mọi sự kiện sau con trỏ của từng lượt đã được xét (kể cả của lượt khác): dời con trỏ tới sự kiện cuối.
      for (const run of byRun.values()) {
        await tx.update(r).set({ afterSeq: Math.max(run.afterSeq, after), doneAt: run.doneAt }).where(eq(r.runId, run.runId))
        // Lượt gom ở phòng Thành viên (tin người mang mã `<phòng>:d:…`): xong thì xoá chữ gói, hỏng/huỷ thì giữ gói (trả về chưa đọc) và tính gom hỏng.
        if (run.outcome) {
          const Msg = schema.message
          const [dg] = await tx.select({ nonce: Msg.clientNonce }).from(Msg).where(and(eq(Msg.threadId, arisThreadId), eq(Msg.runId, run.runId), eq(Msg.role, 'user'), sql`${Msg.clientNonce} like '%:d:%'`)).limit(1)
          const roomId = roomOfDigestNonce(dg?.nonce)
          if (roomId && await memberDigestSettled(tx, roomId, run.outcome)) failedDigests.push(roomId)
        }
        // GĐ 6E3: lượt phòng vừa xong — token của lượt (usage_record theo run, như lượt khách) vào channel_usage của hội thoại nhóm để trần token/ngày theo phòng áp được.
        // Lượt riêng của chủ phòng bị tin phòng lái vào cũng tính cả phần của chủ phòng (thừa còn hơn thiếu).
        if (run.doneAt && await ctx.isRoomRun(run.runId)) {
          const U = schema.usageRecord
          const [u] = await tx.select({ n: sql<number>`coalesce(sum(${U.inputTokens} + ${U.outputTokens}), 0)::int` }).from(U).where(eq(U.runId, run.runId))
          if (u?.n) await addChannelUsage(tx, { orgId: run.orgId, channelId: run.channelId, threadId: run.channelThreadId, contactId: null, messages: 0, tokens: Number(u.n), at: d.now() })
        }
      }
      return n
    })
    for (const roomId of failedDigests) await digestFailed(d, roomId).catch((e) => console.error(`[channels] ghi gom hỏng lỗi (phòng ${roomId}): ${(e as Error).name}`))
    return n
  }
}

/** Ghi tin/thẻ ra kênh trong transaction của relay. Giờ tạo tăng dần theo hội thoại để hàng đợi gửi đúng thứ tự. */
class EmitCtx {
  private channels = new Map<string, ChannelRow | null>()
  private bots = new Map<string, string>()
  private kinds = new Map<string, boolean>()
  private clock = new Map<string, number>()
  constructor(private d: Deps, private tx: Tx) {}

  private async channel(id: string) {
    if (!this.channels.has(id)) this.channels.set(id, await loadChannel(this.tx, id))
    return this.channels.get(id)!
  }
  private async botName(id: string) {
    if (!this.bots.has(id)) { const [b] = await this.tx.select({ name: schema.bot.name }).from(schema.bot).where(eq(schema.bot.id, id)); this.bots.set(id, b?.name ?? 'Bot') }
    return this.bots.get(id)!
  }
  private roomRuns = new Map<string, boolean>()
  /** Lượt phòng Thành viên (API đặt run.trigger = 'room'; tin phòng lái vào lượt đang chạy cũng nâng lượt đó). */
  async isRoomRun(runId: string) {
    if (!this.roomRuns.has(runId)) {
      const [r] = await this.tx.select({ trigger: schema.run.trigger }).from(schema.run).where(eq(schema.run.id, runId))
      this.roomRuns.set(runId, r?.trigger === 'room')
    }
    return this.roomRuns.get(runId)!
  }
  /** Ghi chú chuyển lượt của lượt này (runtime ghi external_msg_id = `pass:<runId>`): tin của bot nhắc bot được chuyển. */
  private async withPassMention(runId: string, text: string): Promise<string> {
    const m = schema.channelMessage
    const [note] = await this.tx.select({ target: m.targetChannelId }).from(m).where(and(isNotNull(m.roomId), eq(m.externalMsgId, `pass:${runId}`), eq(m.sender, 'system'))).limit(1)
    const target = note?.target ? await this.channel(note.target) : null
    if (!target) return text
    const name = target.defaultBotId ? await this.botName(target.defaultBotId) : target.name
    // Cùng luật với lượt phòng khách (mentionText: Slack/Lark dùng `@tên bot`, không `<@U…>` bị adapter thoát thành chữ thô).
    const tag = mentionText(target, name)
    return text.toLowerCase().includes(tag.toLowerCase()) || text.includes(`@${name}`) ? text : `${tag} ${text}`
  }
  private moneys = new Map<string, MoneyPolicy>()
  /** NC15b: tiền tệ của công ty (USD khi chưa có dòng chính sách). */
  private async moneyOf(orgId: string): Promise<MoneyPolicy> {
    if (!this.moneys.has(orgId)) {
      const [o] = await this.tx.select({ currency: schema.orgPolicy.currency, vndPerUsd: schema.orgPolicy.vndPerUsd }).from(schema.orgPolicy).where(eq(schema.orgPolicy.orgId, orgId))
      this.moneys.set(orgId, o ? { currency: o.currency, vndPerUsd: o.vndPerUsd == null ? null : Number(o.vndPerUsd) } : { currency: 'USD' })
    }
    return this.moneys.get(orgId)!
  }
  /** Thẻ budget_stop của lượt (system) thấy trong dòng sự kiện đang đọc; không thì đọc lại tin gần nhất của hội thoại. */
  private budgetCards = new Map<string, Record<string, unknown>>()
  private async budgetSentence(run: RunRow): Promise<string | null> {
    try {
      let card = this.budgetCards.get(run.runId)
      if (!card) {
        const msgs = await listMessages(this.tx, this.d.master, { threadId: run.arisThreadId, limit: 100 })
        for (const m of msgs) if (m.role === 'system' && m.runId === run.runId) for (const b of m.blocks) if (b.type === 'card' && b.card.kind === 'budget_stop') card = b.card
      }
      if (!card || card.figures === false || typeof card.name !== 'string' || !card.name || typeof card.spentUsd !== 'number' || typeof card.limitUsd !== 'number') return null
      const money = await this.moneyOf(run.orgId)
      return `${card.name} đã chạm trần chi tiêu tháng này (${formatMoney(card.spentUsd, money)} / ${formatMoney(card.limitUsd, money)})`
    } catch { return null }
  }
  /** Hội thoại kênh là nhóm (cả nhóm thấy thẻ). Không thấy dòng: coi là nhóm (ít lộ hơn). */
  private async isGroup(threadId: string) {
    if (!this.kinds.has(threadId)) {
      const [t] = await this.tx.select({ kind: schema.channelThread.kind }).from(schema.channelThread).where(eq(schema.channelThread.id, threadId))
      this.kinds.set(threadId, t?.kind !== 'direct')
    }
    return this.kinds.get(threadId)!
  }
  /** Giờ cho tin kế tiếp của hội thoại: sau tin cuối đã có (không trùng giờ, không lùi). */
  private async at(threadId: string): Promise<Date> {
    let t = this.clock.get(threadId)
    if (t === undefined) {
      const m = schema.channelMessage
      const [last] = await this.tx.select({ at: m.createdAt }).from(m).where(eq(m.threadId, threadId)).orderBy(desc(m.createdAt)).limit(1)
      t = Math.max(this.d.now().getTime(), (last?.at.getTime() ?? 0) + 1)
    } else t += 1
    this.clock.set(threadId, t)
    return new Date(t)
  }
  private async put(ch: ChannelRow, threadId: string, p: { text?: string; card?: StoredCard; fileId?: string; replacesId?: string; runId?: string }): Promise<number> {
    const at = await this.at(threadId)
    const id = await insertMessage(this.tx, this.d.master, { ch, threadId, direction: 'out', sender: 'bot', text: p.text ?? null, fileId: p.fileId ?? null, at,
      ...(p.card ? { card: p.card } : {}), ...(p.replacesId ? { replacesId: p.replacesId } : {}), ...(p.runId ? { runId: p.runId } : {}) })
    if (!id) return 0
    // Tới hạn gửi ngay (giờ tạo có thể nhích lên vài ms để giữ thứ tự).
    await enqueue(this.tx, ch, id, this.d.now())
    return 1
  }

  async emit(run: RunRow, ev: ProductEvent): Promise<number> {
    const ch = await this.channel(run.channelId)
    // Kênh đã đổi về Khách / ngắt: thôi đẩy (con trỏ vẫn dời).
    if (!ch || ch.audience !== 'member' || !isMemberKind(ch.kind)) return 0
    const baseUrl = this.d.env.baseUrl
    // GĐ 6E3: lượt phòng (run.trigger 'room': "Mọi tin", gom) lỗi — hết model/hạn mức… — không dội câu lỗi vào nhóm, chỉ log.
    // NC15b: dòng chi phí của lượt theo cài đặt bot (không bao giờ ở lượt phòng gom; lượt khách không vào đây).
    if (ev.type === 'run.cost') {
      if (!ev.cost.show || await this.isRoomRun(run.runId)) return 0
      return this.put(ch, run.channelThreadId, { text: costLine(ev.cost, await this.moneyOf(run.orgId)) })
    }
    // Thẻ dừng vì chạm trần đi trước run.failed của cùng lượt: nhớ lại để viết câu dừng.
    if (ev.type === 'thread.message.created' && ev.message.role === 'system') {
      let waiting = false
      // Model gián đoạn: lượt đỗ cũng không có run.failed, báo một câu khi dòng trạng thái xuất hiện.
      if (ev.message.blocks.some((b) => b.type === 'card' && b.card.kind === 'model_outage' && b.card.state === 'waiting')) {
        if (await this.isRoomRun(run.runId)) return 0
        return this.put(ch, run.channelThreadId, { text: `${await this.botName(run.botId)}: AI đang gián đoạn, em sẽ tự thử lại và trả lời khi AI hoạt động lại.` })
      }
      for (const b of ev.message.blocks) if (b.type === 'card' && b.card.kind === 'budget_stop') { this.budgetCards.set(run.runId, b.card); waiting = b.card.state === 'waiting' }
      // GĐ 3: lượt đỗ không có run.failed nên câu tạm dừng gửi ngay theo thẻ chờ, một lần cho mỗi thẻ.
      if (!waiting || await this.isRoomRun(run.runId)) return 0
      // Trong nhóm (có thể có người ngoài công ty): không nêu số tiền và tên trần.
      const why = (await this.isGroup(run.channelThreadId) ? null : await this.budgetSentence(run)) ?? 'đã chạm trần chi tiêu'
      return this.put(ch, run.channelThreadId, { text: `${await this.botName(run.botId)}: Em tạm dừng vì ${why}. Em sẽ tự làm tiếp khi có ngân sách.` })
    }
    if (ev.type === 'run.failed') {
      if (await this.isRoomRun(run.runId)) { console.warn(`[channels] lượt phòng lỗi, không báo vào nhóm: kênh ${ch.id}`); return 0 }
      const [er] = await this.tx.select({ reason: schema.run.endReason }).from(schema.run).where(eq(schema.run.id, run.runId))
      if (er?.reason === 'budget_exceeded') {
        // Trong nhóm (có thể có người ngoài công ty): không nêu số tiền và tên trần.
        const why = (await this.isGroup(run.channelThreadId) ? null : await this.budgetSentence(run)) ?? 'đã chạm trần chi tiêu'
        return this.put(ch, run.channelThreadId, { text: `${await this.botName(run.botId)}: Em tạm dừng vì ${why}. Mở lại ngày 1 tháng sau hoặc khi admin nâng trần.` })
      }
      return this.put(ch, run.channelThreadId, { text: `${await this.botName(run.botId)} chưa trả lời được. Mở aris để xem: ${baseUrl}/app/${run.botId}` })
    }
    if (ev.type !== 'thread.message.created' && ev.type !== 'thread.message.updated') return 0
    if (ev.message.role !== 'bot') return 0
    const name = await this.botName(run.botId)
    let n = 0
    if (ev.type === 'thread.message.created') {
      const raw = ev.message.blocks.flatMap((b) => (b.type === 'text' && b.text.trim() ? [b.text] : [])).join('\n\n')
      // Lượt phòng: bỏ khối tóm tắt gom, [im lặng] thì không gửi. Lượt 6E1 (người tự hỏi) giữ nguyên chữ.
      const room = await this.isRoomRun(run.runId)
      let text = room ? memberReplyText(raw) : raw
      // Lượt phòng vừa chuyển lượt (Task 6B): tin của bot phải nhắc bot kia — thêm @tài khoản ở đầu nếu chữ chưa nhắc.
      if (room && text) text = await this.withPassMention(run.runId, text)
      if (text) n += await this.put(ch, run.channelThreadId, { text: room ? text : withSources(text, ev.message.blocks), runId: run.runId })
      for (const b of ev.message.blocks) {
        if (b.type === 'file') {
          // Chỉ tệp thuộc space của kênh.
          const [f] = await this.tx.select({ spaceId: schema.file.spaceId }).from(schema.file).where(and(eq(schema.file.id, b.fileId), liveFile))
          if (f?.spaceId === ch.spaceId) n += await this.put(ch, run.channelThreadId, { fileId: b.fileId, runId: run.runId })
        }
        if (b.type !== 'card') continue
        const c = cardFromBlock(b.card, name, { group: await this.isGroup(run.channelThreadId) })
        if (!c || c.botId !== run.botId) continue
        n += await this.put(ch, run.channelThreadId, { text: c.title, card: { ...c, runId: run.runId } })
      }
      return n
    }
    // Thẻ đổi trạng thái (duyệt trên web hay bấm nút): sửa tin thẻ đã gửi.
    for (const b of ev.message.blocks) {
      if (b.type !== 'card') continue
      const c = cardFromBlock(b.card, name, { group: await this.isGroup(run.channelThreadId) })
      if (!c || c.state !== 'done') continue
      n += await this.settle(ch, run, c)
    }
    return n
  }

  /** Tin thẻ gốc (cùng kênh, tin ra, của lượt này) → ghi trạng thái mới vào tin gốc; đã gửi thì thêm tin sửa (`replaces_id`). */
  private async settle(ch: ChannelRow, run: RunRow, c: MemberCard): Promise<number> {
    const m = schema.channelMessage, o = schema.channelOutbox
    const rows = await this.tx.select({ id: m.id, card: m.card, threadId: m.threadId }).from(m)
      .where(and(eq(m.channelId, ch.id), eq(m.direction, 'out'), isNotNull(m.card), isNull(m.replacesId), gte(m.createdAt, new Date(run.createdAt.getTime() - 1000))))
    const key = await channelSpaceKey(this.tx, this.d.master, ch.spaceId)
    let n = 0
    for (const row of rows) {
      let old: StoredCard
      try { old = JSON.parse(openChannelText(key, row.id, row.card!)) as StoredCard } catch { continue }
      if (old.cardId !== c.cardId || old.runId !== run.runId || old.state === 'done') continue
      const next: StoredCard = { ...c, runId: run.runId }
      // Chờ worker đang gửi tin gốc (nếu có) xong rồi mới đọc mã tin: không sót trường hợp vừa gửi bản "đang chờ".
      await this.tx.select({ id: o.id }).from(o).where(eq(o.messageId, row.id)).for('update')
      const [cur] = await this.tx.select({ externalId: m.externalId }).from(m).where(eq(m.id, row.id))
      await this.tx.update(m).set({ card: sealChannelText(key, row.id, JSON.stringify(next)) }).where(eq(m.id, row.id))
      // Chưa gửi: lần gửi đầu đã là trạng thái đúng. Đã gửi: tin sửa qua hàng đợi.
      if (cur?.externalId) n += await this.put(ch, row.threadId, { text: c.title, card: next, replacesId: row.id })
    }
    return n
  }
}

