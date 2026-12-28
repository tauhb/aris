// Bảng chọn bước: nhóm theo catalog, ô tìm. Dùng cho cột trái (kéo thả hoặc bấm), popover "+" và ngăn kéo trên màn hẹp.
import { useMemo, useState } from 'react'
import { isTriggerKind, type StepKind } from '@aris/contracts/workflows'
import { Icon } from '../components/Icon.tsx'
import { CATALOG, GROUP_COLOR, GROUPS } from './catalog.ts'

export const DRAG_TYPE = 'application/x-aris-step'
const plain = (t: string) => t.normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/g, 'd').toLowerCase()

export function Palette({ onPick, draggable = false, excludeTriggers = false, autoFocus = false }: { onPick(kind: StepKind): void; draggable?: boolean; excludeTriggers?: boolean; autoFocus?: boolean }) {
  const [q, setQ] = useState('')
  const groups = useMemo(() => {
    const needle = plain(q.trim())
    return GROUPS.map((g) => ({
      ...g,
      items: (Object.keys(CATALOG) as StepKind[]).filter((k) => CATALOG[k].group === g.key && CATALOG[k].addable !== false && !(excludeTriggers && isTriggerKind(k))
        && (!needle || plain(CATALOG[k].name).includes(needle) || plain(CATALOG[k].desc).includes(needle))),
    })).filter((g) => g.items.length > 0)
  }, [q, excludeTriggers])
  return (
    <div className="wf-pal">
      <div className="wf-pal-search">
        <Icon name="search" />
        <input type="search" aria-label="Tìm bước" placeholder="Tìm bước…" value={q} autoFocus={autoFocus} autoComplete="off" onChange={(e) => setQ(e.target.value)} />
      </div>
      <div className="wf-pal-list">
        {groups.length === 0 && <p className="wf-pal-empty">Không có bước nào khớp.</p>}
        {groups.map((g) => (
          <section key={g.key} aria-label={g.label}>
            <h3 className="wf-pal-h">{g.label}</h3>
            {g.items.map((k) => (
              <button key={k} type="button" className="wf-pal-item" draggable={draggable} title={CATALOG[k].desc} aria-label={CATALOG[k].name}
                style={{ ['--wf-stripe' as string]: GROUP_COLOR[CATALOG[k].group] }}
                onClick={() => onPick(k)}
                onDragStart={draggable ? (e) => { e.dataTransfer.setData(DRAG_TYPE, k); e.dataTransfer.effectAllowed = 'copy' } : undefined}>
                <span className="wf-pal-ic" aria-hidden="true"><Icon name={CATALOG[k].icon} /></span>
                <span className="wf-pal-txt"><span className="wf-pal-name">{CATALOG[k].name}</span><span className="wf-pal-desc">{CATALOG[k].desc}</span></span>
              </button>
            ))}
          </section>
        ))}
      </div>
    </div>
  )
}
