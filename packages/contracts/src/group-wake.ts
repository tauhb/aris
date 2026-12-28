// packages/contracts/src/group-wake.ts
import { parseMentions, stripMentions } from './mentions.ts'

export const ROUTE_REASONS = [
  'everyone', 'direct', 'multi_direct', 'person_addressed', 'ack', 'floor', 'no_candidate', 'needs_model',
  'fits_role', 'continues_topic', 'named_in_text', 'people_talking', 'no_fit', 'stale', 'expired',
] as const
export type RouteReason = (typeof ROUTE_REASONS)[number]

export interface GroupWakeMember { botId: string; name: string; usable: boolean; autoReply: boolean }
export interface GroupWakeInput {
  text: string
  members: GroupWakeMember[]
  /** Mọi người trong space, để nhận ra @ người. */
  people: Array<{ userId: string; name: string }>
  meId: string
  replyTo: { botId: string } | { userId: string } | null
  /** Bot đang giữ lượt nói với người gửi; `asked`: tin cuối của nó có câu hỏi. */
  floor: { botId: string; asked: boolean } | null
  /** Bot có thẻ hỏi mở trong lượt đang sống do chính người gửi khởi động: tin vào lượt sẽ làm mất thẻ. */
  askingBotIds: string[]
}
export type GroupDecision =
  | { kind: 'wake'; botIds: string[]; reason: 'everyone' | 'direct' | 'floor'; direct: boolean; mayPass: boolean; note: string | null }
  | { kind: 'silent'; reason: 'person_addressed' | 'ack' | 'no_candidate'; note: string | null }
  | { kind: 'model'; reason: 'multi_direct' | 'needs_model'; candidateIds: string[]; note: string | null }

const ACKS = new Set(['ok', 'oke', 'okie', 'okay', 'vâng', 'vâng ạ', 'dạ', 'dạ vâng', 'ừ', 'uh', 'được', 'được rồi', 'đã rõ', 'rõ', 'rõ rồi', 'nhận',
  'cảm ơn', 'cảm ơn nhé', 'cảm ơn em', 'cảm ơn em nhé', 'cảm ơn bạn', 'cám ơn', 'thanks', 'thank you', 'tks', 'tuyệt', 'hay quá', 'tốt', 'tốt lắm'])

/** Cả tin chỉ là câu xã giao ngắn hoặc chỉ có emoji. Có dấu hỏi là đang hỏi. */
export function isAck(text: string): boolean {
  const t = text.normalize('NFC').trim()
  if (!t || /[\p{N}?？]/u.test(t)) return false
  const words = t.toLocaleLowerCase('vi').replace(/[^\p{L}\s]/gu, ' ').replace(/\s+/g, ' ').trim()
  return words ? ACKS.has(words) : /\p{Extended_Pictographic}/u.test(t)
}

/** Câu mở đầu bằng lời cảm ơn, trước đó chỉ có thể là từ tự xưng. */
const THANKS_HEAD = /^[^\p{L}\p{N}]*(?:(?:em|anh|chị|mình|xin)[^\p{L}\p{N}]+)*(?:cảm ơn|cám ơn|thank you|thanks|tks)(?![\p{L}\p{N}])/u
/** Từ xưng hô hay đệm được theo sau lời cảm ơn. */
const THANKS_FILLER = /^(?:em|bạn|anh|chị|cậu|các|mọi người|cả nhà|nhé|nha|nhiều|rất|lắm|ạ|you|so|much|very|a lot)(?![\p{L}\p{N}])/u
/** Emoji mang nghĩa trả lời (đồng ý, từ chối): có thì không còn là cảm ơn thuần. */
const ANSWER_EMOJI = /[👍👎👌✅❌🆗]/u
const plain = (s: string) => s.normalize('NFC').toLocaleLowerCase('vi').replace(/\s+/g, ' ').trim()

/** Cả tin chỉ là lời cảm ơn (`names`: tên được gọi kèm không cần @), hay chỉ có 🙏. "ok cảm ơn", "không, cảm ơn" là câu trả lời. */
export function isThanks(text: string, names: string[] = []): boolean {
  const t = plain(text)
  if (ANSWER_EMOJI.test(t) || /[?？]/u.test(t)) return false
  if (t.includes('🙏') && !/[\p{L}\p{N}]/u.test(t)) return true
  const head = THANKS_HEAD.exec(t)
  if (!head) return false
  // So chuỗi chứ không dựng regex từ tên: tên có thể chứa ký tự đặc biệt.
  const called = names.map(plain).sort((a, b) => b.length - a.length)
  let rest = t.slice(head[0].length).trim()
  while (rest) {
    // Tên đứng trước từ đệm: tên có thể bắt đầu bằng từ đệm ("Anh Tú").
    const hit = called.find((w) => w && rest.startsWith(w) && !/^[\p{L}\p{N}]/u.test(rest.slice(w.length))) ?? THANKS_FILLER.exec(rest)?.[0]
    // Không khớp từ nào thì chỉ được bỏ qua dấu câu, emoji; gặp chữ hay số là câu nói thật.
    if (!hit && /^[\p{L}\p{N}]/u.test(rest)) return false
    rest = rest.slice(hit ? hit.length : String.fromCodePoint(rest.codePointAt(0)!).length).trim()
  }
  return true
}

