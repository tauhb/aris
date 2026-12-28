import { useState } from 'react'
import { Icon } from '../components/Icon.tsx'

export interface SubagentCardData { kind: 'subagent'; childId: string; task: string; state: 'running' | 'done' | 'failed'; summary?: string; workflowId?: string; workflowName?: string }

/** Một việc bot giao cho subagent: đang chạy thì quay tròn; xong bấm mở tóm tắt; lỗi ghi rõ. */
export function SubagentCard({ card }: { card: SubagentCardData }) {
  const [open, setOpen] = useState(false)
  if (card.state === 'running') {
    return (
      <div className="sub"><div className="sub-row"><span className="spin" aria-hidden="true" /><span className="t">{card.task}</span><span className="s">Đang chạy</span></div></div>
    )
  }
  if (card.state === 'failed') {
    return (
      <div className="sub"><div className="sub-row bad"><Icon name="warn" /><span className="t">{card.task}</span><span className="s">Lỗi</span></div></div>
    )
  }
  return (
    <div className="sub">
      <button type="button" className="sub-row" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="check" /><span className="t">{card.task}</span><span className="s">Xong</span>
      </button>
      {open && <div className="sub-sum">{card.summary || 'Không có tóm tắt.'}</div>}
    </div>
  )
}

type Msg = { id: string; blocks: ReadonlyArray<{ type: string }> }
/** Các thẻ cùng workflow, từ hai thẻ trở lên: gộp ở vị trí thẻ đầu, các tin sau không vẽ. */
export function subagentGroups(messages: readonly Msg[]) {
  const seen = new Map<string, Array<{ msgId: string; card: SubagentCardData }>>()
  for (const m of messages) for (const b of m.blocks) {
    const card = (b as { card?: { kind?: string } }).card
    if (b.type !== 'card' || card?.kind !== 'subagent') continue
    const c = card as SubagentCardData
    if (!c.workflowId) continue
    seen.set(c.workflowId, [...(seen.get(c.workflowId) ?? []), { msgId: m.id, card: c }])
  }
  const groups = new Map<string, SubagentCardData[]>(), hidden = new Set<string>()
  for (const list of seen.values()) {
    if (list.length < 2) continue
    groups.set(list[0]!.msgId, list.map((x) => x.card))
    for (const x of list.slice(1)) hidden.add(x.msgId)
  }
  return { groups, hidden }
}

/** Một workflow nhiều việc: một dòng tiến độ, bấm mở từng việc. Mẫu số chỉ đếm con đã bắt đầu. */
export function SubagentGroup({ cards }: { cards: SubagentCardData[] }) {
  const [open, setOpen] = useState(false)
  const done = cards.filter((c) => c.state === 'done').length, failed = cards.filter((c) => c.state === 'failed').length
  const running = cards.some((c) => c.state === 'running')
  return (
    <div className="sub sub-group">
      <button type="button" className={`sub-row${failed ? ' bad' : ''}`} aria-expanded={open} onClick={() => setOpen(!open)}>
        {running ? <span className="spin" aria-hidden="true" /> : <Icon name={failed ? 'warn' : 'check'} />}
        <span className="t">{cards[0]?.workflowName || 'Việc trong workflow'}</span>
        <span className="s">{done}/{cards.length} xong{failed ? <> · <span className="bad">{failed} lỗi</span></> : null}</span>
      </button>
      {open && <div className="sub-group-list">{cards.map((c) => <SubagentCard key={c.childId} card={c} />)}</div>}
    </div>
  )
}
