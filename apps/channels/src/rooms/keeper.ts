import { and, asc, eq, isNotNull, lte, sql } from 'drizzle-orm'
import { channelSpaceKey, openChannelText, roomBots, schema } from '@aris/db'
import type { Deps } from '../deps.ts'
import { frameMemberPass, memberRoomSend } from '../member/room.ts'
import { loadChannel } from '../store.ts'
import { STALE_MS } from '../turns.ts'
import { digestFailed, runDigest } from './digest.ts'

/** Hội thoại bot chính đang có lượt thường: lượt gom hẹn lại sau chừng này (không tính hỏng). */
export const DIGEST_BUSY_RETRY_MS = 60_000
/** Chuyển lượt ở phòng Thành viên: quét ghi chú có đích mỗi chừng này (lượt bot kia chạy gần như ngay). */
export const MEMBER_PASS_POLL_MS = 2_000
/** Ghi chú chuyển lượt Thành viên gửi lỗi tạm: thử lại ở các vòng quét sau trong chừng này kể từ lúc chuyển. */
export const PASS_RETRY_MS = 10 * 60_000

/**
 * Bộ chạy nền của phòng: lượt gom tới hạn (digest_due_at). Nhận phòng bằng FOR UPDATE SKIP LOCKED và xoá hạn trước khi chạy (hai tiến trình không gom trùng).
 * Lượt gom dùng chung phiên runtime với lượt thường của bot chính nên nhận cả hội thoại bot chính bằng turn_started_at như TurnWorker:
 * đang có lượt chạy (chưa quá STALE_MS) → hẹn lại DIGEST_BUSY_RETRY_MS, không tính hỏng; đang gom → TurnWorker không nhận lượt thường của hội thoại đó.
 */
export class RoomKeeper {
  private timer: NodeJS.Timeout | null = null
  private passTimer: NodeJS.Timeout | null = null
  private busy = false
  private passing = false
  constructor(private d: Deps) {}
  start(ms = 60_000) {
    this.timer = setInterval(() => { void this.tick().catch((e) => console.error(`[channels] phòng quét lỗi (${(e as Error).name})`)) }, ms); this.timer.unref?.()
    this.passTimer = setInterval(() => { void this.memberPasses().catch((e) => console.error(`[channels] chuyển lượt thành viên lỗi (${(e as Error).name})`)) }, MEMBER_PASS_POLL_MS); this.passTimer.unref?.()
  }
  stop() { if (this.timer) clearInterval(this.timer); if (this.passTimer) clearInterval(this.passTimer); this.timer = null; this.passTimer = null }

  /** Chạy mọi lượt gom tới hạn; trả số phòng đã xử lý. */
  async tick(): Promise<number> {
    if (this.busy) return 0
    this.busy = true
    try {
      let n = await this.ownersLeft().catch((e) => { console.error(`[channels] quét chủ phòng rời lỗi (${(e as Error).name})`); return 0 })
      n += await this.memberPasses().catch((e) => { console.error(`[channels] chuyển lượt thành viên lỗi (${(e as Error).name})`); return 0 })
      for (let c = await this.claim(); c; c = await this.claim()) {
        const { roomId: id, threadId } = c
        n++
        try {
          // Lỗi ném ra (DB, giải mã…): hạn đã xoá lúc nhận nên hẹn lại như gom hỏng, gói không bị bỏ quên.
          await runDigest(this.d, id).catch(async (e) => {
            console.error(`[channels] gom tóm tắt lỗi (phòng ${id}): ${(e as Error).name}`)
            await digestFailed(this.d, id).catch(() => console.error(`[channels] hẹn lại gom lỗi (phòng ${id})`))
          })
        } finally {
          await this.d.sys.update(schema.channelThread).set({ turnStartedAt: null }).where(eq(schema.channelThread.id, threadId))
            .catch(() => console.error(`[channels] bỏ khoá lượt gom lỗi (phòng ${id})`))
        }
      }
      return n
    } finally { this.busy = false }
  }

