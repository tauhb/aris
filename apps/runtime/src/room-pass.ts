import { randomUUID } from 'node:crypto'
import { and, desc, eq, gt, inArray, max, sql } from 'drizzle-orm'
import { ROOM, ROOM_PASS_BLOCKED } from '@aris/contracts/channels'
import { redactKeys } from '@aris/contracts'
import { channelSpaceKey, openChannelText, roomBots, schema, sealChannelText, type Db } from '@aris/db'
import { ROOM_TRIGGER } from './approvals/room.ts'
import { isRepeat } from './bots/chain-guard.ts'
import type { BridgeResult } from './computers/bridge-calls.ts'
import { escapeFrameTags } from './guest/turns.ts'
import { isGuestSession, personThreadOf, realBot, type SessionKey } from './session-key.ts'

export const isRoomPassCall = (tool: string) => tool === 'room.pass'
/** Mã chống trùng của ghi chú chuyển lượt (channel_message.external_msg_id, duy nhất theo phòng): một lần chuyển mỗi lượt; relay tìm lại theo lượt. */
export const passNoteKey = (runId: string) => `pass:${runId}`
export const PASS_CAP_TEXT = `Đã chuyển quá ${ROOM.maxPasses} lần liên tiếp. Không chuyển nữa: viết một câu ngắn trong nhóm nhờ người trong nhóm xem giúp.`
const DENY = '[DENIED] Chỉ dùng trong lượt của phòng nhóm.'
const ok = (callId: string, text: string): BridgeResult => ({ type: 'computer.result', callId, ok: true, text })
const fail = (callId: string, text: string): BridgeResult => ({ type: 'computer.result', callId, ok: false, text })
const R = schema.channelRoom, T = schema.channelThread, TH = schema.thread

/** Tranh khoá (deadlock 40P01 / serialization 40001) với ingest hay thao tác hộp thư theo phòng: chạy lại một lần (như retryConflict của apps/channels). */
async function retryConflict<X>(fn: () => Promise<X>): Promise<X> {
  try { return await fn() } catch (e) {
    const c = (e as { code?: string; cause?: { code?: string } })
    const code = c?.code ?? c?.cause?.code
    if (code !== '40P01' && code !== '40001') throw e
    return fn()
  }
}

/** live: chủ phòng hiện tại đúng là người của thread phòng và đã nhận (không thì bot kia "không trả lời được"). */
type RoomOf = { room: typeof R.$inferSelect; threadId: string; live: boolean }

/**
 * GĐ 6E3 Task 6B: chuyển lượt ở phòng Thành viên. Chỉ trong phiên thread phòng (kind 'room', `<bot>+<thread phòng>`) — không bao giờ trong phiên chat
 * riêng của chủ phòng —, chỉ cho lượt 'room' của chính thread đó, phòng có chủ phòng đã nhận. Ghi ghi chú hệ thống có đích (channel_message, sender
 * 'system', target_channel_id = kênh bot được chuyển, chưa đọc) vào hội thoại nhóm của bot chuyển; apps/channels (RoomKeeper.memberPasses) nhận ghi chú
 * và chạy lượt của bot kia trong thread phòng của (phòng, bot kia). Trần: tối đa ROOM.maxPasses lần liên tiếp đều tạo lượt, lần kế bị chặn (không tạo lượt).
 */
export class RoomPass {
  private once = new Set<string>()
  /** `redact`: bộ che chữ bot viết (Redactors.forBot) cho ghi chú chuyển lượt. Không có thì chỉ che khoá theo tiền tố. */
  constructor(private o: { db: Db; master: Buffer; redact?: (botId: string) => Promise<(t: string) => string> }) {}

  /** Phòng của phiên thread phòng còn đang dùng: thread kind 'room' có room_id, phòng Thành viên; live khi chủ phòng = người của thread và đã nhận. */
  private async roomOf(session: SessionKey): Promise<RoomOf | null> {
    if (isGuestSession(session)) return null
    const id = personThreadOf(session)
    if (!id) return null
    const [th] = await this.o.db.select({ kind: TH.kind, roomId: TH.roomId, userId: TH.userId, botId: TH.botId }).from(TH).where(eq(TH.id, id))
    if (!th || th.kind !== 'room' || !th.roomId || th.botId !== realBot(session)) return null
    const [room] = await this.o.db.select().from(R).where(eq(R.id, th.roomId))
    if (!room || room.audience !== 'member') return null
    return { room, threadId: id, live: !!room.ownerId && room.ownerId === th.userId && !!room.ownerAcceptedAt }
  }

