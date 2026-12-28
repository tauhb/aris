import { useEffect, useRef } from 'react'
import { useQuery } from '@tanstack/react-query'
import { inboxNotice, permission, showNotice } from '../lib/notify.ts'
import { useRpc } from '../lib/rpc.ts'

const keyOf = (a: { threadId: string; kind: string; at: Date }) => `${a.threadId}:${a.kind}:${new Date(a.at).getTime()}`

/** Đếm chưa đọc cho thanh trái và thông báo trình duyệt (mỗi tag một lần trong tab). Hỏi lại mỗi 15 giây. */
export function useInboxSummary(openThreadId: string | null) {
  const rpc = useRpc()
  const q = useQuery({ queryKey: ['inbox-summary'], queryFn: () => rpc.channels.summary(), refetchInterval: 15_000 })
  const seen = useRef<Set<string> | null>(null)
  const open = useRef(openThreadId)
  open.current = openThreadId
  useEffect(() => {
    const alerts = q.data?.alerts
    if (!alerts) return
    // Lần tải đầu chỉ ghi nhận, không báo chuyện cũ.
    if (!seen.current) { seen.current = new Set(alerts.map(keyOf)); return }
    for (const a of alerts) {
      const k = keyOf(a)
      if (seen.current.has(k)) continue
      seen.current.add(k)
      const n = inboxNotice(a, { permission: permission(), focused: open.current === a.threadId && document.hasFocus() })
      if (n) showNotice(n)
    }
  }, [q.data])
  return q.data
}
