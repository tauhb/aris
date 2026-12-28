import { useEffect, useRef, useState, type ReactNode } from 'react'
import { fitsIssueRole, issueMapProblems } from '@aris/contracts/issues'
import { ISSUE_COLUMN_ROLES, ISSUE_STATUS_ROLES, type Column, type ColumnType, type IssueRole, type IssueTemplateMap } from '@aris/contracts/tables'
import { useDialogTrap } from '../lib/useDialogTrap.ts'
import { typeLabel } from './format.ts'

/** Lỗi từ API bảng: `kind` là mã của bảng (`data.code`, ví dụ CONVERT, IN_USE, INVALID) hoặc mã RPC (CONFLICT, NOT_FOUND…). */
export function rpcErrInfo(e: unknown): { kind: string; message: string; data: Record<string, any> } {
  const x = (e ?? {}) as { code?: unknown; message?: unknown; data?: unknown }
  const data = x.data && typeof x.data === 'object' ? (x.data as Record<string, any>) : {}
  return { kind: typeof data.code === 'string' ? data.code : typeof x.code === 'string' ? x.code : '', message: typeof x.message === 'string' ? x.message : '', data }
}

function Shell({ title, labelId, tone, role = 'dialog', busy = false, onClose, children, foot }: { title: string; labelId: string; tone?: 'danger'; role?: 'dialog' | 'alertdialog'; busy?: boolean; onClose(): void; children?: ReactNode; foot: ReactNode }) {
  const boxRef = useRef<HTMLDivElement>(null)
  const { requestClose } = useDialogTrap(boxRef, { onClose, busy })
  useEffect(() => { boxRef.current?.querySelector<HTMLElement>('button')?.focus() }, [])
  return (
    <div className="ng-overlay" onPointerDown={(e) => { if (e.target === e.currentTarget) requestClose() }}>
      <div ref={boxRef} className={tone === 'danger' ? 'ng sp-dialog tb-dlg tb-blocked' : 'ng sp-dialog tb-dlg'} role={role} aria-modal="true" aria-labelledby={labelId}>
        <h2 id={labelId}>{title}</h2>
        {children}
        <div className="ng-foot">{foot}</div>
      </div>
    </div>
  )
}

/** Hộp xác nhận (xoá dòng đã chọn). Lỗi từ API hiện trong hộp. */
export function ConfirmDialog({ title, action, busy, error, onConfirm, onClose, children }: { title: string; action: string; busy: boolean; error: string | null; onConfirm(): void; onClose(): void; children?: ReactNode }) {
  return (
    <Shell title={title} labelId="tb-confirm-title" busy={busy} onClose={onClose}
      foot={<><button type="button" className="btn-text" onClick={onClose}>Huỷ</button><button type="button" className="btn-primary tb-danger-btn" disabled={busy} onClick={onConfirm}>{action}</button></>}>
      {children}
      {error && <p className="form-error" role="alert">{error}</p>}
    </Shell>
  )
}

const NOT_FIT: Partial<Record<ColumnType, string>> = { number: 'không phải số', date: 'không phải ngày' }

/** Bản vẽ 5: đổi kiểu bị chặn vì có dòng không chuyển được. "Lọc n dòng này" thêm lọc tạm và đóng. */
export function ConvertBlockedDialog({ column, target, count, examples, onFilter, onClose }: { column: string; target: ColumnType; count: number; examples: Array<{ rowId: string; label: string; value: unknown }>; onFilter(): void; onClose(): void }) {
  const show = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v))
  return (
    <Shell title={`Không đổi "${column}" sang ${typeLabel(target)} được`} labelId="tb-conv-title" tone="danger" role="alertdialog" onClose={onClose}
      foot={<><button type="button" className="btn-primary" onClick={onFilter}>{`Lọc ${count} dòng này`}</button><button type="button" className="btn-text" onClick={onClose}>Đóng</button></>}>
      <p className="tb-pop-note">{count} dòng có giá trị {NOT_FIT[target] ?? 'không chuyển được'}. Sửa hoặc xoá giá trị đó rồi đổi lại.</p>
      <ul className="tb-examples">{examples.slice(0, 3).map((x) => <li key={x.rowId}>{`${x.label || x.rowId}: "${show(x.value)}"`}</li>)}</ul>
    </Shell>
  )
}

/** Cột đang được dùng (kanban, trang App, routine) nên chưa xoá hay đổi kiểu được. */
export function InUseDialog({ column, uses, onClose }: { column: string; uses: string[]; onClose(): void }) {
  return (
    <Shell title={`Cột "${column}" đang được dùng`} labelId="tb-inuse-title" tone="danger" role="alertdialog" onClose={onClose}
      foot={<button type="button" className="btn-text" onClick={onClose}>Đóng</button>}>
      <ul className="tb-examples">{uses.map((u) => <li key={u}>{u}</li>)}</ul>
    </Shell>
  )
}

