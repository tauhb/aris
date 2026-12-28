// Form "Song song" (2–5 nhánh có tên, mỗi nhánh một cổng) và "Gộp" (gắn với một bước Song song).
import { useState } from 'react'
import { Icon } from '../../components/Icon.tsx'
import { Field, nextKey, uniqueKey, type FormProps } from './shared.tsx'

type Branch = { key: string; name: string }
const MIN = 2
const MAX = 5

export function ParallelForm({ step, cfg, set, locked, graph }: FormProps) {
  const branches: Branch[] = Array.isArray(cfg.branches) ? cfg.branches : []
  const [asking, setAsking] = useState<string | null>(null)
  const others = (i: number) => branches.filter((_, j) => j !== i).map((b) => b.key)
  const patch = (i: number, p: Partial<Branch>) => set({ branches: branches.map((b, j) => (j === i ? { ...b, ...p } : b)) })
  const drop = (key: string) => { setAsking(null); set({ branches: branches.filter((b) => b.key !== key) }) }
  // Nhánh "có bước": cổng của nhánh nối tới một bước không phải Gộp.
  const hasSteps = (key: string) => !!graph?.edges.some((e) => e.from === step.id && e.port === key && graph.steps.find((s) => s.id === e.to)?.kind !== 'flow.join')
  const join = graph?.steps.find((s) => s.kind === 'flow.join' && (s.config as { parallelId?: unknown } | null)?.parallelId === step.id)
  return (
    <>
      <fieldset className="wf-f wf-set">
        <legend>Nhánh</legend>
        <ol className="wf-rows">
          {branches.map((b, i) => (
            <li key={i} className="wf-row">
              <div className="wf-row-top">
                <input aria-label={`Tên nhánh ${i + 1}`} value={b.name} maxLength={40} placeholder="Tên nhánh"
                  onChange={(e) => patch(i, { name: e.target.value, key: nextKey(b, e.target.value, others(i), { locked: locked.has(b.key), placeholder: /^(branch|nhanh)_\d+$/, fallback: 'branch', reserved: ['error'] }) })} />
                <button type="button" className="icon-btn" aria-label={`Xoá nhánh ${i + 1}`} disabled={branches.length <= MIN}
                  onClick={() => (hasSteps(b.key) ? setAsking(b.key) : drop(b.key))}><Icon name="trash" /></button>
              </div>
              <small className="wf-code">Mã: {b.key}{locked.has(b.key) ? ' (đang nối nên không đổi mã)' : ''}</small>
              {asking === b.key && (
                <div className="wf-confirm" role="group" aria-label={`Xoá nhánh ${b.name || b.key}`}>
                  <p className="wf-note warn" role="alert">{`Nhánh '${b.name || b.key}' đang có bước. Xoá nhánh thì các bước đó vẫn còn trên canvas nhưng không còn nối với '${step.name}'.`}</p>
                  <div className="wf-acts">
                    <button type="button" className="btn-text" onClick={() => drop(b.key)}>Xoá nhánh</button>
                    <button type="button" className="btn-text" onClick={() => setAsking(null)}>Huỷ</button>
                  </div>
                </div>
              )}
            </li>
          ))}
        </ol>
        <button type="button" className="btn-text wf-add" disabled={branches.length >= MAX}
          onClick={() => set({ branches: [...branches, { key: uniqueKey(`branch_${branches.length + 1}`, [...branches.map((b) => b.key), 'error']), name: `Nhánh ${branches.length + 1}` }] })}><Icon name="plus" />Thêm nhánh</button>
        <small className="wf-hint">{`Từ ${MIN} đến ${MAX} nhánh, chạy cùng lúc. Các nhánh không dùng chung bước và không lồng Song song.`}</small>
      </fieldset>
      <p className="wf-note">{join ? `Gộp các nhánh ở bước '${join.name}'. Cổng chưa nối trong nhánh coi như đi thẳng tới Gộp.` : 'Chưa có bước Gộp: mọi nhánh xong thì lần chạy kết thúc.'}</p>
      <small className="wf-hint">Một nhánh lỗi thì các nhánh còn lại dừng (bước đang chạy dở được làm xong), rồi bước đi cổng Lỗi.</small>
    </>
  )
}

export function JoinForm({ cfg, set, graph, step }: FormProps) {
  const parallels = graph?.steps.filter((s) => s.kind === 'flow.parallel') ?? []
  const cur: string = typeof cfg.parallelId === 'string' ? cfg.parallelId : ''
  // Mỗi Song song chỉ có một Gộp: Song song đã có Gộp khác thì không chọn được.
  const taken = new Set((graph?.steps ?? []).flatMap((s) => {
    const pid = s.kind === 'flow.join' && s.id !== step.id && s.config && typeof s.config === 'object' ? (s.config as { parallelId?: unknown }).parallelId : undefined
    return typeof pid === 'string' && pid ? [pid] : []
  }))
  if (graph && parallels.length === 0) return <p className="wf-note warn" role="status">Workflow chưa có bước Song song nào. Thêm bước Song song trước; bước Gộp đi kèm được thêm cùng lúc.</p>
  return (
    <>
      <Field label="Gộp các nhánh của" hint="Đợi mọi nhánh của bước Song song này xong rồi đi cổng Tiếp. Sau Gộp dùng được biến của các bước chắc chắn chạy trong từng nhánh.">
        {(id) => (
          <select id={id} value={cur} onChange={(e) => set({ parallelId: e.target.value })}>
            <option value="">Chọn bước Song song…</option>
            {parallels.map((p) => <option key={p.id} value={p.id} disabled={taken.has(p.id) && p.id !== cur}>{taken.has(p.id) ? `${p.name} (đã có Gộp)` : p.name}</option>)}
            {cur && !parallels.some((p) => p.id === cur) && <option value={cur}>Bước không còn</option>}
          </select>
        )}
      </Field>
    </>
  )
}
