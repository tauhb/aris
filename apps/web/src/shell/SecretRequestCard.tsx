import { type FormEvent, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { Mascot } from '../components/Mascot.tsx'
import { useRpc } from '../lib/rpc.ts'
import { KIND_LABEL, type SecretKind, valueLabel } from '../lib/secret-kinds.ts'
import { TotpPreview, totpValid } from '../settings/TotpPreview.tsx'
import { useThreadAccess } from './ThreadAccess.tsx'
import { cancelNote } from './ToolApprovalCard.tsx'

export interface SecretRequest {
  kind: 'secret-request'; id: string; botId: string; name: string; secretKind: SecretKind; origins: string[]
  headerName?: string; envName?: string; fields: Array<{ label: string; selectorHint?: string; totp?: true }>; reason: string
  state: 'waiting' | 'provided' | 'declined' | 'cancelled' | 'timeout' | 'stale'; saved?: boolean; since: string; cancelReason?: string
}

const ENDED = {
  declined: { icon: 'x', cls: ' no', text: 'Đã không cung cấp', note: '' },
  cancelled: { icon: 'skip', cls: ' skip', text: 'Đã bỏ thẻ xin', note: '' },
  timeout: { icon: 'x', cls: ' no', text: 'Hết giờ, chưa cung cấp', note: 'quá 24 giờ' },
  stale: { icon: 'skip', cls: ' skip', text: 'Cần xin lại', note: 'hệ thống vừa khởi động lại' },
} as const

type Values = Record<string, string>

/** Thẻ bot xin bí mật (bản vẽ 3C màn 1). Giá trị đi API → runtime, không vào chat; gửi xong xoá khỏi state ngay. */
export function SecretRequestCard({ card, botName, botMascot }: { card: SecretRequest; botName: string; botMascot: string }) {
  const rpc = useRpc()
  const { readOnly: viewing, personName } = useThreadAccess()
  // Chỉ chủ bot, chủ hoặc quản trị space nhập hay từ chối (runtime kiểm lại). Quản trị đang xem thread của người khác vẫn nhập được thẻ này.
  const bots = useQuery({ queryKey: ['bots'], queryFn: () => rpc.bots.list({}), staleTime: 15_000 })
  const canManage = bots.data?.find((b) => b.id === card.botId)?.canManage !== false
  const readOnly = !canManage
  const [vals, setVals] = useState<Values>({})
  const [save, setSave] = useState(true)
  const [sent, setSent] = useState<null | { state: 'provided'; saved: boolean } | { state: 'declined' }>(null)
  const go = useMutation({
    mutationFn: (v: { values?: Record<string, unknown>; save?: boolean }) => v.values
      ? rpc.secrets.provide({ botId: card.botId, cardId: card.id, save: !!v.save, values: v.values })
      : rpc.secrets.decline({ botId: card.botId, cardId: card.id }),
    onSuccess: (_r, v) => setSent(v.values ? { state: 'provided', saved: !!v.save } : { state: 'declined' }),
  })
  const state = sent?.state ?? card.state
  if (state === 'provided') {
    const saved = sent?.state === 'provided' ? sent.saved : !!card.saved
    return <p className="apv-done"><Icon name="check" />Đã cung cấp <code>{card.name}</code><span className="faint">· {saved ? 'đã lưu vào Vault' : 'chỉ cho lượt này'}</span></p>
  }
  if (state !== 'waiting') {
    const e = ENDED[state]
    const note = state === 'cancelled' ? cancelNote(card.cancelReason) : e.note
    return <p className={`apv-done${e.cls}`}><Icon name={e.icon} />{e.text} <code>{card.name}</code>{note && <span className="faint">· {note}</span>}</p>
  }

  const k = card.secretKind
  const inputs: Array<{ key: string; label: string; secret: boolean; totp?: boolean }> = k === 'login'
    ? card.fields.map((f, i) => ({ key: `f${i}`, label: f.label, secret: true, totp: f.totp === true }))
    : k === 'basic' ? [{ key: 'username', label: 'Tên đăng nhập', secret: false }, { key: 'password', label: 'Mật khẩu', secret: true }]
      : [{ key: 'value', label: valueLabel(k, card), secret: true }]
  const ready = inputs.every((x) => (vals[x.key] ?? '').length > 0 && (!x.totp || totpValid(vals[x.key] ?? '')))
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!ready || go.isPending) return
    const values = k === 'login' ? { fields: card.fields.map((f, i) => ({ label: f.label, value: vals[`f${i}`] ?? '' })) }
      : k === 'basic' ? { username: vals.username, password: vals.password } : { value: vals.value }
    setVals({})
    go.mutate({ values, save })
  }
  return (
    <article className="apv sreq" aria-labelledby={`sreq-${card.id}`}>
      <h2 id={`sreq-${card.id}`}><Mascot id={botMascot} size={22} /><span className="apv-title">{botName} cần bí mật</span><span className="apv-meta">{readOnly ? 'đang chờ chủ bot hoặc quản trị' : viewing && personName ? `trong thread của ${personName}` : 'đang chờ bạn'}</span></h2>
      {card.origins.length > 0 && (
        <div className="sreq-origin"><span>Chỉ dùng cho</span>{card.origins.map((o) => <b key={o}>{o}</b>)}</div>
      )}
      <p className="apv-where"><span>Tên <b className="mono">{card.name}</b></span><span>Kiểu <b>{KIND_LABEL[k]}</b></span>
        {k === 'env' && card.envName && <span>Biến <b className="mono">{card.envName}</b></span>}
        {k === 'header' && card.headerName && <span>Header <b className="mono">{card.headerName}</b></span>}</p>
      {card.reason && <p className="sreq-reason">{card.reason}</p>}
      {readOnly ? <p className="muted small">Chờ chủ bot hoặc quản trị space cung cấp. Giá trị không hiện ở đây.</p> : <form className="sreq-form" onSubmit={submit}>
        {inputs.map((x) => (
          <div key={x.key} className="sreq-field">
            <label htmlFor={`sreq-${card.id}-${x.key}`}>{x.label}</label>
            <input id={`sreq-${card.id}-${x.key}`} className={x.secret ? 'pw' : undefined} type={x.secret ? 'password' : 'text'} autoComplete="off" spellCheck={false}
              placeholder={x.totp ? 'Khoá base32 hoặc otpauth://' : undefined} value={vals[x.key] ?? ''} onChange={(e) => setVals({ ...vals, [x.key]: e.target.value })} />
            {x.totp && <TotpPreview value={vals[x.key] ?? ''} />}
          </div>
        ))}
        <label className="switch-row">
          <span className="t">Lưu vào Vault</span>
          <span className="d">{save ? 'Bot dùng lại được ở lượt sau.' : 'Tắt: chỉ dùng cho lượt này rồi bị xoá.'}</span>
          <input type="checkbox" className="switch" role="switch" aria-checked={save} checked={save} onChange={(e) => setSave(e.target.checked)} />
        </label>
        <div className="apv-acts">
          <button type="submit" className="btn-primary" disabled={!ready || go.isPending}>Gửi</button>
          <button type="button" className="cmp-btn" disabled={go.isPending} onClick={() => { setVals({}); go.mutate({}) }}>Không cung cấp</button>
        </div>
      </form>}
      {!readOnly && <p className="sreq-lock"><Icon name="lock" />{save ? 'Giá trị đi thẳng vào Vault, không vào chat và không tới model.' : 'Giá trị chỉ giữ trong lượt này, không vào chat và không tới model.'}</p>}
      {!!go.error && <p className="form-error" role="alert">{(go.error as Error).message}</p>}
    </article>
  )
}
