// NC25 thẻ duyệt cả lô (bản vẽ màn 3): bảng các dòng, mọi dòng chọn sẵn, bỏ chọn được từng dòng, không sửa giá trị. Mở dòng xem tham số thật sẽ gửi.
// Trình duyệt chỉ gửi chỉ số dòng được chọn; máy chủ lọc dòng. Điện thoại (≤ 520 px): bảng thành danh sách dọc (CSS).
import { Fragment, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import type { WorkflowApprovalView } from '@aris/contracts/workflows'

type Batch = NonNullable<WorkflowApprovalView['batch']>
type Row = Batch['rows'][number]

/**
 * Lựa chọn đang dở theo `người:thẻ` (chỉ số các dòng đã BỎ): sống qua việc rời trang và qua lúc thẻ rời danh sách, để báo được lựa chọn chưa gửi.
 * Mặc định mọi dòng được chọn nên không lưu gì. Xoá khi gửi thành công, khi chính mình đã quyết, và khi đăng xuất (clearApprovalDrafts).
 */
export const SELS = new Map<string, { a: WorkflowApprovalView; off: number[] }>()

/** Lựa chọn tính là duyệt: theo máy chủ (`batch.allow`); máy chủ cũ thì `approve`. */
export const allowOf = (a: WorkflowApprovalView): string[] => a.batch?.allow ?? a.choices.filter((c) => c.key === 'approve').map((c) => c.key)

/** Chỉ số các dòng còn chọn (đã sắp). */
export const pickedOf = (total: number, off: readonly number[]): number[] => Array.from({ length: total }, (_, i) => i).filter((i) => !off.includes(i))

/** Chữ nhận diện một dòng: ô đầu tiên (thường là tên), trống thì "Dòng n". */
export const rowName = (b: Batch, i: number, show: (v: string) => string): string => {
  const c = b.rows[i]?.cells[0]?.trim()
  return c ? show(c) : `Dòng ${i + 1}`
}

export function BatchApproval({ a, off, busy, onChange, show, writes }: {
  a: WorkflowApprovalView
  /** Chỉ số các dòng đã bỏ chọn. */ off: readonly number[]
  busy: boolean
  onChange(off: number[]): void
  /** Hiện chữ của máy chủ an toàn (ký tự ẩn thành ⟨U+…⟩). */ show(v: string): string
  /** Tham số thật sẽ gửi của một dòng. */ writes(w: Row['writes'], i: number): ReactNode
}) {
  const b = a.batch!
  const total = b.rows.length
  const n = total - off.length
  const allRef = useRef<HTMLInputElement>(null)
  // Trạng thái nửa chọn không đặt được bằng thuộc tính HTML.
  useEffect(() => { if (allRef.current) allRef.current.indeterminate = n > 0 && n < total }, [n, total])
  const hasWrites = b.rows.some((r) => r.writes.length > 0)
  // Dòng đang mở tham số: hiện ở một hàng riêng đủ rộng ngay dưới dòng (không nhét vào ô hẹp).
  const [shown, setShown] = useState<number[]>([])
  const uid = useId()
  const span = 1 + b.columns.length + (hasWrites ? 1 : 0)
  const toggle = (i: number, on: boolean) => onChange(on ? off.filter((x) => x !== i) : [...off, i].sort((x, y) => x - y))
  return (
    <div className="wf-batch">
      <div className="wf-batch-wrap">
        <table className="wf-batch-table" aria-label={`Danh sách cần duyệt (${total} dòng)`}>
          <thead>
            <tr>
              <th scope="col" className="wf-batch-chk">
                <label className="wf-batch-all">
                  <input ref={allRef} type="checkbox" aria-label="Chọn tất cả" checked={n === total} disabled={busy} onChange={(e) => onChange(e.target.checked ? [] : pickedOf(total, []))} />
                  <span className="wf-batch-all-t" aria-hidden="true">Chọn tất cả</span>
                </label>
              </th>
              {b.columns.map((c, j) => <th key={j} scope="col">{show(c)}</th>)}
              {hasWrites && <th scope="col">Sẽ gửi</th>}
            </tr>
          </thead>
          <tbody>
            {b.rows.map((r, i) => {
              const on = !off.includes(i)
              const open = shown.includes(i)
              const detailId = `${uid}-d${i}`
              return (
                <Fragment key={i}>
                <tr className={on ? undefined : 'off'}>
                  <td className="wf-batch-chk"><input type="checkbox" aria-label={`Chọn dòng ${i + 1}: ${rowName(b, i, show)}`} checked={on} disabled={busy} onChange={(e) => toggle(i, e.target.checked)} /></td>
                  {b.columns.map((c, j) => <td key={j} data-col={show(c)} className="wf-batch-cell"><span className="wfa-val">{show(r.cells[j] ?? '')}</span></td>)}
                  {hasWrites && (
                    <td className="wf-batch-send" data-col="Sẽ gửi">
                      {r.writes.length > 0
                        ? <button type="button" className="btn-text wf-batch-more" aria-expanded={open} aria-controls={open ? detailId : undefined} aria-label={`${open ? 'Ẩn' : 'Xem'} tham số dòng ${i + 1}`} onClick={() => setShown((x) => (open ? x.filter((y) => y !== i) : [...x, i]))}>{open ? 'Ẩn tham số' : 'Xem tham số'}</button>
                        : <span className="wfa-hint">Không gửi gì</span>}
                    </td>
                  )}
                </tr>
                {open && <tr id={detailId} className={`wf-batch-detail${on ? '' : ' off'}`}><td colSpan={span}>{writes(r.writes, i)}</td></tr>}
                </Fragment>
              )
            })}
          </tbody>
        </table>
      </div>
      <p className="wfa-hint wf-batch-count" aria-live="polite">{n === total ? '' : n === 0 ? 'Chưa chọn dòng nào nên chỉ từ chối được.' : `Bỏ qua ${total - n} dòng`}</p>
    </div>
  )
}
