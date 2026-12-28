import { and, eq, inArray, isNotNull, isNull, sql, type SQL } from 'drizzle-orm'
import { BATCH_MS, CATCHUP, type HandoffReason } from '@aris/contracts/channels'
import { leaveRoom, roomBots, schema, type ChannelRow, type ChannelThreadRow, type Db, type Tx } from '@aris/db'
import type { Inbound } from '../adapters/types.ts'
import type { Deps } from '../deps.ts'
import type { IngestResult } from '../ingest.ts'
import type { NoticeKind } from '../notify.ts'
import { enqueue, insertMessage, setThread, type ContactRow } from '../store.ts'
import { closeHandoff } from '../handoff.ts'
import { handoffReplyText } from '../hours.ts'
import { hasHandoffPhrase } from '../text.ts'
import { accountKeys, roomMsgKey } from './keys.ts'
import { pickBot } from './pick.ts'
import { isResting, restRoom } from './rest.ts'
import { sourceKeyOf } from '../workflow-listen.ts'

const T = schema.channelThread
export interface RoomOutcome { r: IngestResult; notice?: NoticeKind; th?: ChannelThreadRow; ch?: ChannelRow; reason?: HandoffReason }

/** Người gửi là bot aris của chính phòng (mã người gửi hoặc @username trùng tài khoản một kênh trong phòng). */
export async function isRoomBot(q: Db | Tx, roomId: string, from: Inbound['from']): Promise<boolean> {
  const bots = await roomBots(q, roomId)
  return bots.some((b) => accountKeys(b.channel).some((k) => k === from.externalId || (!!from.handle && k === from.handle)))
}

/**
 * Người gửi là tài khoản bot của BẤT KỲ kênh aris nào (mọi công ty/space): Slack mã bot user (phần sau `:` của external_ref), Lark App ID
 * (adapter điền vào `handle` từ tin thật), Telegram `@username`. Zalo cá nhân có khối peer riêng ở ingest. Chỉ xét tin nền tảng báo là bot.
 */
export async function isArisBot(q: Db | Tx, ch: ChannelRow, from: Inbound['from']): Promise<boolean> {
  if (!from.automated) return false
  const C = schema.channel
  let cond: SQL | undefined
  if (ch.kind === 'slack') cond = and(eq(C.kind, 'slack'), sql`split_part(${C.externalRef}, ':', 2) = ${from.externalId}`)
  else if (ch.kind === 'lark' && from.handle) cond = and(eq(C.kind, 'lark'), eq(C.externalRef, from.handle))
  else if (ch.kind === 'telegram' && from.handle) cond = and(eq(C.kind, 'telegram'), sql`lower(${C.externalRef}) = ${from.handle}`)
  if (!cond) return false
  const [hit] = await q.select({ id: C.id }).from(C).where(cond).limit(1)
  return !!hit
}

/** Lỗi Postgres huỷ giao dịch vì tranh khoá (40P01 deadlock, 40001 serialization): chạy lại một lần. */
export async function retryConflict<T>(fn: () => Promise<T>): Promise<T> {
  try { return await fn() } catch (e) {
    const x = e as { code?: unknown; cause?: { code?: unknown } }
    const code = x?.code ?? x?.cause?.code
    if (code !== '40P01' && code !== '40001') throw e
    console.warn(`[channels] ingest tranh khoá (${code}), thử lại`)
    return fn()
  }
}

/** Nhóm (theo mã chat nền tảng) của kênh đã vào phòng — Lark chỉ tra App ID người gửi là app khi nhóm có phòng. */
export async function groupHasRoom(q: Db | Tx, channelId: string, chatId: string): Promise<boolean> {
  const [t] = await q.select({ id: T.id }).from(T).where(and(eq(T.channelId, channelId), eq(T.externalId, chatId), eq(T.kind, 'group'), isNotNull(T.roomId))).limit(1)
  return !!t
}

/** Áp mọi hội thoại của phòng (tiếp quản, Cần người, giờ tin cuối). */
export function setRoomThreads(q: Db | Tx, roomId: string, patch: Partial<typeof T.$inferInsert>, where?: SQL) {
  return q.update(T).set(patch).where(and(eq(T.roomId, roomId), where))
}

/**
 * Hội thoại rời phòng (bot rời nhóm, từ chối nhóm, xoá kênh). Phòng Thành viên đổi bot chính mà chủ phòng không còn hợp lệ → ownerCleared;
 * bên gọi báo người nối SAU khi giao dịch xong (member/room.ts roomOwnerCleared).
 */
