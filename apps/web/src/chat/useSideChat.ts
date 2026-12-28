import { useCallback, useEffect, useRef, useState } from 'react'
import type { SideChat } from '@aris/contracts'
import { useRpc } from '../lib/rpc.ts'

/** Thứ tự tạo (cũ trước), khớp DB: cập nhật cuộc không làm tab nhảy chỗ. */
const byCreated = (a: SideChat, b: SideChat) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
/** Cuộc mở đầu tiên là cuộc mới cập nhật nhất (thứ tự tab vẫn theo createdAt). */
const recent = (xs: SideChat[]) => xs.reduce<SideChat | null>((m, x) => (!m || x.updatedAt > m.updatedAt ? x : m), null)?.id ?? null
const merge = (xs: SideChat[], c: SideChat) => [...xs.filter((x) => x.id !== c.id), c].sort(byCreated)

/** NC23b: các cuộc Hỏi ngang của một bot. Chỉ tải và đăng ký khi khung mở; đăng ký theo cuộc đang xem, huỷ khi đóng khung hay đổi tab. activeId null là cuộc mới (chưa có câu nào). */
export function useSideChat(botId: string | null, open: boolean) {
  const rpc = useRpc()
  const [chats, setChats] = useState<SideChat[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [asking, setAsking] = useState(false)
  const active = useRef(activeId)
  active.current = activeId
  const list = useRef(chats)
  list.current = chats
  const picked = useRef(false)

  useEffect(() => {
    setChats([]); setActiveId(null); setLoaded(false); setError(null); picked.current = false
    if (!open || !botId) return
    let stale = false
    rpc.side.list({ botId }).then((xs) => {
      if (stale) return
      const sorted = [...xs].sort(byCreated)
      setChats(sorted); if (!picked.current) setActiveId((cur) => cur ?? recent(sorted)); setLoaded(true)
    }).catch((e: Error) => { if (!stale) { setError(e.message); setLoaded(true) } })
    return () => { stale = true }
  }, [botId, open, rpc])

  useEffect(() => {
    if (!open || !activeId) return
    const ac = new AbortController()
    ;(async () => {
      let wait = 1000
      while (!ac.signal.aborted) {
        try {
          for await (const c of await rpc.side.subscribe({ chatId: activeId }, { signal: ac.signal })) {
            if (ac.signal.aborted) return
            wait = 1000
            setChats((xs) => merge(xs, c))
          }
          return
        } catch (e) {
          if (ac.signal.aborted) return
          const code = (e as { code?: string }).code
          // Cuộc đã xoá hay mất quyền: dừng hẳn, không thử lại.
          if (code === 'NOT_FOUND') { setChats((xs) => xs.filter((x) => x.id !== activeId)); setActiveId((cur) => (cur === activeId ? null : cur)); return }
          if (code === 'UNAUTHORIZED' || code === 'FORBIDDEN') { setError((e as Error).message); return }
          await new Promise((r) => setTimeout(r, wait))
          wait = Math.min(wait * 2, 15_000)
        }
      }
    })()
    return () => ac.abort()
  }, [open, activeId, rpc])

  const ask = useCallback(async (question: string) => {
    if (!botId) return false
    setError(null); setAsking(true)
    try {
      const r = await rpc.side.ask({ botId, chatId: active.current ?? undefined, question })
      setActiveId(r.chatId)
      return true
    } catch (e) { setError((e as Error).message); return false } finally { setAsking(false) }
  }, [botId, rpc])
  const cancel = useCallback(async (entryId: string) => {
    setError(null)
    try { await rpc.side.cancel({ entryId }) } catch (e) { setError((e as Error).message) }
  }, [rpc])
  const close = useCallback(async (chatId: string) => {
    setError(null)
    try {
      await rpc.side.close({ chatId })
      const rest = list.current.filter((x) => x.id !== chatId)
      setChats(rest)
      if (active.current === chatId) setActiveId(rest[0]?.id ?? null)
    } catch (e) { setError((e as Error).message) }
  }, [rpc])
  const select = useCallback((id: string | null) => { picked.current = true; setError(null); setActiveId(id) }, [])

  const current = chats.find((c) => c.id === activeId) ?? null
  const answering = !!current?.entries.some((e) => e.status === 'answering')
  return { chats, activeId, current, loaded, error, asking, answering, ask, cancel, close, select, newChat: () => select(null) }
}
export type SideChatApi = ReturnType<typeof useSideChat>
