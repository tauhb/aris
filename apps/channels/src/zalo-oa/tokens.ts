import { and, eq, sql } from 'drizzle-orm'
import { REPLY_WINDOW } from '@aris/contracts/channels'
import { openChannelCredential, schema, sealChannelCredential, type ChannelCredential, type ChannelRow, type Tx } from '@aris/db'
import { SendError } from '../adapters/types.ts'
import type { Deps } from '../deps.ts'
import { ZALO_REFRESH_DEAD, ZaloError, zaloRefresh, type ZaloTokens } from '../oauth/zalo.ts'
import { loadChannel } from '../store.ts'

/** Lớp khoá advisory làm mới mã Zalo OA (khác Zalo cá nhân 0x5a4c, Slack 0x534c, Lark 0x4c4b). */
export const ZALO_OA_LOCK = 0x5a4f
type Cred = Extract<ChannelCredential, { kind: 'zalo_oa' }>
/** Khoá theo kênh tới hết transaction. Mọi chỗ ghi credential Zalo OA (làm mới, nối lại) phải giữ khoá này để không ghi đè cặp mã của nhau. */
export const lockZaloOa = (tx: Tx, channelId: string) => tx.execute(sql`select pg_advisory_xact_lock(${ZALO_OA_LOCK}, hashtext(${channelId}))`)
export interface ZaloTokenSource { get(): Promise<string>; refresh(stale: string): Promise<string> }
const credOf = (master: Buffer, ch: ChannelRow): Cred | null => { const c = openChannelCredential(master, ch); return c.kind === 'zalo_oa' ? c : null }

export class ZaloOaTokens {
  constructor(private d: Deps) {}
  source(channelId: string): ZaloTokenSource { return { get: () => this.access(channelId), refresh: (stale) => this.refresh(channelId, { stale }) } }

  /** Mã truy cập dùng được; còn dưới 1 giờ thì làm mới trước. */
  async access(channelId: string): Promise<string> {
    const ch = await loadChannel(this.d.sys, channelId)
    const c = ch && credOf(this.d.master, ch)
    if (!ch || !c) throw new SendError('permanent', 'gone', 'Không có kênh này')
    if (new Date(c.accessExpiresAt).getTime() - this.d.now().getTime() > REPLY_WINDOW.zaloRefreshBeforeMs) return c.accessToken
    return this.refresh(channelId, { stale: c.accessToken })
  }

  /**
   * Khoá advisory theo kênh trong một transaction: đọc mã làm mới hiện tại, gọi Zalo, ghi cặp mã mới trong CÙNG transaction rồi mới nhả khoá (commit).
   * stale: mã bên gọi thấy hỏng/sắp hết. Mã hiện tại khác stale (nơi khác vừa đổi) → dùng luôn, không gọi Zalo.
   * Zalo từ chối mã làm mới (ZALO_REFRESH_DEAD) → kênh disconnected/auth (cùng transaction), email người nối một lần, ném SendError auth. Lỗi khác → SendError tạm.
   * Hạn mã làm mới (refresh_expires_at) không dời ở đây: chỉ đặt lúc nối/nối lại.
   */
  async refresh(channelId: string, o: { stale?: string } = {}): Promise<string> {
    const z = this.d.zaloOa
    if (!z) throw new SendError('permanent', 'auth', 'Chưa cấu hình Zalo')
    const r = await this.d.sys.transaction(async (tx): Promise<{ token: string } | { lost: true; row: ChannelRow | null }> => {
      await lockZaloOa(tx, channelId)
      const [ch] = await tx.select().from(schema.channel).where(eq(schema.channel.id, channelId))
      const c = ch && credOf(this.d.master, ch)
      if (!ch || !c) throw new SendError('permanent', 'gone', 'Không có kênh này')
      // Đã mất kết nối từ trước (nơi khác đã báo người nối): detail 'disconnected' để bộ chạy nền không email lần nữa.
      if (ch.status !== 'connected') throw new SendError('permanent', 'auth', 'Kênh Zalo OA mất kết nối', undefined, 'disconnected')
      const fresh = new Date(c.accessExpiresAt).getTime() - this.d.now().getTime() > REPLY_WINDOW.zaloRefreshBeforeMs
      if (o.stale !== undefined ? c.accessToken !== o.stale : fresh) return { token: c.accessToken }
      let t: ZaloTokens
      try { t = await zaloRefresh(z, { refreshToken: c.refreshToken, now: this.d.now() }) } catch (e) {
        // Chỉ mã "mã làm mới sai/hết hạn/bị thu hồi" mới làm mất kết nối. 429, 5xx, thân lạ, mã khác, mạng: tạm, lượt sau thử lại (mã làm mới chưa tiêu).
        if (e instanceof ZaloError && ZALO_REFRESH_DEAD.includes(e.code)) {
          // Lượt nhận: chỉ nơi chuyển được connected → disconnected mới báo người nối (một email dù nhiều đường cùng gặp).
          const flipped = await tx.update(schema.channel).set({ status: 'disconnected', statusDetail: 'auth' })
            .where(and(eq(schema.channel.id, ch.id), eq(schema.channel.status, 'connected'))).returning()
          return { lost: true, row: flipped[0] ?? null }
        }
        throw new SendError('temporary', e instanceof ZaloError && e.status !== 0 ? 'upstream' : 'network', 'Chưa gọi được Zalo')
      }
      const next: Cred = { ...c, accessToken: t.accessToken, refreshToken: t.refreshToken, accessExpiresAt: t.accessExpiresAt.toISOString() }
      await tx.update(schema.channel).set({ credential: sealChannelCredential(this.d.master, ch.id, next) }).where(eq(schema.channel.id, ch.id))
      return { token: t.accessToken }
    })
    if ('lost' in r) {
      console.error(`[channels] Zalo OA từ chối mã làm mới: kênh ${channelId}`)
      // Báo ngay ở đây (đường nào gặp cũng vậy: gửi tin, hồ sơ khách, lấy bù, bộ chạy nền); bên gọi không báo lần nữa (UPDATE có điều kiện của nó không nhận được dòng).
      if (r.row) await this.d.notifier.channel({ channel: r.row, kind: 'disconnected' }).catch(() => {})
      throw new SendError('permanent', 'auth', 'Zalo từ chối mã làm mới')
    }
    return r.token
  }
}