export async function exitRoom(tx: Tx, threadId: string): Promise<Awaited<ReturnType<typeof leaveRoom>>> {
  const r = await leaveRoom(tx, { threadId })
  if (r?.ownerCleared) console.warn(`[channels] phòng ${r.roomId} đổi bot chính, bỏ chủ phòng`)
  return r
}

/** N1: tin lấy bù đến trước lúc bật lại sau khôi phục: máy cũ có thể đã trả lời. */
export const heldCatchUp = (d: Pick<Deps, 'hold'>, m: Inbound): boolean => !!m.catchUp && !!d.hold?.(m.at)
/** Tin lấy bù không để bot trả lời: quá cũ, hoặc bị giữ sau khôi phục. */
export const staleCatchUp = (d: Pick<Deps, 'hold'>, m: Inbound, now: Date): boolean =>
  heldCatchUp(d, m) || (!!m.catchUp && now.getTime() - m.at.getTime() > CATCHUP.replyMs)

/**
 * Tin vào phòng, trong transaction của ingest (liên hệ và hội thoại nơi tin tới đã ghi). Thứ tự: chính sách người gửi tự động (Bỏ qua: không lưu)
 * → chặn (cả phòng) → chọn bot → lưu một lần (trùng: tài khoản tới sau chỉ ghi nhận; được nhắc mà tin chưa có đích rõ thì giành) → Gom
 * → trạng thái bot được chọn (tiếp quản, Cần người) → lấy bù quá cũ → cụm từ chuyển người → bot nghỉ ngoài giờ → hẹn lượt 5 giây.
 */
