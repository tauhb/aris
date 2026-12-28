import { CARE, fillOpenText } from '@aris/contracts/channels'
import { localDay, type ChannelRow, type ChannelThreadRow, type Db, type Tx } from '@aris/db'
import type { Deps } from '../deps.ts'
import { openHandoff } from '../handoff.ts'
import { afterHoursState } from '../hours.ts'
import { enqueue, insertMessage } from '../store.ts'
import { setRoomThreads } from './ingest.ts'

/** Kênh đặt "bot nghỉ ngoài giờ" và lúc này đang ngoài giờ. */
export async function isResting(q: Db | Tx, ch: ChannelRow, at: Date): Promise<boolean> {
  return ch.afterHours === 'rest' && !(await afterHoursState({ sys: q }, ch, at)).inside
}

/** Bot của phòng đang nghỉ: một câu mỗi phòng mỗi ngày, rồi cả phòng Cần người. Nơi gọi đã khoá dòng phòng và báo người trực sau giao dịch. */
export async function restRoom(tx: Tx, d: Deps, roomId: string, bots: Array<{ thread: ChannelThreadRow }>, ch: ChannelRow, th: ChannelThreadRow, now: Date): Promise<void> {
  const { tz, openLabel } = await afterHoursState({ sys: tx }, ch, now)
  const day = localDay(now, tz)
  if (!bots.some((b) => b.thread.afterHoursDay === day)) {
    const reply = await insertMessage(tx, d.master, { ch, threadId: th.id, direction: 'out', sender: 'bot', text: fillOpenText(ch.afterHoursText ?? CARE.afterHoursText, openLabel), at: now, roomId, seenByBot: true })
    if (reply) await enqueue(tx, ch, reply, now)
  }
  await setRoomThreads(tx, roomId, { state: 'needs_human', turnDueAt: null, afterHoursDay: day })
  await openHandoff(tx, d, ch, th, { reason: 'after_hours', source: 'system' }, now)
}
