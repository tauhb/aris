import { and, asc, desc, eq, exists, or, sql, type SQL } from 'drizzle-orm'
import { liveFile, channelSpaceKey, openChannelText, ratingsForChannelMessages, schema, type ChannelRow } from '@aris/db'
import type { WidgetEvent } from '@aris/contracts/widget'
import type { Deps } from '../deps.ts'
import { fileUrl, widgetSignSecret } from './files.ts'

export type WidgetMessage = Omit<Extract<WidgetEvent, { type: 'message.created' }>, 'type'>
export const WIDGET_PAGE = 50

/**
 * Tin khách thấy (Làm rõ 5): không phải nháp, và là tin của khách hoặc tin ra đã gửi thật (có dòng channel_outbox `sent`).
 * Ghi chú nội bộ của người trực (sender 'system', không qua hàng đợi) và tin nhân viên chưa gửi không hiện.
 */
export const visibleToVisitor = () => {
  const M = schema.channelMessage, O = schema.channelOutbox
  return and(eq(M.draft, false), or(eq(M.sender, 'contact'),
    exists(sql`(select 1 from ${O} where ${O.messageId} = ${M.id} and ${O.state} = 'sent')`)))
}

/** Thứ tự tin khách thấy: theo mốc mili giây (đúng độ chính xác của `createdAt` ISO trả cho trình duyệt), rồi id. */
export const msgOrderKey = () => sql`date_trunc('milliseconds', ${schema.channelMessage.createdAt})`

/**
 * Tin khách thấy của một hội thoại, đã giải mã và gắn link tệp có chữ ký. Dùng chung cho lịch sử (GET messages) và SSE (`message.created`),
 * để hai đường luôn khớp. `where` thêm điều kiện con trỏ; `order` theo (mốc ms, id).
 * `visitor`: băm mã khách; có thì gắn `rating` (điểm khách đã chấm) cho tin bot.
 */
export async function selectWidgetMessages(d: Deps, ch: ChannelRow, threadId: string, o: { where?: SQL | undefined; order: 'asc' | 'desc'; limit: number; visitor?: string }): Promise<WidgetMessage[]> {
  const M = schema.channelMessage, U = schema.user, F = schema.file
  const dir = o.order === 'asc' ? asc : desc
  const rows = await d.sys.select({ id: M.id, sender: M.sender, text: M.text, createdAt: M.createdAt, staffName: U.name, fileId: M.fileId, fName: F.name, fMime: F.mime, fSize: F.size }).from(M)
    .leftJoin(U, eq(U.id, M.staffId)).leftJoin(F, and(eq(F.id, M.fileId), liveFile))
    // Tin đã bị tin khác thay (replaces_id): chỉ hiện bản mới nhất.
    .where(and(eq(M.threadId, threadId), visibleToVisitor(), sql`not exists (select 1 from channel_message sup where sup.replaces_id = ${M.id} and not sup.draft)`, o.where))
    .orderBy(dir(msgOrderKey()), dir(M.id)).limit(o.limit)
  const key = rows.length ? await channelSpaceKey(d.sys, d.master, ch.spaceId) : null
  const hide = ch.widget?.hideStaffName ?? false
  const secret = rows.some((r) => r.fileId) ? widgetSignSecret(d, ch) : ''
  const botIds = rows.filter((r) => r.sender === 'bot').map((r) => r.id)
  const rated = o.visitor && botIds.length ? await ratingsForChannelMessages(d.sys, { channelMessageIds: botIds, rater: `visitor:${o.visitor}` }) : new Map<string, 1 | -1>()
  return rows.map((r): WidgetMessage => ({
    id: r.id, sender: r.sender as WidgetMessage['sender'],
    ...(rated.has(r.id) ? { rating: rated.get(r.id)! } : {}),
    ...(r.sender === 'staff' ? { staffName: hide ? 'Nhân viên' : r.staffName ?? 'Nhân viên' } : {}),
    text: r.text && key ? openChannelText(key, r.id, r.text) : !r.fName && r.sender !== 'contact' ? '[Tệp đã xoá]' : '', createdAt: r.createdAt.toISOString(),
    files: r.fileId && r.fName ? [{ name: r.fName, mime: r.fMime ?? 'application/octet-stream', size: r.fSize ?? 0, url: fileUrl(d, ch, r.fileId, secret) }] : [],
  }))
}

/** 50 tin mỗi trang, cũ → mới. `before`: id tin; lấy các tin cũ hơn tin đó. */
export async function listWidgetMessages(d: Deps, ch: ChannelRow, hash: string, before?: string | null): Promise<{ items: WidgetMessage[]; more: boolean }> {
  const M = schema.channelMessage, T = schema.channelThread
  const [th] = await d.sys.select({ id: T.id }).from(T).where(and(eq(T.channelId, ch.id), eq(T.externalId, hash)))
  if (!th) return { items: [], more: false }
  let cursor: SQL | undefined = undefined
  if (before) {
    const [b] = await d.sys.select({ at: sql<string>`${msgOrderKey()}::text` }).from(M).where(and(eq(M.id, before), eq(M.threadId, th.id)))
    if (b) cursor = sql`(${msgOrderKey()}, ${M.id}) < (${b.at}::timestamptz, ${before})`
  }
  const rows = await selectWidgetMessages(d, ch, th.id, { where: cursor, order: 'desc', limit: WIDGET_PAGE + 1, visitor: hash })
  return { items: rows.slice(0, WIDGET_PAGE).reverse(), more: rows.length > WIDGET_PAGE }
}