  /**
   * Chuyển lượt ở phòng Thành viên (Task 6B): runtime (RoomPass, trong lượt 'room' của thread phòng) ghi ghi chú hệ thống có đích, chưa đọc. Nhận nguyên tử
   * (seen_by_bot, để hai tiến trình không cùng gửi) rồi chạy lượt của bot được chuyển qua memberRoomSend: API chạy lượt trong thread phòng của (phòng, bot đó) — run 'room', nhiễm, sàn Hỏi —,
   * bằng quyền chủ phòng; chủ phòng chưa nhận hay chưa gắn tài khoản ở kênh đó: không có lượt. Giới hạn tin/token theo phòng như lượt phòng khác.
   */
  async memberPasses(): Promise<number> {
    if (this.passing) return 0
    this.passing = true
    try {
      const M = schema.channelMessage, R = schema.channelRoom
      const rows = await this.d.sys.select({ id: M.id, roomId: M.roomId, target: M.targetChannelId, text: M.text, from: M.channelId, at: M.createdAt }).from(M).innerJoin(R, eq(R.id, M.roomId))
        .where(and(eq(R.audience, 'member'), eq(M.sender, 'system'), eq(M.direction, 'out'), eq(M.seenByBot, false), isNotNull(M.targetChannelId))).orderBy(asc(M.createdAt)).limit(20)
      let n = 0
      for (const r of rows) {
        const [claimed] = await this.d.sys.update(M).set({ seenByBot: true }).where(and(eq(M.id, r.id), eq(M.seenByBot, false))).returning({ id: M.id })
        if (!claimed) continue
        const [room] = await this.d.sys.select().from(R).where(eq(R.id, r.roomId!))
        const bots = room ? await roomBots(this.d.sys, room.id) : []
        const peer = bots.find((b) => b.channel.id === r.target)
        if (!room || !peer || !r.text) continue
        const from = bots.find((b) => b.channel.id === r.from)?.channel.defaultBotId
        const [fb] = from ? await this.d.sys.select({ name: schema.bot.name }).from(schema.bot).where(eq(schema.bot.id, from)) : []
        const note = openChannelText(await channelSpaceKey(this.d.sys, this.d.master, room.spaceId), r.id, r.text)
        const res = await memberRoomSend(this.d, { room, ch: peer.channel, threadId: peer.thread.id, text: frameMemberPass(room, fb?.name ?? 'Bot cùng phòng', note), nonce: `${r.id}:p`.slice(0, 64), passId: r.id })
          .catch(async (e) => {
            // Lỗi tạm (API INTERNAL, mạng): trả ghi chú về chưa đọc để vòng quét sau thử lại, tới PASS_RETRY_MS kể từ lúc chuyển; quá thì bỏ.
            console.error(`[channels] lượt chuyển thành viên lỗi: phòng ${room.id} (${(e as Error).name})`)
            if (this.d.now().getTime() - r.at.getTime() < PASS_RETRY_MS) await this.d.sys.update(M).set({ seenByBot: false }).where(eq(M.id, r.id)).catch(() => {})
            return 'ignored' as const
          })
        if (res === 'scheduled' || res === 'duplicate') n++
      }
      return n
    } finally { this.passing = false }
  }

  /**
   * Chủ phòng rời space: phòng Thành viên đang "Mọi tin" về "Chỉ khi được nhắc", báo người nối kênh của bot chính
   * (một lần: phòng đã về mention thì không báo lại). Chủ phòng giữ nguyên để người nối thấy ai và chọn người mới.
   */
  async ownersLeft(): Promise<number> {
    const R = schema.channelRoom
    const gone = await this.d.sys.update(R).set({ listen: 'mention' })
      .where(and(eq(R.audience, 'member'), eq(R.listen, 'all'), isNotNull(R.ownerId),
        sql`not exists (select 1 from space_member sm where sm.space_id = ${R.spaceId} and sm.user_id = ${R.ownerId})`))
      .returning({ id: R.id, primary: R.primaryChannelId })
    for (const r of gone) {
      const ch = r.primary ? await loadChannel(this.d.sys, r.primary) : null
      if (ch) await this.d.notifier.channel({ channel: ch, kind: 'room_owner_left' }).catch((e) => console.error(`[channels] báo chủ phòng rời lỗi (phòng ${r.id}): ${(e as Error).name}`))
    }
    return gone.length
  }

  /** Phòng tới hạn gom mà hội thoại bot chính rảnh: xoá hạn, đặt turn_started_at của hội thoại bot chính. Phòng bận: dời hạn, quét tiếp. */
  private async claim(): Promise<{ roomId: string; threadId: string } | null> {
    const R = schema.channelRoom, T = schema.channelThread, now = this.d.now()
    for (;;) {
      const r = await this.d.sys.transaction(async (tx): Promise<{ roomId: string; threadId: string } | 'busy' | null> => {
        const [room] = await tx.select({ id: R.id, primary: R.primaryChannelId }).from(R).where(lte(R.digestDueAt, now)).orderBy(asc(R.digestDueAt)).limit(1).for('update', { skipLocked: true })
        if (!room) return null
        // Thứ tự khoá như ingest: dòng phòng trước, rồi hội thoại bot chính.
        const bots = await roomBots(tx, room.id)
        const primary = bots.find((b) => b.channel.id === room.primary) ?? bots[0]
        const [th] = primary ? await tx.select({ id: T.id, startedAt: T.turnStartedAt }).from(T).where(and(eq(T.id, primary.thread.id), eq(T.roomId, room.id))).for('update') : []
        if (th?.startedAt && th.startedAt.getTime() > now.getTime() - STALE_MS) {
          await tx.update(R).set({ digestDueAt: new Date(now.getTime() + DIGEST_BUSY_RETRY_MS) }).where(eq(R.id, room.id))
          return 'busy'
        }
        await tx.update(R).set({ digestDueAt: null }).where(eq(R.id, room.id))
        // Không còn hội thoại bot chính: runDigest trả 'empty'; vẫn cần một id để bỏ khoá (không có thì dùng id rỗng, không khớp dòng nào).
        if (th) await tx.update(T).set({ turnStartedAt: now }).where(eq(T.id, th.id))
        return { roomId: room.id, threadId: th?.id ?? '' }
      })
      if (r !== 'busy') return r
    }
  }
}
