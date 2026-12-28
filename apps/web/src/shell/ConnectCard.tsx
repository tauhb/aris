import { useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { Mascot } from '../components/Mascot.tsx'
import { connectorBlurb, connectStartUrl, iconOfKind, openConnectWindow, POPUP_BLOCKED, UNKNOWN_CONNECT, useConnectedListener } from '../lib/connect.ts'
import { useRpc } from '../lib/rpc.ts'
import { ApiKeyDialog } from '../settings/ApiKeyDialog.tsx'
import { McpKeyDialog } from '../settings/McpKeyDialog.tsx'
import { useThreadAccess } from './ThreadAccess.tsx'
import { cancelNote, hhmm, mins } from './ToolApprovalCard.tsx'

/** Thẻ "Nối …" runtime đăng vào thread riêng của người cần nối (Task 8). `runId` có thể là lượt ở thread khác (nhóm). */
export interface ConnectRequest {
  kind: 'connect'; id: string; botId: string; connectorId: string; personId: string; label: string
  /** Loại nguồn (google_gmail, mcp…) runtime gửi kèm; thẻ cũ không có. */
  connectorKind?: string
  state: 'waiting' | 'connected' | 'declined' | 'timeout' | 'cancelled' | 'stale'; since: string; doneAt?: string; cancelReason?: string
}

/**
 * Thẻ "<Bot> cần <nguồn> của bạn" (bản vẽ K5, `the-*`). Chỉ người của thẻ (`personId`) bấm Nối, Không nối; người khác (chủ bot, quản trị
 * đang xem thread này) chỉ thấy thẻ. Nối mở cửa sổ /api/connect/start; trang trả về báo về đây, thẻ thành "Đã nối".
 */
export function ConnectCard({ card, botName, botMascot }: { card: ConnectRequest; botName: string; botMascot: string }) {
  const rpc = useRpc()
  const { readOnly, personName } = useThreadAccess()
  const me = useQuery({ queryKey: ['me'], queryFn: () => rpc.me.get(), staleTime: 60_000 })
  const conns = useQuery({ queryKey: ['connections'], queryFn: () => rpc.connections.list({}), staleTime: 15_000 })
  const [sent, setSent] = useState<null | 'connected' | 'declined'>(null)
  const [note, setNote] = useState<string | null>(null)
  const [keying, setKeying] = useState(false)
  // Chỉ thẻ đang chờ mới thành "Đã nối": thẻ cũ cùng nguồn (đã từ chối, hết giờ, bị bỏ) giữ nguyên trạng thái của nó.
  useConnectedListener((id) => { if (id === card.connectorId && card.state === 'waiting') setSent('connected') })
  const decline = useMutation({ mutationFn: () => rpc.connections.declineConnect({ botId: card.botId, cardId: card.id }), onSuccess: () => setSent('declined') })
  const mine = conns.data?.mine.find((c) => c.connectorId === card.connectorId)
  // Nguồn API không nằm trong mine/available: tìm ở apiSources (kèm kiểu đăng nhập).
  const apiSrc = conns.data?.apiSources.find((a) => a.connectorId === card.connectorId)
  const kind = mine?.kind ?? conns.data?.available.find((a) => a.id === card.connectorId)?.kind ?? apiSrc?.kind ?? card.connectorKind
  const state = sent ?? card.state
  // Máy chủ MCP dùng khoá API: nhập khoá ngay trên thẻ, không mở cửa sổ đăng nhập.
  const avail = conns.data?.available.find((a) => a.id === card.connectorId)
  const keyHeader = mine?.keyHeader ?? avail?.keyHeader
  const isApi = kind === 'openapi' || kind === 'graphql'
  // Không có dòng ở Kết nối (vd. danh sách chưa tải xong): hỏi kiểu đăng nhập từ chi tiết nguồn khi mở hộp khoá.
  const detail = useQuery({ queryKey: ['source', card.connectorId], queryFn: () => rpc.sources.get({ connectorId: card.connectorId }), enabled: keying && isApi && !apiSrc, staleTime: 60_000 })
  const basic = (apiSrc?.authType ?? detail.data?.auth.type) === 'basic'
  const what = <b className="apv-what">{card.label}</b>

  if (state === 'connected') {
    const note = [mine?.accountLabel, hhmm(card.doneAt) || undefined].filter(Boolean).join(' · ')
    return <p className="apv-done"><Icon name="check" />Đã nối {what}{note && <span className="faint">· {note}</span>}</p>
  }
  if (state === 'declined') return <p className="apv-done no"><Icon name="x" />Đã không nối {what}{card.doneAt && <span className="faint">· {hhmm(card.doneAt)}</span>}</p>
  if (state === 'timeout') return <p className="apv-done no"><Icon name="x" />Hết giờ, chưa nối {what}<span className="faint">· quá 24 giờ</span></p>
  if (state !== 'waiting') {
    const why = state === 'stale' ? 'vì hệ thống vừa khởi động lại' : cancelNote(card.cancelReason)
    return <p className="apv-done skip"><Icon name="skip" />Đã bỏ thẻ nối {what}{why && <span className="faint">· {why}</span>}</p>
  }

  // Chỉ người của thẻ nối được kết nối của mình; quản trị xem thread của người khác cũng không bấm thay.
  const can = !readOnly && !!me.data && me.data.user.id === card.personId
  const waitFor = can ? 'đang chờ bạn' : `đang chờ ${personName ?? 'người được hỏi'}`
  const writes = kind === 'google_gmail' ? 'thư gửi đi luôn hỏi bạn trước' : 'thao tác ghi luôn hỏi bạn trước'
  const go = () => {
    setNote(null)
    // Chỉ máy chủ MCP có thể dùng khoá: không thấy trong danh sách thì không đoán là đăng nhập qua cửa sổ.
    if (!mine && !avail && (!card.connectorKind || card.connectorKind === 'mcp')) { void conns.refetch(); setNote(UNKNOWN_CONNECT); return }
    if (!openConnectWindow(connectStartUrl(card.connectorId))) setNote(POPUP_BLOCKED)
  }
  return (
    <article className="apv kn-ask" aria-labelledby={`kn-ask-${card.id}`}>
      <h2 id={`kn-ask-${card.id}`}><Mascot id={botMascot} size={22} /><span className="apv-title">{botName} cần {card.label} của {can ? 'bạn' : (personName ?? 'người này')}</span><span className="apv-meta">{waitFor} · {mins(card.since)} phút</span></h2>
      <div className="kn-what">
        <span className="kn-ic"><Icon name={iconOfKind(kind ?? 'composio_app')} /></span>
        <span className="kn-text"><span className="kn-name">{card.label}</span><span className="kn-sub">{connectorBlurb(kind, !!keyHeader)}</span></span>
      </div>
      {can ? (<>
        <p className="muted">Kết nối là của bạn. {botName} chỉ dùng nó trong thread của bạn, {writes}.</p>
        <div className="apv-acts">
          {isApi || keyHeader
            ? <button type="button" className="btn-primary" onClick={() => setKeying(true)}>Nhập khoá</button>
            : <button type="button" className="btn-primary" disabled={conns.isPending} onClick={go}>Nối {card.label}</button>}
          <button type="button" className="kn-btn lg" disabled={decline.isPending} onClick={() => decline.mutate()}>Không nối</button>
          <span className="apv-hint">Nối xong {botName} làm tiếp. {botName} chờ tối đa 24 giờ.</span>
        </div>
      </>) : <p className="muted small">Chỉ {personName ?? 'người được hỏi'} nối được kết nối của mình. {botName} chờ tối đa 24 giờ.</p>}
      {keying && keyHeader && <McpKeyDialog connectorId={card.connectorId} label={card.label} headerName={keyHeader} onClose={() => setKeying(false)} onSaved={() => setSent('connected')} />}
      {keying && !keyHeader && (apiSrc || !detail.isPending) && <ApiKeyDialog connectorId={card.connectorId} label={card.label} basic={basic} onClose={() => setKeying(false)} />}
      {note && <p className="form-error" role="alert">{note}</p>}
      {!!decline.error && <p className="form-error" role="alert">{(decline.error as Error).message}</p>}
    </article>
  )
}
