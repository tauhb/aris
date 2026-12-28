import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { Mascot } from '../components/Mascot.tsx'
import { useRpc } from '../lib/rpc.ts'
import { fmtListTime } from '../lib/time.ts'
import { Overlay } from '../routines/Overlay.tsx'

export interface BotMessageCard {
  kind: 'bot-message'
  chainId: string
  direction: 'in' | 'reply' | 'stopped'
  peers: Array<{ botId: string; name: string; mascot: string }>
  summary: string
  waitingFor?: string[]
  reason?: 'hop' | 'runs' | 'wakes' | 'wakes_other' | 'repeat' | 'cycle' | 'rate' | 'breaker'
}

const STOP: Record<'hop' | 'runs' | 'repeat' | 'cycle' | 'rate' | 'breaker', string> = {
  hop: 'quá số lần chuyển liên tiếp',
  runs: 'chuỗi đã dùng hết lượt',
  repeat: 'tin giao lặp lại gần như nguyên văn',
  cycle: 'việc đang đi vòng giữa các bot',
  rate: 'hai bot giao việc cho nhau quá dày',
  breaker: 'chuỗi đã bị ngắt trước đó',
}
const stopText = (r: BotMessageCard['reason']) => (r && r in STOP ? STOP[r as keyof typeof STOP] : STOP.hop)
// Số lượt và số phút khớp MAX_SELF_WAKES và SELF_WAKE_WINDOW_MS ở runtime (bots/wake-limit.ts).
const WAKE_SAY = { wakes: 'đã tự chạy 20 lượt trong 60 phút, tạm dừng các lượt tự chạy mới.', wakes_other: 'đang tạm dừng nhận việc.' }
const WAKE_NEXT = 'Nhắn một câu để chạy tiếp.'
/** "Bin", "Bin và Mai", "Bin, Mai và Lan". */
const names = (ns: string[]) => ns.length < 2 ? (ns[0] ?? '') : `${ns.slice(0, -1).join(', ')} và ${ns.at(-1)}`

/** Dòng nhỏ trong luồng chat: ai giao việc, ai đã trả lời, hay chuỗi bị dừng. Bấm để xem cả luồng ngang. */
export function BotMessageLine({ card, at }: { card: BotMessageCard; at: Date }) {
  const [open, setOpen] = useState(false)
  const btn = useRef<HTMLButtonElement>(null)
  // Hai việc giao cùng một bot về cùng lượt: tên và linh vật chỉ hiện một lần.
  const peers = card.peers.filter((p, i, all) => all.findIndex((x) => x.botId === p.botId) === i)
  const peerNames = [...new Set(peers.map((p) => p.name))]
  const who = names(peerNames)
  const stopped = card.direction === 'stopped'
  // Chạm trần tự chạy: hai lý do này có câu riêng, không dùng bảng STOP.
  const wake = stopped && (card.reason === 'wakes' || card.reason === 'wakes_other') ? card.reason : null
  const waiting = card.waitingFor?.length ? ` · Còn chờ ${names(card.waitingFor)}` : ''
  // Câu dạng chữ thường để đặt tên truy cập cho nút, giúp phân biệt các dòng với nhau.
  const sentence = wake ? `${who} ${WAKE_SAY[wake].replace(/\.$/, '')}${wake === 'wakes' ? `. ${WAKE_NEXT.replace(/\.$/, '')}` : ''}`
    : stopped ? `Dừng giao việc cho ${who}: ${stopText(card.reason)}`
    : card.direction === 'in' ? `${who} giao việc${card.summary ? ` · ${card.summary}` : ''}` : `${who} đã trả lời${waiting}`
  const bold = (ns: string[]) => ns.flatMap((n, i) => [i === 0 ? '' : i === ns.length - 1 ? ' và ' : ', ', <b key={n}>{n}</b>])
  const close = () => { setOpen(false); btn.current?.focus() }
  const body = wake === 'wakes'
    ? <>{bold(peerNames)} {WAKE_SAY.wakes}<span className="next">{WAKE_NEXT}</span></>
    : wake === 'wakes_other' ? <>{bold(peerNames)} {WAKE_SAY.wakes_other}</>
      : stopped
        ? <>Dừng giao việc cho {bold(peerNames)}: {stopText(card.reason)}</>
        : card.direction === 'in'
          ? <>{bold(peerNames)} giao việc{card.summary && <i> · {card.summary}</i>}</>
          : <>{bold(peerNames)} đã trả lời{waiting && <i>{waiting}</i>}</>
  const cls = `bm${stopped ? ' stop' : ''}${wake ? ' wake' : ''}`
  const inner = (
    <>
      {stopped
        ? <Icon name="warn" />
        : <span className="ppl">{peers.map((p) => <Mascot key={p.botId} id={p.mascot} size={20} />)}</span>}
      <span className="t">{body}</span>
      <time>{fmtListTime(new Date(at))}</time>
    </>
  )
  return (
    <div className="bm-wrap">
      {card.chainId
        ? <button ref={btn} type="button" className={cls} aria-label={`${sentence}, xem luồng giao việc`} onClick={() => setOpen(true)}>{inner}</button>
        // Dòng từ lịch không có chuỗi để mở: chỉ hiện chữ, không phải nút.
        : <p className={cls}>{inner}</p>}
      {open && <BotFlowDialog chainId={card.chainId} onClose={close} />}
    </div>
  )
}

