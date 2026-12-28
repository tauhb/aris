import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { Icon } from '../components/Icon.tsx'
import { canSpeak, fallbackId, hasSpeakableText, onSpeakingChange, speak, speakingId, speakViaServer, stopSpeaking } from '../lib/speech/speak.ts'
import { useVoiceList } from '../lib/speech/useVoice.ts'

export const FALLBACK_NOTE = 'Giọng của bot lỗi, đang đọc bằng giọng trình duyệt'

/**
 * Nút Đọc to ở thanh thao tác tin bot; đang đọc thì thành Dừng đọc. Cả app chỉ đọc một tin một lúc.
 * "Đọc to bằng: Giọng của bot" (GĐ 6B) thì đọc qua server; bot không có giọng thì server báo và đọc bằng trình duyệt.
 */
export function ReadAloudButton({ id, text }: { id: string; text: string }) {
  const speaking = useSyncExternalStore(onSpeakingChange, speakingId, () => null)
  const fell = useSyncExternalStore(onSpeakingChange, fallbackId, () => null)
  const v = useVoiceList()
  useEffect(() => () => { if (speakingId() === id) stopSpeaking() }, [id])
  const has = useMemo(() => hasSpeakableText(text), [text])
  const server = v.data?.pref.readWith === 'bot'
  if ((!canSpeak() && !server) || !has) return null
  const on = speaking === id
  const label = on ? 'Dừng đọc' : 'Đọc to'
  return (
    <>
      <button type="button" className="icon-btn read-aloud" aria-label={label} title={label} aria-pressed={on}
        onClick={() => (on ? stopSpeaking() : server ? speakViaServer(id, text) : speak(id, text))}>
        <Icon name={on ? 'stop' : 'speaker'} />
      </button>
      {on && fell === id && <span className="read-note" role="status">{FALLBACK_NOTE}</span>}
    </>
  )
}
