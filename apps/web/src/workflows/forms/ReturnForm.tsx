// Form "Trả kết quả": tối đa 20 trường {mã, tên, giá trị}; kết thúc workflow Được gọi và là đầu ra của bước Gọi/Lặp ở nơi gọi.
import { Icon } from '../../components/Icon.tsx'
import { VarInput } from '../VarInput.tsx'
import { nextKey, uniqueKey, type FormProps } from './shared.tsx'

type Row = { key: string; name: string; value: string }
const MAX = 20

export function ReturnForm({ cfg, set, options, triggerKind }: FormProps) {
  const fields: Row[] = Array.isArray(cfg.fields) ? cfg.fields : []
  const patch = (i: number, p: Partial<Row>) => set({ fields: fields.map((f, j) => (j === i ? { ...f, ...p } : f)) })
  const others = (i: number) => fields.filter((_, j) => j !== i).map((f) => f.key)
  return (
    <>
      {triggerKind !== 'trigger.call' && <p className="wf-note warn" role="status">Trả kết quả chỉ dùng được trong workflow có kích hoạt Được gọi. Đổi kích hoạt sang Được gọi hoặc bỏ bước này.</p>}
      <fieldset className="wf-f wf-set">
        <legend>Trường kết quả</legend>
        <ol className="wf-rows">
          {fields.map((f, i) => {
            const label = f.name || `trường ${i + 1}`
            return (
              <li key={i} className="wf-row">
                <div className="wf-row-top">
                  <input aria-label={`Tên trường kết quả ${i + 1}`} value={f.name} maxLength={40} placeholder="Tên trường"
                    onChange={(e) => patch(i, { name: e.target.value, key: nextKey(f, e.target.value, others(i), { locked: false, placeholder: /^(field|truong)_\d+$/, fallback: 'field' }) })} />
                  <button type="button" className="icon-btn" aria-label={`Xoá trường kết quả ${i + 1}`} onClick={() => set({ fields: fields.filter((_, j) => j !== i) })}><Icon name="trash" /></button>
                </div>
                <small className="wf-code">Mã: {f.key}</small>
                <VarInput label={`Giá trị của ${label}`} value={f.value ?? ''} options={options} maxLength={10_000} onChange={(v) => patch(i, { value: v })} />
              </li>
            )
          })}
        </ol>
        <button type="button" className="btn-text wf-add" disabled={fields.length >= MAX}
          onClick={() => set({ fields: [...fields, { key: uniqueKey(`field_${fields.length + 1}`, fields.map((f) => f.key)), name: '', value: '' }] })}><Icon name="plus" />Thêm trường kết quả</button>
        <small className="wf-hint">{`Tối đa ${MAX} trường. Nơi gọi đọc kết quả bằng {{Tên bước gọi.<mã>}}. Không có bước này thì kết quả là rỗng.`}</small>
      </fieldset>
    </>
  )
}
