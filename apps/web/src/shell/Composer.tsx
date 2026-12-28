import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Icon } from '../components/Icon.tsx'
import { type FileMeta, type UploadOptions, discardUpload, fmtSize } from '../lib/files.ts'
import { applyDictation, beginDictation, type DictationBase } from '../lib/speech/dictation.ts'
import { safeDel, safeGet, safeSet } from '../lib/storage.ts'
import { HoldToTalk } from './HoldToTalk.tsx'
import { SkillChip, SkillPicker, skillTokens, useBotSkills, useSkillPickerId, useSkillSlash } from './SkillPicker.tsx'

interface Att { key: string; name: string; size: number; meta?: FileMeta; error?: string; percent?: number }

export function Composer({ botId, botName, running, stoppable = running, onSend, onStop, upload, replyTo, onCancelReply, storageKey, placeholder, gauge, notice, onSide, onSideOpen, sideOpen = false, sealed = false }: {
  botId: string; botName: string; running: boolean
  /** Khoá lưu nháp chữ khi khác khung chat chính (khung Chạy thử của nháp). */
  storageKey?: string
  placeholder?: string
  /** Có việc dừng được, kể cả khi không có lượt (subagent còn chạy). Mặc định theo `running`. */
  stoppable?: boolean
  onSend: (text: string, fileIds: string[]) => Promise<void>; onStop: () => void
  upload?: (f: File, o?: UploadOptions) => Promise<FileMeta>
  replyTo?: { id: string; who: string; text: string } | null; onCancelReply?: () => void
  /** NC17: đồng hồ ngữ cảnh cạnh nút Gửi; dòng báo ngay trên ô nhập. */
  gauge?: ReactNode; notice?: ReactNode
  /** NC23b: `/hoi <câu>` hỏi ngang, không gửi vào chat chính. Không có thì `/hoi` là tin thường. */
  onSide?: (question: string) => void | Promise<void>
  /** NC23b: nút Hỏi ngang cạnh nút Gửi (bật tắt khung). */
  onSideOpen?: () => void; sideOpen?: boolean
  /** GĐ 3 đợt 4: cuộc mật không đính kèm, không nói (giọng đi qua hãng ngoài), không lưu nháp vào máy. */
  sealed?: boolean
}) {
  const key = storageKey ?? `aris.draft.${botId}`
  const [text, setText] = useState(() => (sealed ? '' : safeGet(key) ?? ''))
  const [atts, setAtts] = useState<Att[]>([])
  const [caret, setCaret] = useState(() => text.length)
  const ref = useRef<HTMLTextAreaElement>(null)
  const nextCaret = useRef<number | null>(null)
  const dict = useRef<DictationBase | null>(null)
  const [transcribing, setTranscribing] = useState(false)
  const [listening, setListening] = useState(false)
  const [hint, setHint] = useState<string | null>(null)
  const pickId = useSkillPickerId()
  const slash = useSkillSlash({ botId, text, caret, apply: (t, c) => { nextCaret.current = c; setText(t); setCaret(c); ref.current?.focus() } })
  const tokens = skillTokens(text)
  const skills = useBotSkills(botId, tokens.length > 0)
  const chips = tokens.flatMap((n) => skills?.filter((k) => k.name === n) ?? [])
  const fileRef = useRef<HTMLInputElement>(null)
  /** Tệp đang tải, để bỏ chip hay đổi bot thì huỷ thật. */
  const uploads = useRef(new Map<string, AbortController>())
  const patch = (k: string, p: Partial<Att>) => setAtts((xs) => xs.map((a) => (a.key === k ? { ...a, ...p } : a)))
  useEffect(() => {
    const t = sealed ? '' : safeGet(key) ?? ''; setText(t); setCaret(t.length); setAtts([])
    return () => { for (const u of uploads.current.values()) u.abort(); uploads.current.clear() }
  }, [key, sealed])
  useEffect(() => { if (sealed) return; if (text) safeSet(key, text); else safeDel(key) }, [key, text, sealed])
  // biome-ignore lint/correctness/useExhaustiveDependencies: nạp lại nháp và bỏ tệp đính kèm khi đổi bot (key đổi theo bot)
  useEffect(() => {
    const el = ref.current; if (!el) return
    el.style.height = 'auto'; el.style.height = `${Math.min(el.scrollHeight, 200)}px`
    if (nextCaret.current !== null) { el.setSelectionRange(nextCaret.current, nextCaret.current); nextCaret.current = null }
  }, [text])

  const ready = atts.filter((a) => a.meta)
  const uploading = atts.some((a) => !a.meta && !a.error)
  const canSend = (!!text.trim() || ready.length > 0) && !uploading

  function pick(files: FileList | null) {
    if (!files || !upload) return
    for (const f of Array.from(files)) {
      const k = crypto.randomUUID()
      setAtts((xs) => [...xs, { key: k, name: f.name, size: f.size }])
      const stop = new AbortController()
      uploads.current.set(k, stop)
      upload(f, { signal: stop.signal, onProgress: (percent) => patch(k, { percent }) }).then((meta) => patch(k, { meta }))
        .catch((e: Error) => patch(k, { error: e.message }))
        .finally(() => uploads.current.delete(k))
    }
    if (fileRef.current) fileRef.current.value = ''
  }
  async function send() {
    if (!canSend || listening) return
    const t = text.trim(); const sent = atts
    const side = onSide ? /^\/hoi(?:\s+([\s\S]*))?$/i.exec(t) : null
    if (side) {
      const q = (side[1] ?? '').trim()
      if (!q) { setHint('Viết câu hỏi sau /hoi'); return }
      setText(''); setCaret(0); setHint(null)
      try { await onSide?.(q) } catch { setText(t); setCaret(t.length) }
      return
    }
    setText(''); setCaret(0); setAtts([])
    try { await onSend(t, sent.flatMap((a) => (a.meta ? [a.meta.id] : []))) } catch { setText(t); setCaret(t.length); setAtts(sent) }
  }
  function onKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    if (slash.onKey(e)) return
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send() }
    if (e.key === 'Escape' && stoppable) { e.preventDefault(); onStop() }
  }
  const showStop = stoppable && !text.trim() && atts.length === 0

  return (
    <div className="composer-wrap">
      {replyTo && <div className="reply-bar"><span>Đang trả lời <b>{replyTo.who}</b> · {replyTo.text}</span><button type="button" className="icon-btn" aria-label="Bỏ trả lời" onClick={onCancelReply}><Icon name="x" /></button></div>}
      {slash.open && <div className="skp-anchor"><SkillPicker id={pickId} botName={botName} items={slash.items} cur={slash.cur} onPick={slash.choose} onHover={slash.setActive} /></div>}
      {chips.length > 0 && (
        <div className="att-chips skill-chips">
          {chips.map((k) => <SkillChip key={k.name} name={k.name} title={k.description} onRemove={() => { const t = text.replace(new RegExp(`(^|\\s)/${k.name}(?=\\s|$) ?`, 'g'), '$1'); setText(t); setCaret(t.length) }} />)}
        </div>
      )}
      {atts.length > 0 && (
        <div className="att-chips">
          {atts.map((a) => (
            <span key={a.key} className={a.error ? 'att-chip failed' : 'att-chip'}>
              <Icon name="file" /><span className="att-name">{a.name}</span> <small role={a.error ? 'alert' : undefined}>{a.error ?? (a.meta ? fmtSize(a.size) : `${fmtSize(a.size)} · ${a.percent ?? 0}%`)}</small>
              <button type="button" className="icon-btn" aria-label={`Bỏ tệp ${a.name}`} onClick={() => { uploads.current.get(a.key)?.abort(); if (a.meta) discardUpload(a.meta.id); setAtts((xs) => xs.filter((x) => x.key !== a.key)) }}><Icon name="x" /></button>
              {!a.meta && !a.error && <span className="progress" style={{ width: `${a.percent ?? 0}%` }} />}
            </span>
          ))}
        </div>
      )}
      {notice}
      {hint && <p className="side-hint" role="status"><Icon name="info" />{hint}</p>}
      <div className="composer">
      {!sealed && <>
        <button className="icon-btn" type="button" aria-label="Đính kèm tệp" disabled={!upload} onClick={() => fileRef.current?.click()}><Icon name="clip" /></button>
        <input ref={fileRef} type="file" multiple hidden aria-label="Chọn tệp đính kèm" onChange={(e) => pick(e.target.files)} />
      </>}
      {!sealed && <HoldToTalk key={botId} botId={botId} onListening={(on, tr) => { setListening(on); setTranscribing(!!tr) }}
        onBegin={() => { dict.current = beginDictation(text, caret) }}
        onText={(t) => { if (!dict.current) return; const r = applyDictation(dict.current, t); nextCaret.current = r.caret; setText(r.text); setCaret(r.caret) }}
        onDone={() => { dict.current = null; ref.current?.focus() }} />}
      <label className="visually-hidden" htmlFor={`msg-${botId}`}>Tin nhắn</label>
      <textarea id={`msg-${botId}`} ref={ref} rows={1} value={text} onKeyDown={onKey} readOnly={listening} className={listening ? 'is-dictating' : undefined}
        onChange={(e) => { setHint(null); setText(e.target.value); setCaret(e.target.selectionStart ?? e.target.value.length) }}
        onSelect={(e) => setCaret(e.currentTarget.selectionStart ?? e.currentTarget.value.length)}
        role="combobox" aria-expanded={slash.open} aria-controls={slash.open ? pickId : undefined} aria-activedescendant={slash.open ? `${pickId}-${slash.cur}` : undefined} aria-autocomplete="list"
        placeholder={placeholder ?? (running ? `Nhắn thêm để lái ${botName}` : `Nhắn ${botName}`)} />
      {listening && <span className={transcribing ? 'dict-live busy' : 'dict-live'}>{transcribing ? 'Đang chuyển chữ…' : 'Đang nghe…'}</span>}
      {gauge}
      {onSideOpen && <button className="icon-btn side-btn" type="button" title="Hỏi ngang" aria-label="Hỏi ngang" aria-pressed={sideOpen} onClick={onSideOpen}><Icon name="side" /></button>}
      {showStop
        ? <button className="send" type="button" aria-label="Dừng" onClick={onStop}><Icon name="stop" /></button>
        : <button className="send" type="button" aria-label="Gửi" onClick={() => void send()} disabled={!canSend || listening}><Icon name="up" /></button>}
    </div></div>
  )
}
