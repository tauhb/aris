import { useEffect, useRef, type ReactNode } from 'react'
import { useDialogTrap } from '../lib/useDialogTrap.ts'

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled])'

/**
 * Tấm trượt từ đáy màn hình trên điện thoại (NC18, bản vẽ 9): tay kéo, tiêu đề, nội dung.
 * Bấm nền mờ hoặc Esc thì đóng; Tab đi vòng trong tấm, đóng thì trả focus về nút đã mở.
 * `dialog={false}` khi nội dung đã tự có vai trò hộp thoại (bảng Lọc, Sắp xếp).
 */
export function BottomSheet({ title, onClose, dialog = true, children }: { title: string; onClose(): void; dialog?: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const { requestClose } = useDialogTrap(ref, { onClose })
  useEffect(() => { ref.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus() }, [])
  return (
    <div className="tb-sheet-wrap">
      <div className="tb-sheet-back" aria-hidden="true" onClick={requestClose} />
      <div className="tb-sheet" ref={ref} {...(dialog ? { role: 'dialog', 'aria-modal': true, 'aria-label': title } : {})}>
        <span className="tb-sheet-handle" aria-hidden="true" />
        <h2 className="tb-sheet-title">{title}</h2>
        {children}
      </div>
    </div>
  )
}
