import { createHash } from 'node:crypto'
import type { ChannelRow } from '@aris/db'
import type { Inbound } from '../adapters/types.ts'

/**
 * Mã tài khoản bot của kênh để so với người gửi / danh sách nhắc / người được trả lời của tin nhóm.
 * Telegram: `@username` chữ thường; Slack: mã bot user (phần sau dấu `:` của external_ref); Zalo cá nhân: uid; Lark: App ID
 * (open_id của Lark theo từng app nên tin nhắc bot Lark khác không khớp được — Lark chỉ dựa cờ "nhắc chính mình" của từng tài khoản).
 */
export function accountKeys(ch: Pick<ChannelRow, 'kind' | 'externalRef'>): string[] {
  const ref = ch.externalRef ?? ''
  if (!ref) return []
  if (ch.kind === 'telegram') return [ref.toLowerCase()]
  if (ch.kind === 'slack') { const u = ref.split(':')[1]; return u ? [u] : [] }
  return [ref]
}

/**
 * Chữ nhắc tên bot trong tin chuyển lượt (phòng khách và phòng Thành viên dùng chung): Telegram `@username`, nền tảng khác (cả Slack) `@<tên bot>`.
 * Slack không dùng `<@U…>`: SlackAdapter thoát mọi `<` `>` của chữ gửi ra (md), nên mã nhắc thành chữ thô; `@tên bot` đọc được, không ping —
 * lượt của bot kia do aris tự tạo qua ghi chú chuyển lượt, không cần Slack báo.
 */
export function mentionText(ch: Pick<ChannelRow, 'kind' | 'externalRef'>, botName: string): string {
  if (ch.kind === 'telegram' && ch.externalRef) return ch.externalRef.toLowerCase()
  return `@${botName}`
}

/** Telegram nhóm thường (mã chat không bắt đầu bằng `-100`): message_id riêng theo từng bot, không dùng để chống trùng giữa các bot được. */
const tgBasicGroup = (ch: Pick<ChannelRow, 'kind'>, chatId: string) => ch.kind === 'telegram' && !chatId.startsWith('-100')

/**
 * Mã chống trùng của tin vào phòng (channel_message.external_msg_id). Mặc định mã tin của nền tảng (Telegram siêu nhóm, Slack ts, Zalo msgId, Lark message_id).
 * Telegram nhóm thường: `tgb:<from.id>:<date giây>:<16 ký tự đầu sha256(chữ)>`, giống nhau ở mọi bot cùng nhóm. null: nền tảng không gửi mã.
 */
export function roomMsgKey(ch: Pick<ChannelRow, 'kind'>, m: Pick<Inbound, 'thread' | 'from' | 'at' | 'text' | 'externalId'>): string | null {
  if (tgBasicGroup(ch, m.thread.externalId)) {
    const h = createHash('sha256').update(m.text ?? '').digest('hex').slice(0, 16)
    return `tgb:${m.from.externalId}:${Math.floor(m.at.getTime() / 1000)}:${h}`
  }
  return m.externalId
}

/**
 * Mã chống trùng ghi cho tin bot gửi ra trong phòng (hàng đợi, sau khi gửi xong). Telegram nhóm thường: null — mã tin riêng theo bot nên có thể
 * trùng số của bot khác (vỡ chỉ mục), và bản sao tới qua tài khoản khác đã bị bỏ vì người gửi là bot cùng phòng.
 */
export function roomOutKey(ch: Pick<ChannelRow, 'kind'>, chatId: string, externalId: string | null | undefined): string | null {
  if (!externalId || tgBasicGroup(ch, chatId)) return null
  return externalId
}
