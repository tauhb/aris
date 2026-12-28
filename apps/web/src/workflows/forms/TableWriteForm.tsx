// Form "Ghi vào bảng": bảng, chế độ, ô giá trị theo từng cột (mỗi ô là VarInput).
import { Icon } from '../../components/Icon.tsx'
import { VarInput } from '../VarInput.tsx'
import { Field, PickStatus, useSpaceTables, useTable, useTablePick, type FormProps } from './shared.tsx'

const MODES: Array<[string, string]> = [['add', 'Thêm dòng'], ['update_by_id', 'Sửa dòng theo mã'], ['update_by_match', 'Sửa dòng khớp']]

export function TableWriteForm({ cfg, set, replace, options, spaceId, pickTable }: FormProps) {
  const pick = useTablePick(pickTable)
  const tables = useSpaceTables(spaceId)
  const table = useTable(cfg.tableId ?? '')
  const cols = (table.data?.columns ?? []).filter((c) => !c.archived && c.type !== 'file')
  const values: Record<string, string> = cfg.values ?? {}
  const list = tables.data ?? []
  const loaded = !!table.data
  const goneVals = loaded ? Object.keys(values).filter((id) => !cols.some((c) => c.id === id)) : []
  const goneMatch = loaded && !!cfg.match?.columnId && !cols.some((c) => c.id === cfg.match.columnId)
  const mode: string = cfg.mode ?? 'add'
  const setMode = (m: string) => {
    const base = { tableId: cfg.tableId ?? '', mode: m, values }
    replace(m === 'update_by_id' ? { ...base, rowId: cfg.rowId ?? '' } : m === 'update_by_match' ? { ...base, match: cfg.match ?? { columnId: '', value: '' } } : base)
  }
  const fresh = (id: string) => replace({ tableId: id, mode, values: {}, ...(mode === 'update_by_id' ? { rowId: '' } : {}), ...(mode === 'update_by_match' ? { match: { columnId: '', value: '' } } : {}) })
  const changeTable = (id: string) => {
    // Ô bảng đang trống: giữ giá trị đã gõ và nối lại cột theo tên (không bao giờ xoá giá trị khi ô đang trống).
    if (!cfg.tableId && id) { pick.run(id, () => set({ tableId: id })); return }
    pick.clear()
    fresh(id)
  }
  return (
    <>
      <Field label="Bảng" hint={tables.error != null ? 'Không tải được danh sách bảng.' : undefined}>
        {(id) => (
          <select id={id} value={cfg.tableId ?? ''} disabled={pick.busy} onChange={(e) => changeTable(e.target.value)}>
            <option value="">Chọn bảng</option>
            {cfg.tableId && !list.some((t) => t.id === cfg.tableId) && <option value={cfg.tableId}>Bảng không còn</option>}
            {list.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        )}
      </Field>
      <Field label="Chế độ">
        {(id) => <select id={id} value={mode} onChange={(e) => setMode(e.target.value)}>{MODES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>}
      </Field>
      {mode === 'update_by_id' && <VarInput label="Mã dòng cần sửa" value={cfg.rowId ?? ''} options={options} maxLength={200} onChange={(v) => set({ rowId: v })} />}
      {mode === 'update_by_match' && (
        <>
          <Field label="Cột đối chiếu">
            {(id) => (
              <select id={id} value={cfg.match?.columnId ?? ''} onChange={(e) => set({ match: { columnId: e.target.value, value: cfg.match?.value ?? '' } })}>
                <option value="">Chọn cột</option>
                {goneMatch && <option value={cfg.match.columnId}>Cột không còn</option>}
                {cols.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            )}
          </Field>
          {goneMatch && (
            <div className="wf-row-top"><small className="form-error" role="alert">Cột đối chiếu không còn (đã lưu trữ hoặc bị xoá).</small>
              <button type="button" className="icon-btn" aria-label="Gỡ cột đối chiếu không còn" onClick={() => set({ match: { columnId: '', value: cfg.match?.value ?? '' } })}><Icon name="x" /></button></div>
          )}
          <VarInput label="Giá trị đối chiếu" value={cfg.match?.value ?? ''} options={options} maxLength={500} hint="Không thấy dòng thì đi cổng Lỗi; thấy nhiều dòng thì sửa dòng mới nhất."
            onChange={(v) => set({ match: { columnId: cfg.match?.columnId ?? '', value: v } })} />
        </>
      )}
      <PickStatus pick={pick} />
      {cfg.tableId && table.isPending && <small className="wf-hint" role="status">Đang tải cột của bảng…</small>}
      {cfg.tableId && table.error != null && <small className="form-error" role="alert">Không tải được cột của bảng.</small>}
      {goneVals.length > 0 && (
        <fieldset className="wf-f wf-set">
          <legend>Cột không còn</legend>
          {goneVals.map((id) => (
            <div key={id} className="wf-row-top"><span>Cột không còn</span>
              <button type="button" className="icon-btn" aria-label={`Gỡ giá trị của cột không còn ${id}`} onClick={() => { const next = { ...values }; delete next[id]; set({ values: next }) }}><Icon name="trash" /></button></div>
          ))}
          <small className="wf-hint">Cột này đã lưu trữ hoặc bị xoá; gỡ giá trị để workflow chạy được.</small>
        </fieldset>
      )}
      {cols.length > 0 && (
        <fieldset className="wf-f wf-set">
          <legend>Giá trị theo cột</legend>
          {cols.map((c) => (
            <VarInput key={c.id} label={c.name} value={values[c.id] ?? ''} options={options} maxLength={10000}
              onChange={(v) => { const next = { ...values }; if (v === '') delete next[c.id]; else next[c.id] = v; set({ values: next }) }} />
          ))}
          <small className="wf-hint">Cột để trống thì giữ nguyên (khi sửa) hoặc để trống (khi thêm).</small>
        </fieldset>
      )}
    </>
  )
}
