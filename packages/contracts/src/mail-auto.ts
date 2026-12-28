// NC4 Kênh Email + NC25b Email tới: nhận ra thư tự động, thư danh sách gửi, địa chỉ không nhận trả lời.
export type MailHeaders = Record<string, string | string[] | undefined>
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() ?? ''
const AUTO_SENDERS = /^(mailer-daemon|postmaster)@/i
const PRECEDENCE = new Set(['bulk', 'junk', 'list', 'auto_reply'])
export function isAutoMail(h: MailHeaders, from: string): boolean {
  if (AUTO_SENDERS.test(from.trim())) return true
  const as = one(h['auto-submitted']).toLowerCase()
  if (as && as !== 'no') return true
  if (one(h['x-autoreply']) || one(h['x-autorespond'])) return true
  const sup = one(h['x-auto-response-suppress']).toLowerCase()
  if (sup.split(/[\s,]+/).some((t) => t === 'all' || t === 'autoreply')) return true
  if (PRECEDENCE.has(one(h.precedence).toLowerCase())) return true
  return /^multipart\/report\b/i.test(one(h['content-type']))
}
export const isListMail = (h: MailHeaders) => Boolean(one(h['list-id']) || one(h['list-unsubscribe']))
const NO_REPLY = new Set(['noreply', 'no-reply', 'donotreply', 'do-not-reply', 'notifications', 'notification'])
export const isNoReply = (from: string) => NO_REPLY.has((from.trim().toLowerCase().split('@')[0] ?? ''))
export function maskAddress(a: string): string {
  const at = a.indexOf('@')
  if (at < 1) return '***'
  return `${a.slice(0, Math.min(2, at))}***${a.slice(at)}`
}

const SUBJECT_PREFIX = /^\s*(?:re|fwd?|tl|tr|trả lời)\s*:\s*/iu
/** "Re: " một lần: bỏ mọi Re:/RE:/TL:/Trả lời:/Fwd: lặp ở đầu. Dùng chung bởi bộ nối gửi thư và API (tiêu đề gợi ý ở ô soạn). */
export function replySubject(subject: string | null): string {
  let s = subject ?? ''
  for (let prev = ''; prev !== s;) { prev = s; s = s.replace(SUBJECT_PREFIX, '') }
  s = s.trim()
  return `Re: ${s || '(không tiêu đề)'}`
}
