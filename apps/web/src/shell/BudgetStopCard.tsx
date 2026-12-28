import { useState, type MouseEvent } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { dateVi, formatMoney, safeMoney, type MoneyPolicy } from '../lib/money.ts'
import { adminPath, navigate } from '../lib/route.ts'
import { useRpc } from '../lib/rpc.ts'
import { fmtHm } from '../lib/time.ts'

export interface BudgetStopData {
  kind: 'budget_stop'; scope: string; scopeId: string; name: string; spentUsd: number; limitUsd: number; resetsAt: string
  /** false: kiểm lại không thấy trần nào bị vượt (vừa nâng trần, DB lỗi): không số liệu, không tháng. */
  figures?: boolean
  /** GĐ 3: thẻ của lượt đang đỗ chờ ngân sách. Không có: thẻ báo đã dừng như trước. */
  state?: 'waiting' | 'resumed' | 'cancelled' | 'expired'
  needUsd?: number; expiresAt?: string; decidedBy?: string
}

const whose = (c: BudgetStopData) => (c.scope === 'user' ? 'của anh' : c.scope === 'department' ? `của ${c.name.replace(/^Phòng /, 'phòng ')}` : c.scope === 'bot' ? `của ${c.name.replace(/^Bot /, 'bot ')}` : 'của công ty')

/** Ai thấy nút Nâng trần: chủ hoặc admin công ty; chủ bot chỉ với trần của chính bot đó (khớp bots.setBudget ở máy chủ). */
export const isBudgetAdmin = (role?: string) => role === 'owner' || role === 'admin'
export function canRaiseBudget(v: { role?: string; meId?: string; botId?: string; botOwnerId?: string }, card: { scope: string; scopeId?: string }): boolean {
  if (isBudgetAdmin(v.role)) return true
  return card.scope === 'bot' && !!v.meId && v.botOwnerId === v.meId && card.scopeId === v.botId
}

/** Huỷ việc đang chờ: không hoàn tác được nên hỏi lại một bước. */
function CancelParked({ runId, label = 'Huỷ việc', confirm = 'Huỷ hẳn việc này? Không hoàn tác được.', yes = 'Huỷ hẳn' }: { runId: string; label?: string; confirm?: string; yes?: string }) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const [asking, setAsking] = useState(false)
  const cancel = useMutation({
    mutationFn: () => rpc.runs.cancelParked({ runId }),
    onSettled: () => { void qc.invalidateQueries({ queryKey: ['waiting'] }); void qc.invalidateQueries({ queryKey: ['today'] }) },
  })
  if (cancel.isError) return <span role="alert">{cancel.error.message}</span>
  if (cancel.isSuccess) return <span>Đã huỷ việc này</span>
  if (!asking) return <button type="button" className="btn-secondary sm" onClick={() => setAsking(true)}>{label}</button>
  return (
    <>
      <span>{confirm}</span>
      <button type="button" className="btn-secondary sm" disabled={cancel.isPending} onClick={() => cancel.mutate()}>{yes}</button>
      <button type="button" className="text-act" onClick={() => setAsking(false)}>Thôi</button>
    </>
  )
}

export interface ModelOutageData { kind: 'model_outage'; state: 'waiting' | 'retrying' | 'resumed' | 'cancelled' | 'expired' | 'moved' | 'failed'; botId: string; retryAt: string; expiresAt?: string; decidedBy?: string; /** Lượt đã chạy công cụ: chỉ nối được đúng phiên cũ. */ toolsRan?: boolean }

const OUTAGE_DONE = { resumed: 'Đã thử lại sau khi AI gián đoạn', cancelled: 'Đã dừng việc đang chờ AI', expired: 'AI gián đoạn quá 24 giờ nên việc này đã dừng', failed: 'Thử lại sau khi AI gián đoạn không thành công', moved: 'AI đã gián đoạn, việc này chuyển sang chờ việc khác', retrying: 'Đang thử lại…' } as const

/** Mọi model đang lỗi tạm thời: lượt đỗ, hệ thống tự chạy lại. Người trong cuộc thử ngay hoặc dừng được. */
export function ModelOutageCard({ card, runId, nameOf }: { card: ModelOutageData; runId?: string | null; nameOf?: (userId: string) => string }) {
  const rpc = useRpc()
  // Giờ thử của lần đã bấm: ẩn nút tới khi thẻ đổi (đỗ lại thì có giờ mới, nút hiện lại).
  const [sentFor, setSentFor] = useState<string | null>(null)
  const retry = useMutation({ mutationFn: (id: string) => rpc.runs.retryParked({ runId: id }), onSuccess: () => setSentFor(card.retryAt) })
  if (card.state === 'retrying' || (card.state === 'waiting' && sentFor === card.retryAt)) return <p className="ms-line" role="status"><Icon name="restart" /><span>{OUTAGE_DONE.retrying}</span></p>
  if (card.state !== 'waiting') {
    const who = card.state === 'cancelled' && card.decidedBy ? nameOf?.(card.decidedBy) : ''
    return <p className="ms-line"><Icon name={card.state === 'resumed' ? 'check' : 'warn'} /><span>{OUTAGE_DONE[card.state]}{who ? ` (${who})` : ''}</span></p>
  }
  return (
    <div className="bs-card" role="status">
      <Icon name="warn" />
      <div className="bs-main">
        <span>AI đang gián đoạn, sẽ tự thử lại lúc {fmtHm(card.retryAt)}</span>
        {card.toolsRan && <span>Nếu đổi model chính lúc này, bạn sẽ phải gửi lại yêu cầu.</span>}
        {retry.isError && <span role="alert">{retry.error.message}</span>}
        {runId && (
          <span className="bs-acts">
            <button type="button" className="btn-primary sm" disabled={retry.isPending} onClick={() => retry.mutate(runId)}>Thử lại ngay</button>
            <CancelParked runId={runId} label="Dừng" confirm="Dừng hẳn việc này?" yes="Dừng hẳn" />
          </span>
        )}
      </div>
    </div>
  )
}

