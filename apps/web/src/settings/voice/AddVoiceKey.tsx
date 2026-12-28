import { type FormEvent, useEffect, useRef, useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { Icon } from '../../components/Icon.tsx'
import { useRpc } from '../../lib/rpc.ts'
import { useDialogTrap } from '../../lib/useDialogTrap.ts'
import { apiErrText } from '../ApiKeyDialog.tsx'
import { VoicePicker } from './VoicePicker.tsx'
import { VOICE_KIND_LABEL, VOICE_KINDS, VoiceLogo, type VoiceKind } from './VoiceLogo.tsx'

const SUB: Record<VoiceKind, string> = {
  openai: 'Đọc và nhận giọng', elevenlabs: 'Đọc và nhận giọng', fpt: 'Giọng Việt theo vùng miền, chỉ đọc', openai_compat: 'Server riêng có API giọng như OpenAI',
}

/** Hộp "Thêm provider": chọn hãng, dán khoá, kiểm khoá ở server rồi mới lưu. Khoá chỉ đi một chiều, không đọc lại. */
export function AddVoiceKey({ onClose, onSaved }: { onClose(): void; onSaved(): void }) {
  const rpc = useRpc()
  const [kind, setKind] = useState<VoiceKind>('openai')
  const [apiKey, setApiKey] = useState('')
  const [baseUrl, setBaseUrl] = useState('')
  const [voices, setVoices] = useState('')
  const [listen, setListen] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [saved, setSaved] = useState<string | null>(null)
  const save = useMutation({
    mutationFn: () => rpc.voice.connect({
      kind, apiKey: apiKey.trim(), canSpeak: true,
      canListen: kind === 'fpt' ? false : kind === 'openai_compat' ? listen : true,
      ...(kind === 'openai_compat' ? { baseUrl: baseUrl.trim(), voices: voices.split(',').map((v) => v.trim()).filter(Boolean) } : {}),
    }),
    // Khoá đọc được thì sang bước 2 Chọn giọng ngay trong hộp này.
    onSuccess: (k) => { onSaved(); if (k.canSpeak && k.canSetDefault) setSaved(k.id); else onClose() },
    onError: (e) => setErr(apiErrText(e)),
  })
  const boxRef = useRef<HTMLDivElement>(null)
  const { requestClose } = useDialogTrap(boxRef, { onClose, busy: save.isPending })
  useEffect(() => { boxRef.current?.querySelector<HTMLInputElement>('input[type="radio"]:checked')?.focus() }, [])
  const ready = !!apiKey.trim() && (kind !== 'openai_compat' || !!baseUrl.trim())
  const submit = (e: FormEvent) => { e.preventDefault(); if (ready && !save.isPending) { setErr(null); save.mutate() } }
  return (
    <div className="ng-overlay voice-sheet" onPointerDown={(e) => { if (e.target === e.currentTarget) requestClose() }}>
      <div ref={boxRef} className="ng kn-dlg voice-add" role="dialog" aria-modal="true" aria-labelledby={saved ? 'vpick-h' : 'vadd-h'}>
        {saved ? (
          <VoicePicker credentialId={saved} onClose={onClose} onDone={() => { onSaved(); onClose() }}
            onBack={() => { setSaved(null); setApiKey(''); setBaseUrl(''); setVoices('') }} />
        ) : (<>
        <div className="ng-head"><h2 id="vadd-h">Thêm provider</h2><button type="button" className="icon-btn" aria-label="Đóng" disabled={save.isPending} onClick={onClose}><Icon name="x" /></button></div>
        <form className="kn-form" onSubmit={submit}>
          <fieldset className="voice-kinds" aria-label="Hãng giọng">
            {VOICE_KINDS.map((k) => (
              <label key={k} className={k === kind ? 'on' : undefined}>
                <VoiceLogo kind={k} />
                <span className="t"><b>{VOICE_KIND_LABEL[k]}</b><small>{SUB[k]}</small></span>
                <input type="radio" name="voice-kind" value={k} checked={k === kind} disabled={save.isPending} onChange={() => { setKind(k); setErr(null) }} />
              </label>
            ))}
          </fieldset>
          {kind === 'openai_compat' && (
            <>
              <div className="field"><label htmlFor="vadd-url">Địa chỉ server</label><input id="vadd-url" type="url" placeholder="https://" value={baseUrl} autoComplete="off" onChange={(e) => { setBaseUrl(e.target.value); setErr(null) }} /></div>
              <div className="field"><label htmlFor="vadd-voices">Tên giọng</label><input id="vadd-voices" value={voices} placeholder="Nếu server không tự trả, cách nhau bằng dấu phẩy" autoComplete="off" onChange={(e) => setVoices(e.target.value)} /></div>
              <label className="voice-check"><input type="checkbox" checked={listen} onChange={(e) => setListen(e.target.checked)} />Dùng để nhận giọng</label>
            </>
          )}
          <div className="field"><label htmlFor="vadd-key">Khoá API</label><input id="vadd-key" type="password" value={apiKey} autoComplete="off" onChange={(e) => { setApiKey(e.target.value); setErr(null) }} /></div>
          {err && <p className="form-error" role="alert">{err}</p>}
          <div className="kn-end">
            <button type="submit" className="kn-btn primary" disabled={!ready || save.isPending}>{save.isPending ? 'Đang kiểm…' : 'Kiểm và lưu'}</button>
          </div>
        </form>
        </>)}
      </div>
    </div>
  )
}
