import { and, eq, getTableColumns, sql } from 'drizzle-orm'
import { enqueueChannelOutbox, insertChannelMessage, schema, type ChannelRow, type NewChannelMessage, type ChannelThreadRow, type Db, type Tx } from '@aris/db'
import type { Inbound, ThreadRef } from './adapters/types.ts'

type Q = Db | Tx
const { channel, channelContact, channelThread } = schema
export type ContactRow = typeof channelContact.$inferSelect

export async function loadChannel(q: Q, id: string): Promise<ChannelRow | null> {
  const [c] = await q.select().from(channel).where(eq(channel.id, id))
  return c ?? null
}

export async function upsertContact(tx: Tx, ch: ChannelRow, from: Inbound['from'], at: Date): Promise<ContactRow> {
  const [c] = await tx.insert(channelContact).values({ orgId: ch.orgId, channelId: ch.id, externalId: from.externalId, displayName: from.name, firstSeenAt: at, lastSeenAt: at, automated: from.automated ? 'platform' : null })
    .onConflictDoUpdate({ target: [channelContact.channelId, channelContact.externalId], set: {
      lastSeenAt: at, ...(from.provisional ? {} : { displayName: from.name }),
      // GĐ 6E3: nền tảng báo là bot → 'platform' nếu chưa đánh dấu (không đè 'manual').
      ...(from.automated ? { automated: sql`coalesce(${channelContact.automated}, 'platform')` } : {}),
    } }).returning()
  return c!
}

/** Tin khách mới (GĐ 6E2): mốc thời hạn trả lời là giờ tin, đếm tin OA miễn phí về 0. Tin lấy bù cũ hơn mốc hiện có thì không lùi mốc, không xoá đếm. */
export async function markInbound(tx: Tx, contactId: string, at: Date): Promise<void> {
  const k = channelContact
  await tx.update(k).set({
    freeSent: sql`case when ${k.lastInboundAt} is null or ${k.lastInboundAt} <= ${at} then 0 else ${k.freeSent} end`,
    lastInboundAt: sql`greatest(coalesce(${k.lastInboundAt}, ${at}), ${at})`,
  }).where(eq(k.id, contactId))
}

/** Kênh theo mã nền tảng (page_id, ig_user_id, oa_id): webhook dùng chung cho mọi kênh của app. */
export async function channelByRef(q: Q, kind: string, ref: string): Promise<ChannelRow | null> {
  const [c] = await q.select().from(channel).where(and(eq(channel.kind, kind), eq(channel.externalRef, ref)))
  return c ?? null
}

/** Hội thoại mới: riêng ở trạng thái bot (chưa gán bot), nhóm ở trạng thái chờ duyệt. `state: 'bot'` (chế độ Thành viên): nhóm cũng tạo ở `bot`, không chờ duyệt. `created` cho biết vừa tạo. */
export async function upsertThread(tx: Tx, ch: ChannelRow, ref: ThreadRef & { title?: string }, contactId: string | null, at: Date, state?: 'bot'): Promise<ChannelThreadRow & { created: boolean }> {
  const [t] = await tx.insert(channelThread).values({
    orgId: ch.orgId, channelId: ch.id, kind: ref.kind, externalId: ref.externalId, title: ref.title ?? null,
    contactId: ref.kind === 'direct' ? contactId : null, state: state ?? (ref.kind === 'group' ? 'pending_group' : 'bot'), lastMessageAt: at,
  }).onConflictDoUpdate({
    target: [channelThread.channelId, channelThread.externalId],
    set: { lastMessageAt: at, ...(ref.title ? { title: ref.title } : {}) },
  }).returning({ ...getTableColumns(channelThread), created: sql<boolean>`(xmax = 0)` })
  return t!
}

/**
 * NC8a: hội thoại riêng có sẵn hoặc tạo mới mà KHÔNG chạm `last_message_at` (widget mở phiên, xin vé, tải tệp).
 * Tạo mới thì `last_message_at` để trống: hộp thư chưa hiện, chưa tính chưa đọc cho tới tin đầu tiên qua ingest (upsertThread đặt mốc).
 * Hội thoại đã có thì để nguyên.
 */
export async function ensureThread(tx: Tx, ch: ChannelRow, ref: ThreadRef, contactId: string): Promise<ChannelThreadRow> {
  const [t] = await tx.insert(channelThread).values({
    orgId: ch.orgId, channelId: ch.id, kind: ref.kind, externalId: ref.externalId,
    contactId: ref.kind === 'direct' ? contactId : null, state: ref.kind === 'group' ? 'pending_group' : 'bot', lastMessageAt: null,
  }).onConflictDoNothing({ target: [channelThread.channelId, channelThread.externalId] }).returning()
  if (t) return t
  const [old] = await tx.select().from(channelThread).where(and(eq(channelThread.channelId, ch.id), eq(channelThread.externalId, ref.externalId)))
  return old!
}

export type NewMessage = Omit<NewChannelMessage, 'ch'> & { ch: ChannelRow }
/** NC6: ghi chú nội bộ cho nhân viên (dòng nguồn bot dùng): sender 'system', không vào hàng đợi gửi, không gắn phòng. */
export function staffNote(tx: Tx, master: Buffer, ch: NewMessage['ch'], threadId: string, text: string, at: Date) {
  return insertMessage(tx, master, { ch, threadId, direction: 'out', sender: 'system', text: text.slice(0, 600), seenByBot: true, at })
}
/** Ghi tin (chữ, thẻ mã hoá bằng khoá space của kênh). Tin vào trùng mã thì trả null. */
export const insertMessage = (tx: Tx, master: Buffer, m: NewMessage): Promise<string | null> => insertChannelMessage(tx, master, m)

export const enqueue = (tx: Tx, ch: ChannelRow, messageId: string, at: Date): Promise<void> => enqueueChannelOutbox(tx, ch, messageId, at)

export async function setThread(tx: Q, id: string, patch: Partial<typeof channelThread.$inferInsert>): Promise<void> {
  await tx.update(channelThread).set(patch).where(eq(channelThread.id, id))
}
