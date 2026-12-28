import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { ApiSourceRowT } from '@aris/contracts'
import { Icon } from '../components/Icon.tsx'
import { useRpc } from '../lib/rpc.ts'
import { usePopover } from '../lib/usePopover.ts'
import '../styles/sources.css'
import { apiErrText, ApiKeyDialog } from './ApiKeyDialog.tsx'

const KIND = { openapi: 'OpenAPI', graphql: 'GraphQL' } as const

function subOf(r: ApiSourceRowT, hint: string | null): string {
  const kind = KIND[r.kind]
  const pr = r.promotion
  const tail = (r.company ? ' · của công ty' : '') + (pr?.status === 'pending' ? ' · đang chờ duyệt' : pr?.status === 'rejected' ? ` · bị từ chối: ${pr.reason ?? ''}` : '')
  if (r.authType === 'none') return `${kind} · Không cần đăng nhập${tail}`
  if (hint) return `${kind} · Khoá ${hint}${tail}`
  return `${kind} · chưa nhập khoá${tail}`
}

/** Menu ba chấm của một nguồn: Nạp lại tệp mô tả, Sửa thao tác, Đổi khoá, Xoá khoá, Gỡ. Không quản lý nguồn (`manage` tắt) thì chỉ còn khoá của chính mình. */
function RowMenu(p: { r: ApiSourceRowT; manage: boolean; hasKey: boolean; canReload: boolean; busy: boolean; onReload(): void; onEdit(): void; onKey(): void; onClearKey(): void; onRemove(): void; onPropose?(): void; onWithdraw?(): void }) {
  const pop = usePopover()
  const [sure, setSure] = useState(false)
  if (sure) {
    return (
      <span className="kn-acts">
        <button type="button" className="kn-act neg" disabled={p.busy} onClick={p.onRemove}>Gỡ hẳn</button>
        <button type="button" className="kn-act" disabled={p.busy} onClick={() => setSure(false)}>Huỷ</button>
      </span>
    )
  }
  const item = (label: string, fn: () => void, cls?: string) => <button type="button" role="menuitem" className={cls} onClick={() => { pop.setOpen(false); fn() }}><span>{label}</span></button>
  return (
    <div className="kn-more src-more" ref={pop.ref}>
      <button type="button" className="icon-btn" aria-label={`Thao tác với ${p.r.label}`} aria-haspopup="menu" aria-expanded={pop.open} onClick={() => pop.setOpen(!pop.open)}><Icon name="more" /></button>
      {pop.open && (
        <div className="menu" role="menu">
          {p.manage && p.r.reloadable && p.canReload && item('Nạp lại tệp mô tả', p.onReload)}
          {p.manage && item('Sửa thao tác', p.onEdit)}
          {p.r.authType !== 'none' && item('Đổi khoá', p.onKey)}
          {p.r.authType !== 'none' && p.hasKey && item('Xoá khoá', p.onClearKey)}
          {p.onPropose && item('Đề xuất lên công ty', p.onPropose)}
          {p.onWithdraw && item('Rút đề xuất', p.onWithdraw)}
          {p.manage && item('Gỡ', () => setSure(true), 'menu-none')}
        </div>
      )}
    </div>
  )
}

/**
 * Dòng nguồn API dưới "Của bạn" (bản vẽ cd-ket-noi): tên, loại và gợi ý khoá, nút Nhập khoá khi chưa có khoá, menu ba chấm.
 * `admin` cho quản trị sửa nguồn công ty; `canInstall` tắt (member_install) thì ẩn Nạp lại.
 */
