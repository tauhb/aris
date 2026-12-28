import { useRef, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { ChannelLogo } from '../../components/ChannelLogo.tsx'
import { Icon } from '../../components/Icon.tsx'
import { useRoute } from '../../lib/route.ts'
import { useRpc } from '../../lib/rpc.ts'
import { useDialogTrap } from '../../lib/useDialogTrap.ts'
import { apiErrText } from '../ApiKeyDialog.tsx'
import { OriginsField, parseOrigins } from './WidgetBlocks.tsx'

/** Hộp nối kênh Website: tên kênh, bot trả lời, website được nhúng. Xong thì mở chi tiết kênh có mã nhúng. */
export function ConnectWidget({ onClose, onDone }: { onClose(): void; onDone(id: string): void }) {
  const rpc = useRpc()
  const route = useRoute()
  const bots = useQuery({ queryKey: ['bots', 'all'], queryFn: () => rpc.bots.list({}) })
  const usable = (bots.data ?? []).filter((b) => b.canManage && b.engine === 'dsh')
  const [name, setName] = useState('')
  const [botSel, setBotSel] = useState<string | null>(null)
  const [text, setText] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const botId = botSel ?? ((route.name === 'app' && usable.find((b) => b.id === route.botId)?.id) || usable[0]?.id) ?? ''
  const p = parseOrigins(text)
  const ready = !!name.trim() && !!botId && !p.bad.length && !p.tooMany
  const save = useMutation({
    mutationFn: () => rpc.channels.connectWidget({ botId, name: name.trim(), origins: p.origins }),
    onSuccess: (r) => onDone(r.channelId),
    onError: (e) => setErr(apiErrText(e)),
  })
  const boxRef = useRef<HTMLDivElement>(null)
  const { requestClose } = useDialogTrap(boxRef, { onClose, busy: save.isPending })
  return (
    <div className="ng-overlay ch-sheet" onPointerDown={(e) => { if (e.target === e.currentTarget) requestClose() }}>
      <div ref={boxRef} className="ng kn-dlg ch-connect" role="dialog" aria-modal="true" aria-labelledby="chw-h">
        <div className="ng-head"><ChannelLogo kind="web_widget" /><h2 id="chw-h">Nối Website</h2><button type="button" className="icon-btn" aria-label="Đóng" disabled={save.isPending} onClick={onClose}><Icon name="x" /></button></div>
        <form className="kn-form" onSubmit={(e) => { e.preventDefault(); if (ready && !save.isPending) { setErr(null); save.mutate() } }}>
          <div className="field"><label htmlFor="chw-name">Tên kênh</label><input id="chw-name" value={name} maxLength={80} autoFocus autoComplete="off" onChange={(e) => { setName(e.target.value); setErr(null) }} /></div>
          <div className="field"><label htmlFor="chw-bot">Bot trả lời khách</label>
            <select id="chw-bot" value={botId} onChange={(e) => setBotSel(e.target.value)}>
              {!usable.length && <option value="">—</option>}
              {usable.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select></div>
          <OriginsField id="chw-origins" value={text} onChange={(v) => { setText(v); setErr(null) }} />
          {err && <p className="form-error" role="alert">{err}</p>}
          <div className="kn-end"><button type="submit" className="kn-btn primary" disabled={!ready || save.isPending}>{save.isPending ? 'Đang nối…' : 'Nối kênh'}</button></div>
        </form>
      </div>
    </div>
  )
}
