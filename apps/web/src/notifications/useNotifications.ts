import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import { useRpc } from '../lib/rpc.ts'

export const badgeText = (n: number) => (n > 9 ? '9+' : String(n))
export const UNREAD_KEY = ['notifications-unread'] as const
export const LIST_KEY = ['notifications-list'] as const

/** Số chưa đọc và thông báo nghiêm trọng đang mở (chỉ truy vấn; vòng watch nằm ở useNotificationWatch). */
export function useNotifications() {
  const rpc = useRpc()
  // NOTIFY không phát lại: thông báo đến giữa hai lần watch có thể sót, nên hỏi lại mỗi phút.
  const q = useQuery({ queryKey: UNREAD_KEY, queryFn: () => rpc.notifications.unread({}), refetchInterval: 60_000 })
  return { count: q.data?.count ?? 0, critical: q.data?.critical ?? [] }
}

/** Một vòng watch cho cả tab (gắn đúng một lần ở Shell): có thông báo mới thì làm tươi số chưa đọc và danh sách. */
export function useNotificationWatch() {
  const rpc = useRpc()
  const qc = useQueryClient()
  useEffect(() => {
    let stop = false
    void (async () => {
      while (!stop) {
        try {
          const r = await rpc.notifications.watch({})
          if (stop) break
          // Thẻ mới hay thẻ vừa xử lý (ở chat, ở tab khác) đều báo qua đây nên hộp "Chờ bạn" đếm lại theo.
          if (r.changed) for (const queryKey of [UNREAD_KEY, LIST_KEY, ['waiting']]) void qc.invalidateQueries({ queryKey })
        } catch { if (!stop) await new Promise((r) => setTimeout(r, 5_000)) }
      }
    })()
    return () => { stop = true }
  }, [rpc, qc])
}
