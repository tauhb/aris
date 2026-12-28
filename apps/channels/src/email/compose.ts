// NC4 Kênh Email: dựng thư trả lời (Re:, References, HTML từ chữ, trích dẫn, chữ ký). Thuần, không I/O.
import type Mail from 'nodemailer/lib/mailer'
import { EMAIL } from '@aris/contracts/channels'
import { replySubject } from '@aris/contracts/mail-auto'

export { replySubject }

export function replyRefs(prev: { rfcId: string; refs: string[] }): { inReplyTo: string; references: string[] } {
  const all = prev.refs.at(-1) === prev.rfcId ? prev.refs : [...prev.refs, prev.rfcId]
  return { inReplyTo: prev.rfcId, references: all.slice(-EMAIL.refsMax) }
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
const ENTITY_STOP = /&lt;|&gt;|&quot;|&#39;/
const URL_RE = /https?:\/\/(?:(?!&lt;|&gt;|&quot;|&#39;)[^\s*])+/g

function inline(escaped: string): string {
  const linked = escaped.replace(URL_RE, (u) => {
    const cut = u.search(ENTITY_STOP)
    const url = (cut >= 0 ? u.slice(0, cut) : u).replace(/[.,;:!?)\]]+$/, '')
    return `<a href="${url}">${url}</a>${u.slice(url.length)}`
  })
  return linked.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
}

/** Chữ thuần (markdown tối giản) → HTML an toàn: thoát ký tự, đoạn, xuống dòng, danh sách, đậm, link. Không ảnh/style/script. */
export function textToHtml(text: string): string {
  const out: string[] = []
  for (const block of text.replace(/\r\n?/g, '\n').trim().split(/\n{2,}/)) {
    let run: { tag: 'p' | 'ul' | 'ol'; items: string[] } | null = null
    const flush = () => {
      if (!run) return
      out.push(run.tag === 'p' ? `<p>${run.items.join('<br>')}</p>` : `<${run.tag}>${run.items.map((i) => `<li>${i}</li>`).join('')}</${run.tag}>`)
      run = null
    }
    for (const line of block.split('\n')) {
      const ul = /^[-*] (.*)$/.exec(line)
      const ol = /^\d+\. (.*)$/.exec(line)
      const tag = ul ? 'ul' : ol ? 'ol' : 'p'
      if (!run || run.tag !== tag) { flush(); run = { tag, items: [] } }
      run.items.push(inline(esc(ul ? ul[1]! : ol ? ol[1]! : line)))
    }
    flush()
  }
  return out.join('')
}

/** "06/12/2026 09:53" theo múi giờ kênh. */
function stamp(at: Date, tz: string): string {
  const parts = new Intl.DateTimeFormat('vi-VN', { timeZone: tz, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(at)
  const g = (t: string) => parts.find((p) => p.type === t)?.value ?? ''
  return `${g('day')}/${g('month')}/${g('year')} ${g('hour')}:${g('minute')}`
}

export interface ReplyIn {
  from: { name: string; address: string }
  to: string
  subject: string | null
  prev: { rfcId: string; refs: string[]; at: Date; fromName: string; fromAddr: string; newPart: string }
  body: string
  signature: string
  tz: string
  messageId: string
  /** Thư do bot trả lời: gắn Auto-Submitted để máy khác không trả lời lại. Người trực gửi thì không. */
  byBot: boolean
  attachments?: Array<{ filename: string; content: Buffer; contentType: string }>
}

export function buildReply(p: ReplyIn): Mail.Options {
  const { inReplyTo, references } = replyRefs(p.prev)
  const when = stamp(p.prev.at, p.tz)
  const cite = `Vào ${when}, ${p.prev.fromName} <${p.prev.fromAddr}> đã viết:`
  const quoted = p.prev.newPart.replace(/\r\n?/g, '\n').split('\n').map((l) => `> ${l}`).join('\n')
  const text = `${p.body}\n\n-- \n${p.signature}\n\n${cite}\n${quoted}`
  const html = `${textToHtml(p.body)}<p>-- <br>${esc(p.signature).replace(/\n/g, '<br>')}</p><p>${esc(cite)}</p>`
    + `<blockquote style="margin:0 0 0 .8ex;border-left:1px solid #ccc;padding-left:1ex">${textToHtml(p.prev.newPart)}</blockquote>`
  return {
    from: p.from, to: p.to, subject: replySubject(p.subject), messageId: p.messageId, inReplyTo, references, text, html,
    headers: p.byBot ? { 'Auto-Submitted': 'auto-replied', 'X-Aris-Channel': '1' } : {},
    ...(p.attachments?.length ? { attachments: p.attachments } : {}),
  }
}
