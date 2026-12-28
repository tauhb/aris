import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { ThreadShare } from '@aris/contracts'
import { copyText } from '../chat/text.ts'
import { Icon } from '../components/Icon.tsx'
import { useRpc } from '../lib/rpc.ts'
import { fmtDay, hhmm } from '../lib/time.ts'
import { useDialogTrap } from '../lib/useDialogTrap.ts'

type Scope = 'session' | 'all'
type Expiry = '7d' | '30d' | 'never'
const EXPIRIES: Array<[Expiry, string]> = [['7d', '7 ngày'], ['30d', '30 ngày'], ['never', 'Không hạn']]
const errOf = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback)
const DAY = 86_400_000

const fromLabel = (iso: string, now = new Date()) => {
  const d = new Date(iso)
  return d.toDateString() === now.toDateString() ? `Từ ${hhmm(d)} hôm nay` : `Từ ${d.toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric' })}`
}
const leftLabel = (expiresAt: string | null, now = new Date()) => {
  if (!expiresAt) return 'không hạn'
  const left = new Date(expiresAt).getTime() - now.getTime()
  return left < DAY ? 'còn dưới 1 ngày' : `còn ${Math.ceil(left / DAY)} ngày`
}
const dayOf = (iso: string) => fmtDay(new Date(iso))

/**
 * NC23a: hộp Chia sẻ hội thoại (bản vẽ A6, chữ theo spec mục 8). Phạm vi và số xem trước lấy từ `threads.shares.preview`,
 * "Tạo link" hiện link kèm "Chép", dưới là các link đang có với "Thu hồi" (hỏi lại một lần). Lỗi của API hiện ngay trong hộp.
 */