const same = (a: string, b: string) => a.normalize('NFC').toLocaleLowerCase('vi') === b.normalize('NFC').toLocaleLowerCase('vi')

/** Luật rẻ chọn bot cho một tin của người, dừng ở luật khớp đầu tiên (spec GĐ 2 §2.2). Tin của bot không đi qua đây. */
export function decideGroupWake(p: GroupWakeInput): GroupDecision {
  // Tên bot đứng trước: trùng tên thì bot thắng.
  const allNames = [...p.members.map((x) => x.name), ...p.people.map((x) => x.name)]
  const m = parseMentions(p.text, allNames)
  const thanks = isThanks(stripMentions(p.text, allNames), allNames)
  const replyBot = p.replyTo && 'botId' in p.replyTo ? p.replyTo.botId : null
  const replyUser = p.replyTo && 'userId' in p.replyTo ? p.replyTo.userId : null
  const named = p.members.filter((x) => m.everyone || m.names.includes(x.name) || x.botId === replyBot)
  if (named.length) {
    // Cảm ơn bot đang chờ mình trả lời thẻ: không đánh thức ai, kẻo tin vào lượt làm mất thẻ.
    if (thanks && named.some((x) => p.askingBotIds.includes(x.botId))) return { kind: 'silent', reason: 'ack', note: null }
    const off = named.filter((x) => !x.usable).map((x) => x.name)
    const note = off.length ? `${off.join(', ')} chưa nhận việc được.` : null
    const botIds = named.filter((x) => x.usable).map((x) => x.botId)
    if (!botIds.length) return { kind: 'silent', reason: 'no_candidate', note }
    if (m.everyone) return { kind: 'wake', botIds, reason: 'everyone', direct: true, mayPass: true, note }
    if (botIds.length === 1) return { kind: 'wake', botIds, reason: 'direct', direct: true, mayPass: false, note }
    return { kind: 'model', reason: 'multi_direct', candidateIds: botIds, note }
  }
  const others = p.people.filter((x) => x.userId !== p.meId)
  if ((replyUser && replyUser !== p.meId) || others.some((x) => m.names.some((n) => same(n, x.name)))) return { kind: 'silent', reason: 'person_addressed', note: null }
  const candidates = p.members.filter((x) => x.usable && x.autoReply)
  const floor = p.floor && candidates.some((x) => x.botId === p.floor!.botId) ? p.floor : null
  if ((thanks && p.askingBotIds.length) || (isAck(p.text) && !floor?.asked)) return { kind: 'silent', reason: 'ack', note: null }
  if (floor) return { kind: 'wake', botIds: [floor.botId], reason: 'floor', direct: false, mayPass: true, note: null }
  if (!candidates.length) return { kind: 'silent', reason: 'no_candidate', note: p.members.some((x) => x.usable) ? null : 'Chưa có bot nào trong nhóm nhận việc được.' }
  return { kind: 'model', reason: 'needs_model', candidateIds: candidates.map((x) => x.botId), note: null }
}

/** Thêm vào ghi chú câu báo bot được gọi còn chờ một thẻ của lượt khác. Cả nhóm đọc được nên không nói gì về thẻ. */
export function withCardWaitNote(note: string | null, names: string[]): string | null {
  if (!names.length) return note
  const wait = `${names.join(', ')} đang chờ duyệt hoặc trả lời một việc khác, xong sẽ trả lời bạn.`
  return note ? `${note} ${wait}` : wait
}

/** Bot trả lời khi không hỏi được Model phụ: bot chính, không được thì ứng viên kế tiếp. */
export function fallbackBot(members: GroupWakeMember[], mainBotId: string | null): { botId: string; note: string | null } | null {
  const candidates = members.filter((x) => x.usable && x.autoReply)
  const main = members.find((x) => x.botId === mainBotId)
  const pick = candidates.find((x) => x.botId === mainBotId) ?? candidates[0]
  if (!pick) return null
  return { botId: pick.botId, note: main && !main.usable ? `${main.name} chưa nhận việc được nên ${pick.name} trả lời thay.` : null }
}
