// NC4 Kênh Email: phán quyết cho thư đến (bỏ, giữ lại cho người duyệt, hay xử lý thường). Thuần.
import { isAutoMail, isListMail, isNoReply, type MailHeaders } from '@aris/contracts/mail-auto'

export type MailVerdict =
  | { kind: 'drop'; why: 'auto' | 'list' | 'self' | 'aris' }
  | { kind: 'hold'; reason: 'cc_only' | 'no_reply' }
  | { kind: 'normal' }

export interface InboundMail { headers: MailHeaders; from: string; to: string[]; rfcId: string }
export interface MailBox { address: string; aliases: string[]; otherChannelAddrs: string[]; systemFrom: string | null }

/** "Tên <a@b.c>" hay "a@b.c" → "a@b.c" chữ thường. */
const addr = (s: string) => (/<([^>]+)>/.exec(s)?.[1] ?? s).trim().toLowerCase()
const ARIS_ID = /@aris\.(?:channel|workflow)>$/i

/** Thứ tự: aris → self → auto → list → no_reply → cc_only → normal. */
export function classifyInbound(m: InboundMail, box: MailBox): MailVerdict {
  const from = addr(m.from)
  if (ARIS_ID.test(m.rfcId.trim()) || m.headers['x-aris-channel'] !== undefined) return { kind: 'drop', why: 'aris' }
  const own = new Set([box.address, ...box.aliases, ...box.otherChannelAddrs, ...(box.systemFrom ? [box.systemFrom] : [])].map(addr))
  if (own.has(from)) return { kind: 'drop', why: 'self' }
  if (isAutoMail(m.headers, from)) return { kind: 'drop', why: 'auto' }
  if (isListMail(m.headers)) return { kind: 'drop', why: 'list' }
  if (isNoReply(from)) return { kind: 'hold', reason: 'no_reply' }
  const mine = new Set([box.address, ...box.aliases].map(addr))
  if (!m.to.some((t) => mine.has(addr(t)))) return { kind: 'hold', reason: 'cc_only' }
  return { kind: 'normal' }
}
