import { useEffect, useRef } from 'react'

/**
 * Đánh dấu đã đọc luồng đang mở (bot hay nhóm) tới tin cuối `maxSeq`, khi có tin mới và tab đang hiển thị;
 * tab ẩn lúc tin tới thì đánh dấu khi tab hiện lại. Mốc đã gửi gắn với `key`: đổi luồng thì mốc về 0,
 * seq của luồng này không bao giờ dùng cho luồng khác.
 */
export function useMarkRead(key: string | null, maxSeq: number, mark: (key: string, seq: number) => Promise<unknown>) {
  const sent = useRef<{ key: string | null; seq: number }>({ key: null, seq: 0 })
  const markRef = useRef(mark)
  markRef.current = mark
  useEffect(() => {
    const tryMark = () => {
      if (!key || document.visibilityState !== 'visible') return
      if (sent.current.key !== key) sent.current = { key, seq: 0 }
      if (maxSeq <= sent.current.seq) return
      sent.current.seq = maxSeq
      void markRef.current(key, maxSeq)
    }
    tryMark()
    document.addEventListener('visibilitychange', tryMark)
    return () => document.removeEventListener('visibilitychange', tryMark)
  }, [key, maxSeq])
}
