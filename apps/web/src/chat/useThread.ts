import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import type { MessageRating, ProductEventT } from '@aris/contracts'
import { anchorFromHash, fillGapOnce, type Gap, swap } from './anchor.ts'
import { useRpc } from '../lib/rpc.ts'
import { emptyThread, threadReducer, type ThreadState } from './reducer.ts'

const OLDER_PAGE = 200

/** `apiThreadId` (NC11): thread 'api' của chính người xem. `testThreadId` (NC16): thread thử của nháp (khung Chạy thử). `sealedThreadId` (GĐ 3 đợt 4): cuộc mật của chính người xem. `viewUserId`: quản trị xem thread của người này (chỉ đọc); vắng là thread của chính mình. */
export function useThread(botId: string | null, onEvent?: (event: ProductEventT) => void, viewUserId?: string | null, apiThreadId?: string | null, testThreadId?: string | null, sealedThreadId?: string | null, workThreadId?: string | null): ThreadState & { localRating: (messageId: string, rating: MessageRating | null) => void; anchorGone: number; gaps: Gap[]; gapBusy: boolean; loadGap: (g: Gap) => void } {
  const rpc = useRpc()
  const listener = useRef(onEvent)
  listener.current = onEvent
  const [state, dispatch] = useReducer(threadReducer, emptyThread)
  /** Tăng mỗi khi tin được mở theo neo `#msg-<id>@<seq>` không còn trong thread (Shell báo "Tin này không còn"). */
  const [anchorGone, setAnchorGone] = useState(0)
  /** Khoảng tin chưa tải giữa cửa sổ aroundSeq và đoạn đuôi (Transcript hiện dòng chia và nút Tải thêm). */
  const gapsRef = useRef<Gap[]>([])
  const [gaps, setGapsState] = useState<Gap[]>([])
  const setGaps = useCallback((g: Gap[]) => { gapsRef.current = g; setGapsState(g) }, [])
  const [gapBusy, setGapBusy] = useState(false)
  // Luồng của state (bot và người): lượt vẽ đầu sau khi đổi luồng, state còn là của luồng cũ (reset chạy trong effect) thì trả luồng trống,
  // không thì tin và seq của luồng cũ lọt sang luồng mới (đánh dấu đã đọc bằng seq luồng cũ).
  const key = botId ? `${botId}:${viewUserId ?? ''}:${apiThreadId ?? ''}:${testThreadId ?? ''}:${sealedThreadId ?? ''}:${workThreadId ?? ''}` : null
  const owner = useRef<string | null>(null)
  const whoOf = () => (workThreadId ? { workThreadId } : sealedThreadId ? { sealedThreadId } : testThreadId ? { testThreadId } : apiThreadId ? { apiThreadId } : viewUserId ? { userId: viewUserId } : {})
  useEffect(() => {
    owner.current = key
    dispatch({ type: 'reset' })
    setGaps([])
    if (!botId) return
    const who = whoOf()
    const ac = new AbortController()
    ;(async () => {
      const h = await rpc.threads.history({ botId, ...who })
      if (ac.signal.aborted) return
      dispatch({ type: 'history', threadId: h.threadId, messages: h.messages, eventSeq: h.eventSeq, active: h.active, readOnly: h.readOnly, person: h.person })
      let after = h.eventSeq
      while (!ac.signal.aborted) {
        try {
          for await (const it of await rpc.threads.subscribe({ botId, afterSeq: after, ...who }, { signal: ac.signal })) {
            after = it.seq
            dispatch({ type: 'event', seq: it.seq, event: it.event })
            listener.current?.(it.event)
          }
        } catch (e) {
          if (ac.signal.aborted) return
          // Cuộc mật bị xoá ở tab khác hay trên máy chủ: bỏ chữ đang hiện, không thử lại.
          if (sealedThreadId && (e as { code?: string }).code === 'NOT_FOUND') {
            dispatch({ type: 'reset' })
            dispatch({ type: 'error', message: 'Không mở được cuộc trò chuyện mật này. Có thể nó đã bị xoá.' })
            return
          }
          await new Promise((r) => setTimeout(r, 1000))
        }
      }
    })().catch((e) => { if (!ac.signal.aborted) dispatch({ type: 'error', message: `Không tải được cuộc trò chuyện: ${(e as Error).message}` }) })
    return () => ac.abort()
    // biome-ignore lint/correctness/useExhaustiveDependencies: whoOf đọc đúng các giá trị đã liệt kê
  }, [botId, viewUserId, apiThreadId, testThreadId, sealedThreadId, workThreadId, key, rpc, setGaps])

  // Mở tin từ Hoạt động hoặc lịch sử routine: tin nằm ngoài trang đã tải thì tải tiếp tin cũ tới khi có. Transcript cuộn tới khi tin hiện ra.
  const messages = useRef(state.messages)
  messages.current = state.messages
  useEffect(() => {
    if (!botId || !state.loaded) return
    let stopped = false
    const run = () => {
      anchorFromHash({
        around: (seq) => rpc.threads.history({ botId, aroundSeq: seq, ...whoOf() }),
        before: (seq) => rpc.threads.history({ botId, beforeSeq: seq, limit: OLDER_PAGE, ...whoOf() }),
        dispatch: (h) => dispatch({ type: 'older', messages: h.messages }),
        messages: () => messages.current, gapsRef, setGaps, stopped: () => stopped, onGone: () => setAnchorGone((n) => n + 1),
      }).catch((e) => { if (!stopped) dispatch({ type: 'error', message: `Không tải được tin cũ: ${(e as Error).message}` }) })
    }
    run()
    window.addEventListener('hashchange', run)
    return () => { stopped = true; window.removeEventListener('hashchange', run) }
    // biome-ignore lint/correctness/useExhaustiveDependencies: whoOf đọc đúng các giá trị đã liệt kê
  }, [botId, viewUserId, apiThreadId, testThreadId, sealedThreadId, workThreadId, rpc, state.loaded, setGaps])
  /** Nút "Tải thêm" ở dòng chia: một trang 200 tin vào khoảng hở, từ trên xuống. */
  const loadGap = useCallback(async (g: Gap) => {
    if (!botId) return
    const k = key
    setGapBusy(true)
    try {
      const next = await fillGapOnce({ before: (seq) => rpc.threads.history({ botId, beforeSeq: seq, limit: OLDER_PAGE, ...whoOf() }), merge: (h) => dispatch({ type: 'older', messages: h.messages }) }, g, () => owner.current !== k)
      if (owner.current === k) setGaps(swap(gapsRef.current, g, next))
    } catch (e) { if (owner.current === k) dispatch({ type: 'error', message: `Không tải được tin cũ: ${(e as Error).message}` }) } finally { setGapBusy(false) }
    // biome-ignore lint/correctness/useExhaustiveDependencies: whoOf đọc đúng các giá trị đã liệt kê
  }, [botId, viewUserId, apiThreadId, testThreadId, sealedThreadId, workThreadId, key, rpc, setGaps])
  const localRating = useCallback((messageId: string, rating: MessageRating | null) => dispatch({ type: 'local.rating', messageId, rating }), [])
  const cur = owner.current === key ? state : emptyThread
  return useMemo(() => ({ ...cur, localRating, anchorGone, gaps, gapBusy, loadGap }), [cur, localRating, anchorGone, gaps, gapBusy, loadGap])
}