/** Phần đầu của tin dài: API chỉ trả phần đầu, độ dài thật nằm riêng. */
const shown = (text: string, total?: number | null) => total && total > text.length ? `${text}\n… (cả bản dài ${total.toLocaleString('vi-VN')} ký tự)` : text

/** Overlay luồng ngang: mỗi lượt giao việc kèm kết quả ngay dưới; lượt chưa trả lời hiện mờ. */
export function BotFlowDialog({ chainId, onClose }: { chainId: string; onClose: () => void }) {
  const rpc = useRpc()
  const closeBtn = useRef<HTMLButtonElement>(null)
  // Mở hộp thì đưa tiêu điểm vào nút đóng.
  useEffect(() => { closeBtn.current?.focus() }, [])
  const q = useQuery({ queryKey: ['botMessages', 'chain', chainId], queryFn: () => rpc.botMessages.chain({ chainId }) })
  // Hàng "reply" bỏ đi vì kết quả đã nằm dưới lượt giao việc tương ứng.
  const items = (q.data?.items ?? []).filter((m) => m.kind !== 'reply')
  return (
    <Overlay onClose={onClose}>
      <section className="bx flow" role="dialog" aria-modal="true" aria-label="Luồng giao việc">
        <header className="bx-head">Luồng giao việc<button ref={closeBtn} type="button" className="icon-btn" aria-label="Đóng" onClick={onClose}><Icon name="x" /></button></header>
        {q.isSuccess && items.length === 0 && <p className="bx-empty">Chưa có tin nào trong luồng này.</p>}
        {q.error && <p className="form-error bx-empty" role="alert">{(q.error as Error).message}</p>}
        {items.map((m) => m.kind === 'stopped'
          ? <div key={m.id} className="step stop"><Icon name="warn" /><div className="h"><span>Đã dừng</span><time>{fmtListTime(new Date(m.createdAt))}</time></div><p>{m.text}</p></div>
          : (
            <div key={m.id} className="flow-pair">
              <div className="step">
                <Mascot id={m.from.mascot} size={24} />
                <div className="h"><span><b>{m.from.name}</b> giao <b>{m.to.name}</b></span><time>{fmtListTime(new Date(m.createdAt))}</time></div>
                <p>{shown(m.text, m.textLength)}</p>
              </div>
              <div className={`step r${m.result ? '' : ' none'}`}>
                <Mascot id={m.to.mascot} size={24} />
                <div className="h"><span><b>{m.to.name}</b>{m.result ? ' trả lời' : ''}</span>{m.result && m.finishedAt && <time>{fmtListTime(new Date(m.finishedAt))}</time>}</div>
                <p>{m.result === null ? 'Chưa trả lời' : shown(m.result, m.resultLength)}</p>
              </div>
            </div>
          ))}
      </section>
    </Overlay>
  )
}
