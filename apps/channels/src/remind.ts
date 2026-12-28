import { and, asc, eq, isNull } from 'drizzle-orm'
import { schema } from '@aris/db'
import type { Deps } from './deps.ts'
import { afterHoursState } from './hours.ts'
import { loadChannel } from './store.ts'

const H = schema.channelHandoff, T = schema.channelThread

/** Quét mỗi 30 giây: dòng chuyển người mở, chưa ai động tới, chưa nhắc, hội thoại còn needs_human, createdAt + remind_min đã qua, kênh đang trong giờ làm việc, tính năng bật. */
export class RemindWorker {
  private timer: NodeJS.Timeout | null = null
  constructor(private d: Deps) {}
  start(ms = 30_000) { this.timer = setInterval(() => { void this.tick().catch((e) => console.error(`[channels] nhắc lỗi: ${(e as Error).name}`)) }, ms) }
  async stop() { if (this.timer) clearInterval(this.timer); this.timer = null }

  async tick(): Promise<number> {
    const now = this.d.now()
    let sent = 0
    // Ứng viên: chưa nhắc, chưa trả lời, còn mở (lọc remind_min và giờ làm việc theo từng kênh bên dưới).
    const cands = await this.d.sys.select({ id: H.id, channelId: H.channelId, threadId: H.threadId, createdAt: H.createdAt })
      .from(H).innerJoin(T, eq(T.id, H.threadId))
      .where(and(isNull(H.closedAt), isNull(H.answeredAt), isNull(H.remindedAt), eq(T.state, 'needs_human'))).orderBy(asc(H.createdAt)).limit(200)
    for (const c of cands) {
      const ch = await loadChannel(this.d.sys, c.channelId)
      if (!ch || ch.remindMin <= 0) continue
      if (!(await this.d.features.on(ch.orgId, 'customer_care'))) continue
      if (c.createdAt.getTime() + ch.remindMin * 60_000 > now.getTime()) continue
      if (!(await afterHoursState(this.d, ch, now)).inside) continue
      // Một nhắc mỗi dòng, kể cả hai tiến trình: chỉ tiến trình đặt được remindedAt mới gửi.
      const [claimed] = await this.d.sys.update(H).set({ remindedAt: now }).where(and(eq(H.id, c.id), isNull(H.remindedAt), isNull(H.answeredAt), isNull(H.closedAt))).returning({ id: H.id })
      if (!claimed) continue
      const [th] = await this.d.sys.select().from(T).where(eq(T.id, c.threadId))
      if (!th) continue
      await this.d.notifier.thread({ channel: ch, thread: th, kind: 'remind' }).catch((e) => console.error(`[channels] gửi nhắc lỗi: ${(e as Error).name}`))
      sent++
    }
    return sent
  }
}
