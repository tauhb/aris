// apps/api/src/notifications/worker.ts
import { and, asc, eq, inArray, lte } from 'drizzle-orm'
import { notificationType } from '@aris/contracts'
import { cleanupNotifications, closeBudgetMonths, schema, type Db } from '@aris/db'
import type { DeliveryItem, DeliveryResult, NotificationAdapter } from './adapters.ts'

export const NOTIFY_RETRY_MS = [60_000, 300_000, 1_800_000, 7_200_000]
const MAX_ATTEMPTS = 5

/** NC15a: gửi notification_delivery đến hạn. Khuôn OutboxWorker (apps/channels/src/outbox.ts): một vòng, khoá dòng bằng skip locked. */
export class NotificationWorker {
  private timer: NodeJS.Timeout | null = null
  private dailyTimer: NodeJS.Timeout | null = null
  private firstDaily: NodeJS.Timeout | null = null
  private busy: Promise<void> | null = null
  constructor(private d: { sys: Db; adapters: NotificationAdapter[]; now?: () => Date; firstDailyMs?: number }) {}
  private now() { return this.d.now?.() ?? new Date() }

  start(ms = 10_000) {
    this.timer = setInterval(() => { void this.loop() }, ms)
    const runDaily = () => { void this.daily().catch((e) => console.error('[notify] dọn:', (e as Error).message)) }
    // Lần đầu sau ~5 phút (khởi động lại thường xuyên vẫn dọn được), rồi mỗi 24 giờ.
    this.firstDaily = setTimeout(runDaily, this.d.firstDailyMs ?? 300_000)
    this.dailyTimer = setInterval(runDaily, 86_400_000)
    this.timer.unref(); this.dailyTimer.unref(); this.firstDaily.unref()
  }
  async stop() { if (this.timer) clearInterval(this.timer); if (this.dailyTimer) clearInterval(this.dailyTimer); if (this.firstDaily) clearTimeout(this.firstDaily); this.timer = this.dailyTimer = this.firstDaily = null; await this.busy }
  private async loop() {
    if (this.busy) return
    this.busy = (async () => { try { while (await this.tick()) {} } catch (e) { console.error('[notify] worker:', (e as Error).message) } })()
    try { await this.busy } finally { this.busy = null }
  }

  /** Các bước dọn hằng ngày chạy độc lập: một bước lỗi chỉ ghi log, không bỏ qua bước sau. */
  async daily() {
    const steps: Array<[string, () => Promise<unknown>]> = [
      ['dọn thông báo cũ', () => cleanupNotifications(this.d.sys, this.now())],
      // NC15b: sang tháng mới (theo múi giờ công ty) thì tắt cảnh báo ngân sách của tháng cũ.
      ['đóng tháng ngân sách', () => closeBudgetMonths(this.d.sys, this.now())],
    ]
    for (const [name, run] of steps) {
      try { await run() } catch (e) { console.error(`[notify] ${name}:`, (e as Error).message) }
    }
  }

  /** Gửi một lô (một dòng, hoặc mọi dòng tóm tắt đến hạn của cùng người và kênh). true: còn việc. */
  async tick(): Promise<boolean> {
    const now = this.now()
    const del = schema.notificationDelivery, n = schema.notification
    return this.d.sys.transaction(async (tx) => {
      const [job] = await tx.select({ id: del.id, channel: del.channel, digest: del.digest, userId: n.userId })
        .from(del).innerJoin(n, eq(n.id, del.notificationId))
        .where(and(eq(del.state, 'pending'), lte(del.nextAt, now))).orderBy(asc(del.nextAt), asc(del.id)).limit(1).for('update', { of: del, skipLocked: true })
      if (!job) return false
      const batch = job.digest
        ? await tx.select({ id: del.id }).from(del).innerJoin(n, eq(n.id, del.notificationId))
          .where(and(eq(del.state, 'pending'), eq(del.digest, true), eq(del.channel, job.channel), eq(n.userId, job.userId), lte(del.nextAt, now))).for('update', { of: del, skipLocked: true })
        : [{ id: job.id }]
      const ids = [...new Set([job.id, ...batch.map((b) => b.id)])]
      const M = schema.member
      const rows = await tx.select({ d: del, n, email: schema.user.email, verified: schema.user.emailVerified, memberId: M.id })
        .from(del).innerJoin(n, eq(n.id, del.notificationId)).innerJoin(schema.user, eq(schema.user.id, n.userId))
        .leftJoin(M, and(eq(M.userId, n.userId), eq(M.organizationId, n.orgId))).where(inArray(del.id, ids)).orderBy(asc(n.createdAt))
      const adapter = this.d.adapters.find((a) => a.channel === job.channel)
      // Việc đã xử lý trước giờ gửi (thẻ đã duyệt, đã trả lời…): không gửi nữa.
      const stale = rows.filter((r) => r.n.resolvedAt && notificationType(r.n.type)?.skipWhenResolved)
      for (const r of stale) await tx.update(del).set({ state: 'skipped', error: 'đã xử lý trước khi gửi' }).where(eq(del.id, r.d.id))
      // Người không còn trong công ty: nội dung công ty không được ra ngoài qua email hay push.
      const gone = rows.filter((r) => !r.memberId && !stale.includes(r))
      for (const r of gone) await tx.update(del).set({ state: 'skipped', error: 'người nhận không còn trong công ty' }).where(eq(del.id, r.d.id))
      const live = rows.filter((r) => !stale.includes(r) && !gone.includes(r))
      if (!live.length) return true
      const items: DeliveryItem[] = live.map((r) => ({ deliveryId: r.d.id, notification: r.n, email: r.email, emailVerified: r.verified }))
      let results: DeliveryResult[]
      if (!adapter) results = items.map(() => 'drop')
      else {
        try { results = await adapter.deliver(items) } catch { results = items.map(() => 'retry') }
      }
      for (const [i, r] of live.entries()) {
        const out = results[i] ?? 'retry'
        if (out === 'ok') await tx.update(del).set({ state: 'sent', attempts: r.d.attempts + 1, sentAt: now, error: null }).where(eq(del.id, r.d.id))
        else if (out === 'drop') await tx.update(del).set({ state: 'skipped', error: adapter ? 'người nhận không nhận được kênh này' : 'kênh chưa có adapter' }).where(eq(del.id, r.d.id))
        else {
          const attempts = r.d.attempts + 1
          if (attempts >= MAX_ATTEMPTS) await tx.update(del).set({ state: 'failed', attempts, error: 'thử lại quá số lần' }).where(eq(del.id, r.d.id))
          else await tx.update(del).set({ attempts, error: 'lỗi tạm, sẽ thử lại', nextAt: new Date(now.getTime() + NOTIFY_RETRY_MS[attempts - 1]!) }).where(eq(del.id, r.d.id))
        }
      }
      return true
    })
  }
}
