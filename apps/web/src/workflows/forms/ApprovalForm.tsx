// Form "Chờ duyệt": người duyệt (nhiều người), đề xuất, các lựa chọn, hạn giờ; NC25: duyệt cả lô (danh sách và tối đa 6 cột hiện trên thẻ).
import { allowPorts, foldName, ITEM_ALIAS, ITEM_VAR, WORKFLOW_LIMITS } from '@aris/contracts/workflows'
import { Icon } from '../../components/Icon.tsx'
import { VarInput } from '../VarInput.tsx'
import { MemberPicker, NumField, nextKey, uniqueKey, type FormProps } from './shared.tsx'

type Choice = { key: string; name: string; allow?: boolean }

export function ApprovalForm({ cfg, set, replace, options, spaceId, locked, listInfo }: FormProps) {
  const choices: Choice[] = cfg.choices ?? []
  const patch = (i: number, p: Partial<Choice>) => set({ choices: choices.map((c, j) => (j === i ? { ...c, ...p } : c)) })
  const allowed = new Set(allowPorts(choices))
  /** Đánh dấu cổng cho đi tiếp. Mặc định (không dấu nào) là lựa chọn `approve`, nên trở về mặc định thì xoá hết dấu; rỗng thì tắt cả `approve`. */
  const setAllow = (key: string, on: boolean) => {
    const next = new Set(allowed)
    if (on) next.add(key); else next.delete(key)
    const strip = ({ allow: _a, ...c }: Choice): Choice => c
    if (next.size === 0) return set({ choices: choices.map((c) => (c.key === 'approve' ? { ...c, allow: false } : strip(c))) })
    if (next.size === 1 && next.has('approve')) return set({ choices: choices.map(strip) })
    set({ choices: choices.map((c) => (next.has(c.key) ? { ...c, allow: true } : strip(c))) })
  }
  const others = (i: number) => choices.filter((_, j) => j !== i).map((c) => c.key)
  return (
    <>
      <MemberPicker spaceId={spaceId} label="Người duyệt" value={cfg.approvers ?? []} onChange={(approvers) => set({ approvers })} />
      <VarInput label="Đề xuất" multiline rows={4} maxLength={4000} value={cfg.proposal ?? ''} options={options} onChange={(v) => set({ proposal: v })}
        hint="Người duyệt có thể sửa đề xuất trước khi chọn." />
      <fieldset className="wf-f wf-set">
        <legend>Lựa chọn</legend>
        <ol className="wf-rows">
          {choices.map((c, i) => (
            <li key={i} className="wf-row">
              <div className="wf-row-top">
                <input aria-label={`Tên lựa chọn ${i + 1}`} value={c.name} maxLength={40}
                  onChange={(e) => patch(i, { name: e.target.value, key: nextKey(c, e.target.value, others(i), { locked: locked.has(c.key), placeholder: /^choice_\d+$/, fallback: 'choice' }) })} />
                <button type="button" className="icon-btn" aria-label={`Xoá lựa chọn ${i + 1}`} disabled={choices.length <= 1} onClick={() => set({ choices: choices.filter((_, j) => j !== i) })}><Icon name="trash" /></button>
              </div>
              <small className="wf-code">Mã: {c.key}</small>
              <label className="wf-chk"><input type="checkbox" aria-label={`Cho đi tiếp: ${c.name || c.key}`} checked={allowed.has(c.key)} onChange={(e) => setAllow(c.key, e.target.checked)} /><span>Cho đi tiếp (làm các thao tác ghi sau thẻ)</span></label>
            </li>
          ))}
        </ol>
        {allowed.size === 0 && <p className="wf-note warn">Không lựa chọn nào cho đi tiếp: các thao tác ghi sau thẻ này sẽ không bao giờ chạy.</p>}
        <button type="button" className="btn-text wf-add" disabled={choices.length >= 6} onClick={() => set({ choices: [...choices, { key: uniqueKey(`choice_${choices.length + 1}`, choices.map((c) => c.key)), name: '' }] })}><Icon name="plus" />Thêm lựa chọn</button>
      </fieldset>
      <BatchFields cfg={cfg} set={set} replace={replace} options={options} listInfo={listInfo} />
      <NumField label="Hạn duyệt (giờ)" value={cfg.hours ?? 72} min={1} max={WORKFLOW_LIMITS.waitMaxHours} onCommit={(n) => set({ hours: n })}
        hint="Từ 1 đến 720 giờ, tối đa 30 ngày. Hết hạn thì đi lựa chọn Từ chối nếu có, không thì lựa chọn cuối." />
    </>
  )
}

