import { type FormEvent, Fragment, useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { replySubject } from '@aris/contracts/mail-auto'
import { PAID_NOTE, PAID_TITLE, sendFailText, windowLine, type InboxMessageT, type InboxThreadDetailT } from '@aris/contracts'

const NO_RETRY = new Set([sendFailText('window'), sendFailText('paid'), sendFailText('too_large')])
import { initial } from '../components/Avatar.tsx'
import { ChannelLogo } from '../components/ChannelLogo.tsx'
import { Icon } from '../components/Icon.tsx'
import { Mascot } from '../components/Mascot.tsx'
import { Markdown } from '../chat/Markdown.tsx'
import { navigate } from '../lib/route.ts'
import { fmtDayLine, fmtHm } from '../lib/time.ts'
import { usePopover } from '../lib/usePopover.ts'
import { useRpc } from '../lib/rpc.ts'
import { dedupeById } from './labels.ts'
import { HandoffCard } from './HandoffCard.tsx'
import { MailOriginal } from './MailOriginal.tsx'
import { VoiceBubble } from './VoiceBubble.tsx'
import '../styles/care.css'

const isNotFound = (e: unknown) => (e as { code?: string } | null)?.code === 'NOT_FOUND'

/** Hội thoại đã bị xoá (từ chối nhóm, xoá kênh) hay mất quyền xem: không thử lại, quay về danh sách. */
export function useThread(threadId: string) {
  const rpc = useRpc()
  const q = useQuery({ queryKey: ['inbox-thread', threadId], queryFn: () => rpc.channels.thread({ threadId }), refetchInterval: 5_000, retry: (n, e) => !isNotFound(e) && n < 3 })
  const gone = isNotFound(q.error)
  useEffect(() => { if (gone) navigate('/app/inbox') }, [gone])
  return q
}

/** Gọi API của hộp thư rồi làm mới hội thoại, danh sách và số chưa đọc; lỗi (quyền, nhóm chờ duyệt…) là câu tiếng Việt từ API. */
export function useInboxAction(threadId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (f: () => Promise<unknown>) => f(),
    onSettled: () => Promise.all([
      qc.invalidateQueries({ queryKey: ['inbox-thread', threadId] }), qc.invalidateQueries({ queryKey: ['inbox'] }), qc.invalidateQueries({ queryKey: ['inbox-summary'] }),
    ]),
  })
}

