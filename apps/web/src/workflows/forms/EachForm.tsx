// Form "Lặp từng phần tử" (bản vẽ NC25 màn 2): danh sách, workflow con (bị ghim phiên bản), ô nhập theo trường của con với
// gợi ý {{Phần tử.…}}, tối đa phần tử, chạy cùng lúc, khi một phần tử lỗi.
import { WORKFLOW_LIMITS } from '@aris/contracts/workflows'
import { VarInput } from '../VarInput.tsx'
import { ChildSection } from './CallForm.tsx'
import { Field, NumField, type FormProps } from './shared.tsx'

/** Trần phần tử mỗi lần lặp (spec mục 7), và khi thân có Chờ duyệt. */
const MAX_ITEMS = 100
const MAX_WITH_APPROVAL = 20

export function EachForm(props: FormProps) {
  const { cfg, set, options, listInfo } = props
  const list: string = typeof cfg.list === 'string' ? cfg.list : ''
  const info = listInfo?.(list) ?? { cols: null, items: [] }
  const onError: 'continue' | 'stop' = cfg.onError === 'stop' ? 'stop' : 'continue'
  return (
    <>
      <VarInput label="Danh sách" value={list} options={options} maxLength={500} onChange={(v) => set({ list: v })}
        hint={`Một biến trỏ tới danh sách, ví dụ {{Tìm khách.rows}}. Danh sách được chụp lúc bắt đầu; quá ${MAX_ITEMS} phần tử thì bước lỗi, không tự cắt.`} />
      <ChildSection props={props} label="Chạy workflow con" extra={info.items}
        note={(g) => g?.steps.some((s) => s.kind === 'wait.approval')
          ? <p className="wf-note warn" role="status">{`Workflow con có bước Chờ duyệt nên mỗi lần lặp tối đa ${MAX_WITH_APPROVAL} phần tử. Cần nhiều hơn thì đặt một thẻ duyệt cả lô trước bước Lặp.`}</p>
          : null} />
      {info.items.length === 0 && list && <small className="wf-hint">Chạy thử hoặc ghim dữ liệu cho bước tạo danh sách để có gợi ý {'{{Phần tử.…}}'}.</small>}
      <div className="wf-two">
        <NumField label="Tối đa phần tử" value={typeof cfg.maxItems === 'number' ? cfg.maxItems : MAX_ITEMS} min={1} max={MAX_ITEMS} onCommit={(n) => set({ maxItems: n })} />
        <Field label="Chạy cùng lúc">
          {(id) => (
            <select id={id} value={String(typeof cfg.parallel === 'number' ? cfg.parallel : 1)} onChange={(e) => set({ parallel: Number(e.target.value) })}>
              {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n === 1 ? '1 (lần lượt)' : String(n)}</option>)}
            </select>
          )}
        </Field>
      </div>
      <fieldset className="wf-f wf-set">
        <legend>Khi một phần tử lỗi</legend>
        <label className="wf-chk"><input type="radio" name={`wf-each-err-${props.step.id}`} checked={onError === 'continue'} onChange={() => set({ onError: 'continue' })} /><span>Ghi lại và chạy tiếp</span></label>
        <label className="wf-chk"><input type="radio" name={`wf-each-err-${props.step.id}`} checked={onError === 'stop'} onChange={() => set({ onError: 'stop' })} /><span>Dừng ngay</span></label>
        <small className="wf-hint">Chạy tiếp: xong hết thì đi cổng Có lỗi nếu có phần tử lỗi. Dừng ngay: không mở phần tử mới, đợi phần tử đang chạy xong rồi đi cổng Lỗi.</small>
      </fieldset>
      <small className="wf-hint">{`Chạy thử chỉ chạy 3 phần tử đầu, workflow con dùng bản đã xuất bản hiện hành. Cả space chạy cùng lúc tối đa ${WORKFLOW_LIMITS.runningPerSpace} lần chạy.`}</small>
    </>
  )
}
