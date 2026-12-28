import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { connectStartUrl, iconOfKind, openConnectWindow, POPUP_BLOCKED, UNKNOWN_CONNECT, useConnectedListener } from '../lib/connect.ts'
import { type Rpc, useRpc } from '../lib/rpc.ts'
import '../styles/bot-caps.css'
import { BotConnectionPicker } from './BotConnectionPicker.tsx'
import { McpKeyDialog, type KeyTarget } from '../settings/McpKeyDialog.tsx'
import { PanelSec } from './PanelSec.tsx'
import { permText } from '@aris/contracts'

export type ConnsView = Awaited<ReturnType<Rpc['botCaps']['connections']>>
type Item = ConnsView['items'][number]
const errText = (e: unknown) => (e instanceof Error && e.message ? e.message : 'Không làm được. Thử lại sau.')

/** Ngăn bot → Kết nối (bản vẽ B2): công tắc Chỉ dùng kết nối được gán, mỗi app một dòng ba tầng, Gán kết nối. */
export function BotConnections({ bot, readOnly }: { bot: { id: string; name: string; mascot?: string }; readOnly: boolean }) {
  const rpc = useRpc(); const qc = useQueryClient()
  const key = ['bot-conns', bot.id]
  const q = useQuery({ queryKey: key, queryFn: () => rpc.botCaps.connections({ botId: bot.id }) })
  const [picker, setPicker] = useState(false)
  const [keying, setKeying] = useState<KeyTarget | null>(null)
  // Danh sách Kết nối cho biết nguồn nào đăng nhập bằng khoá API.
  const conns = useQuery({ queryKey: ['connections'], queryFn: () => rpc.connections.list({}), staleTime: 15_000 })
  const [note, setNote] = useState<string | null>(null)
  useConnectedListener(() => { setNote(null); void qc.invalidateQueries({ queryKey: key }) })
  const put = (v: ConnsView) => qc.setQueryData(key, v)
  const setOnly = useMutation({ mutationFn: (on: boolean) => rpc.botCaps.setConnectionsOnly({ botId: bot.id, on }), onSuccess: put })
  const unassign = useMutation({ mutationFn: (connectorId: string) => rpc.botCaps.setConnections({ botId: bot.id, picks: [{ connectorId, connectionId: null }] }), onSuccess: put })
  const v = q.data
  const canEdit = !readOnly && !!v?.canEdit
  const connect = ({ connectorId, kind }: Item) => {
    setNote(null)
    const a = conns.data?.available.find((x) => x.id === connectorId) ?? conns.data?.mine.find((x) => x.connectorId === connectorId)
    if (a?.keyHeader) { setKeying({ connectorId, label: a.label, headerName: a.keyHeader }); return }
    // Chỉ máy chủ MCP có thể dùng khoá: không thấy trong danh sách thì không đoán là đăng nhập qua cửa sổ.
    if (!a && kind === 'mcp') { void conns.refetch(); setNote(UNKNOWN_CONNECT); return }
    if (!openConnectWindow(connectStartUrl(connectorId))) setNote(POPUP_BLOCKED)
  }
  const reason = (k: Item) => {
    switch (k.reason) {
      case 'assigned': return { why: 'Được gán', detail: `${k.label} của ${k.ownerName ?? ''} · ${k.account ?? ''}` }
      case 'person': return { why: 'Của người đang nhắn', detail: k.account ?? '' }
      case 'company': return { why: 'Dùng chung của công ty', detail: `${k.account ?? ''} · ${permText(k.permissions).toLowerCase()}` }
      case 'open': return { why: 'Không cần đăng nhập', detail: '' }
      case 'blocked': return { why: 'Admin chặn', detail: `Cả công ty không dùng ${k.label}` }
      default: return { why: 'Không có', detail: 'Bạn chưa nối' }
    }
  }
  const err = setOnly.error ?? unassign.error
  return (
    <PanelSec title="Kết nối">
      <div className="bcap">
        {q.isError && <p className="form-error small" role="alert">Không đọc được kết nối của bot. Mở lại ngăn để thử lại.</p>}
        {v && (<>
          <div className="bc-sw">
            <div className="bc-sw-t">
              <span className="bc-sw-h">Chỉ dùng kết nối được gán</span>
              <span className="bc-sw-d">{v.only ? `Đang bật: ${bot.name} chỉ dùng kết nối được gán.` : 'Đang tắt: kết nối được gán trước, rồi kết nối của người đang nhắn, rồi kết nối chung của công ty.'}</span>
            </div>
            <button type="button" role="switch" className="bc-switch" aria-checked={v.only} aria-label="Chỉ dùng kết nối được gán"
              disabled={!canEdit || setOnly.isPending} onClick={() => setOnly.mutate(!v.only)} />
          </div>
          <span className="bc-label">{bot.name} đang dùng, khi bạn nhắn</span>
          {v.items.length === 0 && <p className="bkn-note">Công ty chưa có kết nối nào. Thêm ở Skills và Kết nối → Kết nối của tôi.</p>}
          {v.items.length > 0 && (
            <div className="bc-card">
              {v.items.map((k) => {
                const r = reason(k)
                return (
                  <div key={k.connectorId} className={k.reason === 'blocked' ? 'kn-row is-off' : 'kn-row'}>
                    <span className="kn-ic"><Icon name={iconOfKind(k.kind)} /></span>
                    <span className="kn-text">
                      <span className="kn-name">{k.label}</span>
                      {k.reason !== 'none' && <span className="bc-why">{k.reason === 'blocked' && <Icon name="lock" />}{k.reason === 'blocked' && ' '}<b>{r.why}</b></span>}
                      <span className={k.reason === 'none' || k.status && k.status !== 'ok' ? 'kn-sub warn' : 'kn-sub wrap'}>{r.detail}</span>
                    </span>
                    {k.reason === 'blocked' && <span className="bsk-lock"><Icon name="lock" /></span>}
                    {k.reason === 'assigned' && canEdit && <button type="button" className="kn-act" aria-label={`Gỡ ${k.label}`} disabled={unassign.isPending} onClick={() => unassign.mutate(k.connectorId)}>Gỡ</button>}
                    {(k.reason === 'person' || k.reason === 'company') && canEdit && <button type="button" className="kn-act" aria-label={`Gán ${k.label}`} onClick={() => setPicker(true)}>Gán</button>}
                    {k.reason === 'none' && k.connectable && !readOnly && <button type="button" className="kn-btn primary sm" aria-label={`Nối ${k.label}`} disabled={conns.isPending} onClick={() => connect(k)}>Nối</button>}
                  </div>
                )
              })}
            </div>
          )}
          {canEdit && <button type="button" className="ghost bc-assign" onClick={() => setPicker(true)}><Icon name="plus" />Gán kết nối</button>}
        </>)}
        {note && <p className="form-error small" role="alert">{note}</p>}
        {!!err && <p className="form-error small" role="alert">{errText(err)}</p>}
      </div>
      {keying && <McpKeyDialog {...keying} onClose={() => setKeying(null)} />}
      {picker && <BotConnectionPicker bot={bot} onSaved={put} onClose={() => setPicker(false)} />}
    </PanelSec>
  )
}
