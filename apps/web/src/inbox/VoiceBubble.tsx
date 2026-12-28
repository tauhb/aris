import '../styles/care.css'
import { useRef, useState } from 'react'
import type { InboxMessageT } from '@aris/contracts'
import { Icon } from '../components/Icon.tsx'

/** 20 cột sóng cố định (trang trí), như bản vẽ N3. */
const BARS = [8, 14, 10, 18, 12, 20, 9, 15, 22, 11, 17, 8, 13, 19, 10, 14, 7, 12, 16, 9]
const mss = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`

/** Bong bóng tin thoại của khách: nghe lại, thời lượng, chữ phiên âm kèm lưu ý, hoặc "Đang nghe…" / "Không nghe được". */
export function VoiceBubble({ m }: { m: InboxMessageT }) {
  const v = m.voice
  const audio = useRef<HTMLAudioElement>(null)
  const [playing, setPlaying] = useState(false)
  const [at, setAt] = useState(0)
  if (!v) return null
  const secs = v.seconds ?? 0
  const lit = playing || at > 0 ? Math.round(BARS.length * at) : Math.round(BARS.length * 0.5)
  const toggle = () => { const a = audio.current; if (!a) return; if (a.paused) void a.play?.(); else a.pause?.() }
  return (
    <div className="care-voice">
      <div className="care-voice-row">
        <button type="button" className="care-play" aria-label="Nghe lại" onClick={toggle}><Icon name={playing ? 'pause' : 'play'} /></button>
        <span className="care-wave" aria-hidden="true">{/* biome-ignore lint/suspicious/noArrayIndexKey: cột sóng cố định, trang trí */}
        {BARS.map((h, i) => <i key={`bar-${i}`} className={i < lit ? 'on' : undefined} style={{ height: h }} />)}</span>
        <span className="care-dur">{mss(secs)}</span>
      </div>
      {m.file && (
        // biome-ignore lint/a11y/useMediaCaption: tin thoại của khách; chữ phiên âm hiện ngay bên dưới
        <audio ref={audio} preload="none" src={`/api/files/${m.file.id}?view=1`} onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => { setPlaying(false); setAt(0) }}
          onTimeUpdate={(e) => { const a = e.currentTarget; if (a.duration) setAt(a.currentTime / a.duration) }} />
      )}
      {v.state === 'done' && (
        <div className="care-voice-text"><span>{v.transcript}</span><small>Phiên âm tự động, có thể sai</small></div>
      )}
      {v.state === 'pending' && <div className="care-voice-state"><i className="care-spin" aria-hidden="true" /><span>Đang nghe…</span></div>}
      {v.state === 'failed' && <div className="care-voice-state warn"><Icon name="warn" /><span>Không nghe được</span></div>}
    </div>
  )
}
