// Form "Giao việc cho bot" và danh sách trường (dùng chung với trường đầu vào của kích hoạt chạy tay).
import { WORKFLOW_LIMITS } from '@aris/contracts/workflows'
import { Icon } from '../../components/Icon.tsx'
import { VarInput } from '../VarInput.tsx'
import { Check, Field, NumField, nextKey, uniqueKey, useSpaceBots, type FormProps } from './shared.tsx'

export interface FieldRow { key: string; name?: string; label?: string; type: string; choices?: string[]; description?: string; required: boolean }
type Kind = { nameProp: 'name' | 'label'; nameAria: string; types: Array<[string, string]>; nameMax: number; choiceMax: number; maxChoices: number; maxFields: number; minFields: number; blank: Omit<FieldRow, 'key'> }
/** Trường của bot và của kích hoạt chạy tay (FieldZ): tên, kiểu chữ/số/lựa chọn/có-không. */
export const RESULT_FIELDS: Kind = {
  nameProp: 'name', nameAria: 'Tên trường', types: [['text', 'Chữ'], ['number', 'Số'], ['choice', 'Lựa chọn'], ['bool', 'Có/Không']],
  nameMax: 40, choiceMax: 40, maxChoices: 20, maxFields: 20, minFields: 0, blank: { name: '', type: 'text', description: '', required: true },
}
/** Trường của biểu mẫu công khai (FormFieldZ): nhãn, kiểu một dòng/nhiều dòng/số/email/lựa chọn. */
export const FORM_FIELDS: Kind = {
  nameProp: 'label', nameAria: 'Nhãn trường', types: [['text', 'Một dòng'], ['long', 'Nhiều dòng'], ['number', 'Số'], ['email', 'Email'], ['choice', 'Lựa chọn']],
  nameMax: 80, choiceMax: 80, maxChoices: 30, maxFields: 30, minFields: 1, blank: { label: '', type: 'text', required: false },
}

