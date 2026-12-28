import { useRef, useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { slackManifestUrl } from '@aris/contracts'
import { ChannelLogo } from '../../components/ChannelLogo.tsx'
import { Icon } from '../../components/Icon.tsx'
import { useRpc } from '../../lib/rpc.ts'
import { useDialogTrap } from '../../lib/useDialogTrap.ts'
import { apiErrText } from '../ApiKeyDialog.tsx'
import { usePickBot } from './usePickBot.ts'

type Kind = 'zalo_bot' | 'slack' | 'lark'
const TITLE: Record<Kind, string> = { zalo_bot: 'Nối Zalo Bot', slack: 'Nối Slack', lark: 'Nối Lark' }
type Field = { key: 'token' | 'botToken' | 'appToken' | 'appId' | 'appSecret'; label: string; secret: boolean }
const FIELDS: Record<Kind, Field[]> = {
  zalo_bot: [{ key: 'token', label: 'Token từ Zalo Bot Manager', secret: true }],
  slack: [{ key: 'botToken', label: 'Bot token (xoxb-…)', secret: true }, { key: 'appToken', label: 'App token (xapp-…)', secret: true }],
  lark: [{ key: 'appId', label: 'App ID', secret: false }, { key: 'appSecret', label: 'App Secret', secret: true }],
}

/** Hộp nối Zalo Bot / Slack / Lark (bản vẽ e1-noi-*): server kiểm với nền tảng rồi mới lưu; token không đọc lại được.
 *  reconnectId: "Nối lại" kênh đã có (cùng bot/app). */
export function ConnectApp({ kind, onClose, onDone, reconnectId }: { kind: Kind; onClose(): void; onDone(id: string): void; reconnectId?: string }) {
  const rpc = useRpc()
  const pickBot = usePickBot()
  const [v, setV] = useState<Record<string, string>>({})
  const [domain, setDomain] = useState<'lark' | 'feishu'>('lark')
  const [err, setErr] = useState<string | null>(null)
  const fields = FIELDS[kind]
  const ready = fields.every((f) => (v[f.key] ?? '').trim())
  const save = useMutation({
    mutationFn: async () => {
      const tokens = Object.fromEntries(fields.map((f) => [f.key, v[f.key]!.trim()]))
      let target: { channelId: string } | { botId: string }
      if (reconnectId) target = { channelId: reconnectId }
      else {
        const botId = await pickBot()
        if (!botId) throw new Error('Cần một bot của bạn để trả lời khách')
        target = { botId }
      }
      return rpc.channels.connect({ kind, ...tokens, ...(kind === 'lark' ? { domain } : {}), ...target } as Parameters<typeof rpc.channels.connect>[0])
    },
    onSuccess: (r) => onDone(r.channelId),
    onError: (e) => setErr(apiErrText(e)),
  })
  const boxRef = useRef<HTMLDivElement>(null)
  const { requestClose } = useDialogTrap(boxRef, { onClose, busy: save.isPending })
  return (
    <div className="ng-overlay ch-sheet" onPointerDown={(e) => { if (e.target === e.currentTarget) requestClose() }}>
      <div ref={boxRef} className="ng kn-dlg ch-connect" role="dialog" aria-modal="true" aria-labelledby="cha-h">
        <div className="ng-head"><ChannelLogo kind={kind} /><h2 id="cha-h">{TITLE[kind]}</h2><button type="button" className="icon-btn" aria-label="Đóng" disabled={save.isPending} onClick={onClose}><Icon name="x" /></button></div>
        <form className="kn-form" onSubmit={(e) => { e.preventDefault(); if (ready && !save.isPending) { setErr(null); save.mutate() } }}>
          {kind === 'lark' && (
            <fieldset className="seg ch-domain" aria-label="Miền">
              {(['lark', 'feishu'] as const).map((d) => <button key={d} type="button" aria-pressed={domain === d} onClick={() => setDomain(d)}>{d === 'lark' ? 'Lark' : 'Feishu'}</button>)}
            </fieldset>
          )}
          {kind === 'slack' && <a className="ch-manifest" href={slackManifestUrl('aris')} target="_blank" rel="noopener noreferrer">Tạo app bằng manifest có sẵn<Icon name="external" /></a>}
          {fields.map((f, i) => (
            <div key={f.key} className="field"><label htmlFor={`cha-${f.key}`}>{f.label}</label>
              <input id={`cha-${f.key}`} type={f.secret ? 'password' : 'text'} value={v[f.key] ?? ''} autoComplete="off" spellCheck={false} autoFocus={i === 0}
                onChange={(e) => { setV({ ...v, [f.key]: e.target.value }); setErr(null) }} /></div>
          ))}
          {kind === 'lark' && <p className="kn-note">Để cảm xúc (👍/👎) trên tin bot được tính là đánh giá: trong mục Sự kiện của app, đăng ký <code>im.message.reaction.created_v1</code> và <code>im.message.reaction.deleted_v1</code>; trong mục Quyền, bật quyền đọc cảm xúc của tin nhắn.</p>}
          {err && <p className="form-error" role="alert">{err}</p>}
          <div className="kn-end"><button type="submit" className="kn-btn primary" disabled={!ready || save.isPending}>{save.isPending ? 'Đang kiểm…' : 'Kiểm và nối'}</button></div>
        </form>
      </div>
    </div>
  )
}
