import { createHash } from 'node:crypto'
import { and, eq, ne, sql } from 'drizzle-orm'
import { isCodeLinkKind, isMemberKind, MEMBER_REFUSAL, MEMBER_REFUSAL_GAP_MS } from '@aris/contracts/channels'
import { schema, type ChannelRow } from '@aris/db'
import { LookupRetry, type Inbound, type InboundEvent } from '../adapters/types.ts'
import type { Deps } from '../deps.ts'
import { maskEmail } from '../files.ts'
import type { IngestResult } from '../ingest.ts'
import { enqueue, insertMessage, upsertContact, upsertThread } from '../store.ts'
import { rateFromReaction } from '../ratings.ts'
import { memberAction } from './actions.ts'
import { leaveGroupRoom, memberGroupThread, memberRoomIngest } from './room.ts'
import { MemberApiError } from './api.ts'
import { sessionCommand } from './session-commands.ts'
import { linkByCode } from './link-code.ts'
import { heldCatchUp } from '../rooms/ingest.ts'
import { sourceKeyOf } from '../workflow-listen.ts'

/** Câu cố định khi kênh chưa có bot dùng được (bảng chuỗi Task 8). */
export const MEMBER_NO_BOT = 'Kênh này chưa có bot dùng được, báo người nối kênh.'
/** Bot CLI đang chạy lượt của chỗ khác (API trả BUSY): tin này không chạy, báo người nhắn gửi lại. */
export const MEMBER_BUSY = 'Bot đang bận, bạn nhắn lại sau ít phút nhé.'
/** N1: tin lấy bù đến trước lúc bật lại sau khôi phục: máy cũ có thể đã làm, không chạy lại. */
export const MEMBER_RESTORED = 'Máy vừa được khôi phục nên mình chưa xử lý tin bạn gửi trước đó. Bạn gửi lại nếu còn cần nhé.'

/** Thành viên ĐANG ở space của kênh có email này (không phân biệt hoa thường). null nếu không có. */
async function memberByEmail(d: Deps, ch: ChannelRow, email: string): Promise<string | null> {
  const u = schema.user, sm = schema.spaceMember
  const rows = await d.sys.select({ id: u.id }).from(u).innerJoin(sm, and(eq(sm.userId, u.id), eq(sm.spaceId, ch.spaceId)))
    .where(and(eq(sm.orgId, ch.orgId), sql`lower(${u.email}) = ${email.toLowerCase()}`)).limit(2)
  // Hai tài khoản trùng email (không phân biệt hoa thường): không đoán.
  return rows.length === 1 ? rows[0]!.id : null
}

/**
 * Người aris của tài khoản Slack/Lark này. Đã gắn và người đó còn ở space: dùng. Không thì hỏi email ĐÃ XÁC MINH của nền tảng (bộ nối đã siết)
 * và khớp với thành viên đang ở space; khớp thì tạo/cập nhật channel_member_link (systemDb). userId không bao giờ lấy từ dữ liệu Slack/Lark trực tiếp.
 */
