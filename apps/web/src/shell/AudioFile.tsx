import { useEffect, useRef, useState } from 'react'
import { Icon } from '../components/Icon.tsx'
import { stopSpeaking } from '../lib/speech/speak.ts'

export const isAudio = (mime: string) => /^audio\/[a-z0-9.+-]+$/i.test(mime)
const mmss = (s: number) => (Number.isFinite(s) && s > 0 ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}` : '0:00')

/** Thẻ tệp âm thanh trong chat (GĐ 6B): phát/tạm dừng, tên, thanh tiến độ, thời lượng, tải về. Một thẻ phát một lúc. */
export function AudioFile({ fileId, name }: { fileId: string; name: string }) {
  const url = `/api/files/${fileId}`
  const a = useRef<HTMLAudioElement>(null)
  const [playing, setPlaying] = useState(false)
  const [dur, setDur] = useState(0)
  const [at, setAt] = useState(0)
  useEffect(() => {
    const el = a.current
    if (!el) return
    // Thẻ khác bắt đầu phát thì thẻ này dừng.
    const other = (e: Event) => { if (e.target !== el) el.pause() }
    document.addEventListener('play', other, true)
    return () => document.removeEventListener('play', other, true)
  }, [])
  const toggle = () => {
    const el = a.current
    if (!el) return
    if (el.paused) { stopSpeaking(); void el.play().catch(() => setPlaying(false)) } else el.pause()
  }
  return (
    <div className="audio-file">
      {/* biome-ignore lint/a11y/useMediaCaption: tệp giọng nói do bot tạo từ chữ; không có phụ đề riêng */}
      <audio ref={a} src={`${url}?view=1`} preload="metadata"
        onLoadedMetadata={(e) => setDur(e.currentTarget.duration)} onTimeUpdate={(e) => setAt(e.currentTarget.currentTime)}
        onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => { setPlaying(false); setAt(0) }} />
      <button type="button" className="audio-play" aria-label={playing ? `Tạm dừng ${name}` : `Phát ${name}`} onClick={toggle}><Icon name={playing ? 'pause' : 'play'} /></button>
      <div className="audio-mid">
        <span className="audio-name" title={name}>{name}</span>
        <span className="audio-bar"><span className="audio-track"><span style={{ width: dur ? `${Math.min(100, (at / dur) * 100)}%` : '0%' }} /></span><span className="audio-time">{mmss(playing || at ? at : dur)}</span></span>
      </div>
      <a className="icon-btn" href={url} download={name} aria-label={`Tải ${name}`}><Icon name="download" /></a>
    </div>
  )
}
