import { useEffect, useRef, useState, type ReactNode } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import type { WaitingItem } from '@aris/contracts'
import { Icon } from '../components/Icon.tsx'
import { useSearch } from '../lib/route.ts'
import { useRpc } from '../lib/rpc.ts'
import { CardBox, useRefreshCards } from '../today/CardsBlock.tsx'
import { timeLeft, WorkflowApprovalsBlock } from '../today/WorkflowApprovalsBlock.tsx'
import { PageTop } from './PageFrame.tsx'

const TICK_MS = 30_000
const SOON_MS = 60 * 60_000
const PLACE: Record<WaitingItem['place']['kind'], (name: string) => string> = {
  private: (n) => (n ? `Chat riêng của ${n}` : 'Chat riêng'), group: (n) => `Nhóm ${n}`, room: (n) => `Phòng ${n}`, api: () => 'Qua API', work: () => 'Việc nền', sealed: () => 'Trò chuyện mật',
}

function Row({ item, mascot, now, focused }: { item: WaitingItem; mascot: string; now: number; focused: boolean }) {
  const left = item.expiresAt ? timeLeft(item.expiresAt, now) : null
  const soon = !!item.expiresAt && new Date(item.expiresAt).getTime() - now < SOON_MS
  return (
    <li className="wait-item" id={`wait-${item.messageId}`} data-focus={focused || undefined}>
      <div className="wait-meta">
        <span className="wait-where">{item.botName} · {PLACE[item.place.kind](item.place.name)}</span>
        {left && <span className={soon ? 'wait-left soon num' : 'wait-left num'}>{left}</span>}
      </div>
      {item.parkReason === 'approval' && <p className="wait-parked">Hệ thống đã khởi động lại, duyệt xong bot sẽ chạy tiếp</p>}
      <CardBox item={item} mascot={mascot} />
    </li>
  )
}

/** GĐ 1 §9: mọi thẻ đang chờ đúng người này, hạn gần nhất trước; duyệt ngay tại chỗ. */
export function WaitingPage() {
  const rpc = useRpc()
  const focusId = new URLSearchParams(useSearch()).get('card')
  const q = useQuery({
    queryKey: ['waiting', 'list', focusId], queryFn: () => rpc.waiting.list(focusId ? { card: focusId } : {}),
    refetchInterval: TICK_MS, placeholderData: keepPreviousData,
  })
  useRefreshCards()
  // Cùng khoá ['bots'] với Shell, chỉ để lấy linh vật của bot.
  const bots = useQuery({ queryKey: ['bots'], queryFn: () => rpc.bots.list({}), refetchInterval: 15_000 })
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), TICK_MS); return () => clearInterval(t) }, [])
  const [wfLost, setWfLost] = useState(0)
  // Cuộn tới thẻ của thông báo một lần; các lần tải lại sau không kéo người đọc đi.
  const scrolled = useRef<string | null>(null)
  const found = !!q.data?.cards.some((c) => c.messageId === focusId)
  useEffect(() => {
    if (!focusId || !found || scrolled.current === focusId) return
    scrolled.current = focusId
    document.getElementById(`wait-${focusId}`)?.scrollIntoView?.({ block: 'center' })
  }, [focusId, found])

  const d = q.data
  const open = d ? d.cards.length + d.workflows.filter((w) => w.decision === null).length : 0
  const body = (inner: ReactNode) => (
    <div className="pg today waiting">
      <div className="pg-main">
        <PageTop title="Chờ bạn" sub={open ? `${open} việc · hạn gần nhất lên trước` : undefined} />
        <div className="pg-body today-body">{inner}</div>
      </div>
    </div>
  )
  if (!d) {
    if (q.isError) return body(
      <div className="today-empty" role="alert">
        <p>Không tải được danh sách đang chờ.</p>
        <button type="button" className="btn-secondary" onClick={() => void q.refetch()}>Thử lại</button>
      </div>,
    )
    return body(<div className="wait-skel" role="status" aria-label="Đang tải"><span /><span /><span /></div>)
  }
  const mascotOf = (id: string) => bots.data?.find((b) => b.id === id)?.mascot ?? 'aris'
  return body(
    <>
      {d.focus && !found && (
        <p className="wait-handled" role="status">{d.focus.by ? `Việc này đã được ${d.focus.by} xử lý.` : 'Việc này không còn chờ bạn.'}</p>
      )}
      {d.cards.length > 0 && (
        <ul className="wait-list">
          {d.cards.map((c) => <Row key={`${c.messageId}-${String(c.card.id ?? '')}`} item={c} mascot={mascotOf(c.botId)} now={now} focused={c.messageId === focusId} />)}
        </ul>
      )}
      <WorkflowApprovalsBlock items={d.workflows} onLost={setWfLost} />
      {!d.cards.length && !d.workflows.length && !wfLost && (
        <div className="today-empty">
          <Icon name="check" />
          <h2>Không có gì đang chờ bạn</h2>
          <p>Khi bot cần bạn duyệt, trả lời hay đưa bí mật, việc đó hiện ở đây.</p>
        </div>
      )}
    </>,
  )
}
