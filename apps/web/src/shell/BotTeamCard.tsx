import { useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { Mascot } from '../components/Mascot.tsx'
import { useRpc } from '../lib/rpc.ts'
import { fmtListTime } from '../lib/time.ts'
import { BotFlowDialog } from './BotMessageLine.tsx'

export interface BotTeamCardData { kind: 'bot-team'; fromRunId: string; chainId: string }

type Item = { id: string; botId: string; name: string; mascot: string; state: 'working' | 'needs_you' | 'done' | 'failed'; summary: string; startedAt: Date; finishedAt: Date | null; waitingKind: string | null }

const names = (ns: string[]) => ns.length < 2 ? (ns[0] ?? '') : `${ns.slice(0, -1).join(', ')} và ${ns.at(-1)}`
const bold = (ns: string[]) => ns.flatMap((n, i) => [i === 0 ? '' : i === ns.length - 1 ? ' và ' : ', ', <b key={n}>{n}</b>])
/** Thời gian đã chạy, tính theo phút như bản vẽ. */
const elapsed = (at: Date) => { const m = Math.floor((Date.now() - at.getTime()) / 60_000); return m < 1 ? 'dưới 1 phút' : `${m} phút` }
const WAIT = { 'tool-approval': 'Cần anh duyệt', approval: 'Cần anh duyệt', ask: 'Cần anh trả lời', 'secret-request': 'Cần anh nhập bí mật', need: 'Cần anh cầm máy' } as Record<string, string>

const allFinished = (it?: Array<{ state: string }>) => !!it && it.length > 0 && it.every((x) => x.state === 'done' || x.state === 'failed')

/** Khối trực tiếp trong chat của bot giao việc: từng bot đang làm gì; xong hết thì thu thành một dòng. */
export function BotTeamCard({ card, onOpenBot }: { card: BotTeamCardData; onOpenBot: (botId: string) => void }) {
  const rpc = useRpc()
  const [open, setOpen] = useState(false)
  const btn = useRef<HTMLButtonElement>(null)
  // Còn việc chưa xong thì hỏi lại mỗi 5 giây; xong hết thì dừng. Tab ẩn thì react-query tự không hỏi.
  const q = useQuery({
    queryKey: ['bot-team', card.fromRunId], queryFn: () => rpc.botMessages.team({ fromRunId: card.fromRunId }),
    refetchInterval: (query) => (query.state.status === 'error' || allFinished(query.state.data?.items) ? false : 5000),
    // Xong hết thì dữ liệu không đổi nữa: không hỏi lại khi quay lại tab hay gắn lại trong lịch sử dài.
    staleTime: (query) => (allFinished(query.state.data?.items) ? Infinity : 0),
  })
  const items = (q.data?.items ?? []) as Item[]
  if (items.length === 0) return null
  const finished = (x: Item) => x.state === 'done' || x.state === 'failed'
  const doneN = items.filter(finished).length
  const close = () => { setOpen(false); btn.current?.focus() }

  if (doneN === items.length) {
    // Hai việc giao cùng một bot: tên và linh vật chỉ hiện một lần.
    const ok = [...new Set(items.filter((x) => x.state === 'done').map((x) => x.name))]
    const bad = [...new Set(items.filter((x) => x.state === 'failed').map((x) => x.name))]
    const faces = items.filter((x, i) => items.findIndex((y) => y.botId === x.botId) === i)
    const last = items.reduce<Date | null>((m, x) => x.finishedAt && (!m || new Date(x.finishedAt) > m) ? new Date(x.finishedAt) : m, null)
    const sentence = [ok.length ? `${names(ok)} đã trả lời` : '', ...bad.map((n) => `${n} báo lỗi`)].filter(Boolean).join(', ')
    return (
      <div className="bm-wrap">
        <button ref={btn} type="button" className="bm" aria-label={`Xem luồng giao việc: ${sentence}`} onClick={() => setOpen(true)}>
          <span className="ppl">{faces.map((x) => <Mascot key={x.botId} id={x.mascot} size={20} />)}</span>
          {/* Trình đọc màn hình đọc aria-label của nút; chữ hiện chỉ có một bản để chép trang không lặp câu. */}
          <span className="t">
            {ok.length > 0 && <>{bold(ok)} đã trả lời</>}
            {ok.length > 0 && bad.length > 0 && ', '}
            {bad.map((n, i) => <span key={n}>{i > 0 && ', '}<b>{n}</b> báo lỗi</span>)}
          </span>
          {last && <time>{fmtListTime(last)}</time>}
        </button>
        {open && <BotFlowDialog chainId={card.chainId} onClose={close} />}
      </div>
    )
  }

  return (
    <section className="team" aria-label="Các bot đang phối hợp">
      <header>Đang phối hợp<span>{doneN}/{items.length} xong</span></header>
      {items.map((x) => (
        <button key={x.id} type="button" className={`mate${x.state === 'needs_you' ? ' need' : ''}${x.state === 'failed' ? ' fail' : ''}`} aria-label={`Mở chat của ${x.name}`} onClick={() => onOpenBot(x.botId)}>
          <Mascot id={x.mascot} size={24} working={x.state === 'working'} />
          <span className="t">
            <b>{x.name}</b>
            <span>{x.state === 'done' ? 'Đã trả lời' : x.state === 'failed' ? 'Báo lỗi' : x.state === 'needs_you' ? (WAIT[x.waitingKind ?? ''] ?? 'Cần anh duyệt') : x.summary}</span>
          </span>
          <span className="mr">
            {x.state === 'needs_you' ? <span className="open">Mở</span>
              : finished(x) ? <>{x.state === 'done' ? <span className="ok"><Icon name="check" /></span> : <span className="bad"><Icon name="warn" /></span>}{x.finishedAt && fmtListTime(new Date(x.finishedAt))}</>
              : <><span className="spin" aria-hidden="true" />{elapsed(new Date(x.startedAt))}</>}
          </span>
        </button>
      ))}
    </section>
  )
}
