import { useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { describeEvent } from '@aris/contracts'
import { Icon } from '../components/Icon.tsx'
import { Mascot } from '../components/Mascot.tsx'
import { useRpc } from '../lib/rpc.ts'
import { navigate } from '../lib/route.ts'
import { frameAt, groupHuman, splitSessions, stepDelay, tilesOf } from './replay-model.ts'

const hhmm = (d: Date) => new Date(d).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', hour12: false })

/** Xem lại phiên làm việc của bot trên máy (bản vẽ 2C "Xem lại phiên"). */
export function Replay({ botId, botName, mascot }: { botId: string; botName: string; mascot: string }) {
  const rpc = useRpc()
  const ev = useQuery({ queryKey: ['computer-events', botId, 'all'], queryFn: () => rpc.computer.events({ botId, limit: 1000 }) })
  const sessions = useMemo(() => splitSessions(ev.data ?? []), [ev.data])
  const [si, setSi] = useState<number | null>(null)
  const session = sessions[si ?? sessions.length - 1] ?? []
  const [cur, setCur] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [speed, setSpeed] = useState<1 | 4 | 'frames'>(4)
  const steps = speed === 'frames' ? session.filter((e) => e.frameFileId) : session
  const idx = Math.min(cur, Math.max(0, steps.length - 1))
  const current = steps[idx]
  useEffect(() => {
    if (!playing || !current) return
    const next = steps[idx + 1]
    if (!next) { setPlaying(false); return }
    const t = setTimeout(() => setCur(idx + 1), stepDelay(current, next, speed))
    return () => clearTimeout(t)
  }, [playing, idx, current, steps, speed])
  const frame = current ? frameAt(session, current.seq) : null
  const tiles = tilesOf(session)
  const pick = (seq: number) => { setPlaying(false); setCur(Math.max(0, steps.findIndex((e) => e.seq >= seq))) }
  const detail = current ? describeEvent(current.kind, current.data) : null
  const span = session.length ? `${hhmm(session[0].createdAt)}–${hhmm(session.at(-1)!.createdAt)}` : ''
  return (
    <div className="pc-viewer pc-replay">
      <header className="pc-bar">
        <button type="button" className="icon-btn" aria-label="Quay lại chat" onClick={() => navigate(`/app/${botId}`)}><Icon name="back" /></button>
        <h1><Mascot id={mascot} size={22} />Xem lại phiên của {botName}</h1>
        <span className="pc-who">{session.length ? `${new Date(session[0].createdAt).toLocaleDateString('vi-VN')} ${span} · ${session.length} thao tác · ${session.filter((e) => e.frameFileId).length} ảnh mốc` : ''}</span>
        <div className="pc-bar-end">
          {sessions.length > 1 && (
            <select aria-label="Chọn phiên" value={si ?? sessions.length - 1} onChange={(e) => { setSi(Number(e.target.value)); setCur(0); setPlaying(false) }}>
              {sessions.map((s, i) => <option key={s[0].id} value={i}>{new Date(s[0].createdAt).toLocaleDateString('vi-VN')} {hhmm(s[0].createdAt)}–{hhmm(s.at(-1)!.createdAt)}</option>)}
            </select>
          )}
          <button type="button" className="ghost pc-bar-teach" disabled title="Có ở bản dạy việc">Dạy thành việc mẫu</button>
        </div>
      </header>
      {session.length === 0 ? <p className="pc-muted pc-empty-replay">{ev.isPending ? 'Đang tải…' : `${botName} chưa làm gì trên máy.`}</p> : (<>
        <div className="pc-body">
          <div className="pc-stage"><div className="pc-frame">{frame ? <img src={`/api/files/${frame}`} alt={current ? `Ảnh mốc lúc ${hhmm(current.createdAt)}` : ''} /> : <span className="pc-muted">Chưa có ảnh mốc</span>}</div></div>
          <aside className="pc-log" aria-labelledby="rp-h">
            <h2 id="rp-h">Thao tác</h2>
            <ol className="pc-events">{groupHuman(session).map((e) => {
              const d = describeEvent(e.kind, e.data)
              return <li key={e.id} aria-current={current?.seq === e.seq ? 'step' : undefined}><button type="button" onClick={() => pick(e.seq)}><time>{hhmm(e.createdAt)}</time><p><b>{d.title}</b><span>{e.frames ? `${e.frames} ảnh mốc, không ghi phím` : d.detail}</span></p></button></li>
            })}</ol>
            {detail && current && (
              <div className="pc-detail"><b>{hhmm(current.createdAt)} · {detail.title}</b>
                <pre>{JSON.stringify((current.data as { args?: unknown })?.args ?? current.data, null, 2)}</pre></div>
            )}
          </aside>
        </div>
        <div className="pc-scrub">
          <button type="button" className="pc-play" aria-label={playing ? 'Tạm dừng' : 'Phát lại'} onClick={() => { if (!playing && idx >= steps.length - 1) setCur(0); setPlaying(!playing) }}><Icon name={playing ? 'pause' : 'play'} /></button>
          <div className="pc-strip">{tiles.map((t) => t.kind === 'frame'
            ? <button type="button" key={t.ev.id} aria-label={`Ảnh lúc ${hhmm(t.ev.createdAt)}`} aria-current={frame === t.ev.frameFileId ? 'true' : undefined} onClick={() => pick(t.ev.seq)}><img src={`/api/files/${t.ev.frameFileId}`} alt="" /></button>
            : <button type="button" key={t.from.id} className="gap" onClick={() => pick(t.from.seq)}>{t.minutes} phút người</button>)}</div>
          <fieldset className="pc-speed" aria-label="Tốc độ">
            {([[1, '1×'], [4, '4×'], ['frames', 'Chỉ ảnh mốc']] as const).map(([k, l]) => <button type="button" key={String(k)} aria-pressed={speed === k} onClick={() => { setSpeed(k); setCur(0); setPlaying(false) }}>{l}</button>)}
          </fieldset>
        </div>
      </>)}
    </div>
  )
}
