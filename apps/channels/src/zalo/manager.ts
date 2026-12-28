import { CATCHUP, ZALO_START_GAP_MS } from '@aris/contracts/channels'
import type { ChannelRow } from '@aris/db'
import { ZaloPersonalAdapter } from '../adapters/zalo-personal.ts'
import type { Deps } from '../deps.ts'
import { ZALO_MAX_PER_PROCESS } from '../env.ts'
import { LiveHub, type HubOptions, type LiveDriver, type LiveHandlers, type LiveSession } from '../live/hub.ts'
import { isKick, loginErrorKind, type ZaloClient, type ZaloConn } from './client.ts'
export { CRED_CHECK_MS, LOCK_QUERY_MS, LOST_AFTER, RECONNECT_MS, SYNC_MS, type LockClient, type Schedule } from '../live/hub.ts'

export interface ZaloManagerOptions extends Omit<HubOptions, 'max'> {
  client: ZaloClient
  /** Trần số kênh giữ ở tiến trình này (mặc định ZALO_MAX_PER_PROCESS). */
  max?: number
}

/** Phiên Zalo đã đăng nhập → LiveSession đã bắt đầu nghe (bộ nối 6D2 giữ nguyên). */
async function zaloSession(d: Deps, ch: ChannelRow, conn: ZaloConn, h: LiveHandlers): Promise<LiveSession> {
  const since = Math.max(ch.createdAt.getTime(), d.now().getTime() - CATCHUP.maxAgeMs)
  const adapter = new ZaloPersonalAdapter({
    channelId: ch.id, conn, selfUid: conn.credentials().uid, catchUpSince: since, now: () => d.now().getTime(),
    onClosed: (code) => h.closed(isKick(code) ? { kind: 'kicked', code } : { kind: 'network', code }),
    // Chỉ khi websocket đã sẵn sàng mới coi là nối được (đăng nhập xong rồi đóng ngay thì vẫn giãn dần, vẫn tới Mất kết nối).
    onReady: () => h.ready(),
  })
  // start lỗi: đóng kết nối vừa đăng nhập (6D2 đóng qua stopAdapter), hub hẹn nối lại.
  try { await adapter.start(h.sink) } catch (e) { await adapter.stop().catch(() => {}); throw e }
  return { adapter, stop: () => adapter.stop(), credentials: () => ({ kind: 'zalo_personal', ...adapter.credentials() }) }
}

export function zaloDriver(d: Deps, client: ZaloClient): LiveDriver {
  return {
    kind: 'zalo_personal', lockClass: 0x5a4c, startGapMs: ZALO_START_GAP_MS, onAuth: { status: 'kicked', detail: 'expired' },
    errorKind: (e) => (loginErrorKind(e) === 'auth' ? 'auth' : 'network'),
    async open(ch, cred, h) {
      if (cred.kind !== 'zalo_personal') throw Object.assign(new Error('sai loại phiên'), { name: 'BadCredential' })
      return zaloSession(d, ch, await client.login(cred), h)
    },
  }
}

/**
 * Zalo cá nhân 6D2 trên bộ giữ kết nối chung (khoá lớp 0x5a4c, trần ARIS_ZALO_MAX_PER_PROCESS, cách ZALO_START_GAP_MS, phiên hỏng → kicked/expired).
 * Phần riêng: dùng kết nối vừa quét mã (adopt); reserve/confirming nằm ở hub (Slack/Lark không gọi).
 */
export class ZaloManager extends LiveHub {
  constructor(d: Deps, o: ZaloManagerOptions) { super(d, zaloDriver(d, o.client), { ...o, max: o.max ?? ZALO_MAX_PER_PROCESS }) }
  adopt(ch: ChannelRow, conn: ZaloConn): Promise<boolean> {
    return this.adoptSession(ch, (h) => zaloSession(this.deps, ch, conn, h), { kind: 'zalo_personal', ...conn.credentials() })
  }
}
