// Đồng ý cho workflow tự làm các thao tác ghi qua kết nối: danh sách thao tác + ô đồng ý (hộp Xuất bản) và hộp riêng khi Bật/Chạy trả NEED_CONSENT.
import { useRef, useState } from 'react'
import { useDialogTrap } from '../lib/useDialogTrap.ts'
import { visible } from '../today/WorkflowApprovalsBlock.tsx'

export interface ConsentWrite { stepId: string; stepName: string; label: string; op: string; via: { kind: 'mine' } | { kind: 'shared'; connectionId: string }; key: string; /** Băm khoá và toàn bộ tham số: đồng ý gắn với đúng chữ ký này, đổi tham số là phải đồng ý lại. */ sig: string; /** Tham số rút gọn dạng chữ thuần; thiếu (máy chủ cũ) thì không hiện. */ args?: string
  /** NC25: thao tác nằm trong workflow con này (theo bản ghim): tên, mã và số phiên bản của bản con. */ childName?: string; childId?: string; childVersion?: number }

/** Mục đồng ý gửi lên máy chủ: (khoá, chữ ký) của từng thao tác trong danh sách đã đọc. */
export interface ConsentGiven { key: string; sig: string }
export const consentOf = (writes: ConsentWrite[]): ConsentGiven[] => writes.map((w) => ({ key: w.key, sig: w.sig }))

export const CONSENT_TEXT = 'Tôi đồng ý cho quy trình tự làm các việc này'

/** Lỗi NEED_CONSENT của máy chủ: danh sách thao tác chưa đồng ý, hoặc null khi là lỗi khác. */
export function needConsent(e: unknown): ConsentWrite[] | null {
  const d = (e as { data?: { code?: unknown; writes?: unknown } } | null)?.data
  if (d?.code !== 'NEED_CONSENT') return null
  return Array.isArray(d.writes) ? (d.writes as ConsentWrite[]) : []
}

/** Lỗi STALE (Bật, Chạy, Xuất bản lệch phiên bản) kèm thao tác ghi của bản mới: danh sách để mở lại hộp đồng ý, hoặc null khi không có thao tác ghi nào hay là lỗi khác. */
export function staleWrites(e: unknown): ConsentWrite[] | null {
  const d = (e as { data?: { code?: unknown; writes?: unknown } } | null)?.data
  return d?.code === 'STALE' && Array.isArray(d.writes) && d.writes.length > 0 ? d.writes as ConsentWrite[] : null
}

/** Mã phiên bản mà máy chủ đã lập danh sách `writes` của lỗi STALE (Bật, Chạy): gửi lại đúng mã này khi đồng ý, lệch nữa thì lại STALE. */
export function staleVersionId(e: unknown): string | undefined {
  const v = (e as { data?: { versionId?: unknown } } | null)?.data?.versionId
  return typeof v === 'string' ? v : undefined
}

/** Nơi chứa thao tác: đồ này (rỗng) hay workflow con (theo mã; máy chủ cũ không có mã thì theo tên). */
const placeOf = (w: ConsentWrite) => (w.childId ? `id:${w.childId}` : w.childName ? `name:${w.childName}` : '')
/** Cùng một thao tác ở hai danh sách: cùng mã bước và cùng nơi (đồ này hay cùng workflow con). */
const sameOp = (a: ConsentWrite, b: ConsentWrite) => a.stepId === b.stepId && placeOf(a) === placeOf(b)

/** So với danh sách đã đọc (hoặc của bản đang xuất bản): thao tác chưa từng có là "Mới", cùng thao tác mà tham số đổi là "Tham số đã đổi". */
export function consentMark(w: ConsentWrite, before: ConsentWrite[] | undefined): 'Mới' | 'Tham số đã đổi' | null {
  if (!before) return null
  const b = before.find((x) => sameOp(x, w))
  return !b ? 'Mới' : b.sig !== w.sig ? 'Tham số đã đổi' : null
}

export function ConsentList({ writes, checked, onChange, before }: { writes: ConsentWrite[]; checked: boolean; onChange(v: boolean): void; /** Danh sách đã đọc trước đó: có thì đánh dấu chỗ mới và chỗ đổi tham số. */ before?: ConsentWrite[] | undefined }) {
  return (
    <div className="wf-consent">
      <p className="sp-body">Workflow này sẽ tự làm các thao tác ghi sau, không hỏi lại mỗi lần chạy:</p>
      <ul className="wf-consent-list" aria-label="Thao tác ghi cần đồng ý">
        {writes.map((w, i) => (
          <li key={`${placeOf(w)}\u0000${w.stepId}\u0000${i}`}>
            <strong><bdi>{visible(w.stepName)}</bdi>{consentMark(w, before) ? <span className="wf-pill warn wf-consent-tag">{consentMark(w, before)}</span> : null}</strong>
            {w.childName ? <span className="wf-consent-child">{`Con: ${visible(w.childName)}${typeof w.childVersion === 'number' ? ` v${w.childVersion}` : ''}`}</span> : null}
            <span className="wf-consent-sub"><bdi>{visible(w.label)}</bdi> · <bdi>{visible(w.op)}</bdi> · {w.via.kind === 'mine' ? 'kết nối của bạn' : 'kết nối dùng chung'}</span>
            {w.args ? <span className="wf-consent-args"><bdi>{visible(w.args)}</bdi></span> : null}
          </li>
        ))}
      </ul>
      <label className="wf-chk"><input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} /><span>{CONSENT_TEXT}</span></label>
    </div>
  )
}

/** Hộp xin đồng ý khi Bật hay Chạy bị máy chủ đòi (NEED_CONSENT). `onConfirm` ném lỗi (có thông điệp) khi chưa làm được; thành công thì chủ gọi đóng hộp. */
export function ConsentDialog({ writes, onConfirm, onClose, before, notice }: { writes: ConsentWrite[]; onConfirm(consent: ConsentGiven[]): Promise<void>; onClose(): void; before?: ConsentWrite[] | undefined; /** Lời báo đầu hộp (vd. phiên bản vừa đổi). */ notice?: string | undefined }) {
  const boxRef = useRef<HTMLDivElement>(null)
  const [ok, setOk] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const { requestClose } = useDialogTrap(boxRef, { onClose, busy })
  const go = async () => {
    if (busy || !ok) return
    setBusy(true); setErr(null)
    try { await onConfirm(consentOf(writes)) } catch (e) { setErr(e instanceof Error && e.message ? e.message : 'Chưa làm được.'); setBusy(false) }
  }
  return (
    <div className="ng-overlay" onPointerDown={(e) => { if (e.target === e.currentTarget) requestClose() }}>
      <div ref={boxRef} className="ng sp-dialog wf-dlg" role="dialog" aria-modal="true" aria-labelledby="wf-consent-title">
        <h2 id="wf-consent-title">Cần đồng ý trước khi chạy</h2>
        {notice && <p className="wf-note warn" role="status">{notice}</p>}
        <ConsentList writes={writes} checked={ok} onChange={setOk} before={before} />
        {err && <p className="form-error" role="alert">{err}</p>}
        <div className="ng-foot">
          <button type="button" className="btn-text" disabled={busy} onClick={onClose}>Huỷ</button>
          <button type="button" className="btn-primary" disabled={!ok || busy} onClick={() => void go()}>{busy ? 'Đang làm…' : 'Đồng ý và tiếp tục'}</button>
        </div>
      </div>
    </div>
  )
}
