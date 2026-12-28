import { and, eq, inArray, isNull, lt, or } from 'drizzle-orm'
import { channelStaffIds, schema, type ChannelRow, type ChannelThreadRow, type Db } from '@aris/db'
import type { HandoffReason } from '@aris/contracts/channels'
import { REASON_LABEL } from '@aris/contracts/channels'
import type { Mailer } from '@aris/mail'

export type NoticeKind = 'stranger' | 'needs' | 'group' | 'limited' | 'failed' | 'human_message' | 'digest_failed' | 'remind'
/** Chỉ tên kênh và loại việc; không bao giờ có chữ của khách. */
export type ChannelNoticeKind = 'disconnected' | 'kicked' | 'zalo_refresh' | 'room_owner_left' | 'room_owner_cleared' | 'room_owner_declined'
export const NOTICE_TEXT: Record<NoticeKind | ChannelNoticeKind, string> = {
  stranger: 'Có người lạ nhắn tới', needs: 'Khách cần người', group: 'Bot được thêm vào nhóm mới', limited: 'Khách chạm giới hạn',
  failed: 'Có tin gửi không được', human_message: 'Khách nhắn trong lúc bạn tiếp quản', disconnected: 'Kênh mất kết nối',
  kicked: 'Kênh Zalo bị đăng xuất', zalo_refresh: 'Nối lại Zalo OA',
  digest_failed: 'Bot không tóm tắt được tin tự động', remind: 'Khách đang chờ người',
  room_owner_left: 'Chủ phòng đã rời space', room_owner_cleared: 'Phòng chưa có chủ phòng', room_owner_declined: 'Chủ phòng đã từ chối',
}
export const EMAIL_GAP_MS = 15 * 60_000

export interface Notifier {
  thread(p: { channel: ChannelRow; thread: Pick<ChannelThreadRow, 'id' | 'assigneeId'>; kind: NoticeKind; reason?: HandoffReason }): Promise<void>
  channel(p: { channel: ChannelRow; kind: ChannelNoticeKind }): Promise<void>
}

export function createNotifier(o: { sys: Db; mailer: Mailer; baseUrl: string; now(): Date }): Notifier {
  const emails = async (ids: string[]) => ids.length ? (await o.sys.select({ email: schema.user.email }).from(schema.user).where(inArray(schema.user.id, ids))).map((u) => u.email) : []
  const send = async (to: string[], subject: string, text: string) => {
    for (const t of to) await o.mailer.send({ to: t, subject, text }).catch((e) => console.error(`[channels] gửi email lỗi: ${(e as Error).name}`))
  }
  return {
    async thread({ channel, thread, kind, reason }) {
      // Người được báo: người phụ trách; chưa có thì mọi người trực và người nối.
      const ids = thread.assigneeId ? [thread.assigneeId] : await channelStaffIds(o.sys, channel.id)
      const now = o.now()
      // Gom: tối đa một email mỗi hội thoại mỗi 15 phút (đếm chưa đọc và thông báo trình duyệt vẫn có qua API).
      const t = schema.channelThread
      // Nhắc (remind) không bị gom: luôn gửi, chỉ đặt notifiedAt lên bây giờ.
      const claimed = await o.sys.update(t).set({ notifiedAt: now })
        .where(and(eq(t.id, thread.id), kind === 'remind' ? undefined : or(isNull(t.notifiedAt), lt(t.notifiedAt, new Date(now.getTime() - EMAIL_GAP_MS))))).returning({ id: t.id })
      if (!claimed.length) return
      await send(await emails(ids), `[aris] ${channel.name}: ${NOTICE_TEXT[kind]}${kind === 'needs' && reason ? ` (${REASON_LABEL[reason]})` : ''}`, `${NOTICE_TEXT[kind]} ở kênh ${channel.name}.\nMở hộp thư: ${o.baseUrl}/app/inbox/${thread.id}`)
    },
    async channel({ channel, kind }) {
      const body = kind === 'room_owner_left'
        ? `Chủ phòng của một nhóm ở kênh ${channel.name} đã rời space nên bot thôi đọc mọi tin. Mở Cài đặt → Kênh để chọn chủ phòng mới: ${o.baseUrl}/app?settings=channels`
        : kind === 'room_owner_declined'
        ? `Người được chọn làm chủ phòng của một nhóm ở kênh ${channel.name} đã từ chối, nên phòng chưa có chủ phòng và bot chỉ trả lời khi được nhắc. Mở Cài đặt → Kênh để chọn chủ phòng mới: ${o.baseUrl}/app?settings=channels`
        : kind === 'room_owner_cleared'
        ? `Một nhóm ở kênh ${channel.name} vừa đổi bot chính mà chủ phòng chưa gắn tài khoản ở kênh này (hoặc đã rời space), nên phòng không còn chủ phòng và bot thôi đọc mọi tin. Mở Cài đặt → Kênh để chọn chủ phòng mới: ${o.baseUrl}/app?settings=channels`
        : kind === 'kicked'
        ? `${NOTICE_TEXT.kicked}. Mở Cài đặt → Kênh, bấm Quét lại: ${o.baseUrl}/app?settings=channels`
        : kind === 'zalo_refresh'
          ? `Mã Zalo của kênh ${channel.name} sắp hết hạn. Mở Cài đặt → Kênh, bấm Nối lại: ${o.baseUrl}/app?settings=channels`
          : `${NOTICE_TEXT[kind]}. Mở Cài đặt → Kênh để nối lại: ${o.baseUrl}/app?settings=channels`
      await send(await emails([channel.ownerId]), `[aris] ${channel.name}: ${NOTICE_TEXT[kind]}`, body)
    },
  }
}
