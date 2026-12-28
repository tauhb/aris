import { useEffect, useId, useState } from 'react'
import { Icon } from '../components/Icon.tsx'
import { canListen } from '../lib/speech/listen.ts'
import { autoVoice, loadPrefs, RATES, savePrefs, sortVoices, type SttLang, type VoicePrefs } from '../lib/speech/prefs.ts'
import { canSpeak, speak, speakingId, stopSpeaking } from '../lib/speech/speak.ts'

const SAMPLE = 'Xin chào, đây là giọng đọc của aris.'
const fmtRate = (r: number) => `${String(r).replace('.', ',')}×`

/** Cài đặt → Voice → Giọng trình duyệt: lưu trên máy này (giọng mỗi máy mỗi khác). */
export function VoiceSettings() {
  const id = useId()
  const speakOk = canSpeak()
  const listenOk = canListen()
  const [p, setP] = useState<VoicePrefs>(loadPrefs)
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>(() => (speakOk ? window.speechSynthesis.getVoices() : []))
  useEffect(() => {
    if (!speakOk) return
    const s = window.speechSynthesis
    const f = () => setVoices(s.getVoices())
    s.addEventListener('voiceschanged', f)
    return () => s.removeEventListener('voiceschanged', f)
  }, [speakOk])
  useEffect(() => () => { if (speakingId() === 'voice-preview') stopSpeaking() }, [])
  if (!speakOk && !listenOk) return null
  const set = (patch: Partial<VoicePrefs>) => { const n = { ...p, ...patch }; setP(n); savePrefs(n) }
  const auto = autoVoice(voices)
  const chosen = p.voiceURI && voices.some((v) => v.voiceURI === p.voiceURI) ? p.voiceURI : ''
  return (
    <div className="block voice-set">
      <b>Giọng trình duyệt</b>
      {speakOk && (
        <>
          <div className="voice-row"><label htmlFor={`${id}-v`}>Giọng</label>
            <select id={`${id}-v`} value={chosen} onChange={(e) => set({ voiceURI: e.target.value || null })}>
              <option value="">{auto ? `Tự chọn · ${auto.name}` : 'Tự chọn'}</option>
              {sortVoices(voices).map((v) => <option key={v.voiceURI} value={v.voiceURI}>{v.name} · {v.lang}</option>)}
            </select>
          </div>
          <div className="voice-row"><label htmlFor={`${id}-r`}>Tốc độ</label>
            <select id={`${id}-r`} value={String(p.rate)} onChange={(e) => set({ rate: Number(e.target.value) })}>
              {RATES.map((r) => <option key={r} value={String(r)}>{fmtRate(r)}</option>)}
            </select>
          </div>
        </>
      )}
      {listenOk && (
        <div className="voice-row"><label htmlFor={`${id}-l`}>Ngôn ngữ khi nói</label>
          <select id={`${id}-l`} value={p.sttLang} onChange={(e) => set({ sttLang: e.target.value as SttLang })}>
            <option value="vi-VN">Tiếng Việt</option>
            <option value="en-US">English</option>
          </select>
        </div>
      )}
      <div className="voice-foot">
        <p>Lưu trên máy này.{listenOk && ' Khi nói, trình duyệt gửi âm thanh tới dịch vụ nhận giọng của nó.'}</p>
        {speakOk && <button type="button" className="ghost" onClick={() => speak('voice-preview', SAMPLE, p)}><Icon name="speaker" />Nghe thử</button>}
      </div>
    </div>
  )
}