  /** Bot của phòng: mỗi kênh trong phòng một dòng (bot mặc định của kênh), kèm tên. */
  private async botsOf(roomId: string) {
    const rows = await roomBots(this.o.db, roomId)
    const ids = [...new Set(rows.flatMap((r) => (r.channel.defaultBotId ? [r.channel.defaultBotId] : [])))]
    const names = new Map(ids.length ? (await this.o.db.select({ id: schema.bot.id, name: schema.bot.name }).from(schema.bot).where(inArray(schema.bot.id, ids))).map((b) => [b.id, b.name]) : [])
    return rows.filter((r) => r.channel.defaultBotId).map((r) => ({ ...r, botId: r.channel.defaultBotId!, name: names.get(r.channel.defaultBotId!) ?? r.channel.name }))
  }

  /** Tên các bot khác trong phòng của phiên thread phòng này. Rỗng (không phải thread phòng, phòng chỉ một bot): bridge không đăng ký pass_to_bot. */
  async namesFor(session: SessionKey): Promise<string[]> {
    const r = await this.roomOf(session)
    if (!r?.live) return []
    const me = realBot(session)
    return [...new Set((await this.botsOf(r.room.id)).filter((b) => b.botId !== me).map((b) => b.name))].sort()
  }

  async handleCall(scope: string, m: { callId: string | number; runId?: string; session?: SessionKey; args?: unknown }): Promise<BridgeResult> {
    const callId = String(m.callId), db = this.o.db
    if (!m.runId || !m.session) return fail(callId, DENY)
    const r = await this.roomOf(m.session)
    // Runner chỉ được chuyển lượt trong phòng thuộc space của chính nó (như mọi handler khác).
    if (!r || `space:${r.room.spaceId}` !== scope) return fail(callId, DENY)
    const me = realBot(m.session)
    // Lượt đang chạy phải là lượt 'room' của đúng thread phòng này (thread phòng chỉ có lượt phòng; phòng thủ thêm).
    const [run] = await db.select({ threadId: schema.run.threadId, trigger: schema.run.trigger, botId: schema.run.botId, status: schema.run.status }).from(schema.run).where(eq(schema.run.id, m.runId))
    if (!run || run.threadId !== r.threadId || run.trigger !== ROOM_TRIGGER || run.botId !== me || run.status !== 'running') return fail(callId, DENY)
    // Chủ phòng chưa nhận (hay đã đổi chủ phòng giữa lượt): không tạo lượt cho bot kia.
    if (!r.live) return ok(callId, ROOM_PASS_BLOCKED)
    const { room } = r
    const bots = await this.botsOf(room.id)
    const [mr] = await db.select({ channelId: schema.channelMemberRun.channelId }).from(schema.channelMemberRun).where(eq(schema.channelMemberRun.runId, m.runId))
    const mine = bots.filter((b) => b.botId === me)
    const self = mine.find((b) => b.channel.id === mr?.channelId) ?? mine[0]
    if (!self) return fail(callId, DENY)
    const args = (m.args ?? {}) as { bot?: unknown; note?: unknown }
    const want = typeof args.bot === 'string' ? args.bot.trim().toLocaleLowerCase('vi') : ''
    const others = bots.filter((b) => b.botId !== me)
    const peer = others.find((b) => b.name.toLocaleLowerCase('vi') === want)
    // Tên do model viết quay lại ngữ cảnh: thoát thẻ như dữ liệu.
    if (!peer) return fail(callId, `[NOT_FOUND] Không có bot "${escapeFrameTags(String(args.bot ?? ''))}" trong nhóm. Bot trong nhóm: ${[...new Set(others.map((b) => escapeFrameTags(b.name)))].join(', ') || '(không có)'}.`)
    // Bot kia trả lời được: kênh Thành viên đang nối, hội thoại nhóm ở "bot", chủ phòng còn gắn tài khoản ở kênh đó (lượt chạy bằng quyền chủ phòng).
    const [link] = await db.select({ u: schema.channelMemberLink.userId }).from(schema.channelMemberLink)
      .where(and(eq(schema.channelMemberLink.channelId, peer.channel.id), eq(schema.channelMemberLink.userId, room.ownerId!)))
    if (peer.channel.status !== 'connected' || peer.channel.audience !== 'member' || peer.thread.state !== 'bot' || !link) return ok(callId, ROOM_PASS_BLOCKED)
    if (this.once.has(m.runId)) return fail(callId, '[BAD_PARAMS] Mỗi lượt chỉ chuyển một lần.')
    // Ghi chú do bot viết, vào hội thoại nhóm và lượt của bot kia: che giá trị bí mật và khoá theo tiền tố (review Task 4).
    const note = (this.o.redact ? await this.o.redact(me) : redactKeys)(String(args.note ?? '').trim().slice(0, 500))
    const M = schema.channelMessage
    const res = await retryConflict(() => db.transaction(async (tx): Promise<'cap' | 'dup' | 'blocked' | 'ok'> => {
      // Thứ tự khoá như apps/channels: dòng phòng trước, rồi hội thoại.
      const [cur] = await tx.select({ id: R.id, ownerId: R.ownerId, accepted: R.ownerAcceptedAt }).from(R).where(eq(R.id, room.id)).for('update')
      if (!cur || cur.ownerId !== room.ownerId || !cur.accepted) return 'blocked'
      const [tt] = await tx.select({ state: T.state, roomId: T.roomId }).from(T).where(eq(T.id, peer.thread.id)).for('update')
      if (!tt || tt.roomId !== room.id || tt.state !== 'bot') return 'blocked'
      const [dup] = await tx.select({ id: M.id }).from(M).where(and(eq(M.roomId, room.id), eq(M.externalMsgId, passNoteKey(m.runId!))))
      if (dup) return 'dup'
      // NC5: ghi chú giống ≥ 90% một ghi chú chuyển lượt **từ sau tin người cuối** của phòng tính như chạm trần (không tăng pass_count, không tạo lượt).
      // Mốc tin người: tin vào của phòng (direction 'in', room_id), đúng nơi apps/channels đặt pass_count = 0; lọc theo mốc này để cùng một lời nhờ
      // lặp lại giữa các lần người nói xen giữa không bị chặn oan. Tin tự động (bot ngoài) cũng là tin vào nên chỉ làm mốc gần hơn (an toàn: ít chặn hơn).
      const [human] = await tx.select({ at: max(M.createdAt) }).from(M).where(and(eq(M.roomId, room.id), eq(M.direction, 'in')))
      const prev = await tx.select({ id: M.id, text: M.text }).from(M)
        .where(and(eq(M.roomId, room.id), eq(M.sender, 'system'), sql`${M.externalMsgId} like 'pass:%'`, human?.at ? gt(M.createdAt, human.at) : undefined))
        .orderBy(desc(M.createdAt)).limit(ROOM.maxPasses)
      if (note && prev.length) {
        const sk = await channelSpaceKey(tx, this.o.master, room.spaceId)
        const texts = prev.flatMap((r) => (r.text ? [openChannelText(sk, r.id, r.text).replace(/^.*? chuyển cho .*?: /, '')] : []))
        if (isRepeat(note, texts)) return 'cap'
      }
      const [n] = await tx.update(R).set({ passCount: sql`${R.passCount} + 1` }).where(eq(R.id, room.id)).returning({ n: R.passCount })
      // Đủ ROOM.maxPasses lần liên tiếp đều tạo lượt; lần thứ maxPasses + 1 bị chặn: không tạo lượt. Nhóm Thành viên không có người trực tiếp quản
      // (không sang needs_human): bot nói thẳng vào nhóm nhờ người xem; tin người kế tiếp đặt pass_count = 0.
      if ((n?.n ?? 0) > ROOM.maxPasses) return 'cap'
      const key = await channelSpaceKey(tx, this.o.master, room.spaceId)
      const id = randomUUID()
      await tx.insert(M).values({ id, orgId: room.orgId, channelId: self.channel.id, threadId: self.thread.id, direction: 'out', sender: 'system',
        text: sealChannelText(key, id, `${self.name} chuyển cho ${peer.name}: ${note}`), roomId: room.id, externalMsgId: passNoteKey(m.runId!), targetChannelId: peer.channel.id, seenByBot: false })
      return 'ok'
    }))
    if (res === 'blocked') return ok(callId, ROOM_PASS_BLOCKED)
    this.once.add(m.runId)
    if (this.once.size > 1000) this.once.delete(this.once.values().next().value!)
    if (res === 'dup') return fail(callId, '[BAD_PARAMS] Mỗi lượt chỉ chuyển một lần.')
    if (res === 'cap') return ok(callId, PASS_CAP_TEXT)
    return ok(callId, `Đã chuyển cho ${peer.name}. Viết một tin ngắn trong nhóm nhắc ${peer.name}, không trả lời thay phần của ${peer.name}.`)
  }
}
