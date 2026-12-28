import { and, asc, eq, lte, notInArray, sql } from 'drizzle-orm'
import { CARE } from '@aris/contracts/channels'
import { channelSpaceKey, readFile, schema, sealChannelText } from '@aris/db'
import type { Deps } from '../deps.ts'
import { openHandoff } from '../handoff.ts'
import { handoffReplyText } from '../hours.ts'
import { enqueue, insertMessage, loadChannel } from '../store.ts'
import { hasHandoffPhrase } from '../text.ts'
import { VoiceTooLong, type Transcriber } from './transcribe.ts'

const M = schema.channelMessage, T = schema.channelThread

/** Mỗi tiến trình nghe một tin một lúc. Tin pending có tệp đã tải (file_id) thì nghe; kết quả ghi transcript (mã hoá), voice_state done/failed. Log chỉ có mã lỗi, không có chữ hay URL. */
export class VoiceWorker {
  private timer: NodeJS.Timeout | null = null
  private busy = false
  constructor(private d: Deps, private t: Transcriber) {}
  start(ms = 1500) { this.timer = setInterval(() => { void this.tick().catch((e) => console.error(`[channels] phiên âm lỗi: ${(e as Error).name}`)) }, ms) }
  async stop() { if (this.timer) clearInterval(this.timer); this.timer = null }

  async tick(): Promise<boolean> {
    if (this.busy) return false
    this.busy = true
    try {
      let any = false
      const skip = new Set<string>()
      for (let id = await this.claim(skip); id; id = await this.claim(skip)) { any = true; await this.run(id, skip) }
      return any
    } finally { this.busy = false }
  }

  /** Nhận tin pending đã có tệp. Tin pending quá mediaWaitMs (chưa tải được hay chờ lâu) đánh failed để lượt khách không chờ mãi. */
  private async claim(skip: Set<string>): Promise<string | null> {
    const now = this.d.now()
    await this.d.sys.update(M).set({ voiceState: 'failed' }).where(and(eq(M.voiceState, 'pending'), lte(M.createdAt, new Date(now.getTime() - CARE.mediaWaitMs))))
    return this.d.sys.transaction(async (tx) => {
      const [r] = await tx.select({ id: M.id }).from(M).where(and(eq(M.voiceState, 'pending'), sql`${M.fileId} is not null`, skip.size ? notInArray(M.id, [...skip]) : undefined)).orderBy(asc(M.createdAt)).limit(1).for('update', { skipLocked: true })
      if (!r) return null
      await tx.update(M).set({ voiceState: 'failed' }).where(eq(M.id, r.id)) // đánh failed trước: chết giữa chừng không lặp mãi
      return r.id
    })
  }

  private async run(id: string, skip: Set<string>): Promise<void> {
    const d = this.d
    const [m] = await d.sys.select().from(M).where(eq(M.id, id))
    if (!m?.fileId) return
    // Công ty tắt Chăm sóc khách: trả tin về pending, không nghe (bật lại thì nghe tiếp; quá mediaWaitMs thì failed).
    const org = await loadChannel(d.sys, m.channelId)
    if (!org) return
    if (!(await d.features.on(org.orgId, 'customer_care'))) { skip.add(id); await d.sys.update(M).set({ voiceState: 'pending' }).where(eq(M.id, id)); return }
    const f = await d.sys.transaction((tx) => readFile(tx, d.master, m.fileId!))
    if (!f) return
    let out: { text: string; seconds: number }
    try { out = await this.t.transcribe(f.data, f.mime) } catch (e) {
      if (e instanceof VoiceTooLong) await this.tooLong(m)
      else console.error(`[channels] phiên âm lỗi: tin ${id} (${(e as Error).name})`)
      return
    }
    if (!out.text) return
    const ch = await loadChannel(d.sys, m.channelId)
    if (!ch) return
    const key = await channelSpaceKey(d.sys, d.master, ch.spaceId)
    // NC19: có chữ rồi thì mới kích hoạt workflow nghe kênh; ghi sự kiện cùng giao dịch với voiceState 'done' (lúc nhận tin thoại chưa có chữ).
    const wf = await d.workflowListen?.voiceTarget(m, ch, d.now()) ?? null
    await d.sys.transaction(async (tx) => {
      await tx.update(M).set({ transcript: sealChannelText(key, id, out.text), voiceSec: out.seconds, voiceState: 'done' }).where(eq(M.id, id))
      if (wf) await d.workflowListen!.onInbound(tx, { ...wf, text: out.text })
    })
    // Cụm từ chuyển người nói trong tin thoại: như tin chữ (câu cố định cho khách, Cần người, báo người trực).
    if (hasHandoffPhrase(out.text, ch.handoffPhrases)) {
      const at = d.now()
      const reply = await handoffReplyText(d, ch, at)
      const th = await d.sys.transaction(async (tx) => {
        const [cur] = await tx.select().from(T).where(eq(T.id, m.threadId)).for('update')
        if (!cur || cur.state !== 'bot') return null
        const r = await insertMessage(tx, d.master, { ch, threadId: cur.id, direction: 'out', sender: 'bot', text: reply, at })
        if (r) await enqueue(tx, ch, r, at)
        await openHandoff(tx, d, ch, cur, { reason: 'keyword', source: 'system', briefPending: true }, at)
        return cur
      })
      if (th) await d.notifier.thread({ channel: ch, thread: th, kind: 'needs', reason: 'keyword' }).catch((e) => console.error(`[channels] báo người trực lỗi (kênh ${ch.id}): ${(e as Error).name}`))
    }
  }

  /** Thoại dài quá trần: không phiên âm được, chuyển người (lý do error); tin giữ chữ giữ chỗ cùng tệp âm thanh. */
  private async tooLong(m: typeof M.$inferSelect) {
    const ch = await loadChannel(this.d.sys, m.channelId)
    if (!ch) return
    const th = await this.d.sys.transaction(async (tx) => {
      const [cur] = await tx.select().from(T).where(eq(T.id, m.threadId)).for('update')
      if (!cur || cur.state !== 'bot') return null
      await openHandoff(tx, this.d, ch, cur, { reason: 'error', source: 'system' }, this.d.now())
      return cur
    })
    if (th) await this.d.notifier.thread({ channel: ch, thread: th, kind: 'needs', reason: 'error' }).catch((e) => console.error(`[channels] báo người trực lỗi (kênh ${ch.id}): ${(e as Error).name}`))
  }
}
