import { useRef, useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { ChannelLogo } from '../../components/ChannelLogo.tsx'
import { Icon } from '../../components/Icon.tsx'
import { useRpc } from '../../lib/rpc.ts'
import { useDialogTrap } from '../../lib/useDialogTrap.ts'
import { apiErrText } from '../ApiKeyDialog.tsx'
import { MAIL_PROVIDERS, type MailProvider, providerOfImap } from './labels.ts'
import { usePickBot } from './usePickBot.ts'

type Field = 'imap' | 'smtp' | 'password' | null
type Secure = 'tls' | 'starttls'
type Host = { host: string; port: string; secure: Secure }
const portOk = (p: string) => Number.isInteger(Number(p)) && Number(p) >= 1 && Number(p) <= 65535
const hostOk = (h: Host) => h.host.trim() !== '' && portOk(h.port)
const toHost = (h: Host) => ({ host: h.host.trim(), port: Number(h.port), secure: h.secure })
/** Khối nào của hộp bị máy chủ từ chối (ORPCError APP_REJECTED có data.field); không có thì chỉ hiện câu lỗi chung. */
const errField = (e: unknown): Field => {
  const f = (e as { data?: { field?: unknown } } | null)?.data?.field
  return f === 'imap' || f === 'smtp' || f === 'password' ? f : null
}

/** Một khối máy chủ (IMAP hoặc SMTP): ba ô máy chủ, cổng, mã hoá; viền đỏ cả khối khi máy chủ báo hỏng (bản vẽ E3). */
function HostBlock({ id, title, short, v, onChange, bad, error, note }: { id: string; title: string; short: string; v: Host; onChange(h: Host): void; bad: boolean; error: string | null; note?: string }) {
  return (
    <div className="field em-field">
      <span className="em-lab" id={`${id}-t`}>{title}</span>
      <fieldset className={`em-host${bad ? ' bad' : ''}`} aria-labelledby={`${id}-t`}>
        <input aria-label={`Máy chủ ${short}`} aria-invalid={bad || undefined} type="text" value={v.host} autoComplete="off" spellCheck={false} placeholder={`${short === 'IMAP' ? 'imap' : 'smtp'}.tenmien.vn`} onChange={(e) => onChange({ ...v, host: e.target.value })} />
        <input aria-label={`Cổng ${short}`} aria-invalid={bad || undefined} type="text" inputMode="numeric" value={v.port} autoComplete="off" onChange={(e) => onChange({ ...v, port: e.target.value.replace(/\D/g, '') })} />
        <select aria-label={`Mã hoá ${short}`} value={v.secure} onChange={(e) => onChange({ ...v, secure: e.target.value as Secure })}><option value="tls">TLS</option><option value="starttls">STARTTLS</option></select>
      </fieldset>
      {error && <p className="form-error em-err" role="alert"><Icon name="warn" />{error}{note ?? ''}</p>}
    </div>
  )
}

/** Hộp "Nối Email" (bản vẽ E2, E3, E8): Google và Zoho chỉ cần địa chỉ và mật khẩu ứng dụng; Khác nhập máy chủ IMAP/SMTP.
 *  reconnectId: "Nối lại" kênh đã có, chỉ hỏi mật khẩu mới. Mật khẩu chỉ nằm trong ô nhập và gói gửi đi, không hiện lại, không ghi log. */
export function ConnectEmail({ onClose, onDone, reconnectId, address: known, imapHost }: { onClose(): void; onDone(id: string): void; reconnectId?: string; address?: string; imapHost?: string }) {
  const rpc = useRpc()
  const pickBot = usePickBot()
  const [provider, setProvider] = useState<MailProvider>('google')
  const [region, setRegion] = useState<'com' | 'eu' | 'in'>('com')
  const [address, setAddress] = useState('')
  const [password, setPassword] = useState('')
  const [username, setUsername] = useState('')
  const [imap, setImap] = useState<Host>({ host: '', port: '993', secure: 'tls' })
  const [smtp, setSmtp] = useState<Host>({ host: '', port: '465', secure: 'tls' })
  const [err, setErr] = useState<{ text: string; field: Field } | null>(null)
  const other = !reconnectId && provider === 'other'
  const ready = password !== '' && (!!reconnectId || address.trim() !== '') && (!other || (hostOk(imap) && hostOk(smtp)))
  const save = useMutation({
    mutationFn: async () => {
      if (reconnectId) { await rpc.channels.reconnectEmail({ channelId: reconnectId, password }); return reconnectId }
      const botId = await pickBot()
      if (!botId) throw new Error('Cần một bot của bạn để trả lời khách')
      const r = await rpc.channels.connectEmail({
        botId, provider, address: address.trim(), password,
        ...(provider === 'zoho' ? { zohoRegion: region } : {}),
        ...(other ? { imap: toHost(imap), smtp: toHost(smtp), ...(username.trim() ? { username: username.trim() } : {}) } : {}),
      })
      return r.channelId
    },
    onSuccess: (id) => onDone(id),
    onError: (e) => setErr({ text: apiErrText(e), field: errField(e) }),
  })
  const boxRef = useRef<HTMLDivElement>(null)
  const { requestClose } = useDialogTrap(boxRef, { onClose, busy: save.isPending })
  const touch = () => setErr(null)
  const title = reconnectId ? 'Nối lại Email' : 'Nối Email'
  const help = MAIL_PROVIDERS[reconnectId ? providerOfImap(imapHost) : provider]
  return (
    <div className="ng-overlay ch-sheet" onPointerDown={(e) => { if (e.target === e.currentTarget) requestClose() }}>
      <div ref={boxRef} className="ng kn-dlg ch-connect em-connect" role="dialog" aria-modal="true" aria-labelledby="che-h">
        <div className="ng-head"><ChannelLogo kind="email" /><h2 id="che-h">{title}</h2><button type="button" className="icon-btn" aria-label="Đóng" disabled={save.isPending} onClick={onClose}><Icon name="x" /></button></div>
        <form className="kn-form" onSubmit={(e) => { e.preventDefault(); if (ready && !save.isPending) { setErr(null); save.mutate() } }}>
          <p className="em-intro">{reconnectId ? `Nhập mật khẩu ứng dụng mới cho ${known ?? 'hộp thư này'}.` : 'Bot trả lời thư gửi tới hộp thư này. Aris chỉ đọc thư đến sau lúc nối, không đánh dấu đã đọc.'}</p>
          {!reconnectId && (
            <div className="field"><span className="em-lab" id="che-prov">Nhà cung cấp</span>
              <fieldset className="seg em-seg" aria-labelledby="che-prov">
                {(Object.keys(MAIL_PROVIDERS) as MailProvider[]).map((k) => <button key={k} type="button" aria-pressed={provider === k} onClick={() => { setProvider(k); touch() }}>{MAIL_PROVIDERS[k].label}</button>)}
              </fieldset>
            </div>
          )}
          {!reconnectId && provider === 'zoho' && (
            <div className="field"><span className="em-lab" id="che-reg">Vùng Zoho</span>
              <fieldset className="seg em-seg" aria-labelledby="che-reg">
                {(['com', 'eu', 'in'] as const).map((r) => <button key={r} type="button" aria-pressed={region === r} onClick={() => setRegion(r)}>{`.${r}`}</button>)}
              </fieldset>
            </div>
          )}
          {!reconnectId && (
            <div className="field"><label htmlFor="che-addr">Địa chỉ email</label>
              <input id="che-addr" type="email" value={address} autoComplete="off" spellCheck={false} autoFocus placeholder="hotro@tenmien.vn" onChange={(e) => { setAddress(e.target.value); touch() }} /></div>
          )}
          <div className="field em-field"><label htmlFor="che-pw">Mật khẩu ứng dụng</label>
            <input id="che-pw" type="password" value={password} autoComplete="new-password" spellCheck={false} autoFocus={!!reconnectId} aria-invalid={err?.field === 'password' || undefined} className={err?.field === 'password' ? 'bad' : undefined}
              onChange={(e) => { setPassword(e.target.value); touch() }} />
            {err?.field === 'password' && <p className="form-error em-err" role="alert"><Icon name="warn" />{err.text}</p>}
          </div>
          {other && (
            <>
              <HostBlock id="che-imap" title="Máy chủ nhận thư (IMAP)" short="IMAP" v={imap} onChange={(h) => { setImap(h); touch() }} bad={err?.field === 'imap'} error={err?.field === 'imap' ? err.text : null} />
              <HostBlock id="che-smtp" title="Máy chủ gửi thư (SMTP)" short="SMTP" v={smtp} onChange={(h) => { setSmtp(h); touch() }} bad={err?.field === 'smtp'} error={err?.field === 'smtp' ? err.text : null} note={err?.field === 'smtp' ? '. IMAP đã đăng nhập được.' : undefined} />
              <div className="field"><label htmlFor="che-user">Tên đăng nhập</label>
                <input id="che-user" type="text" value={username} autoComplete="off" spellCheck={false} placeholder={address.trim() || 'Mặc định là địa chỉ email'} onChange={(e) => setUsername(e.target.value)} /></div>
            </>
          )}
          {help.help && <a className="ch-manifest em-help" href={help.help} target="_blank" rel="noopener noreferrer"><Icon name="external" />Cách tạo mật khẩu ứng dụng{reconnectId ? '' : ` cho ${help.label}`}</a>}
          {err && err.field === null && <p className="form-error" role="alert">{err.text}</p>}
          <div className="kn-end"><button type="submit" className="kn-btn primary" disabled={!ready || save.isPending}>{save.isPending ? 'Đang kiểm…' : 'Kiểm và nối'}</button></div>
        </form>
      </div>
    </div>
  )
}
