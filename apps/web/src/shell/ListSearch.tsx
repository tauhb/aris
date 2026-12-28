import { Icon } from '../components/Icon.tsx'
import { openPalette } from '../lib/palette.ts'

const mac = () => typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)

/**
 * Ô tìm ở đầu cột danh sách (GĐ 7A): lọc tại chỗ danh sách đang hiện; Esc xoá chữ.
 * `hotkey`: hiện gợi ý ⌘K / Ctrl K khi ô rỗng; bấm gợi ý mở bảng tìm nhanh (GĐ 7 P2; phím tắt ở Shell).
 */
export function ListSearch({ label, value, onChange, hotkey = false }: {
  label: string; value: string; onChange(v: string): void; hotkey?: boolean
}) {
  return (
    <label className="list-search">
      <Icon name="search" />
      <input type="search" placeholder={label} aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Escape' && value) { e.preventDefault(); onChange('') } }} />
      {hotkey && !value && <button type="button" className="list-search-k" aria-label="Tìm nhanh" onClick={openPalette}><kbd>{mac() ? '⌘K' : 'Ctrl K'}</kbd></button>}
    </label>
  )
}