/** Danh sách trường (tên, mã tự sinh từ tên, kiểu, lựa chọn, bắt buộc). Kiểu lựa chọn luôn giữ ít nhất một lựa chọn. `reserved`: mã không được dùng. */
export function FieldsEditor({ fields, onChange, addLabel, legend, kind = RESULT_FIELDS, reserved = [], usedKeys }: { fields: FieldRow[]; onChange(next: FieldRow[]): void; addLabel: string; legend: string; kind?: Kind; reserved?: string[]; usedKeys?: ReadonlySet<string> }) {
  const np = kind.nameProp
  const nameOf = (f: FieldRow) => (f[np] as string | undefined) ?? ''
  const patch = (i: number, p: Partial<FieldRow>) => onChange(fields.map((f, j) => (j === i ? { ...f, ...p } : f)))
  const othersOf = (i: number) => fields.filter((_, j) => j !== i).map((f) => f.key)
  const add = () => onChange([...fields, { key: uniqueKey(`field_${fields.length + 1}`, [...fields.map((f) => f.key), ...reserved]), ...kind.blank }])
  return (
    <fieldset className="wf-f wf-set">
      <legend>{legend}</legend>
      <ol className="wf-rows">
        {fields.map((f, i) => {
          const label = nameOf(f) || `trường ${i + 1}`
          const choices = f.choices ?? []
          const keyUsed = usedKeys?.has(f.key) ?? false
          return (
            <li key={i} className="wf-row">
              <div className="wf-row-top">
                <input aria-label={`${kind.nameAria} ${i + 1}`} value={nameOf(f)} maxLength={kind.nameMax} placeholder={kind.nameAria}
                  onChange={(e) => patch(i, { [np]: e.target.value, key: nextKey({ key: f.key, name: nameOf(f) }, e.target.value, othersOf(i), { locked: keyUsed, placeholder: /^(field|truong)_\d+$/, fallback: 'field', reserved }) })} />
                <select aria-label={`Kiểu của ${label}`} value={f.type}
                  onChange={(e) => {
                    const type = e.target.value
                    const { choices: _drop, ...rest } = f
                    patch(i, type === 'choice' ? { type, choices: choices.length ? choices : ['Lựa chọn 1'] } : { ...rest, type })
                  }}>
                  {kind.types.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
                <button type="button" className="icon-btn" aria-label={`Xoá trường ${i + 1}`} disabled={fields.length <= kind.minFields} onClick={() => onChange(fields.filter((_, j) => j !== i))}><Icon name="trash" /></button>
              </div>
              {'description' in kind.blank && <input aria-label={`Mô tả của ${label}`} value={f.description ?? ''} maxLength={200} placeholder="Mô tả để bot hiểu trường này" onChange={(e) => patch(i, { description: e.target.value })} />}
              <div className="wf-row-sub"><small className="wf-code">Mã: {f.key}{keyUsed ? ' (đang được bước sau dùng nên không đổi mã)' : ''}</small><Check label="Bắt buộc" checked={f.required} onChange={(v) => patch(i, { required: v })} /></div>
              {f.type === 'choice' && (
                <div className="wf-choices">
                  {choices.map((c, j) => (
                    <div key={j} className="wf-row-top">
                      <input aria-label={`Lựa chọn ${j + 1} của ${label}`} value={c} maxLength={kind.choiceMax} onChange={(e) => patch(i, { choices: choices.map((x, k) => (k === j ? e.target.value : x)) })} />
                      <button type="button" className="icon-btn" aria-label={`Xoá lựa chọn ${j + 1} của ${label}`} disabled={choices.length <= 1} onClick={() => patch(i, { choices: choices.filter((_, k) => k !== j) })}><Icon name="x" /></button>
                    </div>
                  ))}
                  <button type="button" className="btn-text" disabled={choices.length >= kind.maxChoices} onClick={() => patch(i, { choices: [...choices, `Lựa chọn ${choices.length + 1}`] })}>{`Thêm lựa chọn cho ${label}`}</button>
                </div>
              )}
            </li>
          )
        })}
      </ol>
      <button type="button" className="btn-text wf-add" disabled={fields.length >= kind.maxFields} onClick={add}><Icon name="plus" />{addLabel}</button>
      {fields.length >= kind.maxFields && <small className="wf-hint">{`Tối đa ${kind.maxFields} trường.`}</small>}
    </fieldset>
  )
}

export function BotTaskForm({ cfg, set, spaceId, options, usedKeys }: FormProps) {
  const bots = useSpaceBots(spaceId)
  const list = bots.data ?? []
  const missing = cfg.botId && !list.some((b) => b.id === cfg.botId)
  return (
    <>
      <Field label="Bot" hint={bots.error != null ? 'Không tải được danh sách bot.' : undefined}>
        {(id) => (
          <select id={id} value={cfg.botId ?? ''} onChange={(e) => set({ botId: e.target.value })}>
            <option value="">Chọn bot</option>
            {missing && <option value={cfg.botId}>Bot không còn</option>}
            {list.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        )}
      </Field>
      <VarInput label="Lời giao" multiline rows={6} maxLength={8000} value={cfg.instruction ?? ''} options={options} onChange={(v) => set({ instruction: v })}
        hint="Gõ {{ để chèn kết quả của bước trước." />
      <FieldsEditor legend="Trường kết quả" addLabel="Thêm trường kết quả" fields={cfg.fields ?? []} reserved={['text']} usedKeys={usedKeys} onChange={(fields) => set({ fields })} />
      <NumField label="Thời hạn (phút)" value={cfg.timeoutMin ?? WORKFLOW_LIMITS.botTimeoutMin.def} min={WORKFLOW_LIMITS.botTimeoutMin.min} max={WORKFLOW_LIMITS.botTimeoutMin.max}
        onCommit={(n) => set({ timeoutMin: n })} hint="Từ 1 đến 1440 phút (24 giờ). Quá hạn thì bước đi cổng Lỗi." />
    </>
  )
}
