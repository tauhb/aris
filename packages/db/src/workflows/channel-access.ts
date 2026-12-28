// NC19: quyền theo hộp thư của kênh, cùng quy tắc với `aris_channel_ids()` (người nối kênh hoặc người trực, còn trong space của kênh) nhưng tra theo userId
// truyền vào, để runtime (kết nối hệ thống, không có app.user_id) kiểm lại quyền của người chạy lúc chạy thật.
import { and, eq, exists, inArray, or } from 'drizzle-orm'
import type { Db } from '../client.ts'
import { channel, channelMember, spaceMember } from '../schema/app.ts'
import type { Tx } from '../tenant.ts'

/**
 * Các kênh (trong số `channelIds`) mà `userId` nối hoặc trực VÀ còn là thành viên space của kênh. Kênh không có, ở org khác, hoặc người đã rời space
 * thì không có trong kết quả. Chạy được trên kết nối hệ thống hoặc giao dịch bất kỳ; không phụ thuộc RLS.
 */
export async function staffedChannels(db: Db | Tx, p: { orgId: string; userId: string; channelIds: string[] }): Promise<Set<string>> {
  const ids = [...new Set(p.channelIds)]
  if (!ids.length) return new Set()
  const rows = await db.select({ id: channel.id }).from(channel)
    .innerJoin(spaceMember, and(eq(spaceMember.spaceId, channel.spaceId), eq(spaceMember.userId, p.userId)))
    .where(and(inArray(channel.id, ids), eq(channel.orgId, p.orgId),
      or(eq(channel.ownerId, p.userId), exists(db.select({ one: channelMember.userId }).from(channelMember).where(and(eq(channelMember.channelId, channel.id), eq(channelMember.userId, p.userId)))))))
  return new Set(rows.map((r) => r.id))
}
