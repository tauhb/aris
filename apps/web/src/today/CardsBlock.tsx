import { useEffect, useState, type JSX } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { TodayCard, WaitingItem } from '@aris/contracts'
import { navigate } from '../lib/route.ts'
import { useRpc } from '../lib/rpc.ts'
import { MQ, useMedia } from '../lib/useMedia.ts'
import { BudgetStopCard, isBudgetAdmin, type BudgetStopData } from '../shell/BudgetStopCard.tsx'
import { ApprovalCard, type Approval } from '../shell/ApprovalCard.tsx'
import { AppPublicCard, type AppPublicData } from '../shell/AppPublicCard.tsx'
import { AskCard, type Ask } from '../shell/AskCard.tsx'
import { ConnectCard, type ConnectRequest } from '../shell/ConnectCard.tsx'
import { NeedCard, type Need } from '../shell/NeedCard.tsx'
import { SecretRequestCard, type SecretRequest } from '../shell/SecretRequestCard.tsx'
import { ToolApprovalCard, type ToolApproval } from '../shell/ToolApprovalCard.tsx'
import { LateAskCard } from './LateAskCard.tsx'

/** Thẻ còn sống theo kind, giống `renderCard` của Transcript. Mọi component này chỉ cần RPC, không cần ngữ cảnh riêng của chat. */
function Live({ item, mascot }: { item: TodayCard; mascot: string }): JSX.Element | null {
  const c = item.card as never
  // Hộp "Chờ bạn" mang vai của người xem; trang Hôm nay chỉ có thẻ giao cho mình.
  const { role = 'assignee', forName = null } = item as Partial<WaitingItem>
  switch (item.kind) {
    case 'tool-approval': return <ToolApprovalCard card={c as ToolApproval} botName={item.botName} botMascot={mascot} listed={{ role, forName }} />
    case 'approval': return <ApprovalCard card={c as Approval} botName={item.botName} />
    case 'secret-request': return <SecretRequestCard card={c as SecretRequest} botName={item.botName} botMascot={mascot} />
    case 'connect': return <ConnectCard card={c as ConnectRequest} botName={item.botName} botMascot={mascot} />
    case 'need': return <NeedCard card={c as Need} botName={item.botName} />
    case 'app-public': return <AppPublicCard card={c as AppPublicData} />
    case 'budget_stop': return <ParkedBudget item={item} />
    case 'ask': return <AskCard card={c as Ask} botName={item.botName} botMascot={mascot} />
    default: return null
  }
}

/** Thẻ chờ ngân sách: quyền nâng trần lấy từ máy chủ ("Chờ bạn"), ở Hôm nay thì theo vai công ty. */
function ParkedBudget({ item }: { item: TodayCard }) {
  const rpc = useRpc()
  const me = useQuery({ queryKey: ['me'], queryFn: () => rpc.me.get() })
  const usage = useQuery({ queryKey: ['usage-month'], queryFn: () => rpc.usage.month({}) })
  const card = item.card as unknown as BudgetStopData
  const admin = isBudgetAdmin(me.data?.role)
  const canRaise = (item as Partial<WaitingItem>).canRaise ?? admin
  // Chủ bot không phải admin không vào được trang Quản trị: mở bot để đặt trần.
  return <BudgetStopCard card={card} runId={item.runId} canRaise={canRaise} money={usage.data?.money ?? { currency: 'USD', vndPerUsd: null }} onRaise={admin ? undefined : () => navigate(`/app/${item.botId}`)} />
}

const KNOWN = new Set(['budget_stop', 'tool-approval', 'approval', 'secret-request', 'connect', 'need', 'app-public', 'ask'])
const WHEN_PHONE_SHOWN = 1

/** Thẻ sống dùng chung với chat nên không biết trang đang chứa nó: mọi thao tác xong (thành công hay lỗi) thì làm tươi hai nơi gom thẻ. */
export function useRefreshCards() {
  const qc = useQueryClient()
  useEffect(() => qc.getMutationCache().subscribe((e) => {
    if (e.type === 'updated' && (e.action.type === 'success' || e.action.type === 'error')) {
      void qc.invalidateQueries({ queryKey: ['today'] })
      void qc.invalidateQueries({ queryKey: ['waiting'] })
    }
  }), [qc])
}

/** Một thẻ kèm khung và đường về cuộc chat; dùng ở Hôm nay và Chờ bạn. */
export function CardBox({ item, mascot }: { item: TodayCard; mascot: string }) {
  if (item.late) return <div className="today-card"><LateAskCard item={item} mascot={mascot} /></div>
  const link = item.place ? item.place.link : `/app/${item.botId}`
  return (
    <div className="today-card live">
      {KNOWN.has(item.kind) ? <Live item={item} mascot={mascot} /> : <p className="today-note-s">{item.botName} đang chờ bạn ở một thẻ chưa mở được tại đây.</p>}
      {link && <div className="today-card-foot"><a className="text-act" href={link} onClick={(e) => { e.preventDefault(); navigate(link) }}>Mở trong hội thoại</a></div>}
    </div>
  )
}

/** Khối "Cần bạn trả lời" (bản vẽ Main, DtHomNay): thẻ chờ duyệt, bot hỏi, và câu hỏi bot đã thôi chờ. Điện thoại chỉ hiện thẻ đầu, còn lại sau "Xem thêm". */
export function CardsBlock({ cards }: { cards: TodayCard[] }) {
  const rpc = useRpc()
  useRefreshCards()
  const phone = useMedia(MQ.phone)
  const [all, setAll] = useState(false)
  // Cùng khoá ['bots'] với Shell, chỉ để lấy linh vật của bot.
  const bots = useQuery({ queryKey: ['bots'], queryFn: () => rpc.bots.list({}), refetchInterval: 15_000 })
  const mascotOf = (id: string) => bots.data?.find((b) => b.id === id)?.mascot ?? 'aris'
  const shown = phone && !all ? cards.slice(0, WHEN_PHONE_SHOWN) : cards
  return (
    <section className="today-sec" aria-label="Cần bạn trả lời">
      <div className="today-h"><h2>Cần bạn trả lời</h2><span className="today-n num">{cards.length}</span></div>
      <div className="today-cards">
        {shown.map((c) => <CardBox key={`${c.messageId}-${String(c.card.id ?? '')}`} item={c} mascot={mascotOf(c.botId)} />)}
      </div>
      {phone && !all && cards.length > WHEN_PHONE_SHOWN && <button type="button" className="ghost" onClick={() => setAll(true)}>Xem thêm {cards.length - WHEN_PHONE_SHOWN} thẻ</button>}
    </section>
  )
}
