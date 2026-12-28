// Form "AI phân loại": văn bản, nhãn (tên, mô tả, mã tự sinh), ngưỡng tin cậy.
import { Icon } from '../../components/Icon.tsx'
import { VarInput } from '../VarInput.tsx'
import { Field, nextKey, uniqueKey, type FormProps } from './shared.tsx'

type Label = { key: string; name: string; description: string }
const RESERVED = ['other', 'unsure']
const pct = (v: number) => v.toFixed(2).replace('.', ',')

export function ClassifyForm({ cfg, set, options, locked }: FormProps) {
  const labels: Label[] = cfg.labels ?? []
  const min = typeof cfg.minConfidence === 'number' ? cfg.minConfidence : 0.7
  const patch = (i: number, p: Partial<Label>) => set({ labels: labels.map((l, j) => (j === i ? { ...l, ...p } : l)) })
  const others = (i: number) => labels.filter((_, j) => j !== i).map((l) => l.key)
  return (
    <>
      <VarInput label="Văn bản cần phân loại" multiline rows={4} maxLength={8000} value={cfg.text ?? ''} options={options} onChange={(v) => set({ text: v })} />
      <fieldset className="wf-f wf-set">
        <legend>Nhãn</legend>
        <ol className="wf-rows">
          {labels.map((l, i) => (
            <li key={i} className="wf-row">
              <div className="wf-row-top">
                <input aria-label={`Tên nhãn ${i + 1}`} value={l.name} maxLength={40} placeholder="Tên nhãn"
                  onChange={(e) => patch(i, { name: e.target.value, key: nextKey(l, e.target.value, others(i), { locked: locked.has(l.key), placeholder: /^(label|nhan)_\d+$/, fallback: 'label', reserved: RESERVED }) })} />
                <button type="button" className="icon-btn" aria-label={`Xoá nhãn ${i + 1}`} disabled={labels.length <= 2} onClick={() => set({ labels: labels.filter((_, j) => j !== i) })}><Icon name="trash" /></button>
              </div>
              <input aria-label={`Mô tả nhãn ${i + 1}`} value={l.description ?? ''} maxLength={300} placeholder="Mô tả để AI hiểu nhãn này" onChange={(e) => patch(i, { description: e.target.value })} />
              <small className="wf-code">Mã: {l.key}</small>
            </li>
          ))}
        </ol>
        <button type="button" className="btn-text wf-add" disabled={labels.length >= 12} onClick={() => set({ labels: [...labels, { key: uniqueKey(`label_${labels.length + 1}`, [...labels.map((l) => l.key), ...RESERVED]), name: '', description: '' }] })}><Icon name="plus" />Thêm nhãn</button>
      </fieldset>
      <Field label="Ngưỡng tin cậy">
        {(id) => (
          <div className="wf-range">
            <input id={id} type="range" min={0} max={1} step={0.05} value={min} onChange={(e) => set({ minConfidence: Math.round(Number(e.target.value) * 100) / 100 })} />
            <output htmlFor={id}>{pct(min)}</output>
          </div>
        )}
      </Field>
      <small className="wf-hint">Nhãn lạ hoặc không khớp nhãn nào đi nhánh Khác.</small>
      <small className="wf-hint">Độ tin cậy dưới ngưỡng đi nhánh Không chắc.</small>
    </>
  )
}