/** Tin trong hội thoại: tin khách bên trái (khuôn `.msg.bot` của Transcript), tin bot và người trực bên phải (`.msg.user`), tin bot kèm linh vật. */
/** NC4 Email: subject chỉ có khi tin khách mở luồng mới (khác tiêu đề tin khách trước); cc: thư chỉ CC hộp; onOriginal mở hộp Thư gốc. */
function Bubble({ m, t, onRetry, onBlock, onMarkAuto, subject, cc, onOriginal }: { m: InboxMessageT; t: InboxThreadDetailT; onRetry(): void; onBlock(contactId: string): void; onMarkAuto?(contactId: string): void; subject?: string; cc?: boolean; onOriginal?(): void }) {
  // GĐ 6E3: ghi chú hệ thống (tóm tắt tin tự động, ghi chú chuyển lượt) giữa khung chat, không bong bóng.
  if (m.sender === 'system') return <div className="ib-note" role="note">{m.text}</div>
  const out = m.direction === 'out'
  const bot = m.bot ?? t.bot
  const names = t.room ? t.room.bots.flatMap((b) => (b.bot ? [b.bot.name] : [])) : []
  const fileChip = m.file ? <a className="ib-file" href={`/api/files/${m.file.id}`} download={m.file.name}><Icon name="file" /><span>{m.file.name}</span></a> : null
  const body = m.voice
    ? <VoiceBubble m={m} />
    : m.file && !(m.text && m.mailFolder)
    ? fileChip
    : m.sender === 'bot' && t.room ? <p>{withMentions(m.text ?? '', names)}</p>
    : m.sender === 'bot' ? <Markdown text={m.text ?? ''} /> : <p>{m.text}</p>
  // Chỉ tin thư (mailFolder) có cả chữ và tệp thì hiện chữ rồi thẻ tệp trong cùng một bóng. Kênh khác giữ nguyên: chữ "[Ảnh]"/"[Tệp]" của tin chỉ có tệp không hiện.
  const bodyWithFile = m.file && m.text && m.mailFolder && !m.voice ? <>{body}{fileChip}</> : body
  return (
    <div className={`msg-row ${out ? 'user' : 'bot'} ib-msg from-${m.sender}${m.failed ? ' failed' : ''}`}>
      <div className="ib-body">
        {t.kind === 'group' && m.sender === 'contact' && m.senderName && (
          <span className="ib-from">{m.senderName}{m.contactId && <button type="button" className="ib-from-block" aria-label={`Chặn ${m.senderName}`} onClick={() => onBlock(m.contactId!)}>Chặn</button>}{t.room && m.contactId && onMarkAuto && <button type="button" className="ib-from-auto" onClick={() => onMarkAuto(m.contactId!)}>Đánh dấu là tự động</button>}</span>
        )}
        {m.sender === 'staff' && (m.senderName || m.mailFolder === 'sent') && <span className="ib-from">{m.mailFolder === 'sent' && <span className="ib-tag">gửi từ hộp thư</span>}{m.senderName}</span>}
        {subject && <span className="ib-subject"><Icon name="mail" />{subject}</span>}
        {m.sender === 'bot' && t.room && bot && <span className="ib-from">{bot.name}</span>}
        <div className={`msg ${out ? 'user' : 'bot'}${m.voice ? ' care-voice-msg' : ''}`}>{bodyWithFile}</div>
        {onOriginal && <span className="ib-mailmeta"><time>{fmtHm(m.createdAt)}</time>{cc && <span className="ib-tag">CC</span>}<button type="button" className="ib-orig" onClick={onOriginal}>Xem thư gốc</button></span>}
        {m.failed && m.failText && <span className="ib-fail"><Icon name="warn" />{m.failText}</span>}
        {/* Gửi lại vô ích khi đã hết hạn hoặc Zalo tính phí (phải gõ lại và xác nhận); khách chặn thì vẫn cho gửi lại (khách có thể bỏ chặn, như 6D). */}
        {m.failed && !NO_RETRY.has(m.failText ?? '') && <button type="button" className="ib-retry" onClick={onRetry}><Icon name="warn" />Gửi lại</button>}
      </div>
      {out && (m.sender === 'bot' && bot ? <Mascot id={bot.mascot} size={18} label={bot.name} /> : <span className="ib-gut" />)}
    </div>
  )
}

/** Tin bot trong phòng: "@<tên bot cùng phòng>" tô màu nhắc (bản vẽ: "@Tín" màu link). */
function withMentions(text: string, names: string[]) {
  if (!names.length) return text
  const re = new RegExp(`(@(?:${names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')}))`, 'g')
  let at = 0
  return text.split(re).map((part, i) => {
    at += part.length
    return i % 2 ? <span key={`${at}`} className="ib-at">{part}</span> : part
  })
}

function Draft({ m, t, onSend, onDiscard, busy }: { m: InboxMessageT; t: InboxThreadDetailT; onSend(text?: string): void; onDiscard(): void; busy: boolean }) {
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState(m.text ?? '')
  return (
    <div className="ib-msg ib-draft-row">
      <div className="ib-draft-wrap">
        <div className="ib-draft">
          <span className="ib-draft-l">Nháp chờ duyệt</span>
          {editing ? <textarea aria-label="Sửa nháp" value={text} rows={4} onChange={(e) => setText(e.target.value)} /> : <p>{m.text}</p>}
        </div>
        {/* Nháp do bot của kênh người xem không trực (trong phòng): không gửi/sửa/bỏ được, ẩn nút. */}
        {m.draftMine !== false && (
          <div className="ib-draft-acts">
            <button type="button" className="kn-btn plain" disabled={busy} onClick={onDiscard}>Bỏ</button>
            <button type="button" className="kn-btn" aria-pressed={editing} onClick={() => setEditing(!editing)}>Sửa</button>
            <button type="button" className="kn-btn primary" disabled={busy || (editing && !text.trim())} onClick={() => onSend(editing && text.trim() !== m.text ? text.trim() : undefined)}>Gửi</button>
          </div>
        )}
      </div>
      {t.bot ? <Mascot id={t.bot.mascot} size={18} label={t.bot.name} /> : <span className="ib-gut" />}
    </div>
  )
}

