import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { Icon } from '../components/Icon.tsx'
import { Mascot } from '../components/Mascot.tsx'
import { type ActivityRow, openMessage, rowDetail, rowDot, rowTitle, sourceLabel } from '../lib/activity.ts'
import { useRpc } from '../lib/rpc.ts'
import { fmtListTime } from '../lib/time.ts'
import { Overlay } from '../routines/Overlay.tsx'
import { PanelSec } from './PanelSec.tsx'

interface BotRef { id: string; name: string; mascot: string }
const STATUSES = [['', 'Mọi trạng thái'], ['needs_input', 'Cần trả lời'], ['needs_takeover', 'Cần cầm máy'], ['running', 'Đang chạy'], ['queued', 'Đang xếp hàng'], ['completed', 'Xong'], ['failed', 'Lỗi'], ['cancelled', 'Đã huỷ']] as const
const SOURCES = [['', 'Mọi nguồn'], ['user', 'Chat'], ['routine', 'Lịch việc'], ['webhook', 'Webhook'], ['github', 'GitHub'], ['bot_message', 'Bot khác'], ['work', 'Việc nền']] as const
export const DAY_FILTERS = [[7, '7 ngày qua'], [30, '30 ngày qua'], [0, 'Mọi lúc']] as const
export const sinceDays = (days: number) => (days ? new Date(Date.now() - days * 86_400_000) : undefined)

/** Khối Hoạt động trong ngăn bot: vài lượt gần nhất, "Xem tất cả" mở hộp lớn. */
export function BotActivity({ bot, tick, onLeave }: { bot: BotRef; tick?: string; onLeave?(): void }) {
  const rpc = useRpc()
  const q = useQuery({ queryKey: ['activity', bot.id, 'recent', tick], queryFn: () => rpc.activity.list({ botId: bot.id, limit: 3 }), refetchInterval: 15_000, placeholderData: keepPreviousData })
  const [all, setAll] = useState(false)
  const items = q.data?.items ?? []
  const needs = items.filter((i) => i.status === 'needs_input' || i.status === 'needs_takeover').length
  const go = (r: ActivityRow) => { if (r.messageId) { openMessage(bot.id, r.messageId); onLeave?.() } }
  return (
    <PanelSec title="Hoạt động gần đây" meta={needs > 0 ? <><span className="sdot wait" />{needs} cần bạn</> : undefined}>
      {q.data && items.length === 0 && <p className="psec-empty">Chưa có lượt nào.</p>}
      {items.slice(0, 3).map((r) => (
        <button type="button" key={r.runId} className={`p-row${r.waiting ? ' is-need' : ''}`} disabled={!r.messageId} onClick={() => go(r)}>
          <span className={`sdot ${rowDot(r)}`} /><span className="t">{rowTitle(r)}</span><time>{fmtListTime(new Date(r.createdAt))}</time>
        </button>
      ))}
      {items.length > 0 && <button type="button" className="p-all" onClick={() => setAll(true)}>Xem tất cả</button>}
      {all && <ActivityDialog bot={bot} onClose={() => setAll(false)} onLeave={onLeave} />}
    </PanelSec>
  )
}

function ActivityDialog({ bot, onClose, onLeave }: { bot: BotRef; onClose(): void; onLeave?(): void }) {
  const rpc = useRpc()
  const [status, setStatus] = useState(''), [trigger, setTrigger] = useState(''), [days, setDays] = useState(7)
  const [typed, setTyped] = useState(''), [text, setText] = useState('')
  useEffect(() => { const t = setTimeout(() => setText(typed.trim()), 300); return () => clearTimeout(t) }, [typed])
  const q = useInfiniteQuery({
    queryKey: ['activity', bot.id, 'all', status, trigger, days, text],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => rpc.activity.list({ botId: bot.id, limit: 30, cursor: pageParam, ...(status ? { status: status as never } : {}), ...(trigger ? { trigger } : {}), ...(days ? { from: sinceDays(days) } : {}), ...(text ? { text } : {}) }),
    getNextPageParam: (p) => p.next,
    placeholderData: keepPreviousData,
  })
  const items = q.data?.pages.flatMap((p) => p.items) ?? []
  return (
    <Overlay onClose={onClose}>
      <section className="bx" role="dialog" aria-modal="true" aria-labelledby="bx-a">
        <header className="bx-head" id="bx-a"><Mascot id={bot.mascot} size={24} />Hoạt động của {bot.name}<button type="button" className="icon-btn" aria-label="Đóng" onClick={onClose}><Icon name="x" /></button></header>
        <fieldset className="bx-tools" aria-label="Lọc">
          <select aria-label="Trạng thái" value={status} onChange={(e) => setStatus(e.target.value)}>{STATUSES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
          <select aria-label="Nguồn" value={trigger} onChange={(e) => setTrigger(e.target.value)}>{SOURCES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
          <select aria-label="Ngày" value={days} onChange={(e) => setDays(Number(e.target.value))}>{DAY_FILTERS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
          <input aria-label="Tìm" placeholder="Tìm trong 500 lượt gần nhất" value={typed} onChange={(e) => setTyped(e.target.value)} />
        </fieldset>
        {q.isSuccess && items.length === 0 && <p className="bx-empty">Không có lượt nào khớp.</p>}
        {q.error && <p className="form-error bx-empty" role="alert">{(q.error as Error).message}</p>}
        {items.map((r) => (
          <button type="button" key={r.runId} className="bx-row" disabled={!r.messageId} onClick={() => { if (r.messageId) { openMessage(bot.id, r.messageId); onClose(); onLeave?.() } }}>
            <span className={`sdot ${rowDot(r)}`} />
            <span className="t"><b>{rowTitle(r)}</b><span>{rowDetail(r)}</span></span>
            <span className="s">{sourceLabel(r.source)}</span>
            <time>{fmtListTime(new Date(r.createdAt))}</time>
          </button>
        ))}
        {q.hasNextPage && <div className="bx-more"><button type="button" className="cmp-btn sm" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>Tải thêm</button></div>}
      </section>
    </Overlay>
  )
}
