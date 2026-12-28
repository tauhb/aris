import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { SuggestionItem } from '@aris/contracts'
import { Icon } from '../components/Icon.tsx'
import { useRpc } from '../lib/rpc.ts'
import { CardsBlock } from '../today/CardsBlock.tsx'
import { dayLine } from '../today/format.ts'
import { OpenWorkBlock } from '../today/OpenWorkBlock.tsx'
import { OwedBlock } from '../today/OwedBlock.tsx'
import { ReportBlock } from '../today/ReportBlock.tsx'
import { SuggestionCard } from '../today/SuggestionCard.tsx'
import { WatchBlock } from '../today/WatchBlock.tsx'
import { WorkflowApprovalsBlock } from '../today/WorkflowApprovalsBlock.tsx'
import { PageTop } from './PageFrame.tsx'

const todayLine = (name?: string) => {
  const now = new Date()
  const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
  const h = now.getHours()
  const hello = h < 12 ? 'chào buổi sáng' : h < 18 ? 'chào buổi chiều' : 'chào buổi tối'
  return `${dayLine(day)} · ${hello}${name ? `, ${name}` : ''}`
}

function SuggestionsBlock({ items, night }: { items: SuggestionItem[]; night: string | undefined }) {
  const [d, m] = (night ?? '').split('-').slice(1).reverse()
  return (
    <section className="today-sec" aria-label="Đề xuất">
      <div className="today-h"><h2>Đề xuất</h2><span className="today-n num">{items.length}</span>{d && m && <span className="today-sub">· trợ lý viết đêm {d}/{m}, model thứ hai đã kiểm</span>}</div>
      <div className="today-cards">{items.map((s) => <SuggestionCard key={s.id} item={s} />)}</div>
    </section>
  )
}

/** Trang Hôm nay (NC21a; bản vẽ Hôm nay): việc cần xử lý lên đầu (thẻ cần trả lời, việc bot còn nợ), rồi báo cáo hôm qua, đề xuất của trợ lý, việc dở. */
export function TodayPage() {
  const rpc = useRpc()
  const q = useQuery({ queryKey: ['today'], queryFn: () => rpc.today.overview(), refetchInterval: 60_000 })
  // Số dòng báo của khối workflow (thẻ đã rời danh sách): còn dòng báo thì chưa phải "Không có gì cần bạn".
  const [wfLost, setWfLost] = useState(0)
  const me = useQuery({ queryKey: ['me'], queryFn: () => rpc.me.get(), staleTime: 60_000 })
  const name = me.data?.user.name?.trim() || undefined
  const body = (inner: React.ReactNode) => (
    <div className="pg today">
      <div className="pg-main">
        <PageTop title="Hôm nay" sub={todayLine(name)} />
        <div className="pg-body today-body">{inner}</div>
      </div>
    </div>
  )
  if (q.isLoading) return body(<p className="muted">Đang tải…</p>)
  if (!q.data) return body(<p>Không tải được Hôm nay.</p>)
  const d = q.data
  const owed = d.openWork.filter((w) => w.owed), work = d.openWork.filter((w) => !w.owed)
  const empty = !d.cards.length && !d.suggestions.length && !d.openWork.length && !d.watchItems.length && !d.watches.length && !d.workflowApprovals.length && !wfLost
  return body(
    <>
      <WorkflowApprovalsBlock items={d.workflowApprovals} onLost={setWfLost} />
      {d.cards.length > 0 && <CardsBlock cards={d.cards} />}
      {owed.length > 0 && <OwedBlock items={owed} />}
      <ReportBlock overview={d} compact={empty && d.enabled} />
      <WatchBlock items={d.watchItems} />
      {d.suggestions.length > 0 && <SuggestionsBlock items={d.suggestions} night={d.suggestions[0]?.night} />}
      {work.length > 0 && <OpenWorkBlock items={work} />}
      {empty && (
        <div className="today-empty">
          <Icon name="check" />
          <h2>Không có gì cần bạn</h2>
          <p>Không có thẻ chờ, đề xuất hay việc dở.</p>
        </div>
      )}
    </>,
  )
}
