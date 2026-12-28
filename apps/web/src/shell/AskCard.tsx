import { type FormEvent, useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { type IconName, Icon } from '../components/Icon.tsx'
import { Mascot } from '../components/Mascot.tsx'
import { useRpc } from '../lib/rpc.ts'
import { useThreadAccess } from './ThreadAccess.tsx'
import { cancelNote } from './ToolApprovalCard.tsx'

export interface Ask {
  kind: 'ask'; id: string; botId: string; question: string; options: string[]; multiple: boolean; allowText: boolean
  state: 'waiting' | 'answered' | 'cancelled' | 'timeout' | 'stale'; answer?: string | string[]; since: string; cancelReason?: string
}

const ENDED: Record<'cancelled' | 'timeout' | 'stale', { icon: IconName; text: string; note: string }> = {
  cancelled: { icon: 'skip', text: 'Đã bỏ câu hỏi', note: '' },
  timeout: { icon: 'x', text: 'Hết giờ, chưa trả lời', note: 'quá 24 giờ' },
  stale: { icon: 'skip', text: 'Cần hỏi lại', note: 'hệ thống vừa khởi động lại' },
}

/** Thẻ bot hỏi người (ask_user): lựa chọn một hoặc nhiều, ô trả lời bằng chữ. */
export function AskCard({ card, botName, botMascot }: { card: Ask; botName: string; botMascot: string }) {
  const rpc = useRpc()
  const { readOnly, personName } = useThreadAccess()
  const [picked, setPicked] = useState<string[]>([])
  const [text, setText] = useState('')
  const [sent, setSent] = useState<string | string[] | null>(null)
  const go = useMutation({
    mutationFn: (answer: string | string[]) => rpc.human.answer({ botId: card.botId, cardId: card.id, answer }),
    onSuccess: (_r, a) => setSent(a),
  })
  const answer = sent ?? card.answer
  const state = sent ? 'answered' : card.state
  if (state === 'cancelled' || state === 'timeout' || state === 'stale') {
    const e = ENDED[state]
    const note = state === 'cancelled' ? cancelNote(card.cancelReason) : e.note
    return <p className={`apv-done${state === 'timeout' ? ' no' : ' skip'}`}><Icon name={e.icon} />{e.text} <q>{card.question}</q>{note && <span className="faint">· {note}</span>}</p>
  }
  const head = (meta: string) => (
    <h2 id={`ask-${card.id}`}><Mascot id={botMascot} size={22} /><span className="apv-title">{botName} hỏi {readOnly && personName ? personName : 'bạn'}</span><span className={`apv-meta${state === 'answered' ? ' done' : ''}`}>{meta}</span></h2>
  )
  if (state === 'answered') {
    return (
      <article className="apv ask" aria-labelledby={`ask-${card.id}`}>
        {head('đã trả lời')}
        <p>{card.question}</p>
        <p className="ask-answered"><Icon name="check" /><span>{Array.isArray(answer) ? answer.join(', ') : answer}</span></p>
      </article>
    )
  }
  if (readOnly) {
    return (
      <article className="apv ask" aria-labelledby={`ask-${card.id}`}>
        {head('đang chờ')}
        <p>{card.question}</p>
        {card.options.length > 0 && <ul className="ask-ro">{card.options.map((o) => <li key={o}>{o}</li>)}</ul>}
        <p className="muted small">Chờ {personName ?? 'người của thread'} trả lời.</p>
      </article>
    )
  }
  const typed = text.trim()
  const value = card.multiple ? [...picked, ...(typed ? [typed] : [])] : typed || picked[0]
  const ready = Array.isArray(value) ? value.length > 0 : !!value
  const submit = (e: FormEvent) => { e.preventDefault(); if (ready && !go.isPending) go.mutate(value!) }
  const toggle = (o: string) => setPicked(card.multiple ? (picked.includes(o) ? picked.filter((x) => x !== o) : [...picked, o]) : [o])
  return (
    <article className="apv ask" aria-labelledby={`ask-${card.id}`}>
      {head('đang chờ')}
      <p>{card.question}</p>
      <form className="ask-form" onSubmit={submit}>
        {card.options.length > 0 && (
          <fieldset className="ask-opts">
            <legend className="visually-hidden">Lựa chọn</legend>
            {card.options.map((o) => (
              <label key={o} className="ask-opt">
                <input type={card.multiple ? 'checkbox' : 'radio'} name={`ask-${card.id}`} checked={picked.includes(o)} onChange={() => toggle(o)} />{o}
              </label>
            ))}
          </fieldset>
        )}
        <div className="ask-answer">
          {card.allowText && <input value={text} onChange={(e) => setText(e.target.value)} maxLength={4000}
            placeholder={card.options.length ? 'Hoặc trả lời bằng chữ' : 'Câu trả lời của bạn'} aria-label={card.options.length ? 'Trả lời khác' : 'Câu trả lời'} />}
          <button type="submit" className="btn-primary" disabled={!ready || go.isPending}>Gửi</button>
        </div>
      </form>
      {go.error && <p className="form-error" role="alert">{(go.error as Error).message}</p>}
    </article>
  )
}
