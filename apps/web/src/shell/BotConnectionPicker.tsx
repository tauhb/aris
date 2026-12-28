import { useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { iconOfKind } from '../lib/connect.ts'
import { useRpc } from '../lib/rpc.ts'
import { CapsDialog } from './CapsDialog.tsx'
import { permText } from '@aris/contracts'
import type { ConnsView } from './BotConnections.tsx'

/** Bảng chọn Gán kết nối (bản vẽ B2b): mỗi app một nhóm, chọn một, lưu một lần. */
export function BotConnectionPicker({ bot, onSaved, onClose }: { bot: { id: string; name: string; mascot?: string }; onSaved(v: ConnsView): void; onClose(): void }) {
  const rpc = useRpc()
  const q = useQuery({ queryKey: ['bot-conn-choices', bot.id], queryFn: () => rpc.botCaps.connectionChoices({ botId: bot.id }), gcTime: 0 })
  const save = useMutation({ mutationFn: (picks: Array<{ connectorId: string; connectionId: string | null }>) => rpc.botCaps.setConnections({ botId: bot.id, picks }), onSuccess: (v) => { onSaved(v); onClose() } })
  const [pick, setPick] = useState<Record<string, string | null>>({})
  const groups = q.data ?? []
  const val = (g: (typeof groups)[number]) => (g.connectorId in pick ? pick[g.connectorId]! : g.current)
  const changes = groups.filter((g) => val(g) !== g.current)
  const nameOf = (g: (typeof groups)[number]) => {
    const id = val(g)
    const o = g.options.find((x) => x.connectionId === id)
    return !o ? 'Không gán' : o.kind === 'mine' ? 'Của tôi' : 'Dùng chung'
  }
  return (
    <CapsDialog title={`Gán kết nối cho ${bot.name}`} mascot={bot.mascot} busy={save.isPending} onClose={onClose}
      sub={`Mỗi app chọn một kết nối: của bạn, hoặc kết nối chung công ty mở cho ${bot.name}.`}
      foot={<>
        <span className="bc-foot-t">{changes.length > 0 && `Đổi: ${changes.map((g) => `${g.label} → ${nameOf(g)}`).join('; ')}`}</span>
        <button type="button" className="ghost plain" disabled={save.isPending} onClick={onClose}>Huỷ</button>
        <button type="button" className="btn-primary" disabled={save.isPending || changes.length === 0}
          onClick={() => save.mutate(changes.map((g) => ({ connectorId: g.connectorId, connectionId: val(g) })))}>Lưu</button>
      </>}>
      {q.isError && <p className="form-error small" role="alert">Không đọc được danh sách kết nối. Mở lại hộp để thử lại.</p>}
      {groups.map((g) => (
        <fieldset key={g.connectorId} className="bc-grp bc-fs">
          <legend><Icon name={iconOfKind(g.kind)} />{g.label}</legend>
          <div className="bc-list">
            {g.options.map((o) => (
              <label key={o.connectionId} className="bc-pick">
                <input type="radio" name={`bc-${g.connectorId}`} checked={val(g) === o.connectionId} onChange={() => setPick({ ...pick, [g.connectorId]: o.connectionId })} />
                <span className="bc-pick-t">
                  <span className="bsk-name plain">{o.kind === 'mine' ? `${g.label} của bạn` : `${g.label} chung`}</span>
                  <span className="bsk-sub">{o.kind === 'mine' ? <><b>Của tôi</b> · {o.account}</> : <><b>Dùng chung</b> · {o.account} · {permText(o.permissions).toLowerCase()}{o.scopeText ? ` · ${o.scopeText}` : ''}</>}</span>
                </span>
                {g.current === o.connectionId && <span className="bc-state">Đang gán</span>}
              </label>
            ))}
            <label className="bc-pick">
              <input type="radio" name={`bc-${g.connectorId}`} checked={val(g) === null} onChange={() => setPick({ ...pick, [g.connectorId]: null })} />
              <span className="bc-pick-t"><span className="bsk-name plain">Không gán</span><span className="bsk-sub"><b>Theo người đang nhắn</b>, thiếu thì dùng kết nối chung</span></span>
              {g.current === null && <span className="bc-state">Đang dùng</span>}
            </label>
          </div>
        </fieldset>
      ))}
      <p className="bc-hint"><Icon name="plug" /><span><b>Kết nối được gán thắng tài khoản của người đang nhắn.</b> Ai nhắn {bot.name} cũng dùng kết nối được gán.</span></p>
      {!!save.error && <p className="form-error small" role="alert">{(save.error as Error).message}</p>}
    </CapsDialog>
  )
}
