import { useEffect, useRef, useState } from 'react'
import { Icon } from '../components/Icon.tsx'
import { canListen, startListening, type ListenError } from '../lib/speech/listen.ts'
import { loadPrefs } from '../lib/speech/prefs.ts'
import { canRecord, startRecording, transcribe, type Recording } from '../lib/speech/record.ts'
import { stopSpeaking } from '../lib/speech/speak.ts'
import { sttViaServer, useVoiceList } from '../lib/speech/useVoice.ts'

const SHORT_MS = 300
const MSG: Record<ListenError | 'short' | 'server', string> = {
  denied: 'Trình duyệt đang chặn mic của aris. Mở cài đặt trang để bật lại.',
  nothing: 'Không nghe rõ, thử lại', network: 'Không nghe rõ, thử lại', other: 'Không nghe rõ, thử lại',
  short: 'Giữ nút để nói',
  server: 'Không nhận được giọng, thử lại',
}

interface Handle { stop(): void; abort(): void }

/**
 * Nút mic giữ để nói: chữ nghe được đi ra onText (cả chữ tạm), thả ra thì onDone. Không tự gửi.
 * Người dùng chọn "Nhận giọng bằng" một khoá (GĐ 6B): ghi âm, thả thì gửi server ("Đang chuyển chữ…"), chữ chèn một lần, không có chữ tạm.
 */
export function HoldToTalk({ onBegin, onText, onDone, onListening, botId, groupId }: {
  onBegin: () => void; onText: (text: string) => void; onDone: () => void
  /** `transcribing`: đã thả, đang chờ server chuyển chữ (ô soạn vẫn khoá). */
  onListening: (on: boolean, transcribing?: boolean) => void
  botId?: string; groupId?: string
}) {
  const [on, setOn] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const h = useRef<Handle | null>(null)
  const t0 = useRef(0)
  const voice = useVoiceList()
  useEffect(() => () => h.current?.abort(), [])
  useEffect(() => {
    if (note !== MSG.short) return
    const t = setTimeout(() => setNote(null), 3000)
    return () => clearTimeout(t)
  }, [note])
  const server = sttViaServer(voice.data) && canRecord()
  if (!server && !canListen()) return null

  function finish() { h.current = null; setOn(false); onListening(false); onDone() }

  function beginServer() {
    let rec: Recording | null = null
    let state: 'starting' | 'recording' | 'released' | 'aborted' = 'starting'
    const send = async () => {
      if (!rec) return
      onListening(true, true)
      const r = await rec.stop()
      if (h.current !== handle) return
      const text = r && r.blob.size ? await transcribe(r.blob, { lang: loadPrefs().sttLang, seconds: r.ms / 1000, botId, groupId }) : null
      if (h.current !== handle) return
      if (text === null) setNote(MSG.server)
      else if (text.trim()) onText(text.trim())
      else setNote(MSG.nothing)
      finish()
    }
    const handle: Handle = {
      stop: () => { if (state === 'recording') { state = 'released'; void send() } else if (state === 'starting') state = 'released' },
      abort: () => { state = 'aborted'; rec?.abort(); if (h.current === handle) finish() },
    }
    h.current = handle
    startRecording(() => handle.stop()).then((r) => {
      rec = r
      if (state === 'aborted' || h.current !== handle) { r.abort(); return }
      if (state === 'released') { void send(); return }
      state = 'recording'
    }).catch((e: unknown) => {
      if (h.current !== handle) return
      setNote((e as { name?: string })?.name === 'NotAllowedError' ? MSG.denied : MSG.server)
      finish()
    })
  }

  function begin() {
    if (h.current) return
    stopSpeaking(); setNote(null); t0.current = Date.now()
    onBegin(); setOn(true); onListening(true)
    if (server) { beginServer(); return }
    h.current = startListening({
      lang: loadPrefs().sttLang,
      onText: (t) => onText(t),
      onError: (e) => setNote(MSG[e]),
      onEnd: () => finish(),
    })
  }
  function end() {
    const cur = h.current
    if (!cur) return
    if (Date.now() - t0.current < SHORT_MS) { onText(''); setNote(MSG.short); cur.abort() } else cur.stop()
  }
  return (
    <>
      <button type="button" className="icon-btn dict-btn" aria-label="Giữ để nói" title="Giữ để nói" aria-pressed={on}
        onPointerDown={(e) => { if (e.button !== 0) return; e.preventDefault(); e.currentTarget.setPointerCapture?.(e.pointerId); begin() }}
        onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}
        onKeyDown={(e) => { if (e.key === ' ' && !e.repeat) { e.preventDefault(); begin() } }}
        onKeyUp={(e) => { if (e.key === ' ') { e.preventDefault(); end() } }}
        onBlur={end} onContextMenu={(e) => e.preventDefault()}
        onClick={(e) => e.preventDefault()}>
        <Icon name="mic" />
      </button>
      {note && <p className="dict-note" role="status">{note}</p>}
    </>
  )
}
