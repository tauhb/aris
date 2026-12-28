import { removePrivateSession, SAFE_ID } from '../session-dirs.ts'
import { privateSession } from '../session-key.ts'
import type { Supervisor } from '../supervisor.ts'
import type { Groups } from './groups.ts'

/** Chờ lượt riêng kết thúc và chờ runner đóng phiên. Tổng giữ dưới ~30 giây: lời gọi nội bộ từ API không có hạn giờ. */
const TURN_WAIT_MS = 20_000
const CLOSE_WAIT_MS = 10_000

export interface PurgeDeps {
  supervisor: Pick<Supervisor, 'cancel' | 'whenNoTurn' | 'closeSession' | 'dropQueue' | 'privateSessionsOf'>
  groups: Pick<Groups, 'stopBot' | 'dropping' | 'cancelPendingOfBot'>
  dataDir: string
}

/**
 * Xoá hẳn bot: dừng phiên nhóm (stopBot huỷ lượt nhóm trong hàng và dọn thư mục nhóm ở nền), dừng mọi phiên riêng (của chủ bot và của từng người) kèm subagent,
 * huỷ lượt riêng còn chờ, chờ hết lượt, đóng phiên trong runner rồi mới xoá thư mục riêng.
 * `stopped: false`: hết giờ mà phiên riêng còn lượt, chưa xoá gì. Bước nào không xong thì để lần khởi động sau quét (sweepDeletedBots), không ném.
 */
export async function purgeBotSessions(o: PurgeDeps, botId: string): Promise<{ removed: number; stopped: boolean }> {
  // Id lạ (privateSession sẽ ném): không có phiên nào để dừng hay xoá.
  if (!SAFE_ID.test(botId)) return { removed: 0, stopped: true }
  await o.groups.stopBot(botId).catch((e) => console.error('[purge] nhóm:', (e as Error).message))
  // Phiên của chủ bot và mọi phiên riêng của người khác chủ bot đang mở hay có lượt chờ. Dừng phạm vi cả bot dừng luôn các phiên riêng kia.
  const keys = o.supervisor.privateSessionsOf(botId)
  for (const s of keys) o.supervisor.dropQueue(s)
  try { await o.supervisor.cancel(privateSession(botId), { stop: true, all: true }) } catch (e) { console.error('[purge] dừng:', (e as Error).message) }
  // Huỷ sau cancel, như Groups.stop: lượt vào hàng trong khe giữa hai bước cũng bị huỷ.
  await o.groups.cancelPendingOfBot(botId).catch((e) => console.error('[purge] lượt chờ:', (e as Error).message))
  const end = Date.now() + TURN_WAIT_MS
  for (const s of keys) {
    if (!(await o.supervisor.whenNoTurn(s, Math.max(0, end - Date.now())).catch(() => false))) {
      console.warn(`[purge] ${s} còn lượt sau ${TURN_WAIT_MS / 1000}s: chưa xoá thư mục, để lần khởi động sau quét`)
      return { removed: 0, stopped: false }
    }
  }
  const closed = await Promise.all(keys.map((s) => o.supervisor.closeSession(s, CLOSE_WAIT_MS).catch((e) => { console.error('[purge] đóng phiên:', (e as Error).message); return false })))
  if (closed.includes(false)) {
    console.warn(`[purge] không đóng được phiên của ${botId}: chưa xoá thư mục, để lần khởi động sau quét`)
    return { removed: 0, stopped: true }
  }
  try { return { removed: removePrivateSession(o.dataDir, botId), stopped: true } } catch (e) {
    console.error('[purge] xoá thư mục:', (e as Error).message)
    return { removed: 0, stopped: true }
  }
}
