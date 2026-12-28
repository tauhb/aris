import { useEffect, useId, useRef, useState } from 'react'
import { RATING_COMMENT_MAX, type MessageRating } from '@aris/contracts'
import { Icon } from '../components/Icon.tsx'

const MAX = RATING_COMMENT_MAX

/** NC20: 👍/👎 dưới tin của bot. 👎 mở ô nhận xét (không bắt buộc) cho người quản lý bot đọc. */
export function RateButtons({ rating, onRate }: {
  rating: MessageRating | null
  onRate: (value: 1 | -1 | null, comment?: string) => Promise<MessageRating | null>
}) {
  // Giá trị hiển thị ngay khi bấm; có kết quả hay lỗi thì trả về theo `rating` của tin.
  const [pending, setPending] = useState<{ value: 1 | -1 | null } | null>(null)
  const [open, setOpen] = useState(false)
  // Ô mở do bấm 👎 đã chọn từ trước (mới có "Gỡ đánh giá"); lần 👎 đầu thì không.
  const [reopen, setReopen] = useState(false)
  const [text, setText] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const area = useRef<HTMLTextAreaElement>(null)
  const downBtn = useRef<HTMLButtonElement>(null)
  const busy = useRef(false)
  const [busyUi, setBusyUi] = useState(false)
  const id = useId()
  const value = pending ? pending.value : rating?.value ?? null

  useEffect(() => { if (open) area.current?.focus() }, [open])

  // Trả focus về 👎 sau khi ô đóng và nút đã hết khoá (commit xong mới focus được).
  const wasOpen = useRef(false)
  useEffect(() => {
    if (wasOpen.current && !open && !busyUi) downBtn.current?.focus()
    wasOpen.current = open
  }, [open, busyUi])
  const close = () => setOpen(false)
  const send = async (v: 1 | -1 | null, comment?: string): Promise<boolean> => {
    if (busy.current) return false
    busy.current = true; setBusyUi(true)
    setPending({ value: v }); setErr(null)
    try { await onRate(v, comment); return true }
    catch { setErr('Chưa gửi được đánh giá. Thử lại nhé.'); return false }
    finally { busy.current = false; setBusyUi(false); setPending(null) }
  }
  const up = () => { setOpen(false); void send(value === 1 ? null : 1) }
  const down = async () => {
    if (busy.current) return
    setErr(null)
    if (value === -1) { setText(rating?.comment ?? ''); setReopen(true); setOpen(true); return }
    setText(''); setReopen(false)
    if (await send(-1)) setOpen(true)
  }
  // Gửi chuỗi đã cắt kể cả rỗng: rỗng là xoá nhận xét cũ (không gửi thì server giữ nhận xét cũ).
  const submit = async () => { if (await send(-1, text.trim())) close() }
  const remove = async () => { if (await send(null)) close() }

  return (
    <>
      <span className="rate-sep" aria-hidden="true" />
      <span className="rate-group">
        <button type="button" className="icon-btn rate-btn up" aria-label="Câu trả lời tốt" aria-pressed={value === 1} aria-busy={busyUi} disabled={busyUi} onClick={up}><Icon name="thumb-up" /></button>
        <button type="button" className="icon-btn rate-btn down" aria-label="Câu trả lời chưa ổn" aria-pressed={value === -1} aria-busy={busyUi} disabled={busyUi} ref={downBtn} onClick={() => void down()}><Icon name="thumb-down" /></button>
        {open && (
          <div className="rate-pop" role="dialog" aria-labelledby={`${id}-l`} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); close() } }}>
            <label id={`${id}-l`} htmlFor={`${id}-t`}>Chưa ổn ở đâu? (không bắt buộc)</label>
            <textarea id={`${id}-t`} ref={area} value={text} maxLength={MAX} rows={3} onChange={(e) => setText(e.target.value)} />
            <p className="rate-count">{text.length}/{MAX} · Người quản lý bot sẽ đọc nhận xét này</p>
            <div className="rate-pop-actions">
              {reopen && <button type="button" className="btn-text" disabled={busyUi} onClick={() => void remove()}>Gỡ đánh giá</button>}
              <span className="grow" />
              <button type="button" className="btn-text" onClick={() => { setErr(null); close() }}>Bỏ qua</button>
              <button type="button" className="btn-primary" disabled={busyUi} onClick={() => void submit()}>Gửi</button>
            </div>
          </div>
        )}
        {err && <span className="rate-err" role="alert">{err}</span>}
      </span>
    </>
  )
}