const ROLE_LABELS: Record<IssueRole, string> = {
  title: 'Tiêu đề', status: 'Trạng thái', assignee: 'Người nhận', priority: 'Ưu tiên', due: 'Hạn', description: 'Mô tả',
  backlog: 'Chưa xếp', todo: 'Cần làm', in_progress: 'Đang làm', in_review: 'Chờ xem', done: 'Xong', cancelled: 'Huỷ',
}

/**
 * Đổi cột làm hỏng vai của mẫu Issues (TEMPLATE_ROLE): chọn cột hoặc trạng thái thay cho từng vai, hoặc bỏ mẫu.
 * `save` nhận templateMap mới (null là bỏ mẫu) và tự đóng hộp khi xong.
 */
export function TemplateRoleDialog({ columns, map, roles, save, onClose }: { columns: Column[]; map: IssueTemplateMap; roles: IssueRole[]; save(next: IssueTemplateMap | null): Promise<void>; onClose(): void }) {
  const [next, setNext] = useState(map)
  const [dropping, setDropping] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const submit = async (value: IssueTemplateMap | null) => {
    setBusy(true); setError(null)
    try { await save(value) } catch (e) { setError(rpcErrInfo(e).message || 'Không lưu được cột. Thử lại sau.'); setBusy(false) }
  }
  const problems = issueMapProblems(columns, next)
  const statusOptions = columns.find((c) => c.id === next.columns.status)?.select?.options ?? []
  // Cột, trạng thái đang giữ vai khác thì không gợi: chọn vào là trùng vai, không lưu được.
  const free = <T extends { id: string }>(items: T[], held: Record<string, string>, role: string) => items.filter((i) => !Object.entries(held).some(([other, id]) => other !== role && id === i.id))
  const columnItems = ISSUE_COLUMN_ROLES.filter((r) => roles.includes(r)).map((r) => ({ role: r, items: free(columns.filter((c) => fitsIssueRole(r, c)), next.columns, r).map((c) => ({ id: c.id, label: c.name })) }))
  const statusItems = ISSUE_STATUS_ROLES.filter((r) => roles.includes(r)).map((r) => ({ role: r, items: free(statusOptions, next.statuses, r) }))
  const stuck = columnItems.some((x) => !x.items.length) || (statusOptions.length > 0 && statusItems.some((x) => !x.items.length))
  const pick = (label: string, value: string, items: Array<{ id: string; label: string }>, onPick: (id: string) => void) => (
    <label key={label} className="tb-lbl">{label}
      <select aria-label={label} value={items.some((i) => i.id === value) ? value : ''} onChange={(e) => onPick(e.target.value)}>
        <option value="" disabled>{items.length ? 'Chọn…' : 'Không có lựa chọn phù hợp'}</option>
        {items.map((i) => <option key={i.id} value={i.id}>{i.label}</option>)}
      </select>
    </label>
  )
  return (
    <Shell title="Mẫu Issues cần cột thay" labelId="tb-role-title" busy={busy} onClose={onClose}
      foot={<>
        <button type="button" className="btn-text tb-danger" disabled={busy} onClick={() => (dropping ? void submit(null) : setDropping(true))}>{dropping ? 'Xác nhận bỏ mẫu' : 'Bỏ mẫu Issues'}</button>
        <button type="button" className="btn-text" onClick={onClose}>Huỷ</button>
        <button type="button" className="btn-primary" disabled={busy || problems.length > 0} onClick={() => void submit(next)}>Lưu</button>
      </>}>
      <p className="tb-pop-note">Bot dựa vào các cột này để làm issue. Chọn chỗ thay, hoặc bỏ mẫu để giữ bảng như một bảng thường.</p>
      <div className="tb-roles">
        {columnItems.map(({ role, items }) => pick(ROLE_LABELS[role], next.columns[role], items, (id) => setNext((m) => ({ ...m, columns: { ...m.columns, [role]: id } }))))}
        {statusItems.map(({ role, items }) => pick(ROLE_LABELS[role], next.statuses[role], items, (id) => setNext((m) => ({ ...m, statuses: { ...m.statuses, [role]: id } }))))}
      </div>
      {stuck && <p className="tb-pop-note">Thêm cột (hoặc trạng thái) mới trước rồi xoá.</p>}
      {statusItems.length > 0 && <p className="tb-pop-note">Dòng đang mang trạng thái đã xoá sẽ thành trống.</p>}
      {dropping && <p className="tb-pop-note" role="alert">Bỏ mẫu thì bot không còn dùng bảng này như bảng Issues, các nút lọc nhanh cũng mất. Bấm lần nữa để xác nhận.</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
    </Shell>
  )
}
