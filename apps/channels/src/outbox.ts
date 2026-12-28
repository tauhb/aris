import { and, asc, eq, inArray, lt, lte, notInArray, or, sql } from 'drizzle-orm'
import { channelSpaceKey, liveFile, openChannelText, ownerTimezone, readFile, schema, type ChannelRow, type ChannelThreadRow } from '@aris/db'
import { channelFileMax, isWindowKind, replyWindow, zaloOaOverflow, zaloOaParts } from '@aris/contracts/channels'
import { redactKeys } from '@aris/contracts'
import { SendError, type OutMessage, type SendOpts } from './adapters/types.ts'
import type { Deps } from './deps.ts'
import { openHandoff } from './handoff.ts'
import { loadChannel } from './store.ts'
import { cardOut, type MemberCard } from './member/cards.ts'
import { roomOutKey } from './rooms/keys.ts'
import { replySubject, replyRefs } from './email/compose.ts'
import { replyCtx, saveMail, type MailSendCtx } from './email/store.ts'

export { zaloOaParts }

/** Kênh không cần nội dung tệp khi gửi: Zalo Bot và Meta gửi bằng link theo id, khung chat tự tải qua route của nó. */
const LINK_KINDS = new Set(['zalo_bot', 'messenger', 'instagram', 'web_widget'])

/** Thử lại sau 5 giây, 30 giây, 2 phút, 10 phút, 1 giờ; hết lượt thì failed. */
export const RETRY_MS = [5_000, 30_000, 120_000, 600_000, 3_600_000]
/** Tin Zalo còn queued quá chừng này (không tiến trình nào giữ kênh): failed và báo. Dài hơn tổng lịch thử lại (~73 phút) để lịch chạy đủ. */
export const ZALO_QUEUE_MAX_MS = 90 * 60_000
const EXPIRE_EVERY_MS = 60_000

export class OutboxWorker {
  private timer: NodeJS.Timeout | null = null
  private busy: Promise<void> | null = null
  private expiredAt = 0
  constructor(private d: Deps) {}
  start(ms = 1000) { this.timer = setInterval(() => { void this.loop() }, ms) }
  async stop() { if (this.timer) clearInterval(this.timer); this.timer = null; await this.busy }
  private async loop() {
    if (this.busy) return
    this.busy = (async () => {
      try { while (await this.tick()) { /* gửi hết tin tới hạn */ } } catch (e) { console.error(`[channels] hàng đợi gửi lỗi: ${(e as Error).name}`) }
    })()
    try { await this.busy } finally { this.busy = null }
  }