async function resolveUser(d: Deps, ch: ChannelRow, externalUserId: string): Promise<string | null> {
  const l = schema.channelMemberLink, sm = schema.spaceMember
  const [link] = await d.sys.select({ userId: l.userId }).from(l).where(and(eq(l.channelId, ch.id), eq(l.externalUserId, externalUserId)))
  if (link) {
    const [still] = await d.sys.select({ userId: sm.userId }).from(sm).where(and(eq(sm.userId, link.userId), eq(sm.spaceId, ch.spaceId)))
    if (still) return link.userId
    // Người đã rời space: xoá liên kết cũ để bản tin và thông báo không còn đi qua kênh này; nối lại phải lấy mã/khớp email như người mới.
    await d.sys.delete(l).where(and(eq(l.channelId, ch.id), eq(l.externalUserId, externalUserId)))
  }
  // Telegram/Zalo không có email xác minh: chỉ nối bằng mã 6 số (linkByCode), không tra email.
  if (isCodeLinkKind(ch.kind)) return null
  // Lỗi tạm (LookupRetry) ném lên: không từ chối người có thể là thành viên chỉ vì Slack/Lark trục trặc; tin sau tra lại.
  const email = await d.adapters.forChannel(ch).userEmail?.(externalUserId).catch((e: unknown) => { if (e instanceof LookupRetry) throw e; return null })
  if (!email) return null
  const userId = await memberByEmail(d, ch, email)
  if (!userId) { console.error(`[channels] thành viên không khớp: kênh ${ch.id} ${maskEmail(email)}`); return null }
  const now = d.now()
  await d.sys.transaction(async (tx) => {
    // Mỗi người một tài khoản gắn trên một kênh (channel_member_link_user_uidx): tài khoản cũ của người này (nếu có) nhường chỗ.
    await tx.delete(l).where(and(eq(l.channelId, ch.id), eq(l.userId, userId), ne(l.externalUserId, externalUserId)))
    await tx.insert(l).values({ channelId: ch.id, externalUserId, userId, orgId: ch.orgId, email, linkedAt: now })
      .onConflictDoUpdate({ target: [l.channelId, l.externalUserId], set: { userId, email, linkedAt: now } })
  })
  return userId
}

/**
 * Câu bot cố định (từ chối người lạ, "chưa có bot"), tối đa một lần mỗi giờ mỗi người (chung mốc refused_at của liên hệ):
 * đặt refused_at nguyên tử rồi mới đưa câu vào hàng đợi (cùng transaction). Không lộ tên công ty/người.
 */
export async function refuse(d: Deps, ch: ChannelRow, m: Inbound, text: string = MEMBER_REFUSAL) {
  const now = d.now()
  await d.sys.transaction(async (tx) => {
    const contact = await upsertContact(tx, ch, m.from, now)
    const c = schema.channelContact
    const [claimed] = await tx.update(c).set({ refusedAt: now })
      .where(and(eq(c.id, contact.id), sql`(${c.refusedAt} is null or ${c.refusedAt} <= ${new Date(now.getTime() - MEMBER_REFUSAL_GAP_MS)})`)).returning({ id: c.id })
    if (!claimed) return
    const th = await upsertThread(tx, ch, m.thread, contact.id, now, 'bot')
    const id = await insertMessage(tx, d.master, { ch, threadId: th.id, direction: 'out', sender: 'bot', text, at: now })
    if (id) await enqueue(tx, ch, id, now)
  })
}

/** Mã chống trùng gửi API: theo kênh + mã tin (băm để không vượt 64 ký tự). */
export const nonceOf = (ch: ChannelRow, externalId: string) => `${ch.id}:${createHash('sha256').update(externalId).digest('base64url')}`.slice(0, 64)

/**
 * Kênh Slack/Lark ở chế độ Thành viên: không vào hộp thư khách. Nhóm chỉ xét tin nhắc bot. Người nhắn phải khớp thành viên space;
 * khớp → API nội bộ chạy lượt trong thread riêng của người đó, ghi channel_member_run để relay đẩy trả lời về đúng hội thoại.
 */
