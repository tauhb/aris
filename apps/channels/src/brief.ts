import { and, asc, desc, eq, isNull, lte, notInArray } from 'drizzle-orm'
import { normalizeHandoff } from '@aris/contracts/channels'
import { channelSpaceKey, openChannelText, schema, sealChannelText } from '@aris/db'
import type { Deps } from './deps.ts'
import { loadChannel } from './store.ts'
import { frameGuestInput, type FrameLine } from './text.ts'

const H = schema.channelHandoff
const BRIEF_STALE_MS = 5 * 60_000
const LINES = 30

/** Việc nền: dòng channel_handoff briefState='pending' → hỏi runtime tóm tắt (30 tin gần nhất) → ghi summary/suggestedReply. Lỗi: 'none', không thử lại. */
export class BriefWorker {
  private timer: NodeJS.Timeout | null = null
  private busy = false
  constructor(private d: Deps) {}
  start(ms = 2000) { this.timer = setInterval(() => { void this.tick().catch((e) => console.error(`[channels] tóm tắt lỗi: ${(e as Error).name}`)) }, ms) }
  async stop() { if (this.timer) clearInterval(this.timer); this.timer = null }

  /** Xử lý hết các dòng pending; true nếu có việc. */
  async tick(): Promise<boolean> {
    if (this.busy) return false
    this.busy = true
    try {
      let any = false
      const skip = new Set<string>()
      for (let id = await this.claim(skip); id; id = await this.claim(skip)) { any = true; await this.run(id, skip).catch((e) => console.error(`[channels] tóm tắt lỗi: ${(e as Error).name}`)) }
      return any
    } finally { this.busy = false }
  }

  /** Nhận một dòng pending bằng SKIP LOCKED; dòng pending quá 5 phút (tiến trình chết giữa chừng) thì đánh none. */
  private async claim(skip: Set<string>): Promise<string | null> {
    const stale = new Date(this.d.now().getTime() - BRIEF_STALE_MS)
    await this.d.sys.update(H).set({ briefState: 'none' }).where(and(eq(H.briefState, 'pending'), lte(H.createdAt, stale), isNull(H.closedAt)))
    return this.d.sys.transaction(async (tx) => {
      const [r] = await tx.select({ id: H.id }).from(H).where(and(eq(H.briefState, 'pending'), isNull(H.closedAt), skip.size ? notInArray(H.id, [...skip]) : undefined)).orderBy(asc(H.createdAt)).limit(1).for('update', { skipLocked: true })
      if (!r) return null
      // Đánh none trước: tiến trình chết giữa chừng không lặp mãi. Thành công thì run() đặt lại 'ready'.
      await tx.update(H).set({ briefState: 'none' }).where(eq(H.id, r.id))
      return r.id
    })
  }

  private async run(id: string, skip: Set<string>): Promise<void> {
    const d = this.d
    const [row] = await d.sys.select().from(H).where(eq(H.id, id))
    if (!row || row.closedAt) return
    const [th] = await d.sys.select().from(schema.channelThread).where(eq(schema.channelThread.id, row.threadId))
    const ch = th ? await loadChannel(d.sys, th.channelId) : null
    if (!th || !ch || !th.botId) return
    // Công ty tắt Chăm sóc khách: trả dòng về pending (tới lượt tick sau khi bật lại, hoặc quá hạn thì thành none).
    if (!(await d.features.on(ch.orgId, 'customer_care'))) { skip.add(id); await d.sys.update(H).set({ briefState: 'pending' }).where(and(eq(H.id, id), isNull(H.closedAt))); return }
    const m = schema.channelMessage, k = schema.channelContact
    const rows = await d.sys.select({ sender: m.sender, text: m.text, voiceState: m.voiceState, transcript: m.transcript, id: m.id, contactName: k.displayName, staffName: schema.user.name }).from(m)
      .leftJoin(k, eq(k.id, m.contactId)).leftJoin(schema.user, eq(schema.user.id, m.staffId))
      .where(and(eq(m.threadId, th.id), eq(m.draft, false))).orderBy(desc(m.createdAt)).limit(LINES)
    const key = await channelSpaceKey(d.sys, d.master, ch.spaceId)
    const lines: FrameLine[] = rows.reverse().flatMap((r): FrameLine[] => {
      // Tin thoại: chữ giữ chỗ luôn có; ưu tiên chữ nghe được khi đã nghe xong.
      const text = r.voiceState === 'done' && r.transcript ? `[Tin nhắn thoại] ${openChannelText(key, r.id, r.transcript)}` : r.text ? openChannelText(key, r.id, r.text) : '[Tệp]'
      if (r.sender === 'contact') return [{ who: 'contact', name: r.contactName ?? 'Khách', text }]
      if (r.sender === 'staff') return [{ who: 'staff', name: r.staffName ?? 'Nhân viên', text }]
      if (r.sender === 'bot') return [{ who: 'bot', name: '', text }]
      return []
    })
    if (!lines.length) return
    const text = frameGuestInput({ channel: ch.name, kind: th.kind as 'direct' | 'group', title: th.title, lines })
    let out: { summary: string | null; suggestedReply: string | null }
    try { out = await d.runtime.brief({ botId: th.botId, text }) } catch { return }
    const ho = normalizeHandoff({ reason: 'unknown', summary: out.summary, suggested_reply: out.suggestedReply })
    if (!ho || (!ho.summary && !ho.suggestedReply)) return
    await d.sys.update(H).set({
      summary: ho.summary ? sealChannelText(key, id, ho.summary) : null,
      suggestedReply: ho.suggestedReply ? sealChannelText(key, id, ho.suggestedReply) : null,
      briefState: 'ready',
    }).where(and(eq(H.id, id), isNull(H.closedAt)))
  }
}