  /**
   * Gửi một tin tới hạn. Khoá dòng hàng đợi bằng FOR UPDATE SKIP LOCKED trong suốt lúc gửi: hai worker không gửi trùng.
   * Giữ thứ tự trong một hội thoại: bỏ qua tin nếu cùng hội thoại còn tin queued tạo trước nó (đang chờ thử lại hay đang gửi).
   * true nếu đã xử lý một dòng.
   */
  async tick(): Promise<boolean> {
    const d = this.d
    const now = d.now()
    if (now.getTime() - this.expiredAt >= EXPIRE_EVERY_MS) {
      this.expiredAt = now.getTime()
      await this.expireZalo(now).catch((e) => console.error(`[channels] dọn tin Zalo kẹt lỗi: ${(e as Error).name}`))
    }
    const o = schema.channelOutbox, m = schema.channelMessage
    // Công ty tắt Chăm sóc khách: bỏ qua dòng queued của họ (không đổi trạng thái); bật lại thì gửi tiếp.
    const offOrgs: string[] = []
    for (const r of await d.sys.selectDistinct({ orgId: o.orgId }).from(o).where(and(eq(o.state, 'queued'), lte(o.nextAt, now)))) {
      if (!(await d.features.on(r.orgId, 'customer_care'))) offOrgs.push(r.orgId)
    }
    const after: Array<() => Promise<void>> = []
    const done = await d.sys.transaction(async (tx) => {
      // Kênh Zalo đang kết nối chỉ gửi được từ tiến trình đang giữ kết nối: tiến trình khác bỏ qua dòng đó (không đánh failed).
      // Không bao giờ gửi qua tài khoản của kênh khác: bộ nối lấy theo channel_id của dòng.
      const held = d.heldZalo?.() ?? []
      const zaloBusy = tx.select({ id: schema.channel.id }).from(schema.channel).where(and(eq(schema.channel.kind, 'zalo_personal'), eq(schema.channel.status, 'connected')))
      const zaloOk = held.length ? or(notInArray(o.channelId, zaloBusy), inArray(o.channelId, held)) : notInArray(o.channelId, zaloBusy)
      const [job] = await tx.select().from(o)
        .where(and(eq(o.state, 'queued'), lte(o.nextAt, now), zaloOk, offOrgs.length ? notInArray(o.orgId, offOrgs) : undefined, sql`not exists (
          select 1 from ${o} o2 join ${m} m2 on m2.id = o2.message_id join ${m} m1 on m1.id = ${o.messageId}
          where o2.state = 'queued' and o2.id <> ${o.id} and m2.thread_id = m1.thread_id
            and (m2.created_at, m2.id) < (m1.created_at, m1.id))`))
        .orderBy(asc(o.nextAt), asc(o.id)).limit(1).for('update', { skipLocked: true })
      if (!job) return false
      const fail = async (code: string) => { await tx.update(o).set({ state: 'failed', lastError: code, attempts: job.attempts + 1 }).where(eq(o.id, job.id)) }
      /** Lỗi tạm: dời theo lịch thử lại; hết lượt thì failed. 429 không tính một lượt. true nếu còn thử lại. */
      const retry = async (code: string, retryAfterMs?: number, finalCode?: string): Promise<boolean> => {
        const attempts = code === 'rate' ? job.attempts : job.attempts + 1
        if (attempts > RETRY_MS.length) { await fail(finalCode ?? code); return false }
        await tx.update(o).set({ attempts, lastError: code, nextAt: new Date(now.getTime() + (retryAfterMs ?? RETRY_MS[Math.max(attempts, 1) - 1]!)) }).where(eq(o.id, job.id))
        return true
      }
      // Chuẩn bị trong savepoint: lỗi (DB, khoá space, giải mã, đọc tệp) chỉ huỷ phần này, dòng vẫn được dời lịch/đánh failed,
      // không kẹt đầu hàng chặn tin khác.
      /** `replaces`: tin sửa thẻ đã gửi — mã tin gốc trên nền tảng (null: tin gốc chưa gửi xong, thử lại sau). */
      type Prep = { gone: string } | { tooLarge: true; ch: ChannelRow; th: ChannelThreadRow } | { ch: ChannelRow; th: ChannelThreadRow; msg: typeof m.$inferSelect; out: OutMessage | null; replaces?: string | null }
      let prep: Prep
      try {
        prep = await tx.transaction(async (sp): Promise<Prep> => {
          const [msg] = await sp.select().from(m).where(eq(m.id, job.messageId))
          const [th] = msg ? await sp.select().from(schema.channelThread).where(eq(schema.channelThread.id, msg.threadId)) : []
          const ch = th ? await loadChannel(sp, th.channelId) : null
          if (!msg || !th || !ch) return { gone: 'gone' }
          if (ch.status !== 'connected') return { ch, th, msg, out: null }
          if (msg.card) {
            const key = await channelSpaceKey(sp, d.master, ch.spaceId)
            const card = JSON.parse(openChannelText(key, msg.id, msg.card)) as MemberCard
            if (!msg.replacesId) return { ch, th, msg, out: { card: cardOut(card, msg.id, d.env.baseUrl) } }
            // Tin gốc phải cùng kênh, là tin gửi ra, cùng hội thoại (không sửa tin của kênh/hội thoại khác).
            const [orig] = await sp.select({ externalId: m.externalId }).from(m)
              .where(and(eq(m.id, msg.replacesId), eq(m.channelId, msg.channelId), eq(m.threadId, msg.threadId), eq(m.direction, 'out')))
            if (!orig) return { gone: 'gone' }
            return { ch, th, msg, out: { card: cardOut(card, msg.replacesId, d.env.baseUrl) }, replaces: orig.externalId ?? null }
          }
          if (msg.fileId) {
            // Xét cỡ trước: tệp vượt trần kênh thì không giải mã.
            const [meta] = await sp.select({ name: schema.file.name, mime: schema.file.mime, size: schema.file.size, botId: schema.file.botId }).from(schema.file).where(and(eq(schema.file.id, msg.fileId), liveFile))
            if (!meta) return { gone: 'gone' }
            if (meta.size > channelFileMax(ch.kind)) {
              // Thành viên vào được Aris: nhắn một câu kèm link thay vì im lặng. Khách thì không, đánh lỗi cho người trực thấy.
              if (ch.audience !== 'member') return { tooLarge: true, ch, th }
              return { ch, th, msg, out: { text: `Tệp ${meta.name} quá lớn để gửi qua kênh này. Mở Aris để tải.\n${d.env.baseUrl}/app/${meta.botId}` } }
            }
            if (LINK_KINDS.has(ch.kind)) return { ch, th, msg, out: { file: { id: msg.fileId, name: meta.name, mime: meta.mime, data: Buffer.alloc(0) } } }
            const f = await readFile(sp, d.master, msg.fileId)
            if (!f) return { gone: 'gone' }
            return { ch, th, msg, out: { file: { id: msg.fileId, name: f.name, mime: f.mime, data: f.data } } }
          }
          const key = await channelSpaceKey(sp, d.master, ch.spaceId)
          const text = msg.text ? openChannelText(key, msg.id, msg.text) : ''
          // Tin bot viết đi qua bộ che khoá theo tiền tố lần cuối trước khi ra kênh (runtime đã che giá trị và tiền tố khi lưu). Tin người trực gõ giữ nguyên.
          return { ch, th, msg, out: { text: msg.sender === 'bot' ? redactKeys(text) : text } }
        })
      } catch (e) {
        console.error(`[channels] chuẩn bị tin gửi lỗi: hàng đợi ${job.id} (${(e as Error).name})`)
        await retry('prepare')
        return true
      }
      if ('gone' in prep) { await fail(prep.gone); return true }
      if ('tooLarge' in prep) {
        const { ch, th } = prep
        await fail('too_large')
        after.push(() => d.notifier.thread({ channel: ch, thread: th, kind: 'failed' }))
        return true
      }
      const { ch, th, msg, out } = prep
      if (!out) { await fail('disconnected'); after.push(() => d.notifier.thread({ channel: ch, thread: th, kind: 'failed' })); return true }
      // Sửa thẻ mà tin gốc chưa có mã (chưa gửi xong; hiếm vì gửi theo thứ tự hội thoại): thử lại sau.
      if (msg.replacesId && !prep.replaces) { await retry('prepare'); return true }
      // GĐ 6E2: kiểm thời hạn ngay trước khi gửi. Bot: chỉ "free". Người trực: free, human (Meta gắn HUMAN_AGENT), paid chỉ khi đã xác nhận (paid_ok).
      let opts: SendOpts | undefined
      const K = schema.channelContact
      const windowed = isWindowKind(ch.kind) && th.kind === 'direct' && !msg.replacesId
      if (windowed) {
        const [k] = th.contactId ? await tx.select({ lastInboundAt: K.lastInboundAt, freeSent: K.freeSent }).from(K).where(eq(K.id, th.contactId)) : []
        const w = replyWindow(ch.kind, { lastInboundAt: k?.lastInboundAt ?? null, freeSent: k?.freeSent ?? 0 }, now)
        // Zalo OA: "free" chỉ khi MỌI phần còn nằm trong 8 tin miễn phí; tin vượt (dù đang free) chỉ đi khi người trực đã xác nhận tính phí.
        const overflow = zaloOaOverflow(ch.kind, w, k?.freeSent ?? 0, zaloOaParts(out))
        const free = w.state === 'free' && !overflow
        const ok = free || (msg.sender === 'staff' && (w.state === 'human' || ((w.state === 'paid' || w.state === 'free') && ch.kind === 'zalo_oa' && msg.paidOk)))
        if (!ok) {
          // Tin người trực bị chặn vì Zalo sẽ tính phí (vượt 8 tin hoặc hạn paid chưa xác nhận): người trực đang cầm hội thoại,
          // không chuyển "Cần người", không báo; hộp thư hiện "Zalo sẽ tính phí tin này: gõ lại và xác nhận".
          if (msg.sender === 'staff' && ch.kind === 'zalo_oa' && (w.state === 'free' || w.state === 'paid')) {
            await fail('paid')
            return true
          }
          await fail('window')
          await tx.update(schema.channelThread).set({ state: 'needs_human', turnDueAt: null }).where(eq(schema.channelThread.id, th.id))
          await openHandoff(tx, d, ch, th, { reason: 'window', source: 'system' }, d.now())
          after.push(() => d.notifier.thread({ channel: ch, thread: th, kind: 'needs', reason: 'window' }))
          return true
        }
        opts = { humanAgent: w.state === 'human' }
      }
      // NC4 Email: ngữ cảnh trả lời lấy trong savepoint: lỗi DB chỉ tính một lượt thử, không làm hỏng giao dịch chung.
      let mail: MailSendCtx | null = null
      if (ch.kind === 'email') {
        try {
          mail = await tx.transaction(async (sp) => replyCtx(sp, d, ch, th.id, { id: msg.id, sender: msg.sender === 'staff' ? 'staff' : 'bot' }, await ownerTimezone(sp, ch.ownerId)))
        } catch (e) {
          console.error(`[channels] lấy thư khách để trả lời lỗi: hàng đợi ${job.id} (${(e as Error).name})`)
          await retry('prepare')
          return true
        }
      }
      try {
        const ref = { kind: th.kind as 'direct' | 'group', externalId: th.externalId }
        if (prep.replaces) {
          const a = d.adapters.forChannel(ch)
          if (a.update) await a.update(ref, prep.replaces, out)
          await tx.update(o).set({ state: 'sent', attempts: job.attempts + 1, lastError: null }).where(eq(o.id, job.id))
          return true
        }
        // NC5: tin nhiều phần đã đi một phần ở lần thử trước thì gửi tiếp từ phần chưa đi.
        let sendOpts: SendOpts | undefined = job.partsSent > 0 ? { ...(opts ?? {}), skipParts: job.partsSent } : opts
        // NC4 Email: trả lời đúng luồng thư của khách; chưa có thư khách thì không có gì để trả lời.
        if (ch.kind === 'email') {
          if (!mail) throw new SendError('permanent', 'bad_request', 'Chưa có thư khách để trả lời')
          sendOpts = { ...(sendOpts ?? {}), mail }
        }
        const r = await d.adapters.forChannel(ch).send(ref, out, sendOpts)
        await tx.update(o).set({ state: 'sent', attempts: job.attempts + 1, lastError: null }).where(eq(o.id, job.id))
        // Nhiều phần (Meta): lưu mọi mã, cách bằng dấu cách (ingest nhận ra echo của từng phần), gồm cả các phần đã đi ở lần thử trước. Tin Meta không bao giờ sửa theo mã.
        const prior = job.partsIds ? job.partsIds.split(' ') : []
        const all = [...prior, ...(r.partIds && r.partIds.length > 0 ? r.partIds : [r.externalId])].filter(Boolean)
        await tx.update(m).set({ externalId: all.length > 1 ? all.join(' ') : all[0] ?? r.externalId }).where(eq(m.id, msg.id))
        // NC4 Email: ghi thư đã gửi (folder outbox) để lượt đọc Đã gửi nhận ra là thư của aris, không coi là người trực gõ.
        // Savepoint riêng: lỗi ghi không được làm thư đã đi bị coi là lỗi gửi rồi gửi lại.
        if (mail) {
          const sent = mail
          const text = 'text' in out ? out.text : 'file' in out ? out.caption ?? out.file.name : ''
          await tx.transaction((sp) => saveMail(sp, d, {
            messageId: msg.id, orgId: ch.orgId, channelId: ch.id, threadId: th.id, folder: 'outbox', rfcId: r.externalId, inReplyTo: sent.prev.rfcId,
            refs: replyRefs(sent.prev).references, subject: replySubject(sent.subject), fullText: text, replyTo: null, fromAddr: ch.externalRef ?? '',
            toAddrs: [sent.to], ccAddrs: [], ccOnly: false, sentAt: now,
          })).catch(() => console.error(`[channels] không ghi được thư đã gửi: kênh ${ch.id}`))
        }
        // GĐ 6E3: tin gửi ra của phòng mang mã tin nền tảng để bản sao tới qua tài khoản khác bị chặn bởi chỉ mục chống trùng.
        // Savepoint riêng: trùng chỉ mục (không mong đợi) không được làm tin đã gửi bị coi là lỗi gửi rồi gửi lại.
        const roomKey = msg.roomId ? roomOutKey(ch, th.externalId, r.externalId) : null
        if (roomKey) await tx.transaction((sp) => sp.update(m).set({ externalMsgId: roomKey }).where(eq(m.id, msg.id)))
          .catch(() => console.error(`[channels] không ghi được mã tin phòng: phòng ${msg.roomId}`))
        // Zalo OA: đếm tin OA đã gửi từ tin cuối của khách (8 tin miễn phí), mỗi phần một tin.
        if (windowed && ch.kind === 'zalo_oa' && th.contactId) await tx.update(K).set({ freeSent: sql`${K.freeSent} + ${Math.max(1, r.partIds?.length ?? 1)}` }).where(eq(K.id, th.contactId))
      } catch (e) {
        const err = e instanceof SendError ? e : new SendError('temporary', 'network', 'Lỗi gửi')
        // NC5: ghi các phần đã đi để lần thử lại không gửi trùng.
        if (err.partsSent !== undefined && err.partsSent > job.partsSent) {
          await tx.update(o).set({ partsSent: err.partsSent, partsIds: [job.partsIds, ...(err.sentIds ?? [])].filter(Boolean).join(' ') || null }).where(eq(o.id, job.id))
          // Zalo OA: mỗi phần đã đi là một tin miễn phí đã dùng, kể cả khi tin lỗi hẳn sau đó.
          if (windowed && ch.kind === 'zalo_oa' && th.contactId) await tx.update(K).set({ freeSent: sql`${K.freeSent} + ${err.partsSent - job.partsSent}` }).where(eq(K.id, th.contactId))
        }
        const again = err.kind === 'temporary' && await retry(err.code, err.retryAfterMs, ch.kind === 'email' ? err.detail : undefined)
        if (!again) {
          if (err.kind !== 'temporary') await fail(err.detail ?? err.code)
          after.push(() => d.notifier.thread({ channel: ch, thread: th, kind: 'failed' }))
          if (err.code === 'window') {
            // Nền tảng báo quá thời hạn (Meta 10/2018278, Zalo -230/-232): hội thoại sang Cần người.
            await tx.update(schema.channelThread).set({ state: 'needs_human', turnDueAt: null }).where(eq(schema.channelThread.id, th.id))
          await openHandoff(tx, d, ch, th, { reason: 'window', source: 'system' }, d.now())
            after.push(() => d.notifier.thread({ channel: ch, thread: th, kind: 'needs', reason: 'window' }))
          }
          if (err.code === 'auth') {
            // Token hỏng: kênh mất kết nối, báo người nối. Tin khác trong hàng sẽ failed 'disconnected'.
            // Chỉ nơi chuyển được kênh từ connected mới email (bộ làm mới mã Zalo OA có thể đã chuyển và báo rồi).
            const flipped = await tx.update(schema.channel).set({ status: 'disconnected', statusDetail: 'auth' })
              .where(and(eq(schema.channel.id, ch.id), eq(schema.channel.status, 'connected'))).returning({ id: schema.channel.id })
            if (flipped.length) after.push(() => d.notifier.channel({ channel: ch, kind: 'disconnected' }))
          }
        }
        console.error(`[channels] gửi lỗi: kênh ${ch.id} (${ch.kind}) mã ${err.code} lần ${job.attempts + 1}`)
      }
      return true
    })
    for (const f of after) await f().catch(() => {})
    return done
  }

