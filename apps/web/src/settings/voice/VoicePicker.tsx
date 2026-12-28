import { useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { Icon } from '../../components/Icon.tsx'
import { useRpc } from '../../lib/rpc.ts'
import { stopSpeaking } from '../../lib/speech/speak.ts'
import { useDialogTrap } from '../../lib/useDialogTrap.ts'
import { voiceSub } from '../../lib/speech/voiceLabel.ts'
import { apiErrText } from '../ApiKeyDialog.tsx'

const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd').toLowerCase()

/**
 * Bước "Chọn giọng" (bản vẽ chon-giong-*): giọng của một khoá, giọng của tài khoản và tiếng Việt lên đầu, mỗi giọng nghe thử được.
 * "Dùng giọng này" đặt giọng mặc định của khoá (khoá công ty: giọng mặc định của công ty; khoá riêng: bot ở space cá nhân).
 */
export function VoicePicker({ credentialId, onBack, onClose, onDone }: { credentialId: string; onBack?(): void; onClose(): void; onDone(): void }) {
  const rpc = useRpc()
  const q = useQuery({ queryKey: ['voice', 'key', credentialId], queryFn: () => rpc.voice.keyVoices({ credentialId }) })
  const [picked, setPicked] = useState<string | null>(null)
  const [find, setFind] = useState('')
  const [playing, setPlaying] = useState<string | null>(null)
  const audio = useRef<HTMLAudioElement | null>(null)
  const findRef = useRef<HTMLInputElement>(null)
  // Mở bước này (kể cả sau khi lưu khoá, nút cũ đã mất): focus vào ô tìm giọng.
  useEffect(() => { findRef.current?.focus() }, [])
  const voices = q.data?.voices ?? []
  const has = (id: string | null | undefined) => !!id && voices.some((v) => v.id === id)
  const chosen = has(picked) ? picked : has(q.data?.current) ? q.data!.current : voices[0]?.id ?? null
  const shown = useMemo(() => { const f = fold(find.trim()); return f ? voices.filter((v) => fold(v.name).includes(f)) : voices }, [voices, find])
  const save = useMutation({ mutationFn: (voiceId: string) => rpc.voice.setDefault({ credentialId, voiceId }), onSuccess: () => onDone() })
  const stop = () => { audio.current?.pause(); audio.current = null; setPlaying(null) }
  // biome-ignore lint/correctness/useExhaustiveDependencies: chỉ dừng nghe thử khi đóng; stop chỉ đụng ref và setState
  useEffect(() => stop, [])
  const play = (voiceId: string) => {
    if (playing === voiceId) { stop(); return }
    stop(); stopSpeaking()
    const a = new Audio(`/api/voice/preview?credentialId=${encodeURIComponent(credentialId)}&voiceId=${encodeURIComponent(voiceId)}`)
    a.onended = () => { if (audio.current === a) stop() }
    a.onerror = () => { if (audio.current === a) stop() }
    audio.current = a; setPlaying(voiceId)
    void a.play().catch(() => { if (audio.current === a) stop() })
  }
  const sub = (v: (typeof voices)[number]) => voiceSub(v)
  return (
    <>
      <div className="ng-head voice-pick-head">
        {onBack && <button type="button" className="icon-btn" aria-label="Quay lại" onClick={onBack}><Icon name="back" /></button>}
        <h2 id="vpick-h">Chọn giọng</h2>
        <button type="button" className="icon-btn" aria-label="Đóng" disabled={save.isPending} onClick={onClose}><Icon name="x" /></button>
      </div>
      <label className="voice-find"><Icon name="search" /><span className="visually-hidden">Tìm giọng</span>
        <input ref={findRef} type="search" value={find} placeholder="Tìm giọng" autoComplete="off" onChange={(e) => setFind(e.target.value)} />
      </label>
      {q.isError && <p className="form-error" role="alert">{apiErrText(q.error)}</p>}
      <ul className="voice-pick" aria-label="Giọng" aria-busy={q.isPending}>
        {shown.map((v) => (
          <li key={v.id} className={v.id === chosen ? 'on' : undefined}>
            <button type="button" className="pick" aria-pressed={v.id === chosen} onClick={() => setPicked(v.id)}>
              {v.id === chosen ? <Icon name="check" /> : <span className="gap" />}
              <span className="t"><b>{v.name}</b>{sub(v) && <small>{sub(v)}</small>}</span>
            </button>
            <button type="button" className="icon-btn voice-try" aria-label={`Nghe thử ${v.name}`} aria-pressed={playing === v.id} onClick={() => play(v.id)}><Icon name="speaker" /></button>
          </li>
        ))}
        {q.isPending && <li className="none">Đang tải…</li>}
        {q.isSuccess && !shown.length && <li className="none">Không có giọng nào khớp.</li>}
      </ul>
      {save.isError && <p className="form-error" role="alert">{apiErrText(save.error)}</p>}
      <div className="kn-end voice-pick-end">
        <button type="button" className="kn-btn" disabled={save.isPending} onClick={onClose}>Để sau</button>
        <button type="button" className="kn-btn primary" disabled={!chosen || save.isPending} onClick={() => { if (chosen) save.mutate(chosen) }}>{save.isPending ? 'Đang lưu…' : 'Dùng giọng này'}</button>
      </div>
    </>
  )
}

/** Hộp "Chọn giọng" mở từ nút Đổi/Chọn ở Cài đặt → Voice. */
export function VoicePickerDialog({ credentialId, onClose, onDone }: { credentialId: string; onClose(): void; onDone(): void }) {
  const boxRef = useRef<HTMLDivElement>(null)
  const { requestClose } = useDialogTrap(boxRef, { onClose })
  return (
    <div className="ng-overlay voice-sheet" onPointerDown={(e) => { if (e.target === e.currentTarget) requestClose() }}>
      <div ref={boxRef} className="ng kn-dlg voice-add" role="dialog" aria-modal="true" aria-labelledby="vpick-h">
        <VoicePicker credentialId={credentialId} onClose={onClose} onDone={() => { onDone(); onClose() }} />
      </div>
    </div>
  )
}
