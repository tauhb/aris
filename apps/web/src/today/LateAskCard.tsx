import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { TodayCard } from '@aris/contracts'
import { Mascot } from '../components/Mascot.tsx'
import { navigate } from '../lib/route.ts'
import { useRpc } from '../lib/rpc.ts'
import { fmtDay, fmtHm } from '../lib/time.ts'

/** Câu hỏi bot đã thôi chờ (bản vẽ Main, ChiTiet C): vẫn trả lời muộn được, câu trả lời gửi thành tin mới kèm câu hỏi gốc. */
export function LateAskCard({ item, mascot }: { item: TodayCard; mascot: string }) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const [answer, setAnswer] = useState('')
  const question = String(item.card.question ?? '')
  const cardId = String(item.card.id ?? '')
  const at = item.since ? new Date(item.since) : null
  const when = at ? `${fmtHm(at)} ${fmtDay(at)}` : ''
  const send = useMutation({
    mutationFn: () => rpc.today.answerExpired({ messageId: item.messageId, cardId, answer: answer.trim() }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['today'] }),
  })
  const text = answer.trim()
  return (
    <article className="today-late" aria-label="Bot đã thôi chờ">
      <div className="today-late-h"><Mascot id={mascot} size={20} /><span className="who">{item.botName}</span><span className="today-tag">Bot đã thôi chờ</span>{when && <time>{when}</time>}</div>
      <p className="q">{question}</p>
      <p className="today-note-s">Câu hỏi đã quá 24 giờ. Bạn vẫn trả lời được: câu trả lời gửi thành tin mới cho bot, kèm câu hỏi gốc.</p>
      <label className="today-field"><span>Câu trả lời</span><textarea rows={2} maxLength={2000} value={answer} onChange={(e) => setAnswer(e.target.value)} /></label>
      {text && <p className="today-preview"><span>Bot sẽ nhận tin:</span> Trả lời câu hỏi lúc {when}: «{question}» → {text}</p>}
      {send.isError && <p className="today-err" role="alert">Chưa gửi được. Thử lại sau.</p>}
      <div className="today-acts">
        <button type="button" className="btn-primary" disabled={!text || send.isPending} onClick={() => send.mutate()}>Gửi cho {item.botName}</button>
        <a className="text-act" href={`/app/${item.botId}`} onClick={(e) => { e.preventDefault(); navigate(`/app/${item.botId}`) }}>Mở trong hội thoại</a>
      </div>
    </article>
  )
}
