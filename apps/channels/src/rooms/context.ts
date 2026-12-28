import { and, desc, eq, isNull, ne, or, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { ROOM } from '@aris/contracts/channels'
import { channelSpaceKey, openChannelText, schema, type ChannelRoomRow } from '@aris/db'
import type { Deps } from '../deps.ts'
import type { RoomFrameLine } from '../text.ts'

const M = schema.channelMessage, K = schema.channelContact, MT = alias(schema.channelThread, 'mt')

/**
 * Ngữ cảnh một lượt phòng: ROOM.context tin gần nhất của phòng (mọi tài khoản, gồm tin các bot khác) cộng mọi tin mới cho bot này
 * (target = kênh này, chưa đọc). Lượt của mỗi kênh chỉ nhận tin có đích là chính kênh đó (bot tới sau giành tin thì lượt đã hẹn của bot kia rỗng).
 * Tin của người bị chặn (ở bất kỳ kênh nào của phòng) và nháp không vào. Ghi chú hệ thống chỉ vào khi là ghi chú chuyển lượt mới cho bot này.
 * Tin tự động (liên hệ nơi tin tới có automated, phòng không "Coi như người") là 'auto'.
 */
export async function roomLines(d: Deps, room: ChannelRoomRow, meChannelId: string): Promise<{ lines: RoomFrameLine[]; fresh: string[] }> {
  const blockedExt = sql`select bk.external_id from channel_contact bk where bk.state = 'blocked' and bk.channel_id in (select rt.channel_id from channel_thread rt where rt.room_id = ${room.id})`
  const cols = { id: M.id, sender: M.sender, text: M.text, at: M.createdAt, contactName: K.displayName, auto: K.automated, staffName: schema.user.name, botName: schema.bot.name }
  const base = () => d.sys.select(cols).from(M).leftJoin(K, eq(K.id, M.contactId)).leftJoin(schema.user, eq(schema.user.id, M.staffId))
    .leftJoin(MT, eq(MT.id, M.threadId)).leftJoin(schema.bot, eq(schema.bot.id, MT.botId))
  const visible = and(eq(M.roomId, room.id), eq(M.draft, false), or(isNull(M.contactId), sql`${K.externalId} not in (${blockedExt})`))
  const mine = and(eq(M.targetChannelId, meChannelId), eq(M.seenByBot, false))
  const recent = await base().where(and(visible, or(ne(M.sender, 'system'), mine))).orderBy(desc(M.createdAt)).limit(ROOM.context)
  const fresh = await base().where(and(visible, mine)).orderBy(desc(M.createdAt)).limit(ROOM.context)
  const byId = new Map([...recent, ...fresh].map((r) => [r.id, r]))
  const rows = [...byId.values()].sort((a, b) => a.at.getTime() - b.at.getTime())
  const key = await channelSpaceKey(d.sys, d.master, room.spaceId)
  const freshIds = new Set(fresh.map((r) => r.id))
  const lines = rows.map((r): RoomFrameLine => {
    const text = r.text ? openChannelText(key, r.id, r.text) : '[Tệp]'
    const f = freshIds.has(r.id)
    if (r.sender === 'contact') return { who: r.auto && room.autoPolicy !== 'human' ? 'auto' : 'contact', name: r.contactName ?? 'Khách', text, fresh: f }
    if (r.sender === 'staff') return { who: 'staff', name: r.staffName ?? 'Nhân viên', text, fresh: f }
    if (r.sender === 'system') return { who: 'note', name: r.botName ?? 'Bot', text, fresh: f }
    return { who: 'bot', name: r.botName ?? 'Bot', text, fresh: f }
  })
  return { lines, fresh: [...freshIds] }
}
