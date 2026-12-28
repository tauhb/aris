import { useState } from 'react'
import { Icon } from '../../components/Icon.tsx'

export interface FoundModel { id: string; contextLength: number | null }

const fmtCtx = (n: number | null) => (n == null ? '' : n >= 1_000_000 ? `${Math.round(n / 100_000) / 10}M ngữ cảnh` : `${Math.round(n / 1000)}K ngữ cảnh`)

/** Ô tick chọn model; danh sách dài thì hiện `show` dòng đầu, gõ để lọc phần còn lại. */
export function ModelPicker({ all, chosen, show = 8, onToggle }: { all: FoundModel[]; chosen: string[]; show?: number; onToggle: (id: string) => void }) {
  const [filter, setFilter] = useState('')
  const shown = all.filter((m) => m.id.toLowerCase().includes(filter.trim().toLowerCase())).slice(0, show)
  return (
    <div className="pick">
      <div className="pick-head"><strong>Chọn model cho bot dùng</strong><span className="sum">Đã chọn {chosen.length}</span>
        {all.length > show && <label className="search-field small"><Icon name="search" /><input placeholder={`Lọc ${all.length} model`} aria-label="Lọc model" value={filter} onChange={(e) => setFilter(e.target.value)} /></label>}
      </div>
      <ul className="pick-list">
        {shown.map((m) => (
          <li key={m.id}><label><input type="checkbox" checked={chosen.includes(m.id)} onChange={() => onToggle(m.id)} /><span className="id">{m.id}</span><span className="ctx">{fmtCtx(m.contextLength)}</span></label></li>
        ))}
        {all.length > shown.length && <li className="more">Còn {all.length - shown.length} model khác, gõ để lọc</li>}
      </ul>
    </div>
  )
}
