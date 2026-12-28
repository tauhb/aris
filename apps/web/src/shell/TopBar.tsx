import type { ComponentProps } from 'react'
import { Icon } from '../components/Icon.tsx'
import { Mascot } from '../components/Mascot.tsx'
import { ModelMenu } from './ModelMenu.tsx'
import { MascotStack } from './Sidebar.tsx'

export function TopBar({ bot, group, groupSettingsOpen = false, onGroupSettings, spaceName, viewing, onBack, panelOpen = false, onPanel, botOpen = false, onBot, onNewSession, newSessionBusy = false, onShare, onSide, sideOpen = false, approvalMode, onApprovals, models, onSealed, sealedOpen = false }: {
  bot: { name: string; mascot: string } | undefined; spaceName: string
  /** Quản trị đang xem thread của người này: "Thread của {tên}" sau tên space. */
  viewing?: string
  /** Trang nhóm: thay phần bot bằng chồng linh vật, tên nhóm và nút Cài đặt nhóm. */
  group?: { name: string; members: Array<{ botId: string; mascot: string }> }
  groupSettingsOpen?: boolean; onGroupSettings?: () => void
  /** Tên chế độ duyệt của bot, ví dụ "Hỏi". */
  approvalMode?: string; onApprovals?: () => void
  /** Không có thì không hiện dropdown chọn model. */
  models?: ComponentProps<typeof ModelMenu>
  /** Điện thoại: về màn danh sách. */
  onBack: () => void
  panelOpen?: boolean; onPanel?: () => void
  /** Cột phải đang ở dạng linh vật và tên bot. */
  botOpen?: boolean; onBot?: () => void
  /** NC17: chat riêng có nút Phiên mới. */
  onNewSession?: () => void; newSessionBusy?: boolean
  /** NC23a: chat riêng của chính người xem có nút Chia sẻ (hộp link chỉ đọc). */
  onShare?: () => void
  /** NC23b: chat riêng của chính người xem có nút Hỏi ngang. */
  onSide?: () => void; sideOpen?: boolean
  /** GĐ 3 đợt 4: chat riêng của chính mình với bot (không phải CLI): mở cuộc mật; đang ở trong thì bấm để về. */
  onSealed?: () => void; sealedOpen?: boolean
}) {
  const back = <button type="button" className="icon-btn top-back" aria-label="Quay lại danh sách" onClick={onBack}><Icon name="back" /></button>
  if (group) {
    return (
      <header className="topbar">
        {back}
        <div className="gtop-head">
          <MascotStack members={group.members} />
          {/* Máy tính: tên rồi "{space} · N bot" cùng hàng; điện thoại: hai dòng, dòng dưới "N bot" (bản vẽ Phone). */}
          <div className="gtop-text"><h1>{group.name}</h1><span className="scope"><span className="gtop-space">{spaceName} · </span>{group.members.length} bot</span></div>
        </div>
        <span style={{ flex: 1 }} />
        <div className="top-actions">
          {onGroupSettings && <button type="button" className="icon-btn" title="Cài đặt nhóm" aria-label="Cài đặt nhóm" aria-pressed={groupSettingsOpen} onClick={onGroupSettings}><Icon name="sliders" /></button>}
        </div>
      </header>
    )
  }
  return (
    <header className="topbar">
      {back}
      <div className="bot-pill">
        {bot && onBot && <button type="button" className="bot-pill-hit" title={`Thông tin ${bot.name}`} aria-label={`${botOpen ? 'Đóng' : 'Mở'} thông tin ${bot.name}`} aria-pressed={botOpen} onClick={onBot} />}
        {bot && <Mascot id={bot.mascot} />}<h1>{bot?.name ?? 'aris'}</h1><span className="scope">{spaceName}</span>
        {sealedOpen && <span className="viewing"><Icon name="lock" />Trò chuyện mật</span>}
        {viewing && <span className="viewing"><Icon name="eye" />Thread của {viewing}<span className="viewing-ro"> · chỉ đọc</span></span>}
      </div>
      <span style={{ flex: 1 }} />
      <div className="top-actions">
        {models && <ModelMenu {...models} />}
        {onNewSession && <button type="button" className="tb-new" aria-label="Phiên mới" disabled={newSessionBusy} onClick={onNewSession}><Icon name="plus" /><span className="tb-new-label">Phiên mới</span></button>}
        {onSide && <button type="button" className="icon-btn top-side" title="Hỏi ngang" aria-label="Hỏi ngang" aria-pressed={sideOpen} onClick={onSide}><Icon name="side" /></button>}
        {onSealed && <button type="button" className="icon-btn tb-sealed" title="Trò chuyện mật" aria-label="Trò chuyện mật" aria-pressed={sealedOpen} onClick={onSealed}><Icon name="lock" /></button>}
        {onShare && <button type="button" className="icon-btn" title="Chia sẻ" aria-label="Chia sẻ" onClick={onShare}><Icon name="link" /></button>}
        {approvalMode && <button type="button" className="icon-btn" title={`Chế độ duyệt: ${approvalMode}`} aria-label={`Chế độ duyệt: ${approvalMode}`} onClick={onApprovals}><Icon name="shield" /></button>}
        {onPanel && <button type="button" className="icon-btn panel-toggle" title={`Ngăn của ${bot?.name ?? 'bot'}`} aria-label={`${panelOpen ? 'Đóng' : 'Mở'} ngăn của ${bot?.name ?? 'bot'}`} aria-pressed={panelOpen} onClick={onPanel}><Icon name="monitor" /></button>}
      </div>
    </header>
  )
}