export function ShareDialog({ botId, botName, onClose }: { botId: string; botName: string; onClose: () => void }) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const boxRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const titleId = useId()
  const [scope, setScope] = useState<Scope>('session')
  const [expiry, setExpiry] = useState<Expiry>('30d')
  const [made, setMade] = useState<{ id: string; url: string } | null>(null)
  const [confirm, setConfirm] = useState<string | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  const [copyError, setCopyError] = useState<string | null>(null)
  // Phím focus chờ đặt sau lần vẽ kế (nút vừa được dựng lại hay hàng vừa đổi); xem effect bên dưới.
  const pendingFocus = useRef<string | null>(null)
  const usePreview = (s: Scope) => useQuery({ queryKey: ['share-preview', botId, s], queryFn: () => rpc.threads.shares.preview({ botId, scope: s }), staleTime: 0 })
  const pSession = usePreview('session')
  const pAll = usePreview('all')
  const list = useQuery({ queryKey: ['shares', botId], queryFn: () => rpc.threads.shares.list({ botId }) })
  const shares: ThreadShare[] = list.data ?? []
  const create = useMutation({
    mutationFn: () => rpc.threads.shares.create({ botId, scope, expiry }),
    onSuccess: (r) => { setMade({ id: r.id, url: r.url }); void qc.invalidateQueries({ queryKey: ['shares', botId] }) },
  })
  const revoke = useMutation({
    mutationFn: (id: string) => rpc.threads.shares.revoke({ id }),
    onSuccess: async (_r, id) => {
      await qc.invalidateQueries({ queryKey: ['shares', botId] })
      if (made?.id === id) setMade(null)
      // Focus: hàng kế tiếp, không có thì hàng liền trước, hết hàng thì tiêu đề danh sách.
      const rest = qc.getQueryData<ThreadShare[]>(['shares', botId]) ?? []
      const was = shares.findIndex((s) => s.id === id)
      const next = shares.slice(was + 1).find((s) => rest.some((r) => r.id === s.id)) ?? [...shares.slice(0, Math.max(0, was))].reverse().find((s) => rest.some((r) => r.id === s.id))
      pendingFocus.current = next ? `revoke:${next.id}` : 'list-title'
      setConfirm(null)
    },
  })
  const cancelConfirm = () => { pendingFocus.current = `revoke:${confirm}`; setConfirm(null) }
  // Esc khi dải xác nhận đang mở chỉ đóng dải.
  const { requestClose } = useDialogTrap(boxRef, { onClose: () => { if (confirm) cancelConfirm(); else onClose() }, busy: create.isPending || revoke.isPending })
  // biome-ignore lint/correctness/useExhaustiveDependencies: chạy sau mỗi lần vẽ để đặt focus đang chờ
  useEffect(() => {
    const k = pendingFocus.current
    if (!k) return
    const el = boxRef.current?.querySelector<HTMLElement>(`[data-fk="${k}"]`)
    if (el) { pendingFocus.current = null; el.focus() }
  })
  useEffect(() => { closeRef.current?.focus() }, [])
  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(null), 3000)
    return () => clearTimeout(t)
  }, [toast])

  const cur = scope === 'session' ? pSession : pAll
  const secrets = cur.data?.secrets ?? 0
  const empty = cur.data ? cur.data.messages === 0 : false
  const copy = async (url: string) => {
    try { await copyText(url); setCopyError(null); setToast('Đã chép link') } catch (e) { setCopyError(errOf(e, 'Không chép được link')) }
  }
  const optLine = (p: typeof pSession) => {
    if (p.isError) return errOf(p.error, 'Không xem trước được')
    if (!p.data) return 'Đang tính…'
    if (p.data.messages === 0) return 'Chưa có tin nào'
    return `${fromLabel(p.data.from)} · ${p.data.messages} tin${p.data.hiddenCards > 0 ? ` · ${p.data.hiddenCards} thẻ không hiện` : ''}`
  }
  const opt = (s: Scope, label: string, p: typeof pSession) => (
    <label className={`shr-opt${scope === s ? ' on' : ''}`}>
      <input type="radio" name={`${titleId}-scope`} checked={scope === s} onChange={() => { setScope(s); setMade(null); create.reset() }} />
      <span className="shr-opt-t"><b>{label}</b><span className="shr-f">{optLine(p)}</span></span>
    </label>
  )
  return (
    <div className="settings-overlay fork-overlay" onPointerDown={(e) => { if (e.target === e.currentTarget) requestClose() }}>
      <div ref={boxRef} className="del-bot shr-dlg" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <div className="shr-head">
          <h2 id={titleId}>Chia sẻ hội thoại</h2>
          <button ref={closeRef} type="button" className="icon-btn" aria-label="Đóng" onClick={onClose}><Icon name="x" /></button>
        </div>
        <p className="muted">{`Ai có link đều xem được bản chụp hội thoại với ${botName} tới lúc này. Tên của bạn không hiện trên link.`}</p>
        <div className="shr-opts" role="radiogroup" aria-label="Phạm vi">
          {opt('session', 'Phiên hiện tại', pSession)}
          {opt('all', 'Toàn bộ hội thoại', pAll)}
        </div>
        <div className="shr-expiry">
          <span className="shr-lbl" id={`${titleId}-exp`}>Hạn</span>
          <div className="seg" role="group" aria-labelledby={`${titleId}-exp`}>
            {EXPIRIES.map(([k, label]) => <button key={k} type="button" aria-pressed={expiry === k} onClick={() => { setExpiry(k); setMade(null); create.reset() }}>{label}</button>)}
          </div>
        </div>
        {secrets > 0 && (
          <p className="shr-warn" role="note"><Icon name="warn" /><span>{`Có ${secrets} chỗ trông như khoá hoặc mật khẩu. Link sẽ che các chỗ này.`}</span></p>
        )}
        {create.isError && <p className="form-error" role="alert">{errOf(create.error, 'Không tạo được link')}</p>}
        {made ? (
          <div className="shr-link">
            <input readOnly aria-label="Link chia sẻ" value={made.url} onFocus={(e) => e.currentTarget.select()} />
            <button type="button" className="btn-primary shr-copy" onClick={() => void copy(made.url)}><Icon name="copy" />Chép</button>
          </div>
        ) : (
          <div className="shr-make"><button type="button" className="btn-primary" disabled={create.isPending || empty || !cur.data} onClick={() => create.mutate()}><Icon name="link" />{create.isPending ? 'Đang tạo…' : 'Tạo link'}</button></div>
        )}
        {copyError && <p className="form-error" role="alert">{copyError}</p>}
        <div className="shr-sec">
          <span className="shr-f" tabIndex={-1} data-fk="list-title">Link đang có</span>
          {list.isError && <p className="form-error" role="alert">{errOf(list.error, 'Không tải được danh sách link')}</p>}
          {revoke.isError && <p className="form-error" role="alert">{errOf(revoke.error, 'Không thu hồi được link')}</p>}
          {list.data && shares.length === 0 && <p className="shr-f">Chưa có link nào.</p>}
          {shares.length > 0 && (
            <ul className="shr-list">
              {shares.map((s) => (
                <li key={s.id} className="shr-row">
                  <span className="shr-row-t">{`${dayOf(s.createdAt)} · ${s.scope === 'session' ? 'Một phiên' : 'Toàn bộ'} · ${leftLabel(s.expiresAt)}`}<span className="shr-f">{`${s.viewCount} lượt xem`}</span></span>
                  {confirm === s.id ? (
                    <span className="shr-ask" role="group" aria-label="Xác nhận thu hồi">
                      <span className="shr-f">Ai đang mở link sẽ không xem được nữa.</span>
                      <button type="button" className="cmp-btn" data-fk={`keep:${s.id}`} disabled={revoke.isPending} onClick={cancelConfirm}>Giữ lại</button>
                      <button type="button" className="btn-primary" disabled={revoke.isPending} onClick={() => revoke.mutate(s.id)}>Thu hồi link</button>
                    </span>
                  ) : (
                    <>
                      <button type="button" className="cmp-btn" aria-label={`Chép link ${dayOf(s.createdAt)}`} onClick={() => void copy(s.url)}>Chép</button>
                      <button type="button" className="cmp-btn" data-fk={`revoke:${s.id}`} onClick={() => { revoke.reset(); pendingFocus.current = `keep:${s.id}`; setConfirm(s.id) }}>Thu hồi</button>
                    </>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
      {toast && createPortal(<div className="mm-toast" role="status">{toast}</div>, document.body)}
    </div>
  )
}
