import { and, eq, isNull, lte, ne, or, sql } from 'drizzle-orm'
import { batchDue, CARE, fillOpenText, HANDOFF_REPLY, type HandoffReason } from '@aris/contracts/channels'
import { GUEST_FOLDER, localDay, schema, type ChannelRow, type ChannelThreadRow } from '@aris/db'
import type { InboundEvent } from './adapters/types.ts'
import type { Deps } from './deps.ts'
import type { NoticeKind } from './notify.ts'
import { enqueue, insertMessage, loadChannel, markInbound, setThread, upsertContact, upsertThread } from './store.ts'
import { closeHandoff, markHandoffAnswered, openHandoff } from './handoff.ts'
import { afterHoursState } from './hours.ts'
import { hasHandoffPhrase } from './text.ts'
import { rateFromReaction } from './ratings.ts'
import { memberIngest } from './member/ingest.ts'
import { heldCatchUp, isArisBot, isRoomBot, retryConflict, roomIngestTx, staleCatchUp } from './rooms/ingest.ts'
import { leaveGroupRoom } from './member/room.ts'
import { sourceKeyOf } from './workflow-listen.ts'
import { saveMail } from './email/store.ts'

/** Cửa sổ "aris đang gửi": echo không rõ app trong chừng này sau lúc tin aris tới hạn gửi thì coi là của aris. */
export const SENDING_ECHO_MS = 30_000
/** Hạn bot im sau khi người trực trả lời hay tiếp quản: yield_min phút của kênh (mỗi tin người trực dời lại). */
export const holdUntil = (now: Date, yieldMin: number): Date => new Date(now.getTime() + yieldMin * 60_000)

/** Tin thoại của khách bị chặn hay người lạ chưa được bot trả lời không được tải và nghe (tốn tài nguyên máy chủ cho người ngoài). */
const skipVoice = (contact: { state: string }, th: { kind: string }, ch: { autoReplyStrangers: boolean; defaultBotId: string | null }) =>
  contact.state === 'blocked' || (th.kind === 'direct' && contact.state === 'new' && (!ch.autoReplyStrangers || !ch.defaultBotId))
export type IngestResult = 'duplicate' | 'blocked' | 'stranger' | 'human' | 'needs_human' | 'pending_group' | 'ignored' | 'handoff' | 'scheduled' | 'joined' | 'left' | 'own' | 'stale' | 'room_own' | 'auto_ignored' | 'digest' | 'limited' | 'rated'

/**
 * Tin vào: lưu trước mọi xử lý (trùng mã thì bỏ), rồi quyết định theo thứ tự của spec phần 2.
 * Báo người trực sau khi transaction xong để lỗi email không làm mất tin.
 */
