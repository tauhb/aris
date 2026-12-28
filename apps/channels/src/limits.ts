import { channelUsageOf, dayStart, hourStart, localDay, type ChannelRow, type ChannelThreadRow, type Db } from '@aris/db'

/**
 * Lượt với `incoming` tin khách mới có vượt giới hạn nào (giờ trước, rồi ngày). "Cho tiếp hôm nay" bỏ qua giới hạn ngày, giới hạn giờ vẫn áp.
 * Phòng (GĐ 6E3): đếm mọi hội thoại của phòng (`roomThreadIds`), ngưỡng theo kênh của bot đang chạy lượt.
 */
export async function overLimit(q: Db, ch: ChannelRow, th: ChannelThreadRow, now: Date, tz: string, incoming = 1, roomThreadIds?: string[]): Promise<'hour' | 'day' | null> {
  const scope = roomThreadIds?.length ? { threadIds: roomThreadIds } : th.kind === 'group' || !th.contactId ? { threadId: th.id } : { contactId: th.contactId }
  const hour = await channelUsageOf(q, scope, hourStart(now))
  if (hour.messages + incoming > ch.limitPerHour) return 'hour'
  if (th.limitOverrideDay === localDay(now, tz)) return null
  const day = await channelUsageOf(q, scope, dayStart(now, tz))
  if (day.messages + incoming > ch.limitPerDay || day.tokens >= ch.tokenCapDay) return 'day'
  return null
}
