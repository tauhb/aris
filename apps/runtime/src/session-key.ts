import { PERSON_SEP } from '@aris/db'

/**
 * Khoá một phiên của bot trong runner. Bốn dạng:
 * - `<bot>`: phiên riêng của chủ bot (thread riêng của chủ). Giữ đúng khoá cũ để session dsh và cache model đã có vẫn mở tiếp được (quyết định A).
 * - `<bot>+<thread>`: phiên riêng của người khác chủ bot, mỗi thread riêng một phiên, chạy song song với phiên của chủ.
 * - `<bot>~<thread>`: phiên nhóm.
 * - `<bot>!<thread>`: phiên khách (GĐ 6D): lượt trả lời người ngoài qua kênh, trong thread hệ thống của hội thoại kênh, chỉ có tool khách.
 * Bridge coi nó là botId mờ, nên mọi Map theo bot ở bridge và supervisor tự tách theo phiên.
 * Chỗ cần bot thật (DB, máy, bí mật, memory) phải qua realBot: dùng bot thật nơi cần khoá sẽ im lặng sai phiên.
 * Lượt nào thuộc phiên nào thì đọc từ thread của lượt (session-thread.ts), không đoán từ bot.
 */
export type SessionKey = string & { readonly __session: unique symbol }

const SEP = '~'
/** Phiên khách (GĐ 6D): lượt trả lời người ngoài qua kênh, chỉ có tool khách. */
export const GUEST_SEP = '!'
const ANY_SEP = /[~+!]/
const hasSep = (s: string) => s.includes(SEP) || s.includes(PERSON_SEP) || s.includes(GUEST_SEP)

/**
 * Khoá hợp lệ: một phần (`<bot>`), hoặc hai phần cách nhau đúng một dấu: `~` (nhóm), `+` (riêng của người khác chủ bot) hay `!` (khách); không trộn hai dấu.
 * Phần rỗng làm isGroupSession và threadOfSession bất đồng (`b1~` vừa là nhóm vừa không có thread), nên không để lọt.
 * `#` cũng không được: dsh dùng nó để đánh số segment của session.
 */
export const asSession = (s: string): SessionKey => {
  const parts = s.split(ANY_SEP)
  if (parts.length > 2 || parts.some((x) => x === '') || s.includes('#')) throw new Error(`khoá phiên sai: ${s}`)
  return s as SessionKey
}
/** Như asSession nhưng không ném: khoá sai (hoặc không phải chuỗi) trả undefined. Dùng ở biên nhận tin từ runner, nơi tin xấu phải được ghi log chứ không được làm sập runtime. */
export const tryAsSession = (s: unknown): SessionKey | undefined => {
  if (typeof s !== 'string') return undefined
  try { return asSession(s) } catch { return undefined }
}
export const privateSession = (botId: string): SessionKey => {
  if (!botId) throw new Error('id bot không được rỗng')
  if (hasSep(botId)) throw new Error('id không được chứa dấu phân tách phiên')
  return asSession(botId)
}
export const groupSession = (botId: string, threadId: string): SessionKey => {
  if (!botId || !threadId) throw new Error('id bot và id thread của phiên nhóm không được rỗng')
  if (hasSep(botId) || hasSep(threadId)) throw new Error('id không được chứa dấu phân tách phiên')
  return `${botId}${SEP}${threadId}` as SessionKey
}
/** Phiên riêng của người khác chủ bot, theo thread riêng của người đó. */
export const personSession = (botId: string, threadId: string): SessionKey => {
  if (!botId || !threadId) throw new Error('id bot và id thread của phiên riêng không được rỗng')
  if (hasSep(botId) || hasSep(threadId)) throw new Error('id không được chứa dấu phân tách phiên')
  return `${botId}${PERSON_SEP}${threadId}` as SessionKey
}
/** Phiên khách theo thread hệ thống của hội thoại kênh. */
export const guestSession = (botId: string, threadId: string): SessionKey => {
  if (!botId || !threadId) throw new Error('id bot và id thread của phiên khách không được rỗng')
  if (hasSep(botId) || hasSep(threadId)) throw new Error('id không được chứa dấu phân tách phiên')
  return `${botId}${GUEST_SEP}${threadId}` as SessionKey
}
export const realBot = (key: SessionKey): string => key.split(ANY_SEP)[0]!
/** Thread của phiên nhóm; phiên riêng (cả `<bot>+<thread>`) trả undefined. */
export const threadOfSession = (key: SessionKey): string | undefined => key.split(SEP)[1]
/** Thread của phiên riêng người khác chủ bot (`<bot>+<thread>`); khoá khác trả undefined. */
export const personThreadOf = (key: SessionKey): string | undefined => key.split(PERSON_SEP)[1]
export const isGroupSession = (key: SessionKey): boolean => key.includes(SEP)
/** Thread của phiên khách (`<bot>!<thread>`); khoá khác trả undefined. */
export const guestThreadOf = (key: SessionKey): string | undefined => key.split(GUEST_SEP)[1]
export const isGuestSession = (key: SessionKey): boolean => key.includes(GUEST_SEP)
