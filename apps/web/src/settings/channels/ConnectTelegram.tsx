import { type FormEvent, useRef, useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { Icon } from '../../components/Icon.tsx'
import { useRpc } from '../../lib/rpc.ts'
import { useDialogTrap } from '../../lib/useDialogTrap.ts'
import { apiErrText } from '../ApiKeyDialog.tsx'
import { ChannelLogo } from '../../components/ChannelLogo.tsx'
import { usePickBot } from './usePickBot.ts'

/** Hộp Nối Telegram (bản vẽ noi-telegram-*): một ô token, che chữ; server kiểm getMe, đặt webhook rồi mới lưu. Token không đọc lại được.
 *  reconnectId: hộp "Nối lại" của kênh đã có; để trống token thì đặt lại webhook bằng token đã lưu. */
export function ConnectTelegram({ onClose, onDone, reconnectId }: { onClose(): void; onDone(channelId: string): void; reconnectId?: string }) {
  const rpc = useRpc()
  const pickBot = usePickBot()
  const [token, setToken] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const save = useMutation({
    mutationFn: async () => {
      if (reconnectId) { await rpc.channels.reconnect({ channelId: reconnectId, ...(token.trim() ? { token: token.trim() } : {}) }); return { channelId: reconnectId } }
      const botId = await pickBot()
      if (!botId) throw new Error('Cần một bot của bạn để trả lời khách')
      return rpc.channels.connectTelegram({ token: token.trim(), botId })
    },
    onSuccess: (r) => onDone(r.channelId),
    onError: (e) => setErr(apiErrText(e)),
  })
  const boxRef = useRef<HTMLDivElement>(null)
  const { requestClose } = useDialogTrap(boxRef, { onClose, busy: save.isPending })
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if ((token.trim() || reconnectId) && !save.isPending) { setErr(null); save.mutate() }
  }
  return (
    <div className="ng-overlay" onPointerDown={(e) => { if (e.target === e.currentTarget) requestClose() }}>
      <div ref={boxRef} className="ng kn-dlg ch-connect" role="dialog" aria-modal="true" aria-labelledby="chc-h">
        <div className="ng-head"><ChannelLogo kind="telegram" /><h2 id="chc-h">Nối Telegram</h2><button type="button" className="icon-btn" aria-label="Đóng" disabled={save.isPending} onClick={onClose}><Icon name="x" /></button></div>
        <form className="kn-form" onSubmit={submit}>
          <div className="field"><label htmlFor="chc-token">Token từ BotFather</label>
            <input id="chc-token" type="password" value={token} autoComplete="off" spellCheck={false} autoFocus onChange={(e) => { setToken(e.target.value); setErr(null) }} /></div>
          <p className="kn-note">Trong nhóm, bot phải là admin mới nhận được cảm xúc (👍/👎) làm đánh giá.</p>
          {err && <p className="form-error" role="alert">{err}</p>}
          <div className="kn-end"><button type="submit" className="kn-btn primary" disabled={(!token.trim() && !reconnectId) || save.isPending}>{save.isPending ? 'Đang kiểm…' : 'Kiểm và nối'}</button></div>
        </form>
      </div>
    </div>
  )
}
