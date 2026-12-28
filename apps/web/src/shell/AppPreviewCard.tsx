import type { AppPreviewCard as AppPreviewData } from '@aris/contracts/apps'
import { AppThumb } from '../apps/AppThumb.tsx'
import { appPath, navigate } from '../lib/route.ts'

export type { AppPreviewData }

/** Thẻ xem trước trang App trong chat (NC8b; bản vẽ "Chat: thẻ xem trước"): ảnh nhỏ, tên, phạm vi xem, nút "Mở trang". */
export function AppPreviewCard({ card }: { card: AppPreviewData }) {
  return (
    <div className="app-pv" role="group" aria-label={`Trang ${card.title}`}>
      <AppThumb pageId={card.pageId} n={card.version} title={card.title} size="md" />
      <div className="app-pv-t">
        <b>{card.title}</b>
        <small>{card.public ? `Bản ${card.version} · Công khai` : `Bản ${card.version} · chỉ người trong space xem`}</small>
      </div>
      <a className="cmp-btn" href={appPath(card.pageId)} onClick={(e) => { e.preventDefault(); navigate(appPath(card.pageId)) }}>Mở trang</a>
    </div>
  )
}