export function ApiSourceRows(p: { rows: ApiSourceRowT[]; onEdit(connectorId: string): void; admin?: boolean; canInstall?: boolean }) {
  const rpc = useRpc(); const qc = useQueryClient()
  const [keyFor, setKeyFor] = useState<ApiSourceRowT | null>(null)
  const [hints, setHints] = useState<Record<string, string | null>>({})
  const [note, setNote] = useState<string | null>(null)
  const [ask, setAsk] = useState<{ id: string; label: string; from: string; to: string } | null>(null)
  const refresh = () => qc.invalidateQueries({ queryKey: ['connections'] })
  const reload = useMutation({
    mutationFn: (v: { r: ApiSourceRowT; accept?: boolean }) => rpc.sources.reload({ connectorId: v.r.connectorId, ...(v.accept ? { acceptBaseUrl: true } : {}) }).then((res) => ({ res, r: v.r })),
    onSuccess: ({ res, r }) => {
      if (res.baseUrlChanged) { setNote(null); setAsk({ id: r.connectorId, label: r.label, from: res.baseUrlChanged.from, to: res.baseUrlChanged.to }); return }
      setAsk(null)
      setNote(res.changed ? `Đã nạp lại: thêm ${res.added}, bỏ ${res.removed}.` : 'Tệp mô tả không đổi.')
      void refresh()
    },
    onError: (e) => { setAsk(null); setNote(apiErrText(e)) },
  })
  const remove = useMutation({ mutationFn: (id: string) => rpc.sources.remove({ connectorId: id }), onSuccess: refresh, onError: (e) => setNote(apiErrText(e)) })
  const clear = useMutation({
    mutationFn: (id: string) => rpc.sources.clearKey({ connectorId: id }).then(() => id),
    onSuccess: (id) => { setHints((h) => ({ ...h, [id]: null })); void refresh() },
    onError: (e) => setNote(apiErrText(e)),
  })
  const propose = useMutation({ mutationFn: (id: string) => rpc.promotions.propose({ targetKind: 'connector', targetId: id }), onSuccess: refresh, onError: (e) => setNote(apiErrText(e)) })
  const withdraw = useMutation({ mutationFn: (id: string) => rpc.promotions.withdraw({ targetKind: 'connector', targetId: id }), onSuccess: refresh, onError: (e) => setNote(apiErrText(e)) })
  const busy = propose.isPending || withdraw.isPending || reload.isPending || remove.isPending || clear.isPending
  return (
    <>
      {p.rows.map((r) => {
        const hint = r.connectorId in hints ? hints[r.connectorId] : r.keyHint
        const needsKey = r.authType !== 'none'
        const bad = needsKey && r.status === 'needs_reauth'
        const manage = r.mine || (!!p.admin && r.company)
        return (
          <div key={r.connectorId} className="kn-row">
            <span className="kn-ic"><Icon name="code" /></span>
            <span className="kn-text"><span className="kn-name">{r.label}</span><span className="kn-sub">{subOf(r, bad ? null : hint)}</span></span>
            {bad
              ? <span className="kn-acts"><span className="kn-warn wide"><Icon name="warn" />Cần nhập lại khoá</span>
                <button type="button" className="kn-btn" aria-label={`Nhập lại khoá cho ${r.label}`} onClick={() => setKeyFor(r)}>Nhập lại khoá</button></span>
              : needsKey && !hint && <button type="button" className="kn-btn" aria-label={`Nhập khoá cho ${r.label}`} onClick={() => setKeyFor(r)}>Nhập khoá</button>}
            {(manage || (needsKey && !!hint)) && (
              <RowMenu r={r} manage={manage} hasKey={!!hint} canReload={p.canInstall !== false} busy={busy}
                onReload={() => { setNote(null); setAsk(null); reload.mutate({ r }) }} onEdit={() => p.onEdit(r.connectorId)} onKey={() => setKeyFor(r)}
                onPropose={manage && r.mine && !r.company && r.promotion?.status !== 'pending' ? () => { setNote(null); propose.mutate(r.connectorId) } : undefined}
                onWithdraw={manage && r.mine && !r.company && r.promotion?.status === 'pending' ? () => { setNote(null); withdraw.mutate(r.connectorId) } : undefined}
                onClearKey={() => clear.mutate(r.connectorId)} onRemove={() => remove.mutate(r.connectorId)} />
            )}
          </div>
        )
      })}
      {ask && (
        <div className="kn-row src-ask" role="alert">
          <span className="kn-text"><span className="kn-name">{ask.label} đổi địa chỉ gốc</span><span className="kn-sub">Từ {ask.from} sang {ask.to}. Nhận địa chỉ mới thì bot gọi tới địa chỉ này.</span></span>
          <span className="kn-acts">
            <button type="button" className="kn-btn" disabled={busy} onClick={() => reload.mutate({ r: p.rows.find((x) => x.connectorId === ask.id) as ApiSourceRowT, accept: true })}>Nhận địa chỉ mới</button>
            <button type="button" className="kn-act" onClick={() => setAsk(null)}>Giữ nguyên</button>
          </span>
        </div>
      )}
      {note && <p className="kn-sub src-note" role="status">{note}</p>}
      {keyFor && <ApiKeyDialog connectorId={keyFor.connectorId} label={keyFor.label} basic={keyFor.authType === 'basic'} onClose={() => setKeyFor(null)} onSaved={(h) => setHints((s) => ({ ...s, [keyFor.connectorId]: h }))} />}
    </>
  )
}
