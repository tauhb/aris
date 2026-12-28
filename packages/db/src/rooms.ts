import { and, asc, eq, inArray, isNull, ne, sql } from 'drizzle-orm'
import type { Db } from './client.ts'
import { open, seal } from './crypto.ts'
import type { ChannelRow, ChannelThreadRow } from './channels.ts'
import { bot, channel, channelContact, channelMemberLink, channelRoom, channelThread, spaceMember, thread } from './schema/app.ts'
import type { ThreadRow } from './threads.ts'
import type { Tx } from './tenant.ts'

type Q = Db | Tx
/** Thứ tự vào phòng: clock_timestamp() lúc ghép (khác nhau cả khi nhiều lần ghép trong một giao dịch); dòng cũ thiếu mốc xếp sau. */
const joinOrder = [sql`${channelThread.roomJoinedAt} asc nulls last`, asc(channelThread.createdAt), asc(channelThread.id)]
export type ChannelRoomRow = typeof channelRoom.$inferSelect
/** Loại kênh có phòng (khớp CHECK channel_room_platform_chk và ROOM_KINDS của @aris/contracts; test ở apps/channels so hai danh sách). */
export const ROOM_PLATFORMS = ['telegram', 'zalo_personal', 'slack', 'lark'] as const

/** Mã phòng của nhóm: Slack ghép team (external_ref `T…:U…`) vì mã kênh Slack chỉ duy nhất trong workspace; nền tảng khác giữ mã nhóm. */
export function roomExternalId(ch: Pick<ChannelRow, 'kind' | 'externalRef'>, groupId: string): string {
  if (ch.kind === 'slack') return `${(ch.externalRef ?? '').split(':')[0] ?? ''}:${groupId}`
  return groupId
}

const roomAad = (id: string) => `channel_room:${id}`
export const sealRoomText = (key: Buffer, roomId: string, text: string) => seal(key, text, roomAad(roomId))
export const openRoomText = (key: Buffer, roomId: string, sealed: string) => open(key, sealed, roomAad(roomId))

export async function findRoomFor(q: Q, p: { orgId: string; platform: string; externalId: string }): Promise<ChannelRoomRow | null> {
  const [r] = await q.select().from(channelRoom).where(and(eq(channelRoom.orgId, p.orgId), eq(channelRoom.platform, p.platform), eq(channelRoom.externalId, p.externalId)))
  return r ?? null
}

/** Các bot (kênh + hội thoại nhóm) của phòng, theo giờ hội thoại vào phòng (room_joined_at, sớm trước). */
export async function roomBots(q: Q, roomId: string): Promise<Array<{ channel: ChannelRow; thread: ChannelThreadRow }>> {
  return q.select({ channel, thread: channelThread }).from(channelThread).innerJoin(channel, eq(channel.id, channelThread.channelId))
    .where(eq(channelThread.roomId, roomId)).orderBy(...joinOrder)
}

/**
 * Ghép hội thoại nhóm (đã duyệt, kênh có phòng) vào phòng của nhóm. Chưa có phòng: tạo, bot chính = kênh này.
 * Phòng có sẵn ở space khác: không ghép (null). Gọi bằng systemDb sau khi bên gọi đã kiểm quyền (API: RLS; apps/channels: hệ thống).
 */
export async function joinRoom(tx: Tx, p: { threadId: string; audience: 'guest' | 'member'; ownerId?: string | null; ownerAccepted?: boolean }): Promise<{ roomId: string; created: boolean } | null> {
  const [row] = await tx.select({ t: channelThread, c: channel }).from(channelThread).innerJoin(channel, eq(channel.id, channelThread.channelId))
    .where(eq(channelThread.id, p.threadId)).for('update')
  if (!row || row.t.kind !== 'group' || row.t.state === 'pending_group') return null
  if (!(ROOM_PLATFORMS as readonly string[]).includes(row.c.kind) || row.c.audience !== p.audience) return null
  if (row.t.roomId) return { roomId: row.t.roomId, created: false }
  const externalId = roomExternalId(row.c, row.t.externalId)
  const inserted = await tx.insert(channelRoom).values({
    orgId: row.c.orgId, spaceId: row.c.spaceId, platform: row.c.kind, externalId, audience: p.audience, title: row.t.title ?? 'Nhóm',
    primaryChannelId: row.c.id, ownerId: p.audience === 'member' ? p.ownerId ?? null : null,
    // Chủ phòng tự nhận (GĐ 6E3): người nối chọn chính mình thì coi như đã nhận; chọn người khác thì người đó phải bấm Nhận.
    ownerAcceptedAt: p.audience === 'member' && p.ownerId && p.ownerAccepted ? sql`now()` as unknown as Date : null,
  }).onConflictDoNothing().returning({ id: channelRoom.id })
  const room = inserted[0] ?? await findRoomFor(tx, { orgId: row.c.orgId, platform: row.c.kind, externalId })
  if (!room) return null
  if (!inserted[0]) {
    const [r] = await tx.select({ spaceId: channelRoom.spaceId, audience: channelRoom.audience }).from(channelRoom).where(eq(channelRoom.id, room.id))
    if (!r || r.spaceId !== row.c.spaceId || r.audience !== p.audience) return null
  }
  await tx.update(channelThread).set({ roomId: room.id, roomJoinedAt: sql`clock_timestamp()` }).where(eq(channelThread.id, row.t.id))
  return { roomId: room.id, created: !!inserted[0] }
}

