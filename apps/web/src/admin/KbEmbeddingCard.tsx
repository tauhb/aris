import { useEffect, useId, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { adminPath, navigate } from '../lib/route.ts'
import { useRpc } from '../lib/rpc.ts'
import { useDialogTrap } from '../lib/useDialogTrap.ts'
import { errText } from '../kb/types.ts'

export const KB_EMBEDDING_KEY = ['admin', 'kb-embedding']
const num = (n: number) => n.toLocaleString('vi-VN')
const secs = (ms: number) => (ms / 1000).toLocaleString('vi-VN', { maximumFractionDigits: 1 })

/**
 * Hộp xác nhận khi Kho đã có đoạn: đổi model thì các đoạn được nạp lại ở nền; bỏ model (label null) thì Kho chỉ tìm theo từ khoá.
 * Focus ban đầu ở "Giữ model cũ".
 */
function ChangeConfirm({ chunks, label, busy, error, onOk, onClose }: { chunks: number; label: string | null; busy: boolean; error: string | null; onOk(): void; onClose(): void }) {
  const box = useRef<HTMLDivElement>(null)
  const keep = useRef<HTMLButtonElement>(null)
  const id = useId()
  const { requestClose } = useDialogTrap(box, { onClose, busy })
  useEffect(() => { keep.current?.focus() }, [])
  return (
    <div className="cmp-overlay" onPointerDown={(e) => { if (e.target === e.currentTarget) requestClose() }}>
      <div ref={box} className="cmp-dialog" role="alertdialog" aria-modal="true" aria-labelledby={`${id}-h`} aria-describedby={`${id}-b`}>
        <h2 id={`${id}-h`}>{label === null ? 'Bỏ model embedding?' : 'Đổi model embedding?'}</h2>
        {label === null
          ? <p id={`${id}-b`} className="muted">Kho sẽ chỉ tìm theo từ khoá.</p>
          : <p id={`${id}-b`} className="muted">Sẽ nạp lại <b>{num(chunks)} đoạn</b> ở nền với {label}. Trong lúc nạp, bot vẫn tìm được: đoạn chưa xong thì tìm theo từ khoá.</p>}
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="cmp-dacts">
          <button ref={keep} type="button" className="cmp-btn" onClick={onClose}>Giữ model cũ</button>
          <button type="button" className="btn-primary" disabled={busy} onClick={onOk}>{label === null ? 'Bỏ model' : 'Đổi và nạp lại'}</button>
        </div>
      </div>
    </div>
  )
}

/**
 * Công tắc "Xếp hạng lại kết quả tìm bằng Model phụ" (bản vẽ "Cài đặt rerank"). Chưa khai Model phụ thì khoá (trừ khi đang bật mà Model phụ đã bị gỡ:
 * khi đó cảnh báo và vẫn tắt được).
 */
function RerankRow({ on, helper, helperLabel, pending, error, onToggle }: { on: boolean; helper: string | null; helperLabel: string | null; pending: boolean; error: string | null; onToggle(on: boolean): void }) {
  const id = useId()
  const locked = !helper && !on
  const pickHelper = <a href={adminPath('overview')} onClick={(e) => { e.preventDefault(); navigate(adminPath('overview')) }}>Chọn Model phụ</a>
  return (
    <div className="kbe-rerank">
      <div className="switch-row">
        <b id={`${id}-t`} className="t">Xếp hạng lại kết quả tìm bằng Model phụ</b>
        <span className="d">Model phụ đọc 20 đoạn tìm được và xếp đoạn đúng lên đầu. Mỗi lần tìm chậm thêm 1–3 giây và tốn token của Model phụ. Áp cho cả công ty.</span>
        <input type="checkbox" className="switch" role="switch" aria-labelledby={`${id}-t`} aria-checked={on} checked={on} disabled={locked || pending} onChange={(e) => onToggle(e.target.checked)} />
      </div>
      {helper && <p className="kbe-note">{`Model phụ hiện tại: ${helperLabel}`}</p>}
      {locked && <p className="kbe-note">Cần chọn Model phụ trước. {pickHelper}</p>}
      {on && !helper && <p className="kbe-bad" role="status">Model phụ đã bị gỡ nên đang tìm theo thứ tự gốc. Chọn lại Model phụ để xếp hạng lại. {pickHelper}</p>}
      {error && <p className="form-error small" role="alert">{error}</p>}
    </div>
  )
}

/**
 * Thẻ "Kho kiến thức dùng" (bản vẽ "7. Cài đặt → Model embedding"): chọn model embedding của Kho trong các khoá công ty có khai model embedding,
 * nút "Kiểm" gọi thử. Đổi sang model khác khi Kho đã có đoạn thì hỏi trước vì phải nạp lại. Chỉ quản trị (admin.kbEmbedding.*).
 * compact: dạng gọn đặt ở đầu Cài đặt → Model.
 */
export function KbEmbeddingCard({ compact = false }: { compact?: boolean }) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const id = useId()
  const q = useQuery({ queryKey: KB_EMBEDDING_KEY, queryFn: () => rpc.admin.kbEmbedding.get({}) })
  /** Lựa chọn đang chờ xác nhận ('' là bỏ model); null: không hỏi. */
  const [asking, setAsking] = useState<string | null>(null)
  const set = useMutation({
    mutationFn: (ref: string | null) => rpc.admin.kbEmbedding.set({ ref }),
    onSuccess: (r) => { qc.setQueryData(KB_EMBEDDING_KEY, r); setAsking(null); check.reset(); void qc.invalidateQueries({ queryKey: ['kb-status'] }) },
  })
  const check = useMutation({ mutationFn: (ref: string) => rpc.admin.kbEmbedding.check({ ref }) })
  // NC6d: xếp hạng lại bằng Model phụ. Nhãn Model phụ lấy từ danh sách của thẻ Bot tự nhớ (cùng khoá truy vấn), thiếu thì hiện mã.
  const rerank = useMutation({
    mutationFn: (on: boolean) => rpc.admin.kbEmbedding.setRerank({ on }),
    onSuccess: (r) => qc.setQueryData(KB_EMBEDDING_KEY, r),
  })
  const helpers = useQuery({ queryKey: ['admin', 'memory-review'], queryFn: () => rpc.admin.memoryReview.get({}) })
  const d = q.data
  const value = d?.ref ?? ''
  const pick = (v: string) => {
    if (!d || v === value) return
    set.reset()
    if (d.chunks > 0) setAsking(v)
    else set.mutate(v || null)
  }
  const label = (ref: string) => d?.options.find((o) => o.ref === ref)?.label ?? ref
  const known = !d?.ref || d.options.some((o) => o.ref === d.ref)
  const res = check.data
  return (
    <section className={compact ? 'models-group kbe-card kbe-compact' : 'adm-card kbe-card'} aria-label="Kho kiến thức dùng">
      {compact ? <div className="group-head"><h3>Kho kiến thức dùng</h3></div> : <header><h2>Kho kiến thức dùng</h2></header>}
      {q.isError && <p className="form-error small" role="alert">{errText(q.error)}</p>}
      {d && <div className="kbe-row">
        <select id={`${id}-m`} aria-label="Model embedding cho Kho" value={value} disabled={set.isPending} onChange={(e) => pick(e.target.value)}>
          <option value="">Chưa chọn (chỉ tìm theo từ khoá)</option>
          {!known && d.ref && <option value={d.ref}>{d.ref}</option>}
          {d.options.map((o) => <option key={o.ref} value={o.ref}>{o.label}</option>)}
        </select>
        <button type="button" className="ghost" disabled={!d.ref || check.isPending} onClick={() => { if (d.ref) check.mutate(d.ref) }}>{check.isPending ? 'Đang kiểm…' : 'Kiểm'}</button>
      </div>}
      {res && (res.ok
        ? <p className="kbe-ok" role="status">{`Gọi thử được · ${num(res.dims)} chiều · ${secs(res.ms)} giây`}</p>
        : <p className="kbe-bad" role="alert">{res.message}</p>)}
      {check.isError && <p className="kbe-bad" role="alert">{errText(check.error)}</p>}
      {set.isError && asking === null && <p className="form-error small" role="alert">{errText(set.error)}</p>}
      {d && d.options.length === 0 && <p className="kbe-note">Chưa khoá công ty nào khai model embedding. Thêm ở Cài đặt → Model, ô "Model embedding" của khoá.</p>}
      <p className="kbe-note">Dùng chung cho mọi bộ tài liệu của công ty. Chỉ khoá công ty mới chọn được. Bỏ chọn thì Kho chỉ tìm theo từ khoá.</p>
      {d && <RerankRow on={d.rerank} helper={d.helperModel} helperLabel={d.helperModel ? helpers.data?.models.find((m) => m.ref === d.helperModel)?.label ?? d.helperModel : null}
        pending={rerank.isPending} error={rerank.isError ? errText(rerank.error) : null} onToggle={(on) => { rerank.reset(); rerank.mutate(on) }} />}
      {asking !== null && d && (
        <ChangeConfirm chunks={d.chunks} label={asking ? label(asking) : null} busy={set.isPending} error={set.error ? errText(set.error) : null}
          onOk={() => set.mutate(asking || null)} onClose={() => { set.reset(); setAsking(null) }} />
      )}
    </section>
  )
}
