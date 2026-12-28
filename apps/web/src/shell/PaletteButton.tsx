import { Icon } from '../components/Icon.tsx'
import { openPalette } from '../lib/palette.ts'

/** Nút kính lúp ở tiêu đề màn danh sách trên điện thoại (bản vẽ DtDanhSach): mở bảng ⌘K toàn màn. CSS chỉ hiện ≤ 767. */
export function PaletteButton() {
  return <button type="button" className="icon-btn cmdk-open" aria-label="Tìm nhanh" onClick={openPalette}><Icon name="search" /></button>
}
