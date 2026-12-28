// Tự lưu bản nháp: sau `delay` ms không đổi thì gọi save; không bao giờ có hai request chồng nhau;
// đổi tiếp lúc đang lưu thì gửi bản mới nhất ngay khi bản trước xong (với revision mới). Rời trang thì đẩy bản chưa lưu đi.
import { useCallback, useEffect, useRef, useState } from 'react'
import { graphNamesToIds, type Graph } from '@aris/contracts/workflows'

export type SaveStatus = 'saved' | 'saving' | 'error' | 'stale'
export const isStale = (e: unknown): boolean => (e as { data?: { code?: string } } | null)?.data?.code === 'STALE'

interface Opts {
  /** Đồ ở dạng tên; đổi tham chiếu là đã sửa. */
  graph: Graph
  revision: number
  /** Nhận đồ dạng mã, trả revision mới. */
  save: (graph: Graph, revision: number) => Promise<number>
  /** Gọi một lần khi gặp STALE, trước khi báo trạng thái. */
  onStale?: (latest: Graph) => void
  /** Gọi khi một đợt lưu kết thúc và không còn gì chưa lưu (kể cả sau khi Editor đã đóng). */
  onClean?: () => void
  /** Gọi khi Editor đóng mà còn bản chưa lưu (để giữ bản sửa lại). */
  onLeaveDirty?: (latest: Graph) => void
  /** Bọc cả đợt lưu (ví dụ để đăng ký "đang lưu" ngoài Editor). */
  wrap?: (run: () => Promise<void>) => Promise<void>
  delay?: number
}

export function useAutosave({ graph, revision, save, onStale, onClean, onLeaveDirty, wrap, delay = 1000 }: Opts) {
  const [status, setStatus] = useState<SaveStatus>('saved')
  const latest = useRef(graph)
  const saved = useRef(graph)
  const rev = useRef(revision)
  const blocked = useRef(false)
  const pump = useRef<Promise<void> | null>(null)
  const fns = useRef({ save, onStale, onClean, onLeaveDirty, wrap })
  fns.current = { save, onStale, onClean, onLeaveDirty, wrap }
  latest.current = graph
  const dirty = () => latest.current !== saved.current

  const run = async () => {
    while (dirty() && !blocked.current) {
      const g = latest.current
      setStatus('saving')
      try {
        rev.current = await fns.current.save(graphNamesToIds(g), rev.current)
        saved.current = g
      } catch (e) {
        if (isStale(e)) { blocked.current = true; fns.current.onStale?.(latest.current); setStatus('stale') } else setStatus('error')
        return
      }
    }
    if (!blocked.current) { setStatus('saved'); fns.current.onClean?.() }
  }

  /** Chạy một đợt lưu nếu còn gì chưa lưu; đang có đợt thì dùng lại đợt đó. Sạch hoặc bị chặn thì trả ngay. */
  const drain = useCallback((): Promise<void> => {
    if (pump.current) return pump.current
    if (!dirty() || blocked.current) return Promise.resolve()
    // `pump` được gán trước khi `.finally` chạy (vi tác vụ), nên không bao giờ kẹt dù `run` xong đồng bộ.
    const p: Promise<void> = (fns.current.wrap ? fns.current.wrap(run) : run()).finally(() => { if (pump.current === p) pump.current = null })
    pump.current = p
    return p
  }, [])

  // Đổi đồ: hẹn lưu sau `delay`. Quay về đúng bản đã lưu thì không còn gì để lưu.
  useEffect(() => {
    if (blocked.current) return
    if (!dirty()) { if (!pump.current) setStatus('saved'); return }
    setStatus('saving')
    const t = setTimeout(() => { void drain() }, delay)
    return () => clearTimeout(t)
  }, [graph, delay, drain])

  /** Lưu ngay mọi thứ chưa lưu; true khi đã sạch. */
  const flush = useCallback(async (): Promise<boolean> => {
    if (pump.current) await pump.current
    await drain()
    return !dirty() && !blocked.current
  }, [drain])

  /** Đợt lưu đang chạy (nếu có); không bắt đầu đợt mới. */
  const inFlight = useCallback((): Promise<void> => pump.current ?? Promise.resolve(), [])

  const retry = useCallback(() => { void drain() }, [drain])

  /** Revision của bản nháp đã lưu gần nhất (dùng sau flush để gọi RPC cần revision). */
  const currentRevision = useCallback(() => rev.current, [])
  /** Còn thay đổi chưa lưu không. */
  const isDirty = useCallback(() => dirty(), [])

  /** Sau khi tải bản mới từ máy chủ: coi `graph` là bản đã lưu ở `revision`. */
  const reset = useCallback((g: Graph, r: number) => {
    saved.current = g; latest.current = g; rev.current = r; blocked.current = false; setStatus('saved')
  }, [])

  // Rời trang hoặc ẩn tab: đẩy bản chưa lưu đi; còn dang dở thì để trình duyệt hỏi.
  useEffect(() => {
    const push = () => { void drain() }
    const onHide = () => { if (document.visibilityState === 'hidden') push() }
    const onUnload = (e: BeforeUnloadEvent) => { push(); if (dirty() || pump.current) { e.preventDefault(); e.returnValue = '' } }
    window.addEventListener('pagehide', push)
    window.addEventListener('beforeunload', onUnload)
    document.addEventListener('visibilitychange', onHide)
    return () => {
      window.removeEventListener('pagehide', push)
      window.removeEventListener('beforeunload', onUnload)
      document.removeEventListener('visibilitychange', onHide)
      // Chuyển trang trong ứng dụng: đồ chưa lưu vẫn được gửi; giữ bản sửa phòng khi gửi lỗi.
      if (dirty()) { fns.current.onLeaveDirty?.(latest.current); push() }
    }
  }, [drain])

  return { status, flush, inFlight, retry, reset, currentRevision, isDirty }
}