/**
 * Hội thoại rời phòng (bot rời nhóm, từ chối/xoá kênh, tắt Phòng). Bot chính rời → bot vào phòng sớm nhất còn lại làm bot chính;
 * không còn bot → xoá phòng (tin giữ, room_id về null theo FK).
 * Phòng Thành viên đổi bot chính mà chủ phòng chưa gắn tài khoản ở kênh mới (hoặc đã rời space): bỏ chủ phòng, thread phòng,
 * "Mọi tin" về "Chỉ khi được nhắc"; ownerCleared = true để bên gọi báo người nối. Gọi bằng systemDb.
 */
export async function leaveRoom(tx: Tx, p: { threadId: string }): Promise<{ roomId: string; deleted: boolean; primaryChannelId: string | null; ownerCleared: boolean } | null> {
  // Thứ tự khoá như ingest (dòng phòng trước, rồi hội thoại): đọc room_id không khoá → khoá phòng → khoá hội thoại → đọc lại; room_id đổi giữa chừng thì làm lại.
  let t: { roomId: string | null; channelId: string } | undefined
  let room: typeof channelRoom.$inferSelect | undefined
  for (let i = 0; ; i++) {
    const [pre] = await tx.select({ roomId: channelThread.roomId }).from(channelThread).where(eq(channelThread.id, p.threadId))
    if (!pre?.roomId) return null
    ;[room] = await tx.select().from(channelRoom).where(eq(channelRoom.id, pre.roomId)).for('update')
    ;[t] = await tx.select({ roomId: channelThread.roomId, channelId: channelThread.channelId }).from(channelThread).where(eq(channelThread.id, p.threadId)).for('update')
    if (!t?.roomId) return null
    if (t.roomId === pre.roomId) break
    if (i >= 2) { [room] = await tx.select().from(channelRoom).where(eq(channelRoom.id, t.roomId)).for('update'); break }
  }
  await tx.update(channelThread).set({ roomId: null, roomJoinedAt: null }).where(eq(channelThread.id, p.threadId))
  if (!room) return null
  const [next] = await tx.select({ channelId: channelThread.channelId }).from(channelThread)
    .where(and(eq(channelThread.roomId, room.id), ne(channelThread.channelId, t!.channelId))).orderBy(...joinOrder).limit(1)
  if (!next) { await tx.delete(channelRoom).where(eq(channelRoom.id, room.id)); return { roomId: room.id, deleted: true, primaryChannelId: null, ownerCleared: false } }
  const primary = room.primaryChannelId === t!.channelId || !room.primaryChannelId ? next.channelId : room.primaryChannelId
  if (primary === room.primaryChannelId) return { roomId: room.id, deleted: false, primaryChannelId: primary, ownerCleared: false }
  let ownerCleared = false
  if (room.audience === 'member' && room.ownerId) {
    const [ok] = await tx.select({ u: channelMemberLink.userId }).from(channelMemberLink)
      .innerJoin(spaceMember, and(eq(spaceMember.userId, channelMemberLink.userId), eq(spaceMember.spaceId, room.spaceId)))
      .where(and(eq(channelMemberLink.channelId, primary), eq(channelMemberLink.userId, room.ownerId))).limit(1)
    ownerCleared = !ok
  }
  await tx.update(channelRoom).set(ownerCleared ? { primaryChannelId: primary, ownerId: null, arisThreadId: null, listen: 'mention' } : { primaryChannelId: primary })
    .where(eq(channelRoom.id, room.id))
  return { roomId: room.id, deleted: false, primaryChannelId: primary, ownerCleared }
}

/**
 * Đánh dấu / bỏ đánh dấu người gửi tự động cho cả phòng: mọi dòng channel_contact cùng mã người ở các kênh có hội thoại trong phòng.
 * Bỏ đánh dấu xoá cả nhãn 'platform'. Gọi bằng systemDb sau khi bên gọi đã kiểm quyền sửa phòng (aris_room_edit_ids qua RLS). Trả số dòng đã đổi.
 */
