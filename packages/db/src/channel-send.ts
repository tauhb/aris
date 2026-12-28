// NC19: ghi tin ra vào kênh dùng chung cho apps/channels (insertMessage/enqueue) và bước "Gửi tin" của workflow (queueChannelText).
import { randomUUID } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { channelSpaceKey, sealChannelText } from './channels.ts'
import { channel, channelMessage, channelOutbox, channelRoom, channelThread } from './schema/app.ts'
import type { Tx } from './tenant.ts'

type Ch = { id: string; orgId: string; spaceId: string }

export interface NewChannelMessage {
  ch: Ch; threadId: string; direction: 'in' | 'out'; sender: 'contact' | 'bot' | 'staff' | 'system'
  contactId?: string | null; staffId?: string | null; text?: string | null; fileId?: string | null; externalId?: string | null
  mentionsBot?: boolean; seenByBot?: boolean; draft?: boolean; at?: Date
  /** NC4: tin thoại chờ phiên âm. */
  voiceState?: 'pending'
  /** Thẻ chế độ Thành viên (JSON, mã hoá như chữ). */
  card?: unknown
  /** Tin sửa tin đã gửi (id channel_message gốc, cùng kênh, tin ra). */
  replacesId?: string | null
  /** GĐ 6E3: tin của phòng (mọi tài khoản); externalMsgId chống trùng (room_id, external_msg_id); targetChannelId: bot phải trả lời. */
  roomId?: string | null; externalMsgId?: string | null; targetChannelId?: string | null
  /** NC20: mã lượt chạy của bot đã viết tin này (chỉ tin trả lời thật của bot). */
  runId?: string | null
}

/** Ghi tin (chữ, thẻ mã hoá bằng khoá space của kênh). Tin vào trùng mã thì trả null. */
export async function insertChannelMessage(tx: Tx, master: Buffer, m: NewChannelMessage): Promise<string | null> {
  const id = randomUUID()
  const key = m.text || m.card !== undefined ? await channelSpaceKey(tx, master, m.ch.spaceId) : null
  const [r] = await tx.insert(channelMessage).values({
    id, orgId: m.ch.orgId, channelId: m.ch.id, threadId: m.threadId, direction: m.direction, sender: m.sender,
    contactId: m.contactId ?? null, staffId: m.staffId ?? null, text: key && m.text ? sealChannelText(key, id, m.text) : null,
    fileId: m.fileId ?? null, externalId: m.externalId ?? null, mentionsBot: m.mentionsBot ?? false, seenByBot: m.seenByBot ?? false, draft: m.draft ?? false,
    voiceState: m.voiceState ?? null,
    card: key && m.card !== undefined ? sealChannelText(key, id, JSON.stringify(m.card)) : null, replacesId: m.replacesId ?? null,
    roomId: m.roomId ?? null, externalMsgId: m.roomId ? m.externalMsgId ?? null : null, targetChannelId: m.targetChannelId ?? null, runId: m.runId ?? null,
    ...(m.at ? { createdAt: m.at } : {}),
  }).onConflictDoNothing().returning({ id: channelMessage.id })
  return r?.id ?? null
}

export async function enqueueChannelOutbox(tx: Tx, ch: Pick<Ch, 'id' | 'orgId'>, messageId: string, at: Date): Promise<void> {
  await tx.insert(channelOutbox).values({ orgId: ch.orgId, channelId: ch.id, messageId, nextAt: at })
}

/**
 * Tin chữ của bot vào cuộc trò chuyện (direction out, sender bot) kèm một dòng hàng đợi gửi, trong giao dịch của nơi gọi.
 * Kênh và cuộc trò chuyện phải khớp nhau (cuộc trò chuyện thuộc kênh); không thì ném lỗi. Hội thoại nhóm thuộc phòng thì tin mang room_id
 * (khoá phòng trước khi chèn, đúng thứ tự khoá của turns/inbox). `draft`: ghi tin nháp chờ duyệt, không vào hàng đợi gửi (kênh approve_before_send). Trả mã tin.
 */
export async function queueChannelText(tx: Tx, master: Buffer, p: { channelId: string; threadId: string; text: string; at: Date; draft?: boolean }): Promise<string> {
  const [ch] = await tx.select({ id: channel.id, orgId: channel.orgId, spaceId: channel.spaceId }).from(channel).where(eq(channel.id, p.channelId))
  if (!ch) throw new Error('Kênh không tồn tại')
  const [th] = await tx.select({ id: channelThread.id, roomId: channelThread.roomId }).from(channelThread).where(and(eq(channelThread.id, p.threadId), eq(channelThread.channelId, p.channelId)))
  if (!th) throw new Error('Cuộc trò chuyện không thuộc kênh')
  // Khoá phòng rồi đọc lại room_id: trong lúc chờ khoá, thread có thể đã rời phòng hay phòng đã đi (khoá không trả dòng) thì dùng giá trị mới.
  let roomId = th.roomId
  if (roomId) {
    const locked = await tx.select({ id: channelRoom.id }).from(channelRoom).where(eq(channelRoom.id, roomId)).for('update')
    const [again] = await tx.select({ roomId: channelThread.roomId }).from(channelThread).where(eq(channelThread.id, p.threadId))
    roomId = locked.length ? again?.roomId ?? null : null
  }
  const draft = p.draft ?? false
  const id = await insertChannelMessage(tx, master, { ch, threadId: p.threadId, direction: 'out', sender: 'bot', text: p.text, draft, seenByBot: true, at: p.at, roomId })
  if (!id) throw new Error('Không ghi được tin')
  if (!draft) await enqueueChannelOutbox(tx, ch, id, p.at)
  return id
}
