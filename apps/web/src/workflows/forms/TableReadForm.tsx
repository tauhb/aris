// Form "Tìm dòng trong bảng": bảng, bộ lọc (thành phần lọc của bảng NC18, ô giá trị là VarInput), sắp xếp, số dòng, cột trả về.
import { useEffect, useState, type ReactNode } from 'react'
import type { Filter, Sort } from '@aris/contracts/tables'
import { Icon } from '../../components/Icon.tsx'
import { FilterPopover } from '../../tables/FilterPopover.tsx'
import { VarInput } from '../VarInput.tsx'
import { Field, NumField, PickStatus, useSpaceMembers, useSpaceTables, useTable, useTablePick, type FormProps } from './shared.tsx'

const META_SORT: Array<[string, string]> = [['_created', 'Ngày tạo'], ['_updated', 'Ngày sửa']]
const MAX_SORT = 3
const DATE_HINT = 'Gõ ngày (2026-12-31 hoặc 31/12/2026), today, today-7, today+30 hoặc một biến. today-{{n}} là lỗi: hãy ghép ngày bằng bước Tính toán.'

let rowSeq = 0
const MULTI = ['any_of', 'none_of', 'has_any', 'has_all', 'has_none']
const asList = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : typeof v === 'string' && v ? [v] : [])

/**
 * Cột chọn/người: chip lưu mã nhãn/mã người, hoặc "Dùng biến" (ô có gợi ý). Phép một giá trị: một chuỗi. Phép nhiều giá trị: mảng,
 * mỗi phần tử một chuỗi; phần tử không phải mã đã biết là biến, mỗi biến một ô (suy từ `value`, không giữ trạng thái riêng), biến xếp cuối.
 */
function ChoiceOrVar({ i, op, value, known, options, chips, asVar, setAsVar, onChange }: { i: number; op: string; value: unknown; known: string[]; options: FormProps['options']; chips: (wrap?: (v: unknown) => unknown) => ReactNode; asVar: boolean; setAsVar(v: boolean): void; onChange(v: unknown): void }) {
  const label = `Giá trị của điều kiện ${i + 1}`
  if (MULTI.includes(op)) {
    const items = asList(value)
    const codes = items.filter((x) => known.includes(x))
    const vars = items.filter((x) => !known.includes(x))
    const out = (c: string[], v: string[]) => { const next = [...c, ...v]; return next.length ? next : undefined }
    const open = asVar || vars.length > 0
    return (
      <div className="wf-fv">
        {chips((v) => out(asList(v).filter((x) => known.includes(x)), vars))}
        {open && [...vars, ''].map((x, k) => (
          // Ô trống cuối mang khoá của biến sẽ thành, nên gõ chữ đầu không làm mất tiêu điểm.
          // Xoá hết chữ của một biến chỉ để ô rỗng (người dùng còn đang gõ lại); rời ô mà vẫn rỗng mới gỡ.
          <VarInput key={k} label={vars.length === 0 ? label : k < vars.length ? `${label}, biến ${k + 1}` : `${label}, thêm biến`} hideLabel value={x} options={options} maxLength={500} placeholder="{{biến}}"
            onBlur={() => { if (k < vars.length && vars[k] === '') onChange(out(codes, vars.filter((_, j) => j !== k))) }}
            onChange={(v) => onChange(out(codes, k < vars.length ? vars.map((y, j) => (j === k ? v : y)) : v === '' ? vars : [...vars, v]))} />
        ))}
        {open
          ? <button type="button" className="btn-text" onClick={() => { setAsVar(false); onChange(out(codes, [])) }}>Chọn từ danh sách</button>
          : <button type="button" className="btn-text" onClick={() => setAsVar(true)}>Dùng biến</button>}
      </div>
    )
  }
  const text = typeof value === 'string' ? value : ''
  if (asVar || text.includes('{{')) {
    return (
      <div className="wf-fv">
        <VarInput label={label} hideLabel value={text} options={options} maxLength={500} placeholder="{{biến}}" onChange={(v) => onChange(v === '' ? undefined : v)} />
        <button type="button" className="btn-text" onClick={() => { setAsVar(false); onChange(undefined) }}>Chọn từ danh sách</button>
      </div>
    )
  }
  return <div className="wf-fv">{chips()}<button type="button" className="btn-text" onClick={() => setAsVar(true)}>Dùng biến</button></div>
}