const DONE = { resumed: 'Đã có ngân sách, bot chạy tiếp', cancelled: 'Đã huỷ việc đang chờ ngân sách', expired: 'Đã huỷ vì chờ ngân sách quá 7 ngày' } as const

/** Thẻ "Đã chạm trần": bot dừng trước lời gọi model kế tiếp. Số theo đơn vị công ty; người không có quyền được chỉ tới admin. */
export function BudgetStopCard({ card, canRaise, money, onRaise, runId, nameOf }: { card: BudgetStopData; canRaise: boolean; money: MoneyPolicy; runId?: string | null; nameOf?: (userId: string) => string; /** Chủ bot không phải admin: mở cài đặt bot thay vì trang Quản trị (họ không vào được). */ onRaise?: () => void }) {
  const m = safeMoney(money)
  const figures = card.figures !== false && card.limitUsd > 0
  const month = figures && card.resetsAt ? Number(card.resetsAt.slice(5, 7)) - 1 || 12 : null
  const reopen = figures && card.resetsAt ? `Mở lại ngày ${dateVi(card.resetsAt)}` : 'Mở lại vào đầu tháng sau'
  const go = (path: string) => (e: MouseEvent) => { e.preventDefault(); navigate(path) }
  const raise = `${adminPath('budget')}?scope=${card.scope}&id=${encodeURIComponent(card.scopeId)}`
  if (card.state && card.state !== 'waiting') {
    const who = card.state === 'cancelled' && card.decidedBy ? nameOf?.(card.decidedBy) : ''
    return <p className="ms-line"><Icon name={card.state === 'resumed' ? 'check' : 'warn'} /><span>{DONE[card.state]}{who ? ` (${who})` : ''}</span></p>
  }
  const actions = (
    <span className="bs-acts">
      {canRaise && onRaise && <button type="button" className="btn-primary sm" onClick={onRaise}>Nâng trần</button>}
      {canRaise && !onRaise && <a className="btn-primary sm" href={raise} onClick={go(raise)}>Nâng trần</a>}
      {card.state === 'waiting' ? runId && <CancelParked runId={runId} /> : <a className="btn-secondary sm" href="/app?settings=usage" onClick={go('/app?settings=usage')}>Xem Usage</a>}
    </span>
  )
  if (card.state === 'waiting') {
    return (
      <div className="bs-card" role="status">
        <Icon name="warn" />
        <div className="bs-main">
          <b>Đang chờ ngân sách</b>
          <span>
            Trần chi tiêu {card.figures === false ? 'của công ty' : whose(card)}
            {figures ? <>: đã dùng {formatMoney(card.spentUsd, m)} trên {formatMoney(card.limitUsd, m)}{month ? ` tháng ${month}` : ''}, còn {formatMoney(Math.max(0, card.limitUsd - card.spentUsd), m)}</> : ''}.
            {card.needUsd ? ` Bước tiếp theo cần khoảng ${formatMoney(card.needUsd, m)}.` : ''}
            {card.expiresAt ? ` Chưa có ngân sách thì việc này tự huỷ ngày ${dateVi(card.expiresAt.slice(0, 10))}.` : ''}
          </span>
          <span>{canRaise ? 'Sau khi nâng trần, bot chạy tiếp trong khoảng một phút.' : 'Nhờ admin công ty nâng trần, bot sẽ tự chạy tiếp.'}</span>
          {actions}
        </div>
      </div>
    )
  }
  return (
    <div className="bs-card" role="status">
      <Icon name="warn" />
      <div className="bs-main">
        <b>Đã chạm trần chi tiêu {card.figures === false ? 'của công ty' : whose(card)}</b>
        <span>
          {figures && <>Đã dùng {formatMoney(card.spentUsd, m)} trên trần {formatMoney(card.limitUsd, m)}{month ? ` tháng ${month}` : ''}. </>}
          Bot dừng trước lời gọi model kế tiếp. {reopen}{canRaise ? ' hoặc khi nâng trần.' : ', hoặc nhờ admin công ty nâng trần.'}
        </span>
        {actions}
      </div>
    </div>
  )
}
