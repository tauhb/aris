import { type JSX, useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { chooseDraftMessage, DRAFT_LIMITS, draftText, type DraftsCard as DraftsCardData } from '@aris/contracts'
import { copyText } from '../chat/text.ts'
import { Icon } from '../components/Icon.tsx'
import { useRpc } from '../lib/rpc.ts'
import { useThreadAccess } from './ThreadAccess.tsx'

const PLATFORM: Record<string, string> = { facebook: 'Facebook', linkedin: 'LinkedIn', x: 'X', zalo: 'Zalo', other: 'Bài đăng', khac: 'Bài đăng' }
const errOf = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback)

/**
 * NC23a: thẻ 2–5 bản nháp email hoặc bài đăng (bản vẽ A5). Tab theo bản, Chép, Sửa tại chỗ, Dùng bản này.
 * Không gửi thẳng: "Dùng bản này" nhắn bot làm tiếp qua cửa duyệt. Thiếu botId hoặc onUse (thread api, chỉ xem) thì chỉ còn tab và Chép.
 */
export function DraftsCard({ card: given, messageId, botId, onUse, bare = false }: {
  card: DraftsCardData; messageId: string; botId?: string; onUse?: (text: string) => void
  /** Trang công khai: chỉ đổi tab và đọc, không có nút nào (kể cả Chép). */
  bare?: boolean
}): JSX.Element {
  const rpc = useRpc()
  const { readOnly } = useThreadAccess()
  const canAct = !readOnly && !!botId && !!onUse
  const [card, setCard] = useState(given)
  useEffect(() => { setCard(given) }, [given])
  const [index, setIndex] = useState(() => given.chosen ?? 0)
  const [edit, setEdit] = useState<{ subject: string; body: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [toast, setToast] = useState<string | null>(null)
  const editBtn = useRef<HTMLButtonElement>(null)
  const firstField = useRef<HTMLInputElement & HTMLTextAreaElement>(null)
  const wasEditing = useRef(false)
  const tabs = useRef<Array<HTMLButtonElement | null>>([])
  const alive = useRef(true)
  const uid = useId()
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(null), 4000)
    return () => clearTimeout(t)
  }, [toast])

  const isEmail = card.type === 'email'
  const n = card.variants.length
  const at = Math.min(index, n - 1)
  const v = card.variants[at]!
  const text = draftText(card, at)
  const edited = (i: number) => card.edited[String(i)] !== undefined
  const chosen = card.chosen
  const chars = (s: string) => Array.from(s).length

  const pick = (i: number) => { setIndex(i); tabs.current[i]?.focus() }
  const onTabKey = (e: React.KeyboardEvent) => {
    if (edit) return
    const to = e.key === 'ArrowRight' ? (at + 1) % n : e.key === 'ArrowLeft' ? (at - 1 + n) % n : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : null
    if (to === null) return
    e.preventDefault(); pick(to)
  }

  const copy = () => {
    const s = text.subject ? `${text.subject}\n\n${text.body}` : text.body
    copyText(s).then(() => setToast('Đã chép'), (e) => setToast(errOf(e, 'Không chép được')))
  }
  // Mở ô sửa thì focus ô đầu; đóng (Huỷ, Lưu xong) thì trả focus về nút Sửa.
  const editing = edit !== null
  useEffect(() => {
    if (editing) firstField.current?.focus()
    else if (wasEditing.current) editBtn.current?.focus()
    wasEditing.current = editing
  }, [editing])
  const startEdit = () => setEdit({ subject: text.subject ?? '', body: text.body })
  const save = async () => {
    if (!edit || !botId || busy) return
    if (edit.body === text.body && (!isEmail || edit.subject === (text.subject ?? ''))) { setEdit(null); return }
    setBusy(true)
    try {
      const r = await rpc.threads.editDraft({ botId, messageId, index: at, body: edit.body, ...(isEmail ? { subject: edit.subject } : {}) })
      if (!alive.current) return
      setCard(r.card); setEdit(null)
    } catch (e) { if (alive.current) setToast(errOf(e, 'Không lưu được bản sửa')) } finally { if (alive.current) setBusy(false) }
  }
  const use = async () => {
    if (!botId || !onUse || busy) return
    setBusy(true)
    try {
      const r = await rpc.threads.editDraft({ botId, messageId, index: at, choose: true })
      if (!alive.current) return
      setCard(r.card)
      onUse(chooseDraftMessage(r.card, at))
    } catch (e) { if (alive.current) setToast(errOf(e, 'Không chọn được bản này')) } finally { if (alive.current) setBusy(false) }
  }

  const title = card.title || (isEmail ? 'Email' : 'Bài đăng')
  const meta = isEmail ? (card.to ? `Gửi tới ${card.to}` : null) : (card.platform ? PLATFORM[card.platform] : null)
  const isChosen = chosen === at
  return (
    <section className="dr-card" aria-label={`Bản nháp: ${title}`}>
      <h3 className="dr-head"><Icon name={isEmail ? 'mail' : 'file'} /><span className="dr-title">{title}</span>{meta && <span className="dr-meta">{meta}</span>}</h3>
      {chosen !== null && chosen < n && <p className="dr-chosen"><Icon name="check" />{`Đã chọn bản ${chosen + 1} · ${card.variants[chosen]!.label}`}</p>}
      <div className="dr-tabs" role="tablist" aria-label="Các bản nháp" onKeyDown={onTabKey}>
        {card.variants.map((x, i) => (
          <button key={`${i}-${x.label}`} ref={(el) => { tabs.current[i] = el }} type="button" role="tab" id={`${uid}-t${i}`} className="dr-tab"
            aria-selected={i === at} aria-controls={`${uid}-p`} tabIndex={i === at ? 0 : -1} disabled={!!edit && i !== at} onClick={() => setIndex(i)}>
            {`${i + 1} · ${x.label}`}{edited(i) && <span className="dr-ed"> đã sửa</span>}
          </button>
        ))}
      </div>
      <div id={`${uid}-p`} role="tabpanel" aria-labelledby={`${uid}-t${at}`} className="dr-panel">
        {edit ? (
          <>
            {isEmail && <input ref={firstField} className="dr-subject" aria-label="Tiêu đề thư" maxLength={DRAFT_LIMITS.subject} value={edit.subject} onChange={(e) => setEdit({ ...edit, subject: e.target.value })} />}
            <textarea ref={isEmail ? undefined : firstField} className="dr-text" aria-label={`Nội dung bản ${at + 1}`} maxLength={DRAFT_LIMITS.body} value={edit.body} onChange={(e) => setEdit({ ...edit, body: e.target.value })} />
          </>
        ) : (
          <div className="dr-body">{text.subject && <div className="dr-subj">{text.subject}</div>}{text.body}</div>
        )}
      </div>
      <div className="dr-row">
        {!isEmail && <span className="dr-count" aria-live="off">{`${chars(edit ? edit.body : text.body)} ký tự`}</span>}
        {edit ? (
          <>
            <span className="dr-sp" />
            <button type="button" className="dr-btn" disabled={busy} onClick={() => setEdit(null)}>Huỷ</button>
            <button type="button" className="dr-btn p" disabled={busy || edit.body.trim() === ''} onClick={() => void save()}>Lưu</button>
          </>
        ) : (
          <>
            {!bare && <button type="button" className="dr-btn" onClick={copy}><Icon name="copy" />Chép</button>}
            {canAct && !isChosen && <button ref={editBtn} type="button" className="dr-btn" disabled={busy} onClick={startEdit}><Icon name="edit" />Sửa</button>}
            <span className="dr-sp" />
            {canAct && <button type="button" className={`dr-btn${isChosen ? '' : ' p'}`} disabled={busy} onClick={() => void use()}>{isChosen ? 'Dùng bản này' : <><Icon name="check" />Dùng bản này</>}</button>}
          </>
        )}
      </div>
      {toast && createPortal(<div className="mm-toast" role="status">{toast}</div>, document.body)}
    </section>
  )
}