export async function ingest(d: Deps, channelId: string, ev: InboundEvent): Promise<IngestResult> {
  const ch = await loadChannel(d.sys, channelId)
  if (!ch) return 'ignored'
  // Chế độ Thành viên (Slack/Lark): không vào hộp thư khách.
  if (ch.audience === 'member') return memberIngest(d, ch, ev)
  const now = d.now()
  // Bấm nút trên thẻ ở kênh Khách: không có thẻ nào của aris, bỏ.
  if (ev.type === 'action') return 'ignored'
  // NC20: thả/gỡ cảm xúc lên tin của bot → đánh giá.
  if (ev.type === 'reaction') return rateFromReaction(d, ch, ev)
  if (ev.type === 'left_group') {
    // Bot bị gỡ khỏi nhóm: dừng bot ở hội thoại đó (Cần người), báo người trực; hội thoại rời phòng (bot chính rời → bot vào sớm nhất còn lại làm bot chính).
    const t = schema.channelThread
    const [cur] = await d.sys.select().from(t).where(and(eq(t.channelId, ch.id), eq(t.externalId, ev.thread.externalId), eq(t.kind, 'group')))
    if (!cur) return 'left'
    const th = cur.state === 'needs_human' ? undefined : await d.sys.transaction(async (tx) => { await openHandoff(tx, d, ch, cur, { reason: 'left', source: 'system' }, now); return cur })
    if (cur.roomId) await leaveGroupRoom(d, cur.id)
    if (th) await d.notifier.thread({ channel: ch, thread: th, kind: 'needs', reason: 'left' }).catch((e) => console.error(`[channels] báo người trực lỗi (kênh ${ch.id}): ${(e as Error).name}`))
    return 'left'
  }
  if (ev.type === 'joined_group') {
    const th = await d.sys.transaction((tx) => upsertThread(tx, ch, ev.thread, null, now))
    if (th.created) await d.notifier.thread({ channel: ch, thread: th, kind: 'group' }).catch((e) => console.error(`[channels] báo người trực lỗi (kênh ${ch.id}): ${(e as Error).name}`))
    return 'joined'
  }
  if (ev.type === 'own_message') {
    // Chủ tài khoản gõ từ điện thoại (tin aris vừa gửi đã bị bộ nối bỏ): như người trực trả lời (người nối kênh), bot im 10 phút.
    // Hội thoại chưa có (chủ nhắn người chưa từng nhắn): bỏ.
    const t = schema.channelThread, msg = schema.channelMessage
    const [th] = await d.sys.select().from(t).where(and(eq(t.channelId, ch.id), eq(t.externalId, ev.thread.externalId)))
    if (!th) return 'ignored'
    return d.sys.transaction(async (tx): Promise<IngestResult> => {
      // Trùng mã: tin đã lưu, hoặc một phần của tin aris gửi nhiều phần (mã các phần cách bằng dấu cách).
      // NC5: phần đã gửi của tin đang chờ thử lại (hoặc lỗi hẳn) chỉ có mã trong channel_outbox.parts_ids, msg.externalId còn null.
      const ob = schema.channelOutbox
      const part = /\s/.test(ev.externalId) ? undefined : and(eq(msg.direction, 'out'), or(
        sql`position(${` ${ev.externalId} `} in ' ' || ${msg.externalId} || ' ') > 0`,
        sql`position(${` ${ev.externalId} `} in ' ' || ${ob.partsIds} || ' ') > 0`))
      const [dup] = await tx.select({ id: msg.id }).from(msg).leftJoin(ob, eq(ob.messageId, msg.id)).where(and(eq(msg.threadId, th.id), or(eq(msg.externalId, ev.externalId), part))).limit(1)
      if (dup) return 'duplicate'
      // Zalo OA (và echo Meta thiếu app_id) không cho biết tin do app nào gửi: tin của aris đang gửi thật (chưa có mã, dòng hàng đợi queued đã tới hạn,
      // next_at <= bây giờ) mà lần gửi tới hạn trong SENDING_ECHO_MS trước → coi là echo của aris. Tin chờ thử lại (next_at ở tương lai), failed, sent không tính.
      if (ch.kind === 'zalo_oa' || ev.appUnknown) {
        const ob = schema.channelOutbox
        const [sending] = await tx.select({ id: msg.id }).from(msg).innerJoin(ob, eq(ob.messageId, msg.id))
          .where(and(eq(msg.threadId, th.id), eq(msg.direction, 'out'), isNull(msg.externalId), eq(msg.draft, false), eq(ob.state, 'queued'), lte(ob.nextAt, now),
            sql`greatest(${msg.createdAt}, ${ob.nextAt}) > ${new Date(ev.at.getTime() - SENDING_ECHO_MS)}`)).limit(1)
        if (sending) return 'duplicate'
      }
      // Email: người trực trả lời từ hộp thư (không rõ ai) nên staff_id để trống.
      const staffId = ev.mail ? null : ch.ownerId
      const sentId = await insertMessage(tx, d.master, { ch, threadId: th.id, direction: 'out', sender: 'staff', staffId, text: ev.text, externalId: ev.externalId, at: ev.at })
      // Thư gửi cho nhiều người: (channel_id, rfc_id) chỉ một dòng, các hội thoại sau vẫn có tin nhưng không có dòng thư.
      if (ev.mail && sentId) {
        const mm = ev.mail
        await saveMail(tx, d, { messageId: sentId, orgId: ch.orgId, channelId: ch.id, threadId: th.id, folder: 'sent', rfcId: mm.rfcId, inReplyTo: mm.inReplyTo, refs: mm.refs, subject: mm.subject, fullText: mm.fullText,
          replyTo: mm.replyTo, fromAddr: mm.from.address, toAddrs: mm.to, ccAddrs: mm.cc, ccOnly: false, sentAt: mm.date })
      }
      // Zalo OA: tin OA gõ từ Zalo cũng tính vào 8 tin miễn phí.
      if (ch.kind === 'zalo_oa' && th.contactId) await tx.update(schema.channelContact).set({ freeSent: sql`${schema.channelContact.freeSent} + 1` }).where(eq(schema.channelContact.id, th.contactId))
      // Câu trả lời trước lúc bật lại sau khôi phục (thư Đã gửi, tin Zalo OA lấy bù): chỉ lưu, không đóng việc chờ người, không huỷ lượt bot của tin mới.
      if (ev.restored) return 'own'
      await markHandoffAnswered(tx, th.id, staffId, now)
      await setThread(tx, th.id, { lastMessageAt: ev.at, ...(th.state === 'pending_group' ? {} : { state: 'human', humanUntil: holdUntil(now, ch.yieldMin), turnDueAt: null }) })
      return 'own'
    })
  }
  const m = ev.message
  // GĐ 6E3: tin của bot aris cùng phòng — không lượt, không lưu lại (đã có trong phòng là tin gửi ra của bot kia).
  // Tin của bot aris bất kỳ (mọi công ty/space, Slack/Lark/Telegram) trong nhóm: không lượt, không lưu, không đặt lại pass_count (chặn vòng bot ↔ bot).
  let roomId: string | null = null
  if (m.thread.kind === 'group') {
    const t = schema.channelThread
    const [rt] = await d.sys.select({ roomId: t.roomId }).from(t).where(and(eq(t.channelId, ch.id), eq(t.externalId, m.thread.externalId)))
    roomId = rt?.roomId ?? null
    if (roomId && await isRoomBot(d.sys, roomId, m.from)) return 'room_own'
    if (await isArisBot(d.sys, ch, m.from)) return 'ignored'
  }
  // Tin do một tài khoản Zalo khác của aris (external_ref duy nhất toàn aris, mọi công ty) gửi: không phải tin khách, không đánh thức bot (tránh hai bot nói với nhau).
  // Trong nhóm đã có: vẫn lưu (chưa đọc, không nhắc bot) để lượt sau của bot này thấy câu trả lời của bot kia; không tạo hội thoại, không đổi giờ tin cuối.
  if (ch.kind === 'zalo_personal') {
    const c = schema.channel
    const [peer] = await d.sys.select({ id: c.id }).from(c)
      .where(and(eq(c.kind, 'zalo_personal'), eq(c.externalRef, m.from.externalId), ne(c.id, ch.id))).limit(1)
    if (peer) {
      if (m.thread.kind === 'group') {
        const t = schema.channelThread
        const [th] = await d.sys.select({ id: t.id }).from(t).where(and(eq(t.channelId, ch.id), eq(t.externalId, m.thread.externalId), eq(t.kind, 'group')))
        if (th) {
          await d.sys.transaction(async (tx) => {
            const contact = await upsertContact(tx, ch, m.from, now)
            await insertMessage(tx, d.master, { ch, threadId: th.id, direction: 'in', sender: 'contact', contactId: contact.id, text: m.text, externalId: m.externalId, mentionsBot: false, at: m.at })
          })
        }
      }
      return 'ignored'
    }
  }
  // NC4: tin thoại + kênh bật nghe + máy chủ có whisper → chờ phiên âm (cổng chờ ở turns.ts).
  // Tin giữ lại sau khôi phục không nghe tin thoại: nghe xong sẽ kích hoạt workflow nghe kênh.
  const restored = !!m.mail?.restored || heldCatchUp(d, m)
  const voicePending = !restored && !!d.transcriber && ch.voiceListen && !!m.attachments?.some((a) => a.kind === 'audio')
  // Giờ làm việc tính trước giao dịch (đọc múi giờ người nối kênh).
  const afterState = await afterHoursState(d, ch, now)
  // NC19: nạp danh sách workflow nghe kênh (và các kênh cùng phòng) TRƯỚC giao dịch: trong giao dịch chỉ đọc cache.
  await d.workflowListen?.preloadFor(ch.id, roomId)
  const stale = staleCatchUp(d, m, now)
  const isAuto = !!m.from.automated
  // Phòng: thử lại một lần khi Postgres huỷ vì deadlock/serialization (hai tài khoản nhận cùng một tin cùng lúc).
  const out = await retryConflict(() => d.sys.transaction(async (tx): Promise<{ r: IngestResult; notice?: NoticeKind; th?: ChannelThreadRow; noticeCh?: ChannelRow; reason?: HandoffReason }> => {
    // Thứ tự khoá cố định: dòng phòng trước, rồi mới liên hệ/hội thoại (roomIngestTx cập nhật mọi hội thoại của phòng).
    if (roomId) await tx.select({ id: schema.channelRoom.id }).from(schema.channelRoom).where(eq(schema.channelRoom.id, roomId)).for('update')
    const contact = await upsertContact(tx, ch, m.from, now)
    const th = await upsertThread(tx, ch, m.thread, contact.id, now)
    // GĐ 6E3: nhóm đã vào phòng — lưu một lần cho cả phòng, chọn bot (rooms/ingest.ts).
    if (th.roomId && th.kind === 'group' && th.state !== 'pending_group') {
      const o = await roomIngestTx(tx, d, ch, th, contact, m)
      return { r: o.r, notice: o.notice, th: o.th, noticeCh: o.ch, reason: o.reason }
    }
    const id = await insertMessage(tx, d.master, { ch, threadId: th.id, direction: 'in', sender: 'contact', contactId: contact.id, text: m.text, externalId: m.externalId, mentionsBot: m.mentionsBot, at: m.at, ...(voicePending && !skipVoice(contact, th, ch) ? { voiceState: 'pending' as const } : {}) })
    if (!id) return { r: 'duplicate' }
    // NC4 Email: lưu thư gốc cùng giao dịch; trùng (channel_id, rfc_id) thì bỏ cả tin như chống trùng thường.
    if (m.mail) {
      const mm = m.mail
      const saved = await saveMail(tx, d, { messageId: id, orgId: ch.orgId, channelId: ch.id, threadId: th.id, folder: 'inbox', rfcId: mm.rfcId, inReplyTo: mm.inReplyTo, refs: mm.refs, subject: mm.subject, fullText: mm.fullText,
        replyTo: mm.replyTo, fromAddr: mm.from.address, toAddrs: mm.to, ccAddrs: mm.cc, ccOnly: mm.ccOnly, sentAt: mm.date })
      if (!saved) { await tx.delete(schema.channelMessage).where(eq(schema.channelMessage.id, id)); return { r: 'duplicate' } }
    }
    await markInbound(tx, contact.id, m.at)
    // NC8a: tệp widget khách đã tải lên (thư mục guest-uploads): gỡ cờ nháp của tin tệp của chính khách này (chủ tệp đã được chứng minh bằng nháp trong hội thoại; bot của hội thoại có thể khác bot mặc định), đứng sau tin chữ.
    if (m.fileIds?.length) {
      const F = schema.file, K = schema.channelMessage
      for (const [i, fid] of [...new Set(m.fileIds)].entries()) {
        await tx.update(K).set({ draft: false, externalId: m.externalId ? `${m.externalId}:f${i}` : null, mentionsBot: m.mentionsBot ?? false, createdAt: new Date(m.at.getTime() + 1 + i) })
          .where(and(eq(K.threadId, th.id), eq(K.sender, 'contact'), eq(K.direction, 'in'), eq(K.draft, true), eq(K.fileId, fid),
            sql`exists (select 1 from ${F} where ${F.id} = ${K.fileId} and ${F.orgId} = ${ch.orgId} and ${F.folder} = ${GUEST_FOLDER})`))
      }
    }
    if (th.created && th.kind === 'group') return { r: 'pending_group', notice: 'group', th }
    // 2. Khách bị chặn (nhóm: thành viên bị chặn): lưu, dừng.
    if (contact.state === 'blocked') return { r: 'blocked' }
    // NC19 (R39): tin của người đã được nhận vào hộp thư (kể cả người lạ chưa được bot trả lời) kích hoạt workflow nghe kênh; khách bị chặn và nhóm chờ duyệt thì không.
    // Không kích hoạt: tin do bot/tài khoản tự động gửi, tin lấy bù quá cũ, tin thoại đang chờ phiên âm (kích hoạt sau khi có chữ, voice/worker.ts). Bot vẫn đi tiếp như cũ.
    if (th.state !== 'pending_group' && !isAuto && contact.automated === null && !stale && !restored && !(voicePending && !skipVoice(contact, th, ch))) {
      await d.workflowListen?.onInbound(tx, { ch, threadId: th.id, threadKind: th.kind === 'group' ? 'group' : 'direct', roomId: th.roomId ?? null, fromGuest: true, from: { externalId: m.from.externalId, name: m.from.name ?? null }, text: m.text ?? '', at: m.at, sourceKey: sourceKeyOf({ threadId: th.id, externalId: m.externalId }) })
    }
    // 3. Người lạ nhắn riêng.
    if (th.kind === 'direct' && contact.state === 'new') {
      if (!ch.autoReplyStrangers || !ch.defaultBotId) return { r: 'stranger', notice: 'stranger', th }
      await tx.update(schema.channelContact).set({ state: 'allowed' }).where(eq(schema.channelContact.id, contact.id))
      if (!th.botId) { await setThread(tx, th.id, { botId: ch.defaultBotId }); th.botId = ch.defaultBotId }
    }
    // NC4 Email: thư chỉ CC hay từ địa chỉ không nhận trả lời: bot không trả lời, người trực xem (đứng trước tiếp quản và Cần người).
    if (m.mail?.hold) {
      await openHandoff(tx, d, ch, th, { reason: m.mail.hold, source: 'system', briefPending: true }, now)
      return { r: 'needs_human', notice: 'needs', th, reason: m.mail.hold }
    }
    // 4. Đang tiếp quản, hoặc đang chờ người, hoặc nhóm chờ duyệt.
    if (th.state === 'pending_group') return { r: 'pending_group' }
    if (th.state === 'human') {
      if (th.humanUntil && th.humanUntil.getTime() > now.getTime()) return { r: 'human', notice: 'human_message', th }
      await setThread(tx, th.id, { state: 'bot', humanUntil: null }); th.state = 'bot'
      // Hết hạn tiếp quản: dòng chuyển người cũ (chưa đóng) không còn nghĩa; lần Cần người sau là một lần mới.
      await closeHandoff(tx, th.id, now)
    }
    if (th.state === 'needs_human') return { r: 'needs_human', notice: 'needs', th }
    // 6. Nhóm: chỉ đi tiếp khi tin nhắc bot hoặc trả lời tin của bot.
    if (th.kind === 'group' && !m.mentionsBot) return { r: 'ignored' }
    // Tin lấy bù quá cũ, hay đến trước lúc bật lại sau khôi phục: không để bot trả lời muộn, chuyển người.
    if (stale) {
      await openHandoff(tx, d, ch, th, { reason: 'stale', source: 'system' }, now)
      return { r: 'stale', notice: 'needs', th, reason: 'stale' as const }
    }
    // 5. Cụm từ chuyển người thật.
    if (hasHandoffPhrase(m.text, ch.handoffPhrases)) {
      const reply = await insertMessage(tx, d.master, { ch, threadId: th.id, direction: 'out', sender: 'bot', text: afterState.inside ? HANDOFF_REPLY : fillOpenText(CARE.handoffAfterHoursText, afterState.openLabel), at: now })
      if (reply) await enqueue(tx, ch, reply, now)
      await openHandoff(tx, d, ch, th, { reason: 'keyword', source: 'system', briefPending: true }, now)
      return { r: 'handoff', notice: 'needs', th, reason: 'keyword' as const }
    }
    if (!th.botId) return { r: 'stranger', notice: 'stranger', th }
    // Ngoài giờ + bot nghỉ: một câu mỗi hội thoại mỗi ngày, rồi chuyển Cần người (lý do after_hours). Nhóm tới đây chỉ khi nhắc bot.
    if (ch.afterHours === 'rest' && !afterState.inside) {
      const day = localDay(now, afterState.tz)
      if (th.afterHoursDay !== day) {
        const txt = fillOpenText(ch.afterHoursText ?? CARE.afterHoursText, afterState.openLabel)
        const reply = await insertMessage(tx, d.master, { ch, threadId: th.id, direction: 'out', sender: 'bot', text: txt, at: now })
        if (reply) await enqueue(tx, ch, reply, now)
        await setThread(tx, th.id, { afterHoursDay: day })
      }
      await openHandoff(tx, d, ch, th, { reason: 'after_hours', source: 'system' }, now)
      return { r: 'needs_human', notice: 'needs', th, reason: 'after_hours' as const }
    }
    // 7. Gom: hẹn chạy batch_sec giây sau tin cuối (tin mới dời hẹn), không quá trần 30 giây kể từ tin đầu của loạt.
    await setThread(tx, th.id, { turnDueAt: batchDue(now, th.turnFirstAt, ch.batchSec), turnFirstAt: th.turnFirstAt ?? now })
    return { r: 'scheduled' }
  }))
  if (out.notice && out.th) await d.notifier.thread({ channel: out.noticeCh ?? ch, thread: out.th, kind: out.notice, reason: out.reason }).catch((e) => console.error(`[channels] báo người trực lỗi (kênh ${ch.id}): ${(e as Error).name}`))
  return out.r
}