export async function markRoomContactAutomated(q: Q, p: { roomId: string; externalId: string; automated: boolean }): Promise<number> {
  const channels = q.select({ id: channelThread.channelId }).from(channelThread).where(eq(channelThread.roomId, p.roomId))
  const rows = await q.update(channelContact).set({ automated: p.automated ? 'manual' : null })
    .where(and(inArray(channelContact.channelId, channels), eq(channelContact.externalId, p.externalId))).returning({ id: channelContact.id })
  return rows.length
}

/**
 * GĐ 6E3: thread phòng đang dùng của phòng Thành viên — kind 'room', của chủ phòng (user_id) với một bot của phòng, tách khỏi thread riêng.
 * Không có `botId`: bot của kênh bot chính (lượt "Mọi tin", gom), trỏ aris_thread_id vào thread đó. Có `botId` (6B, bot được chuyển lượt): bot đó phải là
 * bot của một kênh có hội thoại trong phòng; aris_thread_id không đổi.
 * null: không phải phòng Thành viên, chưa có chủ phòng, chủ phòng chưa nhận, kênh bot chính không có bot, bot không ở phòng hay khác space.
 * Thread đang dùng của (phòng, bot) không còn khớp chủ phòng: thôi dùng (room_id = null, giữ lịch sử cho người của nó) và tạo thread mới. Chỉ thôi dùng
 * thread của đúng bot đó, cộng mọi thread phòng của chủ phòng cũ (đổi chủ phòng — trigger đã bỏ aris_thread_id); thread của bot khác cùng chủ phòng giữ nguyên.
 * Gọi bằng systemDb sau khi bên gọi đã kiểm quyền (API).
 */
export async function ensureRoomThread(tx: Tx, roomId: string, botId?: string): Promise<ThreadRow | null> {
  const [room] = await tx.select().from(channelRoom).where(eq(channelRoom.id, roomId)).for('update')
  if (!room || room.audience !== 'member' || !room.ownerId || !room.ownerAcceptedAt || !room.primaryChannelId) return null
  let target: string | null
  if (botId) {
    const [inRoom] = await tx.select({ id: channelThread.id }).from(channelThread).innerJoin(channel, eq(channel.id, channelThread.channelId))
      .where(and(eq(channelThread.roomId, room.id), eq(channel.defaultBotId, botId))).limit(1)
    target = inRoom ? botId : null
  } else {
    const [ch] = await tx.select({ botId: channel.defaultBotId }).from(channel).where(eq(channel.id, room.primaryChannelId))
    target = ch?.botId ?? null
  }
  if (!target) return null
  const [b] = await tx.select({ spaceId: bot.spaceId, orgId: bot.orgId }).from(bot).where(eq(bot.id, target))
  if (!b || b.spaceId !== room.spaceId || b.orgId !== room.orgId) return null
  const T = thread
  const [cur] = await tx.select().from(T).where(and(eq(T.roomId, room.id), eq(T.kind, 'room'), eq(T.botId, target))).limit(1)
  const primary = !botId
  if (cur && cur.userId === room.ownerId) {
    if (primary && room.arisThreadId !== cur.id) await tx.update(channelRoom).set({ arisThreadId: cur.id }).where(eq(channelRoom.id, room.id))
    return cur
  }
  await tx.update(T).set({ roomId: null }).where(and(eq(T.roomId, room.id), eq(T.kind, 'room'), sql`(${T.botId} = ${target} or ${T.userId} is distinct from ${room.ownerId})`))
  const [th] = await tx.insert(T).values({ orgId: room.orgId, spaceId: room.spaceId, botId: target, userId: room.ownerId, kind: 'room', roomId: room.id }).returning()
  if (primary) await tx.update(channelRoom).set({ arisThreadId: th!.id }).where(eq(channelRoom.id, room.id))
  return th!
}

/** Phòng Thành viên mà người này được chọn làm chủ phòng nhưng chưa nhận (systemDb hay aris_app đều được: chủ phòng thấy phòng của mình). */
export async function roomOwnerInvitesOf(q: Q, p: { orgId: string; userId: string }): Promise<Array<{ roomId: string; title: string; channelId: string | null }>> {
  const rows = await q.select({ roomId: channelRoom.id, title: channelRoom.title, channelId: channelRoom.primaryChannelId }).from(channelRoom)
    .where(and(eq(channelRoom.orgId, p.orgId), eq(channelRoom.audience, 'member'), eq(channelRoom.ownerId, p.userId), isNull(channelRoom.ownerAcceptedAt)))
    .orderBy(asc(channelRoom.title), asc(channelRoom.id))
  return rows
}
