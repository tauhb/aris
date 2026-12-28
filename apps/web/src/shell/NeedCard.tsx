import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { useRpc } from '../lib/rpc.ts'
import { navigate } from '../lib/route.ts'
import { useThreadAccess } from './ThreadAccess.tsx'

export interface Need { kind: 'need'; id: string; botId: string; reason: string; frameFileId: string | null; state: 'waiting' | 'done' | 'skipped' | 'timeout'; since: string }

const mins = (iso: string) => Math.max(1, Math.round((Date.now() - new Date(iso).getTime()) / 60_000))

/** Thẻ "Cần bạn": bot đang chờ người (mã OTP, captcha). Mã gửi qua ô an toàn chỉ đi vào trang, không vào chat. */
export function NeedCard({ card, botName }: { card: Need; botName: string }) {
  const rpc = useRpc()
  const { readOnly, personName } = useThreadAccess()
  const [secret, setSecret] = useState<string | null>(null)
  const take = useMutation({ mutationFn: () => rpc.computer.take({ botId: card.botId }), onSuccess: () => navigate(`/app/${card.botId}/computer`) })
  const skip = useMutation({ mutationFn: () => rpc.computer.needAnswer({ botId: card.botId, cardId: card.id, action: 'skip' }) })
  const send = useMutation({ mutationFn: (value: string) => rpc.computer.typeSecret({ botId: card.botId, cardId: card.id, value, submit: true }), onSuccess: () => setSecret(null) })
  const err = (take.error ?? skip.error ?? send.error) as Error | null
  if (card.state !== 'waiting') {
    const done = card.state === 'done' ? 'Đã xong' : card.state === 'skipped' ? 'Đã bỏ qua' : 'Hết giờ chờ'
    return <p className="need-done"><Icon name="check" />{botName} đã nhờ: {card.reason} · {done}</p>
  }
  return (
    <article className="need" aria-labelledby={`need-${card.id}`}>
      <h2 id={`need-${card.id}`}>{card.reason}<span className="need-tag">{botName} đang chờ · {mins(card.since)} phút</span></h2>
      <div className="need-body">
        {card.frameFileId && (
          <button type="button" className="need-shot" aria-label="Mở màn hình máy" onClick={() => navigate(`/app/${card.botId}/computer`)}>
            <img src={`/api/files/${card.frameFileId}`} alt={`Màn hình máy ${botName} lúc nhờ bạn`} />
          </button>
        )}
        {readOnly ? <div className="need-side"><p className="muted small">Chờ {personName ?? 'người của thread'} làm trên máy hoặc gửi mã cho {botName}.</p></div> : <div className="need-side">
          <p>Bạn làm thẳng trên máy, hoặc gửi mã cho {botName} qua ô an toàn: mã chỉ được gõ vào trang, không lưu vào lịch sử chat.</p>
          {secret === null ? (
            <div className="need-acts">
              <button type="button" className="btn-primary" disabled={take.isPending} onClick={() => take.mutate()}><Icon name="hand" />Mở máy và nhập</button>
              <button type="button" className="ghost" onClick={() => setSecret('')}><Icon name="key" />Gửi mã an toàn</button>
              <button type="button" className="ghost" disabled={skip.isPending} onClick={() => skip.mutate()}>Bỏ qua việc này</button>
            </div>
          ) : (
            <form className="need-acts" onSubmit={(e) => { e.preventDefault(); if (secret) send.mutate(secret) }}>
              <label htmlFor={`code-${card.id}`} className="visually-hidden">Mã gửi cho {botName}</label>
              <input id={`code-${card.id}`} type="password" autoComplete="one-time-code" inputMode="numeric" ref={(el) => el?.focus()} value={secret}
                onChange={(e) => setSecret(e.target.value)} placeholder="Nhập mã" />
              <button type="submit" className="btn-primary" disabled={!secret || send.isPending}>Gửi vào trang</button>
              <button type="button" className="ghost" onClick={() => setSecret(null)}>Huỷ</button>
            </form>
          )}
          {err && <p className="form-error" role="alert">{err.message}</p>}
        </div>}
      </div>
    </article>
  )
}
