// NC17: vòng đồng hồ ngữ cảnh cạnh ô nhập chat riêng và dòng báo khi gần đầy. Bám bản vẽ NC17 (màn 1, 3, 4).
import { useEffect, useRef, useState } from 'react'
import type { ContextGauge as Gauge } from '@aris/contracts'

const C = 56.55
const nf = new Intl.NumberFormat('vi-VN')
const pctOf = (g: Gauge) => Math.round((g.usedTokens / g.window) * 100)
const hhmm = (iso: string) => { const d = new Date(iso); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` }

export function ContextGauge({ gauge, onNewSession, busy }: { gauge: Gauge | null; sessionStartedAt: string | null; onNewSession(): void; busy: boolean }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const off = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false) }
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', off); document.addEventListener('keydown', esc)
    return () => { document.removeEventListener('mousedown', off); document.removeEventListener('keydown', esc) }
  }, [open])
  const p = gauge ? pctOf(gauge) : 0
  const label = gauge ? `Ngữ cảnh phiên: đã dùng ${p}%${gauge.level === 'full' ? ', gần đầy' : ''}` : 'Ngữ cảnh phiên'
  return (
    <div className="cg" ref={box} data-level={gauge?.level ?? 'none'}>
      <button type="button" className="cg-btn" aria-label={label} aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="12" r="9" className="cg-track" />
          {gauge && <circle cx="12" cy="12" r="9" className="cg-fill" strokeDasharray={`${(C * Math.min(p, 100)) / 100} ${C}`} transform="rotate(-90 12 12)" />}
        </svg>
        {gauge && <span className="cg-pct">{p}%</span>}
      </button>
      {open && (
        <div role="dialog" aria-label="Ngữ cảnh phiên" className="cg-pop">
          <div className="cg-head"><b>Ngữ cảnh phiên</b>{gauge && <span className="cg-num">{p}%</span>}</div>
          {gauge ? <>
            <div className="cg-bar"><div style={{ width: `${Math.min(p, 100)}%` }} /></div>
            <p>Đã dùng {nf.format(gauge.usedTokens)} / {nf.format(gauge.window)} token ngữ cảnh · phiên bắt đầu {hhmm(gauge.sessionStartedAt)}.</p>
            {gauge.level !== 'ok' && <p>Tin sau sẽ tự sang phiên mới.</p>}
          </> : <p>Phiên này chưa có lượt nào.</p>}
          <button type="button" className="btn-primary cg-new" disabled={busy} onClick={() => { setOpen(false); onNewSession() }}>Phiên mới</button>
        </div>
      )}
    </div>
  )
}

export function GaugeNotice({ gauge }: { gauge: Gauge | null }) {
  if (gauge?.level !== 'full') return null
  return <p className="cg-notice" role="status">Ngữ cảnh phiên đã dùng {pctOf(gauge)}%. Tin sau sẽ tự sang phiên mới, kèm ghi chú bàn giao.</p>
}