/** Nút kẹp giấy: chỉ gửi được tệp trong "Cho khách" của bot của hội thoại. */
function FilePicker({ threadId, onPick }: { threadId: string; onPick(fileId: string): void }) {
  const rpc = useRpc()
  const pop = usePopover()
  const q = useQuery({ queryKey: ['inbox-files', threadId], queryFn: () => rpc.channels.customerFiles({ threadId }), enabled: pop.open })
  return (
    <div className="ib-clip" ref={pop.ref}>
      <button type="button" className="icon-btn" aria-label="Tệp cho khách" aria-haspopup="menu" aria-expanded={pop.open} onClick={() => pop.setOpen(!pop.open)}><Icon name="clip" /></button>
      {pop.open && (
        <div className="menu ib-clip-menu" role="menu" aria-label="Tệp cho khách">
          {q.data && !q.data.length && <p className="psec-empty ib-clip-empty">Chưa có tệp cho khách.</p>}
          {q.data?.map((f) => <button key={f.id} type="button" role="menuitem" onClick={() => { pop.setOpen(false); onPick(f.id) }}><Icon name="file" /><span>{f.name}</span></button>)}
        </div>
      )}
    </div>
  )
}

export function Conversation({ threadId, sideOpen, onBack, onToggleSide, onOpenSide }: { threadId: string; sideOpen: boolean; onBack(): void; onToggleSide(): void; onOpenSide(): void }) {
  const rpc = useRpc(); const qc = useQueryClient()
  const q = useThread(threadId)
  const act = useInboxAction(threadId)
  const [text, setText] = useState('')
  const box = useRef<HTMLTextAreaElement>(null)
  // NC4: nhịp "người trực đang gõ": gọi tối đa 5 giây một lần; typing:false khi gửi hoặc ô rỗng.
  const typing = useRef({ at: 0, on: false })
  const [original, setOriginal] = useState<string | null>(null)
  const [paidAsk, setPaidAsk] = useState<null | { text?: string; fileId?: string }>(null)
  // Tin cũ hơn: con trỏ là mốc của tin cũ nhất đang có; nối vào đầu và khử trùng theo id.
  const [older, setOlder] = useState<{ messages: InboxMessageT[]; hasOlder: boolean }>({ messages: [], hasOlder: true })
  const [loadingOlder, setLoadingOlder] = useState(false)
  // biome-ignore lint/correctness/useExhaustiveDependencies: đổi hội thoại thì bỏ tin cũ đã tải và chữ đang soạn
  useEffect(() => { setOlder({ messages: [], hasOlder: true }); setOriginal(null); setText(''); act.reset(); typing.current = { at: 0, on: false } }, [threadId])
  const end = useRef<HTMLDivElement>(null)
  const lastId = q.data?.messages.at(-1)?.id
  // biome-ignore lint/correctness/useExhaustiveDependencies: đánh dấu đã đọc khi mở và khi có tin mới
  useEffect(() => { void rpc.channels.markRead({ threadId }).then(() => qc.invalidateQueries({ queryKey: ['inbox-summary'] })).catch(() => {}) }, [threadId, lastId])
  // biome-ignore lint/correctness/useExhaustiveDependencies: cuộn xuống khi có tin mới nhất, không cuộn khi nối tin cũ ở đầu
  useEffect(() => { end.current?.scrollIntoView?.({ block: 'end' }) }, [lastId])
  const t = q.data
  if (!t) return <section className="ib-conv" aria-busy="true">{q.isPending && <p className="psec-empty ib-none">Đang tải…</p>}</section>
  const messages = dedupeById([...older.messages, ...t.messages])
  const canOlder = t.hasOlder && older.hasOlder && messages.length > 0
  const loadOlder = async () => {
    const oldest = messages[0]
    if (!oldest) return
    setLoadingOlder(true)
    try {
      const page = await rpc.channels.thread({ threadId, before: new Date(oldest.createdAt) })
      setOlder((o) => ({ messages: dedupeById([...page.messages, ...o.messages]), hasOlder: page.hasOlder }))
    } finally { setLoadingOlder(false) }
  }
  const pending = t.state === 'pending_group'
  const email = t.channelKind === 'email'
  // Tiêu đề thư chỉ hiện khi khác tiêu đề tin khách trước (bỏ Re:/Fwd: lặp ở đầu, không phân biệt hoa thường).
  const subjects = new Map<string, string>()
  const norm = (v: string) => replySubject(v).toLowerCase()
  let prevSubject: string | null = null
  if (email) for (const m of messages) if (m.direction === 'in' && !m.draft && m.subject) { const n = norm(m.subject); if (n !== prevSubject) subjects.set(m.id, m.subject); prevSubject = n }
  const hasDraft = t.messages.some((m) => m.draft)
  const closed = t.replyWindow.state === 'closed'
  const line = windowLine(t.replyWindow, new Date())
  const beat = (on: boolean) => {
    typing.current = { at: on ? Date.now() : 0, on }
    void rpc.channels.typing({ threadId, typing: on }).catch(() => {})
  }
  const onType = (v: string) => {
    setText(v)
    if (pending || closed) return
    if (!v.trim()) { if (typing.current.on) beat(false); return }
    if (!typing.current.on || Date.now() - typing.current.at >= 5_000) beat(true)
  }
  /** "Dùng câu này": điền vào ô soạn để người trực xem và sửa, không gửi. */
  const useSuggest = (v: string) => { onType(v); box.current?.focus() }
  // Khách còn tin chưa được người trực trả lời (tin bot không tính): bot chờ người trực gõ xong rồi mới nói.
  const lastIn = [...t.messages].reverse().find((m) => m.direction === 'in' && !m.draft)
  const lastStaff = [...t.messages].reverse().find((m) => m.sender === 'staff' && !m.draft)
  const waitingBot = !!text.trim() && !pending && !closed && !!lastIn && (!lastStaff || new Date(lastIn.createdAt) > new Date(lastStaff.createdAt))
  // Thẻ chuyển người ở cuối tới khi người trực trả lời (tin staff mới hơn thẻ).
  const hand = t.handoff && !t.messages.some((m) => m.sender === 'staff' && new Date(m.createdAt) > new Date(t.handoff!.createdAt)) ? t.handoff : null
  const doSend = (p: { text?: string; fileId?: string }, paid = false) => act.mutate(() => rpc.channels.send({ threadId, ...p, ...(paid ? { paid: true } : {}) }), {
    onSuccess: () => { if (p.text) { setText(''); if (typing.current.on) beat(false) } },
    // Thời hạn đổi giữa chừng: server đòi xác nhận thì mở hộp.
    onError: (e) => { if ((e as { code?: string }).code === 'PRECONDITION_FAILED') setPaidAsk(p) },
  })
  const sendOrAsk = (p: { text?: string; fileId?: string }) => (t.replyWindow.state === 'paid' ? setPaidAsk(p) : doSend(p))
  const send = (e: FormEvent) => { e.preventDefault(); const v = text.trim(); if (!v) return; sendOrAsk({ text: v }) }
  return (
    <section className="ib-conv" aria-label={`Hội thoại với ${t.title}`}>
      <h1 className="visually-hidden">{t.title}</h1>
      <header className="ib-conv-top">
        <button type="button" className="icon-btn ib-back" aria-label="Quay lại" onClick={onBack}><Icon name="back" /></button>
        <button type="button" className="ib-conv-name" title="Thông tin khách" aria-expanded={sideOpen} aria-controls="ib-side" onClick={onToggleSide}>{t.avatarFileId ? <img className="ib-ava" src={`/api/files/${t.avatarFileId}`} alt="" /> : <span className="ib-ava" aria-hidden="true">{initial(t.title)}</span>}<span className="n">{t.title}</span><ChannelLogo kind={t.channelKind} size={16} />{email && t.mailTo && <span className="ib-ch ib-mailaddr">{t.mailTo.address}</span>}{(t.channelKind === 'zalo_oa' || t.channelKind === 'zalo_bot' || t.channelKind === 'web_widget') && <span className="ib-ch">{t.channelKind === 'zalo_oa' ? 'Zalo OA' : t.channelKind === 'web_widget' ? 'Website' : 'Zalo Bot'}</span>}</button>
        {/* Đang do người tiếp quản thì không còn nút Tiếp quản. */}
        {/* Người lạ và nhóm chờ duyệt cần chọn bot: nút mở cột thông tin, nơi có ô chọn bot. */}
        {/* GĐ 7A: một nút chính một lúc — ngăn thông tin mở thì nút nằm trong ngăn. */}
        {pending || (t.kind === 'direct' && t.stranger)
          ? !sideOpen && <button type="button" className="kn-btn sm ib-take primary" onClick={onOpenSide}>Chọn bot</button>
          : t.state !== 'human' && !sideOpen && (
            <button type="button" className={`kn-btn sm ib-take${hasDraft ? '' : ' primary'}`} disabled={act.isPending} onClick={() => act.mutate(() => rpc.channels.takeover({ threadId }))}>Tiếp quản</button>
          )}
      </header>
      {line && <p className="ib-window"><Icon name="clock" /><span>{line}</span></p>}
      {t.workHours && !t.workHours.inside && <p className="ib-after"><Icon name="clock" /><b>Ngoài giờ làm việc</b><span>{`${t.channelName} mở lại lúc ${t.workHours.openLabel}`}</span></p>}
      <div className="transcript ib-msgs">
        <div className="ib-lane">
          {canOlder && <button type="button" className="p-all ib-older" disabled={loadingOlder} onClick={() => void loadOlder()}>Tải thêm</button>}
          {messages.map((m, i) => {
            const day = fmtDayLine(new Date(m.createdAt))
            const newDay = i === 0 || fmtDayLine(new Date(messages[i - 1]!.createdAt)) !== day
            return (
              <Fragment key={m.id}>
                {newDay && <p className="day ib-day">{day}</p>}
                {m.draft
                  ? <Draft m={m} t={t} busy={act.isPending} onSend={(v) => act.mutate(() => rpc.channels.draftSend({ messageId: m.id, ...(v ? { text: v } : {}) }))} onDiscard={() => act.mutate(() => rpc.channels.draftDiscard({ messageId: m.id }))} />
                  : <Bubble m={m} t={t} onRetry={() => act.mutate(() => rpc.channels.retry({ messageId: m.id }))} onBlock={(contactId) => act.mutate(() => rpc.channels.block({ threadId, contactId }))} onMarkAuto={(contactId) => act.mutate(() => rpc.channels.markAutomated({ threadId, contactId, automated: true }))}
                    {...(email && m.direction === 'in' ? { subject: subjects.get(m.id), cc: m.ccOnly === true, onOriginal: () => setOriginal(m.id) } : {})} />}
              </Fragment>
            )
          })}
          {hand && <HandoffCard key={`${hand.createdAt}`} handoff={hand} onUse={useSuggest} />}
          <div ref={end} />
        </div>
      </div>
      <form className="composer-wrap ib-composer" onSubmit={send}>
        {act.error && (act.error as { code?: string }).code !== 'PRECONDITION_FAILED' && <p className="form-error small ib-err" role="alert">{(act.error as Error).message}</p>}
        <div className="composer">
          {t.bot && !pending && !closed && <FilePicker threadId={threadId} onPick={(fileId) => sendOrAsk({ fileId })} />}
          <textarea ref={box} rows={1} placeholder={email ? 'Trả lời qua email' : 'Trả lời thay bot'} aria-label={email ? 'Trả lời qua email' : 'Trả lời thay bot'} value={text} disabled={pending || closed}
            onChange={(e) => onType(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) send(e) }} />
          <button type="submit" className="send" aria-label="Gửi" disabled={!text.trim() || act.isPending || pending || closed}><Icon name="up" /></button>
        </div>
        {email && t.mailTo && <p className="ib-mailto">Tới {t.mailTo.address} · {t.mailTo.subject}</p>}
        {waitingBot && <p className="care-wait"><Icon name="clock" /><span>Bot đang chờ bạn gõ xong</span></p>}
      </form>
      {original && <MailOriginal messageId={original} onClose={() => setOriginal(null)} />}
      {paidAsk && (
        <div className="ng-overlay"><div className="ng kn-dlg ib-paid" role="alertdialog" aria-modal="true" aria-labelledby="ibp-h">
          <div className="ng-head"><h2 id="ibp-h">{PAID_TITLE}</h2></div>
          <p className="kn-note">{PAID_NOTE}</p>
          <div className="kn-end">
            <button type="button" className="kn-btn" onClick={() => setPaidAsk(null)}>Huỷ</button>
            <button type="button" className="kn-btn primary" disabled={act.isPending} onClick={() => { const p = paidAsk; setPaidAsk(null); doSend(p, true) }}>Gửi</button>
          </div>
        </div></div>
      )}
    </section>
  )
}
