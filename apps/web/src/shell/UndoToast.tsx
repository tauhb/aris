import { useEffect, useRef } from 'react'

/** Thông báo ngắn ở cuối sidebar, tự ẩn sau `ms`. Có `onUndo` thì có nút Hoàn tác; bấm thì gọi onUndo rồi đóng. */
export function UndoToast({ text, onUndo, onDone, ms = 8000 }: { text: string; onUndo?: () => void; onDone: () => void; ms?: number }) {
  // Giữ hàm mới nhất mà không đặt lại hẹn giờ mỗi lần vẽ.
  const done = useRef(onDone)
  done.current = onDone
  useEffect(() => { const t = setTimeout(() => done.current(), ms); return () => clearTimeout(t) }, [ms])
  return (
    <div className="undo-toast" role="status">
      <span>{text}</span>
      {onUndo && <button type="button" className="btn-text" onClick={() => { onUndo(); onDone() }}>Hoàn tác</button>}
    </div>
  )
}
