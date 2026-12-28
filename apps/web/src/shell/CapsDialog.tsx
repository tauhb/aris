import { type ReactNode, useEffect, useRef } from 'react'
import { Icon } from '../components/Icon.tsx'
import { Mascot } from '../components/Mascot.tsx'
import { useDialogTrap } from '../lib/useDialogTrap.ts'
import '../styles/bot-caps.css'

/** Khung hộp của ngăn bot (Gán skill, Gán kết nối, Xem danh sách): giữa màn, điện thoại là tấm trượt từ dưới. */
export function CapsDialog({ title, sub, mascot, busy, onClose, foot, children }: {
  title: string; sub?: string; mascot?: string; busy?: boolean; onClose(): void; foot?: ReactNode; children: ReactNode
}) {
  const boxRef = useRef<HTMLDivElement>(null)
  const { requestClose } = useDialogTrap(boxRef, { onClose, busy })
  useEffect(() => { boxRef.current?.querySelector<HTMLElement>('input[type="search"], input, button')?.focus() }, [])
  return (
    <div className="ng-overlay bc-overlay" onPointerDown={(e) => { if (e.target === e.currentTarget) requestClose() }}>
      <div ref={boxRef} className="ng bc-dlg sheet" role="dialog" aria-modal="true" aria-label={title}>
        <div className="bc-head">
          {mascot && <Mascot id={mascot} size={28} />}
          <div className="bc-head-t"><h2>{title}</h2>{sub && <p>{sub}</p>}</div>
          <button type="button" className="icon-btn" aria-label="Đóng" disabled={busy} onClick={onClose}><Icon name="x" /></button>
        </div>
        <div className="bc-body">{children}</div>
        {foot && <div className="bc-foot">{foot}</div>}
      </div>
    </div>
  )
}