export async function roomIngestTx(tx: Tx, d: Deps, ch: ChannelRow, arrival: ChannelThreadRow, contact: ContactRow, m: Inbound): Promise<RoomOutcome> {
  const now = d.now()
  const R = schema.channelRoom, K = schema.channelContact, M = schema.channelMessage
  const [room] = await tx.select().from(R).where(eq(R.id, arrival.roomId!)).for('update')
  if (!room) return { r: 'ignored' }
  const bots = await roomBots(tx, room.id)
  // Cùng một người ở mọi kênh của phòng: chặn hay đánh dấu tự động ở một kênh là áp cả phòng.
  const same = await tx.select({ state: K.state, automated: K.automated }).from(K).where(and(eq(K.externalId, m.from.externalId), inArray(K.channelId, bots.map((b) => b.channel.id))))
  // Đánh dấu ở kênh khác của phòng mà liên hệ nơi tin tới chưa có: ghi cùng giá trị lên liên hệ này (Task 4 dựng khung theo liên hệ của tin).
  const mark = contact.automated ?? (same.find((s) => s.automated === 'manual') ?? same.find((s) => s.automated !== null))?.automated ?? null
  if (mark && contact.automated === null) {
    await tx.update(K).set({ automated: mark }).where(and(eq(K.id, contact.id), isNull(K.automated)))
    contact.automated = mark
  }
  const automated = room.autoPolicy !== 'human' && (!!m.from.automated || contact.automated !== null)
  if (automated && room.autoPolicy === 'ignore') return { r: 'auto_ignored' }
  const blocked = contact.state === 'blocked' || same.some((s) => s.state === 'blocked')
  const primary = bots.find((b) => b.channel.id === room.primaryChannelId) ?? bots[0]
  const pick = blocked ? null : automated
    ? (room.autoPolicy === 'always' && primary ? { channelId: primary.channel.id, explicit: false } : null)
    : pickBot({ bots: bots.map((b) => ({ channelId: b.channel.id, keys: accountKeys(b.channel) })), primaryChannelId: room.primaryChannelId, arrivedVia: ch.id,
        selfMention: m.mentionsBot, mentions: m.mentions ?? [], replyTo: m.replyTo ?? null, listen: room.listen as 'mention' | 'all' })
  const key = roomMsgKey(ch, m)
  const id = await insertMessage(tx, d.master, { ch, threadId: arrival.id, direction: 'in', sender: 'contact', contactId: contact.id, text: m.text, externalId: m.externalId,
    mentionsBot: !!pick?.explicit, seenByBot: blocked, at: m.at, roomId: room.id, externalMsgId: key, targetChannelId: pick?.channelId ?? null })
  let chosen = pick
  if (!id) {
    if (automated || blocked || !m.mentionsBot || !key || !bots.some((b) => b.channel.id === ch.id)) return { r: 'duplicate' }
    const claimed = await tx.update(M).set({ targetChannelId: ch.id, mentionsBot: true })
      .where(and(eq(M.roomId, room.id), eq(M.externalMsgId, key), eq(M.mentionsBot, false), eq(M.seenByBot, false))).returning({ id: M.id })
    if (!claimed.length) return { r: 'duplicate' }
    chosen = { channelId: ch.id, explicit: true }
  }
  // Dòng phòng ở hộp thư sắp theo giờ tin cuối: mọi hội thoại của phòng cùng nhận giờ này.
  await setRoomThreads(tx, room.id, { lastMessageAt: sql`greatest(coalesce(${T.lastMessageAt}, ${m.at}), ${m.at})` as unknown as Date })
  if (blocked) return { r: 'blocked' }
  // NC19: tin mới trong phòng (không phải tin trùng, không do bot/tài khoản tự động gửi, không lấy bù quá cũ) kích hoạt workflow nghe MỌI kênh của phòng,
  // mỗi kênh với cuộc trò chuyện riêng của nó; bot chọn lượt như cũ. Tin tới lần hai qua kênh kia là trùng (id null) nên không lặp.
  if (id && !m.from.automated && contact.automated === null && !staleCatchUp(d, m, now)) {
    await d.workflowListen?.onInboundRoom(tx, bots.map((b) => ({ ch: b.channel, threadId: b.thread.id, threadKind: 'group' as const })),
      { roomId: room.id, fromGuest: room.audience !== 'member', from: { externalId: m.from.externalId, name: m.from.name ?? null }, text: m.text ?? '', at: m.at, sourceKey: sourceKeyOf({ threadId: arrival.id, externalId: m.externalId, roomId: room.id, roomKey: key }) })
  }
  if (!automated) await tx.update(R).set({ passCount: 0 }).where(eq(R.id, room.id))
  if (automated && room.autoPolicy === 'digest') {
    await tx.update(R).set({ digestDueAt: sql`coalesce(${R.digestDueAt}, ${new Date(now.getTime() + room.digestHours * 3_600_000)})` as unknown as Date }).where(eq(R.id, room.id))
    return { r: 'digest' }
  }
  const bot = chosen ? bots.find((b) => b.channel.id === chosen!.channelId) : undefined
  if (!bot) return { r: 'ignored' }
  const th = bot.thread, tch = bot.channel
  if (th.state === 'human') {
    if (th.humanUntil && th.humanUntil.getTime() > now.getTime()) return { r: 'human', notice: 'human_message', th, ch: tch }
    await setRoomThreads(tx, room.id, { state: 'bot', humanUntil: null }, eq(T.state, 'human'))
    await closeHandoff(tx, th.id, now)
  }
  if (th.state === 'needs_human') return { r: 'needs_human', notice: 'needs', th, ch: tch }
  if (!th.botId) return { r: 'ignored' }
  if (staleCatchUp(d, m, now)) {
    await setRoomThreads(tx, room.id, { state: 'needs_human', turnDueAt: null })
    return { r: 'stale', notice: 'needs', th, ch: tch }
  }
  if (!automated && hasHandoffPhrase(m.text, tch.handoffPhrases)) {
    const reply = await insertMessage(tx, d.master, { ch: tch, threadId: th.id, direction: 'out', sender: 'bot', text: await handoffReplyText({ sys: tx }, tch, now), at: now, roomId: room.id, seenByBot: true })
    if (reply) await enqueue(tx, tch, reply, now)
    await setRoomThreads(tx, room.id, { state: 'needs_human', turnDueAt: null })
    return { r: 'handoff', notice: 'needs', th, ch: tch }
  }
  // Ngoài giờ + bot nghỉ, theo kênh của bot được nhắc. Bot nhận tin mà không được nhắc rõ thì chờ gom: bot khác còn giành được tin, cổng nằm ở đầu lượt phòng.
  if (chosen!.explicit && await isResting(tx, tch, now)) {
    await restRoom(tx, d, room.id, bots, tch, th, now)
    return { r: 'needs_human', notice: 'needs', th, ch: tch, reason: 'after_hours' }
  }
  await setThread(tx, th.id, { turnDueAt: new Date(now.getTime() + BATCH_MS) })
  return { r: 'scheduled' }
}
