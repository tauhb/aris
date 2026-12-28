import { and, eq, isNull, lt } from 'drizzle-orm'
import { REPLY_WINDOW } from '@aris/contracts/channels'
import { schema } from '@aris/db'
import type { Deps } from '../deps.ts'
import type { ZaloOaTokens } from './tokens.ts'

/**
 * Mỗi 5 phút: xoá lượt đăng nhập (channel_oauth) đã hết hạn (Meta hay Zalo, kể cả lượt bỏ dở còn danh sách Page mã hoá);
 * đổi mã Zalo OA sắp hết (dưới 1 giờ); mã làm mới còn ≤ 7 ngày thì email "Nối lại Zalo OA" một lần; làm mới bị từ chối thì email "Kênh mất kết nối".
 */
export class ZaloOaKeeper {
  private timer: NodeJS.Timeout | null = null
  constructor(private d: Deps, private tokens: ZaloOaTokens) {}
  start(ms = 5 * 60_000) {
    if (this.timer) return
    this.timer = setInterval(() => { void this.tick().catch((e) => console.error(`[channels] bộ chạy nền Zalo OA lỗi: ${(e as Error).name}`)) }, ms)
  }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null }
  async tick(): Promise<void> {
    const now = this.d.now()
    await this.d.sys.delete(schema.channelOAuth).where(lt(schema.channelOAuth.expiresAt, now))
    if (!this.d.zaloOa) return
    const C = schema.channel
    const rows = await this.d.sys.select().from(C).where(and(eq(C.kind, 'zalo_oa'), eq(C.status, 'connected')))
    for (const ch of rows) {
      // Bị từ chối: tokens đã đặt kênh disconnected/auth và báo người nối. Lỗi tạm: lượt sau thử lại.
      try { await this.tokens.access(ch.id) } catch { continue }
      if (ch.refreshExpiresAt && !ch.refreshNoticedAt && ch.refreshExpiresAt.getTime() - now.getTime() <= REPLY_WINDOW.zaloRefreshNoticeMs) {
        const claimed = await this.d.sys.update(C).set({ refreshNoticedAt: now }).where(and(eq(C.id, ch.id), isNull(C.refreshNoticedAt))).returning({ id: C.id })
        if (claimed.length) await this.d.notifier.channel({ channel: ch, kind: 'zalo_refresh' }).catch(() => {})
      }
    }
  }
}
