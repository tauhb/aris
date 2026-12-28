import { and, asc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm'
import { CHANNEL_TEXT_MAX, isGuestSilent, ROOM } from '@aris/contracts/channels'
import { addChannelUsage, channelSpaceKey, openChannelText, openRoomText, roomBots, schema, type Tx } from '@aris/db'
import type { Deps } from '../deps.ts'
import { memberRoomSend } from '../member/room.ts'
import { enqueue, insertMessage } from '../store.ts'
import { frameRoomInput, splitText } from '../text.ts'
import { retryConflict } from './ingest.ts'

/** Trần chữ lượt Thành viên (tin chat 20.000 ký tự của API): gói gom ở phòng Thành viên giữ dưới mức này, bỏ tin cũ nhất trước. */
const MEMBER_TURN_TEXT_MAX = 19_000
export const DIGEST_NOTE = 'Tóm tắt tin tự động'
const M = schema.channelMessage, K = schema.channelContact, R = schema.channelRoom, T = schema.channelThread

/** Câu trả lời lượt gom: tóm tắt trong <digest_summary>; phần sau khối là tin cho nhóm, rỗng hoặc [im lặng] là im. */
export function parseDigestReply(text: string): { summary: string; post: string | null } {
  const m = /<digest_summary>([\s\S]*?)<\/digest_summary>/i.exec(text)
  const summary = (m?.[1] ?? '').trim()
  const rest = (m ? text.replace(m[0], '') : text).trim()
  return { summary, post: !rest || isGuestSilent(rest) ? null : rest }
}

/**
 * Gom hỏng (lượt lỗi, không có tóm tắt, lỗi ném ra): giữ gói, hẹn lần kế (giờ + N giờ của phòng) nếu chưa có hạn;
 * đủ ROOM.digestMaxFails lần liên tiếp → báo người trực (một lần, đúng lúc chạm ngưỡng).
 */
export async function digestFailed(d: Deps, roomId: string): Promise<void> {
  const [room] = await d.sys.select({ hours: R.digestHours, primary: R.primaryChannelId }).from(R).where(eq(R.id, roomId))
  if (!room) return
  const next = new Date(d.now().getTime() + room.hours * 3_600_000)
  const [r] = await d.sys.update(R).set({ digestFails: sql`${R.digestFails} + 1`, digestDueAt: sql`coalesce(${R.digestDueAt}, ${next})` as unknown as Date })
    .where(eq(R.id, roomId)).returning({ n: R.digestFails })
  if (r?.n !== ROOM.digestMaxFails) return
  const bots = await roomBots(d.sys, roomId)
  const primary = bots.find((b) => b.channel.id === room.primary) ?? bots[0]
  if (primary) await d.notifier.thread({ channel: primary.channel, thread: primary.thread, kind: 'digest_failed' })
    .catch((e) => console.error(`[channels] báo người trực lỗi (phòng ${roomId}): ${(e as Error).name}`))
}

/**
 * Lượt gom của một phòng (RoomKeeper đã nhận phòng và xoá digest_due_at). Gói: tin tự động chưa gom (đích null, chưa đọc), tối đa ROOM.digestMax tin mới nhất
 * (cũ hơn: đánh đã đọc, ghi số tin bị bỏ). Bot chính chạy một lượt: ghi chú tóm tắt luôn lưu; tin cho nhóm chỉ khi bot viết và hội thoại bot chính đang ở "bot".
 * Hỏng: digestFailed. Phòng Thành viên: lượt gom chạy trong thread phòng của chủ phòng (memberDigest).
 */
export async function runDigest(d: Deps, roomId: string): Promise<'done' | 'empty' | 'failed' | 'waiting'> {
  const [room] = await d.sys.select().from(R).where(eq(R.id, roomId))
  if (!room) return 'empty'
  const bots = await roomBots(d.sys, room.id)
  const primary = bots.find((b) => b.channel.id === room.primaryChannelId) ?? bots[0]
  // Phòng Thành viên: hội thoại nhóm không gắn bot (bot của lượt là bot của kênh, API chọn); khác: cần bot ở hội thoại bot chính.
  if (!primary || (room.audience !== 'member' && !primary.thread.botId)) return 'empty'
  const rows = await d.sys.select({ id: M.id, text: M.text, name: K.displayName }).from(M).innerJoin(K, eq(K.id, M.contactId))
    .where(and(eq(M.roomId, room.id), eq(M.sender, 'contact'), isNull(M.targetChannelId), eq(M.seenByBot, false), isNotNull(K.automated))).orderBy(asc(M.createdAt), asc(M.id))
  if (!rows.length) return 'empty'
  if (room.audience === 'member') return memberDigest(d, room, primary, rows)
  if (!primary.thread.botId) return 'empty'
  const [bot] = await d.sys.select({ name: schema.bot.name, engine: schema.bot.engine, archivedAt: schema.bot.archivedAt }).from(schema.bot).where(eq(schema.bot.id, primary.thread.botId))
  if (!bot || bot.archivedAt || bot.engine === 'agent') { await digestFailed(d, room.id); return 'failed' }
  const dropped = rows.slice(0, Math.max(0, rows.length - ROOM.digestMax))
  const pack = rows.slice(dropped.length)
  const key = await channelSpaceKey(d.sys, d.master, room.spaceId)
  const text = frameRoomInput({ channel: primary.channel.name, title: room.title, me: bot.name, instructions: room.instructions ? openRoomText(key, room.id, room.instructions) : null,
    lines: pack.map((r) => ({ who: 'auto' as const, name: r.name, text: (r.text ? openChannelText(key, r.id, r.text) : '[Tệp]').slice(0, ROOM.digestLineMax), fresh: true })), digest: { dropped: dropped.length } })
  const res = await d.runtime.turn({ botId: primary.thread.botId!, channelThreadId: primary.thread.id, docsOnly: primary.channel.docsOnly, text })
  const parsed = res.status === 'ok' ? parseDigestReply(res.text) : null
  const now = d.now()
  if (!parsed?.summary) {
    if (res.status === 'ok') await addChannelUsage(d.sys, { orgId: primary.channel.orgId, channelId: primary.channel.id, threadId: primary.thread.id, contactId: null, messages: 0, tokens: res.tokens, at: now })
    await digestFailed(d, room.id)
    return 'failed'
  }
  await retryConflict(() => d.sys.transaction(async (tx) => {
    // Thứ tự khoá như ingest: dòng phòng trước, rồi hội thoại.
    await tx.select({ id: R.id }).from(R).where(eq(R.id, room.id)).for('update')
    const [cur] = await tx.select({ state: T.state, botId: T.botId, roomId: T.roomId }).from(T).where(eq(T.id, primary.thread.id)).for('update')
    await tx.update(M).set({ seenByBot: true }).where(inArray(M.id, rows.map((r) => r.id)))
    await tx.update(R).set({ digestFails: 0 }).where(eq(R.id, room.id))
    await addChannelUsage(tx, { orgId: primary.channel.orgId, channelId: primary.channel.id, threadId: primary.thread.id, contactId: null, messages: 0, tokens: res.status === 'ok' ? res.tokens : 0, at: now })
    await insertMessage(tx, d.master, { ch: primary.channel, threadId: primary.thread.id, direction: 'out', sender: 'system', text: `${DIGEST_NOTE}\n${parsed.summary}`, seenByBot: true, at: now, roomId: room.id })
    if (parsed.post && cur?.state === 'bot' && cur.roomId === room.id && cur.botId === primary.thread.botId) {
      let i = 1
      const draft = primary.channel.approveBeforeSend
      for (const part of splitText(parsed.post, CHANNEL_TEXT_MAX[primary.channel.kind as keyof typeof CHANNEL_TEXT_MAX] ?? 4000)) {
        const t = new Date(now.getTime() + i++)
        const id = await insertMessage(tx, d.master, { ch: primary.channel, threadId: primary.thread.id, direction: 'out', sender: 'bot', text: part, runId: res.status === 'ok' ? res.runId ?? null : null, seenByBot: true, at: t, roomId: room.id, draft })
        if (id && !draft) await enqueue(tx, primary.channel, id, t)
      }
    }
  }))
  return 'done'
}

type Primary = Awaited<ReturnType<typeof roomBots>>[number]
/**
 * Gom ở phòng Thành viên: lượt chạy trong thread phòng của chủ phòng (memberRoomSend, API kiểm phòng + chủ phòng), bằng quyền chủ phòng.
 * Câu trả lời (tóm tắt) nằm ở thread đó; relay bỏ khối tóm tắt và [im lặng] khi đẩy ra nhóm. Gửi lượt được: đánh đã đọc (gói "đang gom", còn chữ);
 * relay xoá chữ khi lượt gom xong, lượt hỏng thì giữ gói (memberDigestSettled) — nhóm Thành viên chỉ giữ chữ tới khi gom xong. Chưa có chủ phòng hay chủ phòng chưa tự nhận: bỏ qua im lặng — giữ gói, hẹn lần kế như bình thường,
 * không tính hỏng, không báo (chờ người nhận). Không gửi được vì lý do khác (chủ phòng chưa gắn tài khoản, API từ chối): như gom hỏng.
 */
async function memberDigest(d: Deps, room: typeof R.$inferSelect, primary: Primary, rows: Array<{ id: string; text: string | null; name: string }>): Promise<'done' | 'failed' | 'waiting'> {
  if (!room.ownerId || !room.ownerAcceptedAt) {
    const next = new Date(d.now().getTime() + room.digestHours * 3_600_000)
    await d.sys.update(R).set({ digestDueAt: sql`coalesce(${R.digestDueAt}, ${next})` as unknown as Date }).where(eq(R.id, room.id))
    return 'waiting'
  }
  const dropped = rows.slice(0, Math.max(0, rows.length - ROOM.digestMax))
  const pack = rows.slice(dropped.length)
  const key = await channelSpaceKey(d.sys, d.master, room.spaceId)
  const botId = primary.channel.defaultBotId
  const [bot] = botId ? await d.sys.select({ name: schema.bot.name }).from(schema.bot).where(eq(schema.bot.id, botId)) : []
  const text = frameRoomInput({ channel: primary.channel.name, title: room.title, me: bot?.name ?? 'Bot', instructions: room.instructions ? openRoomText(key, room.id, room.instructions) : null,
    lines: pack.map((r) => ({ who: 'auto' as const, name: r.name, text: (r.text ? openChannelText(key, r.id, r.text) : '[Tệp]').slice(0, ROOM.digestLineMax), fresh: true })), digest: { dropped: dropped.length }, max: MEMBER_TURN_TEXT_MAX })
  const r = await memberRoomSend(d, { room, ch: primary.channel, threadId: primary.thread.id, text, nonce: memberDigestNonce(room.id, d.now()) })
    .catch(() => 'ignored' as const)
  if (r !== 'scheduled' && r !== 'duplicate') { await digestFailed(d, room.id); return 'failed' }
  // Gói "đang gom": đã đọc nhưng còn chữ. Relay xoá chữ khi lượt gom xong (run.completed); lượt hỏng/huỷ thì trả gói về chưa đọc và tính gom hỏng (memberDigestSettled).
  await d.sys.update(M).set({ seenByBot: true }).where(inArray(M.id, rows.map((x) => x.id)))
  await d.sys.update(R).set({ digestFails: 0 }).where(eq(R.id, room.id))
  return 'done'
}

/** Mã chống trùng của tin gửi lượt gom Thành viên (`<roomId>:d:<giờ>`); relay nhận ra lượt gom qua tin người có mã này. */
export const memberDigestNonce = (roomId: string, at: Date) => `${roomId}:d:${at.getTime()}`.slice(0, 64)
export const roomOfDigestNonce = (nonce: string | null | undefined) => (nonce && nonce.includes(':d:') ? nonce.split(':d:')[0]! : null)

/**
 * Lượt gom Thành viên kết thúc (relay, trong giao dịch của relay). Gói "đang gom" = tin tự động của phòng chưa có đích, đã đọc, còn chữ.
 * Xong: xoá chữ. Hỏng/huỷ: trả về chưa đọc (lần gom sau đọc lại); bên gọi gọi digestFailed sau giao dịch. Trả true khi là hỏng.
 */
export async function memberDigestSettled(tx: Tx, roomId: string, outcome: 'run.completed' | 'run.failed' | 'run.cancelled'): Promise<boolean> {
  const inFlight = and(eq(M.roomId, roomId), eq(M.sender, 'contact'), isNull(M.targetChannelId), eq(M.seenByBot, true), isNotNull(M.text))
  if (outcome === 'run.completed') { await tx.update(M).set({ text: null }).where(inFlight); return false }
  await tx.update(M).set({ seenByBot: false }).where(inFlight)
  return true
}
