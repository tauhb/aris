import type { Projector } from '../projector.ts'
import type { Leases } from './lease.ts'
import { privateSession, type SessionKey } from '../session-key.ts'

export type NeedOutcome = { kind: 'released'; userName: string; note: string | null; minutes: number } | { kind: 'typed' } | { kind: 'skipped'; userName: string } | { kind: 'timeout' }
interface Waiting { botId: string; session: SessionKey; messageId: string; card: Record<string, unknown>; resolve(o: NeedOutcome): void }

/** Thẻ "Cần bạn": bot nhờ người (OTP, captcha, xác nhận) và chờ tới khi người xử lý xong. */
export class Needs {
  private waiting = new Map<string, Waiting>()

  constructor(private o: { projector: Pick<Projector, 'postCard' | 'updateCard'>; leases: Pick<Leases, 'onRelease'>; timeoutMs?: number }) {}

  /**
   * `session` là phiên nhờ người, chỉ để thẻ đăng đúng thread. Máy và lease thuộc bot thật nên vẫn theo `botId`.
   * Sổ này chưa từng bị huỷ theo bot (không có cancelBot: Dừng không đóng thẻ Cần bạn, thẻ đóng khi người xử lý hoặc hết giờ), nên không cần lọc theo phiên.
   */
  async request(botId: string, runId: string | undefined, reason: string, frameFileId: string | null, session: SessionKey = privateSession(botId)): Promise<NeedOutcome> {
    const id = crypto.randomUUID()
    const card = { kind: 'need', id, botId, reason, frameFileId, state: 'waiting', since: new Date().toISOString() }
    const messageId = await this.o.projector.postCard(session, runId, card)
    const outcome = await new Promise<NeedOutcome>((resolve) => {
      const off = this.o.leases.onRelease(botId, (r) => finish({ kind: 'released', userName: r.userName, note: r.note, minutes: r.minutes }))
      const timer = setTimeout(() => finish({ kind: 'timeout' }), this.o.timeoutMs ?? 30 * 60_000)
      const finish = (o: NeedOutcome) => { clearTimeout(timer); off(); this.waiting.delete(id); resolve(o) }
      this.waiting.set(id, { botId, session, messageId, card, resolve: finish })
    })
    const state = outcome.kind === 'skipped' ? 'skipped' : outcome.kind === 'timeout' ? 'timeout' : 'done'
    await this.o.projector.updateCard(messageId, { ...card, state, doneAt: new Date().toISOString() })
    return outcome
  }

  hasWaitingOf(botId: string) { return [...this.waiting.values()].some((w) => w.botId === botId) }

  /** Thẻ đang chờ của bot (để gõ mã an toàn vào đúng bot). */
  pending(cardId: string) { const w = this.waiting.get(cardId); return w ? { botId: w.botId, session: w.session } : null }

  answer(cardId: string, o: NeedOutcome): boolean {
    const w = this.waiting.get(cardId)
    if (!w) return false
    w.resolve(o)
    return true
  }
}

export function needText(o: NeedOutcome): string {
  switch (o.kind) {
    case 'released': return `${o.userName} đã xử lý trên máy (${o.minutes} phút)${o.note ? `. Lời nhắn: ${o.note}` : ''}. Xem lại màn hình rồi làm tiếp.`
    case 'typed': return 'Người dùng đã gửi mã qua ô an toàn; mã đã được gõ vào ô đang chọn và gửi đi. Xem lại màn hình rồi làm tiếp.'
    case 'skipped': return `${o.userName} chọn bỏ qua việc này. Dừng việc cần người, báo lại ngắn gọn cho người dùng.`
    case 'timeout': return 'Không ai xử lý trong 30 phút. Dừng lại và báo người dùng việc còn dang dở.'
  }
}
