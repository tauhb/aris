import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import type { MessageRating, ProductEventT } from '@aris/contracts'
import { anchorFromHash, fillGapOnce, type Gap, swap } from './anchor.ts'
import { useRpc } from '../lib/rpc.ts'
import { emptyGroup, groupReducer, type GroupThreadState } from './groupReducer.ts'

const OLDER_PAGE = 200

export function useGroupThread(groupId: string | null, onEvent?: (e: ProductEventT) => void): GroupThreadState & { localRating: (messageId: string, rating: MessageRating | null) => void; anchorGone: number; gaps: Gap[]; gapBusy: boolean; loadGap: (g: Gap) => void } {
  const rpc = useRpc()
  const listener = useRef(onEvent)
  listener.current = onEvent
  const [state, dispatch] = useReducer(groupReducer, emptyGroup)
  const [anchorGone, setAnchorGone] = useState(0)
  const gapsRef = useRef<Gap[]>([])
  const [gaps, setGapsState] = useState<Gap[]>([])
  const setGaps = useCallback((g: Gap[]) => { gapsRef.current = g; setGapsState(g) }, [])
  const [gapBusy, setGapBusy] = useState(false)
  // Nhóm của state: lượt vẽ đầu sau khi đổi nhóm, state còn là của nhóm cũ (reset chạy trong effect) thì trả luồng trống,
  // không thì tin và seq của nhóm cũ lọt sang nhóm mới (đánh dấu đã đọc bằng seq nhóm cũ).
  const owner = useRef<string | null>(null)
  useEffect(() => {
    owner.current = groupId
    dispatch({ type: 'reset' })
    setGaps([])
    if (!groupId) return
    const ac = new AbortController()
    // people chỉ có người của trang đã tải: tin trực tiếp của người khác thì tải trang một tin quanh tin đó để lấy tên. Mỗi người một lần.
    const known = new Set<string>()
    const learn = (e: ProductEventT) => {
      if (e.type !== 'thread.message.created' || e.message.role !== 'user' || !e.message.authorId || known.has(e.message.authorId)) return
      known.add(e.message.authorId)
      rpc.groups.history({ id: groupId, beforeSeq: e.message.seq + 1, limit: 1 })
        .then((h) => { if (!ac.signal.aborted) dispatch({ type: 'people', people: h.people }) })
        .catch(() => { known.delete(e.message.authorId!) })
    }
    ;(async () => {
      const h = await rpc.groups.history({ id: groupId })
      if (ac.signal.aborted) return
      dispatch({ type: 'history', messages: h.messages, eventSeq: h.eventSeq, runBots: h.runBots, active: h.active, people: h.people, deletedBots: h.deletedBots, routes: h.routes, skippedRuns: h.skippedRuns })
      for (const id of Object.keys(h.people)) known.add(id)
      let after = h.eventSeq
      while (!ac.signal.aborted) {
        try {
          for await (const it of await rpc.groups.subscribe({ id: groupId, afterSeq: after }, { signal: ac.signal })) {
            after = it.seq
            dispatch({ type: 'event', seq: it.seq, event: it.event })
            learn(it.event)
            listener.current?.(it.event)
          }
        } catch {
          if (ac.signal.aborted) return
          await new Promise((r) => setTimeout(r, 1000))
        }
      }
    })().catch((e) => { if (!ac.signal.aborted) dispatch({ type: 'error', message: `Không tải được nhóm: ${(e as Error).message}` }) })
    return () => ac.abort()
  }, [groupId, rpc, setGaps])

  // Mở tin theo neo #msg-<id>: tin nằm ngoài trang đã tải thì tải tiếp tin cũ tới khi có.
  const messages = useRef(state.messages)
  messages.current = state.messages
  useEffect(() => {
    if (!groupId || !state.loaded) return
    let stopped = false
    const run = () => {
      anchorFromHash({
        around: (seq) => rpc.groups.history({ id: groupId, aroundSeq: seq }),
        before: (seq) => rpc.groups.history({ id: groupId, beforeSeq: seq, limit: OLDER_PAGE }),
        dispatch: (h) => dispatch({ type: 'older', messages: h.messages, runBots: h.runBots, people: h.people, deletedBots: h.deletedBots, routes: h.routes, skippedRuns: h.skippedRuns }),
        messages: () => messages.current, gapsRef, setGaps, stopped: () => stopped, onGone: () => setAnchorGone((n) => n + 1),
      }).catch((e) => { if (!stopped) dispatch({ type: 'error', message: `Không tải được tin cũ: ${(e as Error).message}` }) })
    }
    run()
    window.addEventListener('hashchange', run)
    return () => { stopped = true; window.removeEventListener('hashchange', run) }
  }, [groupId, rpc, state.loaded, setGaps])
  /** Nút "Tải thêm" ở dòng chia: một trang 200 tin vào khoảng hở, từ trên xuống. */
  const loadGap = useCallback(async (g: Gap) => {
    if (!groupId) return
    const k = groupId
    setGapBusy(true)
    try {
      const next = await fillGapOnce({ before: (seq) => rpc.groups.history({ id: groupId, beforeSeq: seq, limit: OLDER_PAGE }),
        merge: (h) => dispatch({ type: 'older', messages: h.messages, runBots: h.runBots, people: h.people, deletedBots: h.deletedBots, routes: h.routes, skippedRuns: h.skippedRuns }) }, g, () => owner.current !== k)
      if (owner.current === k) setGaps(swap(gapsRef.current, g, next))
    } catch (e) { if (owner.current === k) dispatch({ type: 'error', message: `Không tải được tin cũ: ${(e as Error).message}` }) } finally { setGapBusy(false) }
  }, [groupId, rpc, setGaps])
  const localRating = useCallback((messageId: string, rating: MessageRating | null) => dispatch({ type: 'local.rating', messageId, rating }), [])
  const cur = owner.current === groupId ? state : emptyGroup
  return useMemo(() => ({ ...cur, localRating, anchorGone, gaps, gapBusy, loadGap }), [cur, localRating, anchorGone, gaps, gapBusy, loadGap])
}
