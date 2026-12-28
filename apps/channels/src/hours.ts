import { CARE, fillOpenText, formatOpen, HANDOFF_REPLY, inWorkHours, nextOpen, type Hours } from '@aris/contracts/channels'
import { ownerTimezone, type ChannelRow, type Db, type Tx } from '@aris/db'

export const hoursOf = (ch: ChannelRow): Hours => ({ from: ch.hoursFrom, to: ch.hoursTo })

/** Đang trong giờ làm việc của kênh chưa; ngoài giờ thì kèm nhãn giờ mở (đã theo múi giờ người nối kênh) và múi giờ. */
export async function afterHoursState(d: { sys: Db | Tx }, ch: ChannelRow, at: Date): Promise<{ inside: boolean; openLabel: string; tz: string }> {
  const h = hoursOf(ch)
  const tz = await ownerTimezone(d.sys, ch.ownerId)
  const inside = inWorkHours(h, tz, at)
  return { inside, tz, openLabel: inside ? '' : formatOpen(h, tz, nextOpen(h, tz, at), at) }
}

/** Câu cố định gửi khách khi chuyển người: ngoài giờ thì báo giờ mở. Không để model tự viết. */
export async function handoffReplyText(d: { sys: Db | Tx }, ch: ChannelRow, at: Date): Promise<string> {
  const s = await afterHoursState(d, ch, at)
  return s.inside ? HANDOFF_REPLY : fillOpenText(CARE.handoffAfterHoursText, s.openLabel)
}
