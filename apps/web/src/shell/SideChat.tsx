import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { SIDE_ERRORS, SIDE_QUESTION_MAX, type SideEntry } from '@aris/contracts'
import type { SideChatApi } from '../chat/useSideChat.ts'
import { Markdown } from '../chat/Markdown.tsx'
import { Icon } from '../components/Icon.tsx'

function Entry({ e, onCancel }: { e: SideEntry; onCancel: () => void }) {
  return (
    <div className="side-entry">
      <div className="msg user side-q"><p>{e.question}</p></div>
      <div className="msg bot side-a" data-status={e.status}>
        {e.status !== 'done' && e.answer && <Markdown text={e.answer} noDiagram />}
        {e.status === 'answering' && (
          <div className="side-wait"><span className="side-dots" aria-hidden="true"><i /><i /><i /></span><span className="side-wait-text">Đang trả lời…</span><span style={{ flex: 1 }} /><button type="button" className="side-cancel" onClick={onCancel}>Huỷ</button></div>
        )}
        {e.status === 'done' && <Markdown text={e.answer ?? ''} noDiagram />}
        {e.status === 'failed' && (<><span className="side-pill">Không trả lời được</span>{e.error && <p className="side-why">{e.error}</p>}</>)}
        {e.status === 'cancelled' && <span className="side-cancelled">Đã huỷ</span>}
      </div>
    </div>
  )
}

/** NC23b: khung Hỏi ngang ở cột phải (thay ngăn bot); dưới 600px là bảng toàn màn có nút quay lại. Không đụng tới chat chính. */
export function SideChat({ botName, side, onClose }: { botName: string; side: SideChatApi; onClose: () => void }) {
  const { chats, activeId, current, error, answering, asking } = side
  const [text, setText] = useState('')
  const [confirm, setConfirm] = useState<string | null>(null)
  const body = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const keep = useRef<HTMLButtonElement>(null)
  // Nút đã mở khung: đóng khung thì trả focus về đó.
  const [opener] = useState(() => document.activeElement as HTMLElement | null)
  useEffect(() => {
    input.current?.focus()
    return () => { if (opener?.isConnected && opener !== document.body) opener.focus() }
  }, [opener])
  useEffect(() => { if (confirm) keep.current?.focus() }, [confirm])
  const entries = [...(current?.entries ?? [])].sort((a, b) => a.seq - b.seq)
  // biome-ignore lint/correctness/useExhaustiveDependencies: cuộn xuống cuối khi có mục mới hay mục đổi trạng thái
  useEffect(() => { const el = body.current; if (el) el.scrollTop = el.scrollHeight }, [entries.length, entries.at(-1)?.status, activeId])
  // Chữ đang tới: bám đáy nếu người dùng đang ở gần đáy (đã cuộn lên đọc thì để yên).
  const streamLen = entries.at(-1)?.status === 'answering' ? (entries.at(-1)?.answer?.length ?? 0) : 0
  const nearBottom = useRef(true)
  useEffect(() => { const el = body.current; if (el && nearBottom.current) el.scrollTop = el.scrollHeight }, [streamLen])
  // biome-ignore lint/correctness/useExhaustiveDependencies: đổi cuộc thì bỏ hộp xác nhận và chữ đang gõ
  useEffect(() => { setConfirm(null); setText('') }, [activeId])
  const locked = answering || asking
  const soft = error === SIDE_ERRORS.never || error === SIDE_ERRORS.group || error === SIDE_ERRORS.cli
  const confirmChat = chats.find((c) => c.id === confirm)

  async function send() {
    const q = text.trim()
    if (!q || locked) return
    setText('')
    if (!(await side.ask(q))) setText(q)
  }
  function onPanelKey(e: KeyboardEvent<HTMLElement>) {
    if (e.key !== 'Escape' || e.defaultPrevented || e.nativeEvent.isComposing) return
    e.preventDefault()
    if (confirm) { setConfirm(null); input.current?.focus() } else onClose()
  }
  function onKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send() }
  }

  return (
    <aside className="panel side-panel" aria-label="Hỏi ngang" onKeyDown={onPanelKey}>
      <div className="side-hd">
        <button type="button" className="icon-btn side-back" aria-label="Quay lại chat" onClick={onClose}><Icon name="back" /></button>
        <b className="side-title">Hỏi ngang<span className="side-bot"> · {botName}</span></b>
        <button type="button" className="icon-btn" title="Cuộc mới" aria-label="Cuộc hỏi ngang mới" aria-pressed={activeId === null} onClick={side.newChat}><Icon name="plus" /></button>
        <button type="button" className="icon-btn side-close" title="Đóng" aria-label="Đóng Hỏi ngang" onClick={onClose}><Icon name="x" /></button>
      </div>
      {chats.length > 0 && (
        <nav className="side-tabs" aria-label="Các cuộc hỏi ngang">
          {chats.map((c) => (
            <div key={c.id} className="side-tab" data-on={c.id === activeId || undefined}>
              <button type="button" className="side-tab-t" aria-current={c.id === activeId ? 'true' : undefined} title={c.title} onClick={() => side.select(c.id)}>{c.title}</button>
              <button type="button" className="side-tab-x" aria-label={`Xoá cuộc ${c.title}`} onClick={() => setConfirm(c.id)}><Icon name="x" /></button>
            </div>
          ))}
        </nav>
      )}
      {confirmChat && (
        <fieldset className="side-confirm">
          <legend className="visually-hidden">Xác nhận xoá</legend>
          <span>Xoá cuộc hỏi ngang này?</span>
          <button type="button" className="side-cancel" ref={keep} onClick={() => { setConfirm(null); input.current?.focus() }}>Giữ lại</button>
          <button type="button" className="side-danger" onClick={() => { const id = confirmChat.id; setConfirm(null); void side.close(id); input.current?.focus() }}>Xoá</button>
        </fieldset>
      )}
      <div className="side-band"><Icon name="info" /><span>Trả lời dựa trên tiến độ tới lúc hỏi. Không làm thao tác nào.</span></div>
      <section className="side-body" ref={body} aria-label="Câu hỏi và trả lời" onScroll={(e) => { const el = e.currentTarget; nearBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80 }}>
        {entries.length === 0 && <p className="side-empty">Hỏi {botName} đang làm tới đâu, hay một câu nhanh. {botName} không làm thao tác nào trong lúc trả lời.</p>}
        {entries.map((e) => <Entry key={e.id} e={e} onCancel={() => { void side.cancel(e.id) }} />)}
      </section>
      {error && <p className={`side-error${soft ? ' soft' : ''}`} role="alert"><Icon name={soft ? 'info' : 'warn'} /><span>{error}</span></p>}
      <div className="side-cmp" data-locked={locked || undefined}>
        <label className="visually-hidden" htmlFor="side-input">Câu hỏi ngang</label>
        <textarea id="side-input" ref={input} rows={1} value={text} maxLength={SIDE_QUESTION_MAX} disabled={locked} onKeyDown={onKey} onChange={(e) => setText(e.target.value)}
          placeholder={locked ? 'Chờ câu trả lời…' : activeId ? 'Hỏi thêm…' : 'Hỏi ngang…'} />
        <button type="button" className="send" aria-label="Gửi câu hỏi ngang" disabled={locked || !text.trim()} onClick={() => void send()}><Icon name="up" /></button>
      </div>
    </aside>
  )
}
