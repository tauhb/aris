import { redactKeys } from '@aris/contracts'
import type { CardOut } from '../adapters/types.ts'

/** Thẻ chờ của lượt thành viên, lưu (mã hoá) ở `channel_message.card` kèm `runId`. */
export interface MemberCard {
  botId: string; cardId: string; cardKind: 'approval' | 'ask' | 'link'; title: string; body: string; options?: string[]
  state: 'waiting' | 'done'; done?: string
}
/** Thẻ lưu trong channel_message.card: thêm lượt của thẻ (nút tra người của lượt, API đòi runId). */
export type StoredCard = MemberCard & { runId: string }

/**
 * Dòng trạng thái thẻ đã xử lý (chỉ chuỗi trong bảng Task 8). Runtime hiện ghi duyệt tool là `allowed` không kèm một lần/luôn:
 * khi đó không đoán, ghi "Đã xử lý". Có `decision` thì ghi đúng.
 */
const DONE: Record<string, string> = { denied: 'Đã từ chối', declined: 'Đã từ chối', answered: 'Đã trả lời', timeout: 'Hết thời gian chờ', stale: 'Không còn chờ', cancelled: 'Đã huỷ' }
function doneLabel(card: Record<string, unknown>): string {
  if (card.decision === 'always') return 'Đã luôn cho phép'
  if (card.decision === 'once' && (card.state === 'approved' || card.state === 'allowed')) return 'Đã cho phép một lần'
  if (card.decision === 'deny') return 'Đã từ chối'
  return DONE[String(card.state)] ?? 'Đã xử lý'
}

const str = (v: unknown, max: number) => (typeof v === 'string' ? Array.from(v).slice(0, max).join('') : '')

/** Lựa chọn dài hơn chừng này (giới hạn câu trả lời của API nội bộ): thẻ không có nút, chỉ link aris. */
export const ASK_OPTION_MAX = 2000

/**
 * Khối thẻ của tin bot → thẻ gửi ra Slack/Lark. Nút chỉ cho duyệt tool (`tool-approval`, trừ lệnh lưới chặn bắt) và câu hỏi chọn một ≤5 lựa chọn không nhập chữ;
 * còn lại (chọn nhiều, nhập chữ, bí mật, nối tài khoản, việc cần người, duyệt máy ngoài `approval`) chỉ là chữ kèm link aris. Loại khác: null (không gửi).
 * Lựa chọn lưu NGUYÊN VĂN (câu trả lời gửi runtime phải trùng đúng lựa chọn); nhãn nút do Block Kit / thẻ Lark tự cắt, value nút là chỉ số.
 * `group`: hội thoại nhóm (cả nhóm thấy) — thẻ duyệt tool chỉ có tên việc + nút, không kèm tóm tắt tham số.
 */
export function cardFromBlock(card: Record<string, unknown>, botName: string, o: { group?: boolean } = {}): MemberCard | null {
  const kind = String(card.kind ?? ''), cardId = str(card.id, 64), botId = str(card.botId, 64)
  if (!cardId || !botId) return null
  const state: MemberCard['state'] = card.state === 'waiting' ? 'waiting' : 'done'
  const extra = state === 'done' ? { done: doneLabel(card) } : {}
  if (kind === 'tool-approval') {
    // Lưới chặn shell: lệnh nguy hiểm hay không đọc hết chỉ duyệt trong aris, không có nút ở kênh. Nhãn lưới không chứa lệnh nên đưa được vào tiêu đề.
    if (card.guard === 'danger' || card.guard === 'unreadable') {
      const why = str(card.reason, 200) || (card.guard === 'danger' ? 'Lệnh nguy hiểm' : 'Không đọc hết lệnh')
      return { botId, cardId, cardKind: 'link', title: `${botName} muốn chạy lệnh · ${why}`, body: 'Mở aris để xem lệnh và duyệt.', state, ...extra }
    }
    // Thẻ xin duyệt có nêu người: chỉ người đó duyệt, trên web.
    const request = card.request as { approvers?: unknown[] } | undefined
    if (request?.approvers?.length) return { botId, cardId, cardKind: 'link', title: `${botName} xin duyệt một việc`, body: 'Mở aris để xem và gửi cho người duyệt.', state, ...extra }
    return { botId, cardId, cardKind: 'approval', title: `${botName} muốn chạy ${str(card.tool, 80) || 'một thao tác'}`, body: o.group ? '' : str(card.summary, 2000), state, ...extra }
  }
  if (kind === 'ask') {
    const opts = Array.isArray(card.options) ? card.options.filter((x): x is string => typeof x === 'string' && x.trim() !== '') : []
    const simple = card.multiple !== true && card.allowText !== true && opts.length > 0 && opts.length <= 5 && opts.every((x) => x.length <= ASK_OPTION_MAX)
    return { botId, cardId, cardKind: simple ? 'ask' : 'link', title: `${botName} hỏi`, body: str(card.question, 2000), ...(simple ? { options: opts } : {}), state, ...extra }
  }
  // Duyệt thao tác trên máy ngoài (`approval`) đi đường duyệt riêng của runtime (không phải approvals/answer của API nội bộ): chỉ link aris.
  if (kind === 'secret-request' || kind === 'connect' || kind === 'need' || kind === 'approval') {
    const title = kind === 'connect' ? `${botName} cần nối tài khoản` : kind === 'secret-request' ? `${botName} cần thông tin bí mật` : `${botName} cần bạn giúp`
    return { botId, cardId, cardKind: 'link', title, body: 'Mở aris để làm tiếp.', state, ...extra }
  }
  return null
}

/** Thẻ → dạng gửi ra kênh. `messageId`: id channel_message của tin thẻ GỐC (value nút trỏ về tin gốc, kể cả khi sửa thẻ). */
export function cardOut(card: MemberCard, messageId: string, baseUrl: string): CardOut {
  // Chữ thẻ hiện ra kênh (tóm tắt duyệt, câu hỏi, lựa chọn) do bot viết: che khoá theo tiền tố. Bản lưu (lựa chọn để khớp câu trả lời, tóm tắt để khớp luật) giữ nguyên;
  // nút trỏ về lựa chọn theo chỉ số nên câu trả lời không đổi.
  const c: MemberCard = { ...card, title: redactKeys(card.title), body: redactKeys(card.body), ...(card.options ? { options: card.options.map((o) => redactKeys(o)) } : {}) }
  const link = { label: 'Mở aris', url: `${baseUrl}/app/${c.botId}` }
  if (c.state === 'done') return { title: c.title, body: c.body, buttons: [], done: c.done ?? 'Đã xử lý' }
  if (c.cardKind === 'approval') {
    return { title: c.title, body: c.body, buttons: [{ value: `${messageId}|once`, label: 'Cho phép một lần', style: 'primary' }, { value: `${messageId}|deny`, label: 'Từ chối', style: 'danger' }], link }
  }
  if (c.cardKind === 'ask') return { title: c.title, body: c.body, buttons: (c.options ?? []).map((o, i) => ({ value: `${messageId}|${i}`, label: o })), link }
  return { title: c.title, body: c.body, buttons: [], link }
}
