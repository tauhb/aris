// Form của `logic.if` (hàng điều kiện) và `logic.switch` (các nhánh theo giá trị).
import { Icon } from '../../components/Icon.tsx'
import { VarInput } from '../VarInput.tsx'
import { Field, nextKey, sanitizeKey, uniqueKey, type FormProps } from './shared.tsx'

type Cond = { left: string; op: string; right: string }
const OPS: Array<[string, string]> = [['eq', 'bằng'], ['ne', 'khác'], ['contains', 'chứa'], ['gt', 'lớn hơn'], ['lt', 'nhỏ hơn'], ['empty', 'để trống'], ['not_empty', 'có giá trị']]
const NO_RIGHT = ['empty', 'not_empty']

export function IfForm({ cfg, set, options }: FormProps) {
  const conds: Cond[] = cfg.conditions ?? []
  const patch = (i: number, p: Partial<Cond>) => set({ conditions: conds.map((c, j) => (j === i ? { ...c, ...p } : c)) })
  return (
    <>
      <Field label="Kiểu ghép">
        {(id) => (
          <select id={id} value={cfg.mode ?? 'all'} onChange={(e) => set({ mode: e.target.value })}>
            <option value="all">Tất cả điều kiện đều đúng</option>
            <option value="any">Một trong các điều kiện đúng</option>
          </select>
        )}
      </Field>
      <ol className="wf-rows">
        {conds.map((c, i) => (
          <li key={i} className="wf-row">
            <VarInput label={`Giá trị trái của điều kiện ${i + 1}`} value={c.left} options={options} maxLength={500} onChange={(v) => patch(i, { left: v })} />
            <div className="wf-row-top">
              <select aria-label={`Phép so của điều kiện ${i + 1}`} value={c.op} onChange={(e) => patch(i, { op: e.target.value })}>
                {OPS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
              <button type="button" className="icon-btn" aria-label={`Xoá điều kiện ${i + 1}`} disabled={conds.length <= 1} onClick={() => set({ conditions: conds.filter((_, j) => j !== i) })}><Icon name="trash" /></button>
            </div>
            {!NO_RIGHT.includes(c.op) && <VarInput label={`Giá trị phải của điều kiện ${i + 1}`} value={c.right ?? ''} options={options} maxLength={500} onChange={(v) => patch(i, { right: v })} />}
          </li>
        ))}
      </ol>
      <button type="button" className="btn-text wf-add" disabled={conds.length >= 10} onClick={() => set({ conditions: [...conds, { left: '', op: 'eq', right: '' }] })}><Icon name="plus" />Thêm điều kiện</button>
    </>
  )
}

type Case = { key: string; equals: string }

export function SwitchForm({ cfg, set, options, locked }: FormProps) {
  const cases: Case[] = cfg.cases ?? []
  const patch = (i: number, p: Partial<Case>) => set({ cases: cases.map((c, j) => (j === i ? { ...c, ...p } : c)) })
  const others = (i: number) => cases.filter((_, j) => j !== i).map((c) => c.key)
  return (
    <>
      <VarInput label="Giá trị cần xét" value={cfg.value ?? ''} options={options} maxLength={500} onChange={(v) => set({ value: v })} />
      <ol className="wf-rows">
        {cases.map((c, i) => (
          <li key={i} className="wf-row">
            <VarInput label={`Bằng (nhánh ${i + 1})`} value={c.equals} options={options} maxLength={200}
              onChange={(v) => patch(i, { equals: v, key: nextKey({ key: c.key, name: c.equals }, v, others(i), { locked: locked.has(c.key), placeholder: /^(branch|nhanh)_\d+$/, fallback: 'branch', reserved: ['other'] }) })} />
            <div className="wf-row-top">
              <input aria-label={`Tên nhánh ${i + 1}`} className="wf-mono" value={c.key} maxLength={40} readOnly={locked.has(c.key)} aria-readonly={locked.has(c.key) || undefined}
                onChange={(e) => patch(i, { key: sanitizeKey(e.target.value) })} />
              <button type="button" className="icon-btn" aria-label={`Xoá nhánh ${i + 1}`} disabled={cases.length <= 1} onClick={() => set({ cases: cases.filter((_, j) => j !== i) })}><Icon name="trash" /></button>
            </div>
            {locked.has(c.key) && <small className="wf-hint">Nhánh này đã nối sang bước khác nên không đổi tên được. Gỡ đường nối trước nếu muốn đổi.</small>}
          </li>
        ))}
      </ol>
      <button type="button" className="btn-text wf-add" disabled={cases.length >= 20} onClick={() => set({ cases: [...cases, { key: uniqueKey(`branch_${cases.length + 1}`, [...cases.map((c) => c.key), 'other']), equals: '' }] })}><Icon name="plus" />Thêm nhánh</button>
      <small className="wf-hint">Giá trị không khớp nhánh nào đi cổng Khác.</small>
    </>
  )
}