type Col = { label: string; path: string }
const MAX_COLS = 6
/**
 * Đường dẫn cột tính trong TỪNG dòng của danh sách (runtime đọc `getPath(dòng, path)`): bỏ `{{ }}` và tiền tố biến phần tử
 * (`item.`, `Phần tử.`) người dùng lỡ gõ, nên `item.values.c_ten` thành `values.c_ten`.
 */
export function rowPath(raw: string): string {
  let t = raw.trim().replace(/^\{\{\s*/, '').replace(/\s*\}\}$/, '').trim()
  const dot = t.indexOf('.')
  const head = dot >= 0 ? t.slice(0, dot) : t
  if (foldName(head) === foldName(ITEM_VAR) || foldName(head) === foldName(ITEM_ALIAS)) t = dot >= 0 ? t.slice(dot + 1) : ''
  return t.slice(0, 200)
}

/** Duyệt cả lô: bật thì thẻ hiện bảng các dòng của danh sách (tối đa 100), người duyệt bỏ chọn được từng dòng. */
function BatchFields({ cfg, set, replace, options, listInfo }: Pick<FormProps, 'cfg' | 'set' | 'replace' | 'options' | 'listInfo'>) {
  const on = typeof cfg.list === 'string'
  const list: string = on ? cfg.list : ''
  const columns: Col[] = Array.isArray(cfg.columns) ? cfg.columns : []
  const cols = on ? (listInfo?.(list).cols ?? null) : null
  const setCol = (i: number, p: Partial<Col>) => set({ columns: columns.map((c, j) => (j === i ? { ...c, ...p } : c)) })
  const colName = (path: string) => { const m = /^values\.([^.]+)$/.exec(path); return m ? cols?.find((c) => c.id === m[1])?.name : undefined }
  const toggle = (v: boolean) => {
    if (v) { set({ list: '', columns: [] }); return }
    const { list: _l, columns: _c, ...rest } = cfg
    replace(rest)
  }
  return (
    <fieldset className="wf-f wf-set">
      <legend>Duyệt cả lô</legend>
      <label className="wf-chk"><input type="checkbox" checked={on} onChange={(e) => toggle(e.target.checked)} /><span>Duyệt cả lô (một thẻ cho cả danh sách)</span></label>
      {on && (
        <>
          <VarInput label="Danh sách cần duyệt" value={list} options={options} maxLength={500} onChange={(v) => set({ list: v })}
            hint="Một biến trỏ tới danh sách, ví dụ {{Tìm khách.rows}}. Tối đa 100 dòng; người duyệt bỏ chọn được từng dòng, không sửa giá trị. Đầu ra có items (dòng được duyệt) để bước Lặp dùng." />
          <ol className="wf-rows" aria-label="Cột hiện trên thẻ">
            {columns.map((c, i) => (
              <li key={i} className="wf-row">
                <div className="wf-row-top">
                  <input aria-label={`Tên cột ${i + 1}`} value={c.label} maxLength={40} placeholder="Tên cột" onChange={(e) => setCol(i, { label: e.target.value })} />
                  <button type="button" className="icon-btn" aria-label={`Xoá cột ${i + 1}`} onClick={() => set({ columns: columns.filter((_, j) => j !== i) })}><Icon name="trash" /></button>
                </div>
                {cols
                  ? <small className="wf-code">{colName(c.path) ? `Cột: ${colName(c.path)}` : `Đường dẫn: ${c.path || '(trống)'}`}</small>
                  : <input aria-label={`Đường dẫn cột ${i + 1}`} value={c.path} maxLength={200} placeholder="vd. values.ten hoặc email" onChange={(e) => setCol(i, { path: rowPath(e.target.value) })} />}
              </li>
            ))}
          </ol>
          {columns.length < MAX_COLS && (cols
            ? (
              <select aria-label="Thêm cột" value="" onChange={(e) => { const c = cols.find((x) => x.id === e.target.value); if (c) set({ columns: [...columns, { label: c.name.slice(0, 40), path: `values.${c.id}` }] }) }}>
                <option value="">Thêm cột hiện trên thẻ…</option>
                {cols.filter((c) => !columns.some((x) => x.path === `values.${c.id}`)).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            )
            : <button type="button" className="btn-text wf-add" onClick={() => set({ columns: [...columns, { label: '', path: '' }] })}><Icon name="plus" />Thêm cột</button>)}
          <small className="wf-hint">{`Tối đa ${MAX_COLS} cột. Đường dẫn tính trong từng dòng của danh sách.`}</small>
        </>
      )}
    </fieldset>
  )
}