export function TableReadForm({ cfg, set, replace, options, spaceId, pickTable }: FormProps) {
  const pick = useTablePick(pickTable)
  const tables = useSpaceTables(spaceId)
  const table = useTable(cfg.tableId ?? '')
  const members = useSpaceMembers(spaceId)
  const [pending, setPending] = useState<string | null>(null)
  // Chế độ "Dùng biến" theo từng điều kiện, đi theo hàng khi xoá hàng khác.
  const [rows, setRows] = useState<Array<{ id: string; asVar: boolean }>>([])
  // Đồ đổi từ nơi khác (hoàn tác, bảng đổi): câu hỏi đổi bảng cũ không còn đúng.
  useEffect(() => { setPending(null); setRows([]) }, [cfg.tableId])
  const list = tables.data ?? []
  const all = (table.data?.columns ?? []).filter((c) => !c.archived)
  const loaded = !!table.data
  const filters: Filter[] = cfg.filters ?? []
  const sort: Sort[] = cfg.sort ?? []
  const columns: string[] = cfg.columns ?? []
  // Khoá và chế độ của từng hàng lọc: đồng bộ một lần khi số hàng lệch (hoàn tác, đổi từ nơi khác).
  let rowState = rows
  if (rows.length !== filters.length) { rowState = filters.map((_, i) => rows[i] ?? { id: `r${++rowSeq}`, asVar: false }); setRows(rowState) }
  const goneCols = loaded ? columns.filter((id) => !all.some((c) => c.id === id)) : []
  const dirty = filters.length > 0 || sort.length > 0 || columns.length > 0

  const setTable = (id: string) => {
    if (id === (cfg.tableId ?? '')) return
    if (cfg.tableId && dirty) { setPending(id); return }
    // Ô bảng đang trống: giữ bộ lọc, sắp xếp, cột và nối lại theo tên cột của bảng vừa chọn (không bao giờ xoá chúng khi ô đang trống).
    if (!cfg.tableId && id) { pick.run(id, () => set({ tableId: id })); return }
    pick.clear()
    replace({ ...cfg, tableId: id, filters: [], sort: [], columns: [] })
  }
  const patchSort = (i: number, p: Partial<Sort>) => set({ sort: sort.map((s, j) => (j === i ? { ...s, ...p } : s)) })

  return (
    <>
      <Field label="Bảng" hint={tables.error != null ? 'Không tải được danh sách bảng.' : undefined}>
        {(id) => (
          <select id={id} value={cfg.tableId ?? ''} disabled={pick.busy} onChange={(e) => setTable(e.target.value)}>
            <option value="">Chọn bảng</option>
            {cfg.tableId && !list.some((t) => t.id === cfg.tableId) && <option value={cfg.tableId}>Bảng không còn</option>}
            {list.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        )}
      </Field>
      <PickStatus pick={pick} />
      {pending !== null && (
        <div className="wf-confirm" role="group" aria-label="Đổi bảng">
          <p className="wf-note warn" role="alert">Đổi bảng sẽ xoá bộ lọc, sắp xếp và cột đã chọn của bảng cũ.</p>
          <div className="wf-acts">
            <button type="button" className="btn-text" onClick={() => { const id = pending; setPending(null); replace({ ...cfg, tableId: id, filters: [], sort: [], columns: [] }) }}>Đổi bảng và xoá lọc</button>
            <button type="button" className="btn-text" onClick={() => setPending(null)}>Giữ bảng cũ</button>
          </div>
        </div>
      )}
      {cfg.tableId && table.isPending && <small className="wf-hint" role="status">Đang tải cột của bảng…</small>}
      {cfg.tableId && table.error != null && <small className="form-error" role="alert">Không tải được cột của bảng.</small>}
      {cfg.tableId && loaded && (
        <>
          <Field label="Điều kiện khớp">
            {(id) => (
              <select id={id} value={cfg.match ?? 'all'} onChange={(e) => set({ match: e.target.value })}>
                <option value="all">Khớp mọi điều kiện (và)</option>
                <option value="any">Khớp một trong các điều kiện (hoặc)</option>
              </select>
            )}
          </Field>
          <div className="wf-f wf-filter">
            <span className="wf-lbl">Lọc dòng</span>
            <FilterPopover columns={all} members={(members.data ?? []).map((m) => ({ id: m.userId, name: m.name, email: m.email, image: null }))} filters={filters} viewName="" embedded rowKeys={rowState.map((r) => r.id)}
              note="Điều kiện chưa có giá trị làm bước báo lỗi khi chạy. Biến lọc ra rỗng cũng làm bước lỗi (không bỏ điều kiện, để khỏi trả nhầm mọi dòng). me (người) và today (ngày) chỉ hiểu khi gõ thẳng, không qua biến: today-{{n}} là lỗi."
              renderValue={(col, f, i, onChange, def) => !(['text', 'number', 'date'] as string[]).includes(col.type) ? (col.type === 'select' || col.type === 'person' ? <ChoiceOrVar i={i} op={f.op} value={f.value} options={options} known={col.type === 'select' ? (col.select?.options ?? []).map((o) => o.id) : ['me', ...(members.data ?? []).map((m) => m.userId)]} chips={def} asVar={!!rowState[i]?.asVar} setAsVar={(v) => setRows(rowState.map((r, j) => (j === i ? { ...r, asVar: v } : r)))} onChange={onChange} /> : null) : (
                <VarInput label={`Giá trị của điều kiện ${i + 1}`} hideLabel value={typeof f.value === 'string' ? f.value : typeof f.value === 'number' ? String(f.value) : ''} options={options} maxLength={500}
                  placeholder="Giá trị hoặc {{biến}}" hint={col.type === 'date' ? DATE_HINT : undefined} onChange={(v) => onChange(v === '' ? undefined : v)} />
              )}
              onChange={(next) => {
                // Xoá một hàng: bỏ chế độ của đúng hàng đó (các hàng còn lại giữ nguyên đối tượng nên nhận ra được hàng bị bỏ).
                if (next.length === filters.length - 1) { const gone = filters.findIndex((x, j) => next[j] !== x); setRows(rowState.filter((_, j) => j !== (gone < 0 ? filters.length - 1 : gone))) }
                set({ filters: next })
              }} />
          </div>
          <fieldset className="wf-f wf-set">
            <legend>Sắp xếp</legend>
            {sort.map((s, i) => {
              const gone = !META_SORT.some(([v]) => v === s.column) && !all.some((c) => c.id === s.column)
              return (
                <div key={i} className="wf-row-top">
                  <select aria-label={`Cột sắp xếp ${i + 1}`} value={s.column} onChange={(e) => patchSort(i, { column: e.target.value })}>
                    {gone && <option value={s.column}>(cột đã xoá)</option>}
                    {META_SORT.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                    {all.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                  <select aria-label={`Chiều sắp xếp ${i + 1}`} value={s.dir} onChange={(e) => patchSort(i, { dir: e.target.value as Sort['dir'] })}>
                    <option value="asc">Tăng dần</option>
                    <option value="desc">Giảm dần</option>
                  </select>
                  <button type="button" className="icon-btn" aria-label={`Xoá sắp xếp ${i + 1}`} onClick={() => set({ sort: sort.filter((_, j) => j !== i) })}><Icon name="x" /></button>
                </div>
              )
            })}
            <button type="button" className="btn-text wf-add" disabled={sort.length >= MAX_SORT || all.length === 0} onClick={() => set({ sort: [...sort, { column: '_created', dir: 'desc' }] })}><Icon name="plus" />Thêm sắp xếp</button>
            {sort.length >= MAX_SORT && <small className="wf-hint">Tối đa {MAX_SORT} sắp xếp.</small>}
          </fieldset>
          <NumField label="Số dòng tối đa" value={cfg.limit ?? 20} min={1} max={100} onCommit={(n) => set({ limit: n })}
            hint="Từ 1 đến 100. Còn dòng nữa chưa lấy thì đầu ra Còn dòng khác là đúng." />
          <fieldset className="wf-f wf-set" role="group" aria-label="Cột trả về">
            <legend>Cột trả về</legend>
            {all.map((c) => (
              <label key={c.id} className="wf-chk">
                <input type="checkbox" checked={columns.includes(c.id)} onChange={(e) => set({ columns: e.target.checked ? [...columns, c.id] : columns.filter((x) => x !== c.id) })} />
                <span>{c.name}</span>
              </label>
            ))}
            {goneCols.length > 0 && (
              <div className="wf-row-top"><small className="form-error" role="alert">Có cột đã chọn không còn (đã lưu trữ hoặc xoá).</small>
                <button type="button" className="icon-btn" aria-label="Gỡ cột đã xoá khỏi cột trả về" onClick={() => set({ columns: columns.filter((x) => !goneCols.includes(x)) })}><Icon name="x" /></button></div>
            )}
            <small className="wf-hint">Không chọn là trả mọi cột. Mỗi dòng trả đủ khoá của mọi cột được xuất ra (ô trống là chữ rỗng). Đầu ra tối đa 64 KB, quá thì bớt dòng ở cuối: chọn bớt cột để lấy được nhiều dòng hơn.</small>
          </fieldset>
        </>
      )}
      <small className="wf-hint">Cổng Thấy khi có dòng, Không thấy khi không có dòng, Lỗi khi bảng hoặc bộ lọc sai. Dùng Số dòng trả về, Dòng đầu và danh sách dòng ở bước sau.</small>
    </>
  )
}