  /** Tin Zalo kẹt queued quá ZALO_QUEUE_MAX_MS: failed (giữ lỗi cuối, không có thì 'disconnected'), báo mỗi hội thoại một lần. Dòng đang gửi (khoá) thì chờ, gửi xong không còn queued. */
  async expireZalo(now: Date): Promise<number> {
    const d = this.d, o = schema.channelOutbox, m = schema.channelMessage
    const zalo = d.sys.select({ id: schema.channel.id }).from(schema.channel).where(eq(schema.channel.kind, 'zalo_personal'))
    // Chọn bằng FOR UPDATE SKIP LOCKED: dòng worker khác đang gửi thì bỏ qua (không chờ). Giữ lỗi cũ nếu có.
    const rows = await d.sys.transaction(async (tx) => {
      const ids = await tx.select({ id: o.id }).from(o)
        .where(and(eq(o.state, 'queued'), lt(o.createdAt, new Date(now.getTime() - ZALO_QUEUE_MAX_MS)), inArray(o.channelId, zalo)))
        .for('update', { skipLocked: true })
      if (!ids.length) return []
      return tx.update(o).set({ state: 'failed', lastError: sql`coalesce(${o.lastError}, 'disconnected')` })
        .where(inArray(o.id, ids.map((r) => r.id))).returning({ messageId: o.messageId })
    })
    if (!rows.length) return 0
    const threads = await d.sys.selectDistinct({ id: m.threadId }).from(m).where(inArray(m.id, rows.map((r) => r.messageId)))
    for (const t of threads) {
      const [th] = await d.sys.select().from(schema.channelThread).where(eq(schema.channelThread.id, t.id))
      const ch = th ? await loadChannel(d.sys, th.channelId) : null
      if (th && ch) await d.notifier.thread({ channel: ch, thread: th, kind: 'failed' }).catch(() => {})
    }
    console.error(`[channels] ${rows.length} tin Zalo kẹt quá 90 phút: failed`)
    return rows.length
  }
}
