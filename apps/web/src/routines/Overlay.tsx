import { type ReactNode, useEffect } from 'react'
import { createPortal } from 'react-dom'

/** Lớp phủ cuộn được, gắn vào body để không bị ngăn bot cắt trên điện thoại. */
export function Overlay({ onClose, children }: { onClose(): void; children: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return createPortal(<div className="rt-overlay">{children}</div>, document.body)
}