export async function memberIngest(d: Deps, ch: ChannelRow, ev: InboundEvent): Promise<IngestResult> {
  if (ev.type === 'action') { await memberAction(d, ch, ev); return 'ignored' }
  // NC20: thả/gỡ cảm xúc lên tin của bot → đánh giá.
  if (ev.type === 'reaction') return rateFromReaction(d, ch, ev)
  // Bot bị gỡ khỏi nhóm (nền tảng nào báo được): hội thoại nhóm rời phòng, mất chủ phòng thì báo người nối.
  if (ev.type === 'left_group') {
    const t = schema.channelThread
    const [cur] = await d.sys.select({ id: t.id, roomId: t.roomId }).from(t).where(and(eq(t.channelId, ch.id), eq(t.externalId, ev.thread.externalId), eq(t.kind, 'group')))
    if (cur?.roomId) await leaveGroupRoom(d, cur.id)
    return 'left'
  }
  if (ev.type !== 'message') return 'ignored'
  if (!isMemberKind(ch.kind)) return 'ignored'
  if (!d.member) { console.error(`[channels] chưa nối API thành viên: kênh ${ch.id}`); return 'ignored' }
  const m = ev.message
  // Telegram/Zalo: chỉ chat riêng; tin nhóm bỏ im lặng, trước mọi xử lý nhóm/Phòng.
  if (isCodeLinkKind(ch.kind) && m.thread.kind === 'group') return 'ignored'
  // GĐ 6E3: tin nhóm — ghi hội thoại nhóm không chữ (danh sách "Nhóm bot đang ở"); nhóm có Phòng đi đường phòng;
  // nhóm chưa bật Phòng: chỉ tin nhắc bot đi tiếp như 6E1 (tin không nhắc không lưu gì khác, kể cả chữ).
  let roomMsg: { id: string; messageId: string } | null = null
  if (m.thread.kind === 'group') {
    const g = await memberGroupThread(d, ch, m)
    if (g.room) {
      const o = await memberRoomIngest(d, ch, g.thread, g.room, m)
      if (o.kind === 'done') return o.r
      roomMsg = { id: g.thread.id, messageId: o.messageId }
    } else if (!m.mentionsBot) return 'ignored'
  }
  // Không có mã tin thì không chống trùng được (nền tảng gửi lại → hai lượt): bỏ, log không kèm nội dung.
  const externalId = m.externalId
  if (!externalId) { console.warn(`[channels] tin thành viên thiếu mã tin, bỏ: kênh ${ch.id}`); return 'ignored' }
  const userId = await resolveUser(d, ch, m.from.externalId).catch((e: unknown) => {
    if (e instanceof LookupRetry) console.warn(`[channels] tra người lỗi tạm, thử lại ở tin sau: kênh ${ch.id} mã ${e.code}`)
    throw e
  })
  if (!userId) {
    if (isCodeLinkKind(ch.kind)) await linkByCode(d, ch, m)
    else await refuse(d, ch, m)
    return 'stranger'
  }
  // Hội thoại Slack/Lark (riêng hay nhóm) để hàng đợi gửi lại đúng chỗ. Tin vào chỉ giữ mã (chống trùng), không giữ chữ (chữ nằm ở thread aris của người đó).
  const now = d.now()
  // NC19: lệnh /moi, /phien không kích hoạt workflow. Nạp danh sách nghe TRƯỚC giao dịch; sự kiện ghi cùng giao dịch lưu tin.
  const isCmd = m.thread.kind === 'direct' && !roomMsg && !!sessionCommand(m.text ?? '')
  if (!roomMsg && !isCmd) await d.workflowListen?.preloadFor(ch.id, null)
  const th = roomMsg ?? await d.sys.transaction(async (tx) => {
    const contact = await upsertContact(tx, ch, m.from, now)
    const t = await upsertThread(tx, ch, m.thread, contact.id, now, 'bot')
    const id = await insertMessage(tx, d.master, { ch, threadId: t.id, direction: 'in', sender: 'contact', contactId: contact.id, text: null, externalId, mentionsBot: true, seenByBot: true, at: m.at })
    // C1: chat riêng với bot là riêng tư của người nhắn: không bao giờ thành dữ liệu kích hoạt workflow (người khác trực kênh sẽ đọc được). Chỉ nhóm nhắc bot.
    if (id && !isCmd && m.thread.kind !== 'direct' && !m.from.automated && contact.automated === null && d.workflowListen) {
      await d.workflowListen.onInbound(tx, { ch, threadId: t.id, threadKind: m.thread.kind === 'group' ? 'group' : 'direct', roomId: null, fromGuest: false, from: { externalId: m.from.externalId, name: m.from.name ?? null }, text: m.text, at: m.at, sourceKey: sourceKeyOf({ threadId: t.id, externalId }) })
    }
    return id ? { id: t.id, messageId: id } : null
  })
  if (!th) return 'duplicate'
  if (heldCatchUp(d, m)) { await refuse(d, ch, m, MEMBER_RESTORED); return 'stale' }
  try {
    // NC17: /moi, /phien trong tin nhắn riêng: trả câu cố định, không chạy lượt.
    const cmd = m.thread.kind === 'direct' && !roomMsg ? sessionCommand(m.text ?? '') : null
    if (cmd) {
      const { text } = await d.member.session({ channelId: ch.id, externalUserId: m.from.externalId, userId, op: cmd })
      await d.sys.transaction(async (tx) => {
        const contact = await upsertContact(tx, ch, m.from, now)
        const t = await upsertThread(tx, ch, m.thread, contact.id, now, 'bot')
        const id = await insertMessage(tx, d.master, { ch, threadId: t.id, direction: 'out', sender: 'bot', text, at: now })
        if (id) await enqueue(tx, ch, id, now)
      })
      return 'ignored'
    }
    const r = await d.member.send({ channelId: ch.id, externalUserId: m.from.externalId, userId, channelThreadId: th.id, text: m.text, clientNonce: nonceOf(ch, externalId), via: ch.kind })
    if (!r.runId) return 'duplicate'
    const R = schema.channelMemberRun
    // Tin lái (steer) vào lượt đang chạy: API chỉ lái khi lượt chạy từ đúng kênh + tài khoản + hội thoại này. Giữ con trỏ cũ (không bỏ sót);
    // chỉ mở lại dòng khi trùng cả ba — không bao giờ đổi kênh/người/hội thoại nhận trả lời của lượt (vd. riêng → nhóm).
    const [kept] = await d.sys.insert(R).values({ runId: r.runId, orgId: ch.orgId, channelId: ch.id, channelThreadId: th.id, userId, externalUserId: m.from.externalId, arisThreadId: r.threadId, botId: r.botId, afterSeq: r.eventSeq, createdAt: now })
      .onConflictDoUpdate({ target: R.runId, set: { doneAt: null }, setWhere: and(eq(R.channelId, ch.id), eq(R.externalUserId, m.from.externalId), eq(R.channelThreadId, th.id)) })
      .returning({ runId: R.runId })
    if (!kept) { console.warn(`[channels] lượt đã gắn chỗ khác, không đổi đích: kênh ${ch.id}`); return 'ignored' }
    d.wakeMember?.(r.threadId)
    return 'scheduled'
  } catch (e) {
    const code = e instanceof MemberApiError ? e.code : null
    if (code === 'NOT_MEMBER') {
      await d.sys.delete(schema.channelMemberLink).where(and(eq(schema.channelMemberLink.channelId, ch.id), eq(schema.channelMemberLink.externalUserId, m.from.externalId)))
      await refuse(d, ch, m); return 'stranger'
    }
    if (code === 'NO_BOT') { await refuse(d, ch, m, MEMBER_NO_BOT); return 'ignored' }
    if (code === 'BUSY') { await refuse(d, ch, m, MEMBER_BUSY); return 'ignored' }
    // Kênh vừa đổi về Khách / ngắt: bỏ tin.
    if (code === 'NOT_FOUND') return 'ignored'
    // Lỗi tạm: xoá tin vào vừa ghi để lần gửi lại (nếu có) không bị coi là trùng; ném để bộ nối ghi log (chỉ mã).
    // Sự kiện workflow đã ghi giữ nguyên: khoá chống trùng (source_key) giữ cho tin nhận lại không sinh sự kiện lần hai.
    await d.sys.delete(schema.channelMessage).where(eq(schema.channelMessage.id, th.messageId))
    console.error(`[channels] gọi API thành viên lỗi: kênh ${ch.id} mã ${code ?? (e as Error).name}`)
    throw e
  }
}
