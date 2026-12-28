import { useEffect, useRef, useState, type ButtonHTMLAttributes } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { describeEvent } from '@aris/contracts'
import { type IconName, Icon } from '../components/Icon.tsx'
import { Mascot } from '../components/Mascot.tsx'
import { useRpc } from '../lib/rpc.ts'
import { navigate } from '../lib/route.ts'
import { useWake } from './ComputerCard.tsx'
import { FilesDock } from './FilesDock.tsx'
import { RFB, type RFBInstance } from './rfb.ts'
import { groupHuman } from './replay-model.ts'
import { toScreen, wsUrl } from './streamUrl.ts'
import { TeachBar, TeachPanel } from './TeachPanel.tsx'
import { Terminal } from './Terminal.tsx'

const hhmm = (d: Date) => new Date(d).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', hour12: false })
const mmss = (ms: number) => { const s = Math.max(0, Math.round(ms / 1000)); return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` }

/** Nút thanh trên khung máy: < 768 chỉ còn icon (nhãn ẩn bằng CSS, tên đọc vẫn đủ) để hàng nút không xuống dòng (dọn sót 7A). */
export function BarBtn({ icon, label, className = 'ghost', ...rest }: { icon: IconName; label: string; className?: string } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" className={className} aria-label={label} {...rest}><Icon name={icon} /><span className="pc-bar-l">{label}</span></button>
}

/** Đồng hồ lease: còn bao lâu, và đã tới lúc gợi ý "Thêm 15 phút" chưa (dưới 1 phút). */
export function leaseLeft(expiresAt: Date, now: number) { const left = new Date(expiresAt).getTime() - now; return { left, text: mmss(left), soon: left < 60_000 } }

/** Vùng màn hình khi máy ngủ (GĐ 7A): một câu giữa khối đen thay vì khối trống; chữ như thẻ máy tính trong ngăn bot. */
export function SleepNote({ botName }: { botName: string }) {
  return <p className="pc-sleep"><b>Máy đang ngủ</b><span>Thức khi {botName} cần, hoặc khi bạn mở</span></p>
}

function Screen({ botId, control, pointing, onPoint }: { botId: string; control: boolean; pointing: boolean; onPoint(p: { x: number; y: number; cx: number; cy: number }): void }) {
  const rpc = useRpc()
  const host = useRef<HTMLDivElement>(null)
  const [err, setErr] = useState<string | null>(null)
  useEffect(() => {
    if (!host.current) return
    let rfb: RFBInstance | null = null
    let closed = false
    setErr(null)
    void rpc.computer.session({ botId, kind: 'vnc', mode: control ? 'control' : 'view' }).then((s) => {
      if (closed || !host.current) return
      rfb = new RFB(host.current, wsUrl(s.url), { shared: true })
      rfb.viewOnly = !control
      rfb.scaleViewport = true
      rfb.background = '#080d0c'
      rfb.addEventListener('disconnect', () => { if (!closed) setErr('Mất kết nối màn hình. Đóng rồi mở lại để kết nối lại.') })
    }).catch((e) => setErr((e as Error).message))
    return () => { closed = true; rfb?.disconnect() }
  }, [botId, control, rpc])
  return (
    <div className="pc-frame">
      <div className="pc-vnc" ref={host} />
      {pointing && (
        <button type="button" className="pc-pointlayer" aria-label="Chấm vào điểm muốn chỉ cho bot"
          onClick={(e) => { const r = host.current!.querySelector('canvas')?.getBoundingClientRect() ?? e.currentTarget.getBoundingClientRect(); onPoint({ ...toScreen(e.clientX, e.clientY, r), cx: e.clientX - e.currentTarget.getBoundingClientRect().left, cy: e.clientY - e.currentTarget.getBoundingClientRect().top }) }} />
      )}
      {err && <p className="pc-err" role="alert">{err}</p>}
    </div>
  )
}

/** Màn xem máy (bản vẽ 2C "Xem · Chỉ tay") và takeover ("Điều khiển"). */
export function Viewer({ botId, botName, mascot }: { botId: string; botName: string; mascot: string }) {
  const rpc = useRpc(); const qc = useQueryClient()
  const st = useQuery({ queryKey: ['computer', botId], queryFn: () => rpc.computer.status({ botId }), refetchInterval: 3000 })
  const ev = useQuery({ queryKey: ['computer-events', botId], queryFn: () => rpc.computer.events({ botId, limit: 1000 }), refetchInterval: 2000 })
  const [dock, setDock] = useState<'screen' | 'term' | 'files'>('screen')
  const [pointing, setPointing] = useState(false)
  const [hint, setHint] = useState<{ x: number; y: number; cx: number; cy: number } | null>(null)
  const [note, setNote] = useState('')
  const [back, setBack] = useState('')
  const [now, setNow] = useState(Date.now())
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t) }, [])
  const refresh = () => qc.invalidateQueries({ queryKey: ['computer', botId] })
  const take = useMutation({ mutationFn: () => rpc.computer.take({ botId }), onSuccess: refresh })
  const extend = useMutation({ mutationFn: () => rpc.computer.extend({ botId }), onSuccess: refresh })
  const release = useMutation({ mutationFn: () => rpc.computer.release({ botId, note: back.trim() || undefined }), onSuccess: () => { setBack(''); void refresh() } })
  const wake = useWake(botId)
  const teach = useMutation({ mutationFn: () => rpc.teach.start({ botId }), onSuccess: refresh })
  const sendHint = useMutation({ mutationFn: () => rpc.computer.hint({ botId, x: hint!.x, y: hint!.y, note: note.trim() }), onSuccess: () => { setHint(null); setNote(''); setPointing(false) } })
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === 'Escape') { setHint(null); setPointing(false) } }; window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k) }, [])

  const s = st.data
  const mine = !!s?.lease?.mine
  const lease = s?.lease && mine ? leaseLeft(s.lease.expiresAt, now) : null
  const events = ev.data ?? []
  const startOfLease = mine && s?.lease ? new Date(s.lease.expiresAt).getTime() - 15 * 60_000 : 0
  const humanEvents = events.filter((e) => e.kind === 'human' && new Date(e.createdAt).getTime() >= startOfLease - 1000)
  // Chỉ lỗi của thao tác bấm gần nhất: lỗi cũ không đè lên lần bấm sau.
  const err = [take, extend, release, sendHint, wake, teach].reduce<{ submittedAt: number; error: unknown }>((a, b) => (b.submittedAt > a.submittedAt ? b : a), take).error as Error | null
  // Đang dạy việc: người cầm máy bằng lease loại teach của chính phiên này.
  const teaching = mine && s?.teach?.mine ? s.teach : null
  return (
    <div className={teaching ? 'pc-viewer teaching' : 'pc-viewer'}>
      <header className="pc-bar">
        <button type="button" className="icon-btn" aria-label="Quay lại chat" onClick={() => navigate(`/app/${botId}`)}><Icon name="back" /></button>
        <h1><Mascot id={mascot} size={22} />Máy của {botName}</h1>
        {!teaching && <span className="pc-who">{mine ? `${botName} tạm dừng, chờ bạn trả máy` : s?.lease ? `${s.lease.userName} đang điều khiển` : s?.online ? <><span className="dot" />{botName} đang làm · Bạn đang xem</> : 'Máy đang ngủ · thức khi bot cần'}</span>}
        <div className="pc-bar-end">
          {teaching ? (
            <BarBtn icon="history" label="Xem lại" onClick={() => navigate(`/app/${botId}/replay`)} />
          ) : mine && lease ? (
            <span className="pc-lease"><Icon name="hand" />Bạn đang điều khiển · còn {lease.text}
              {lease.soon && <button type="button" className="ghost" onClick={() => extend.mutate()}>Thêm 15 phút</button>}
              <button type="button" className="pc-lease-btn" disabled={release.isPending} onClick={() => release.mutate()}>Trả lại cho {botName}</button></span>
          ) : (<>
            {s && !s.online && <BarBtn icon="power" label="Đánh thức" disabled={!s.canControl || !s.computerId || wake.isPending} onClick={() => wake.mutate(s.computerId!)} />}
            <BarBtn icon="point" label="Chỉ tay" aria-pressed={pointing} onClick={() => { setPointing(!pointing); setHint(null) }} />
            <BarBtn icon="history" label="Xem lại" onClick={() => navigate(`/app/${botId}/replay`)} />
            {/* Máy ngoài chạy không màn hình nên không dạy việc được. */}
            {s && !s.external && <BarBtn icon="teach" label="Dạy việc" className="ghost pc-bar-teach" disabled={!s.canControl || !!s.lease || teach.isPending} title={!s.canControl ? 'Cần quyền quản trị space' : undefined} onClick={() => teach.mutate()} />}
            <BarBtn icon="hand" label="Điều khiển" className="btn-primary" disabled={!s?.canControl || !!s?.lease || take.isPending} title={!s?.canControl ? 'Cần quyền quản trị space' : undefined} onClick={() => take.mutate()} />
          </>)}
        </div>
      </header>
      {teaching && s?.lease && <TeachBar sessionId={teaching.sessionId} botName={botName} expiresAt={s.lease.expiresAt} onStopped={() => navigate(`/app/${botId}`)} />}
      {s && !s.online && !s.canControl && !teaching && !(mine && lease) && <p className="pc-wake-note">Chỉ chủ bot hoặc quản trị space đánh thức được máy. {botName} tự thức khi cần.</p>}
      {/* Lỗi nằm ngoài nhật ký bên: nhật ký ẩn ở ≤820px và không có lúc đang dạy. */}
      {err && <p className="form-error pc-bar-err" role="alert">{err.message}</p>}
      <div className="pc-body">
        <div className="pc-stage">
          {dock === 'screen' && (
            <div className="pc-screenwrap">
              <Screen botId={botId} control={mine} pointing={pointing && !mine} onPoint={(p) => setHint(p)} />
              {s && !s.online && <SleepNote botName={botName} />}
              {hint && (
                <div className="pc-hint" style={{ left: hint.cx, top: hint.cy }}>
                  <span className="pc-ring" />
                  <form className="pc-note" onSubmit={(e) => { e.preventDefault(); if (note.trim()) sendHint.mutate() }}>
                    <b>Chỉ cho {botName}</b>
                    <label htmlFor="pc-note" className="visually-hidden">Ghi chú cho {botName}</label>
                    <textarea id="pc-note" ref={(el) => el?.focus()} rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Bấm nút này, số dân ở đây…" />
                    <div className="pc-acts"><button type="submit" className="btn-primary" disabled={!note.trim() || sendHint.isPending}>Gửi cho {botName}</button><button type="button" className="ghost" onClick={() => setHint(null)}>Huỷ</button></div>
                  </form>
                </div>
              )}
            </div>
          )}
          {dock === 'term' && <Terminal botId={botId} control={mine} />}
          {dock === 'files' && <FilesDock botId={botId} />}
        </div>
        {teaching ? <TeachPanel sessionId={teaching.sessionId} botName={botName} /> : <aside className="pc-log" aria-labelledby="pc-log-h">
          {mine ? (<>
            <h2 id="pc-log-h">Khi trả máy</h2>
            <div className="pc-back">
              <p>{botName} nhận lại máy và được báo bạn đã làm gì, để làm tiếp từ đó.</p>
              <label htmlFor="pc-back">Nhắn kèm cho {botName}</label>
              <textarea id="pc-back" rows={4} value={back} onChange={(e) => setBack(e.target.value)} placeholder="Anh nhập mã rồi, em làm tiếp nhé." />
            </div>
            <h2>Bạn vừa làm</h2>
            <ol className="pc-events">{humanEvents.map((e) => <li key={e.id}><time>{hhmm(e.createdAt)}</time><p><b>{describeEvent(e.kind, e.data).title}</b><span>{e.frameFileId ? 'Ảnh mốc lưu vào phiên' : describeEvent(e.kind, e.data).detail || 'Phím bạn gõ không bị ghi lại'}</span></p></li>)}</ol>
          </>) : (<>
            <h2 id="pc-log-h">{botName} đang làm gì</h2>
            <ol className="pc-events">{groupHuman(events).slice(-12).map((e, i, a) => {
              const d = describeEvent(e.kind, e.data)
              return <li key={e.id} aria-current={i === a.length - 1 ? 'step' : undefined}><time>{hhmm(e.createdAt)}</time><p><b>{d.title}</b><span>{e.frames ? `${e.frames} ảnh mốc, không ghi phím` : d.detail}</span></p></li>
            })}</ol>
            {events.length === 0 && <p className="pc-muted">{botName} chưa làm gì trên máy hôm nay.</p>}
          </>)}
        </aside>}
      </div>
      <nav className="pc-dock" aria-label="Ngăn dưới">
        {([['screen', 'Màn hình'], ['term', 'Terminal'], ['files', 'Tệp']] as const).map(([k, l]) => (
          <button type="button" key={k} aria-pressed={dock === k} onClick={() => setDock(k)}>{l}</button>
        ))}
        <span className="pc-stat">{teaching ? 'Đang ghi thao tác ở mức phần tử · ô bí mật không ghi giá trị' : mine ? 'Bàn phím và chuột của bạn đang đi vào máy' : '1024×640'}</span>
      </nav>
    </div>
  )
}
