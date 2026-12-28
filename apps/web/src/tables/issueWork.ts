// GĐ 4: chữ và nhóm tình trạng việc nền, dùng chung cho ngăn dòng và thẻ Kanban.
import type { IssueWorkReason, IssueWorkState, IssueWorkView } from '@aris/contracts/issues'

export const WORK_STATES: Record<IssueWorkState, string> = { queued: 'Đang xếp hàng', running: 'Đang làm', waiting: 'Chờ bạn', done: 'Xong', failed: 'Lỗi', cancelled: 'Đã dừng' }
/** "Chờ bạn" chỉ đúng với người giao; người khác thấy đang chờ ai. */
export const stateLabel = (w: IssueWorkView, meId: string | undefined) => (w.state === 'waiting' && w.requestedBy !== meId ? `Chờ ${w.requestedByName}` : WORK_STATES[w.state])
export const OPEN_STATES: ReadonlySet<IssueWorkState> = new Set(['queued', 'running', 'waiting'])
export const WORK_REASONS: Record<IssueWorkReason, string> = {
  turn_limit: 'Chưa xong: chạm trần số bước', timeout: 'Chưa xong: quá giờ chạy', denied: 'Thao tác bị từ chối', person_left: 'Người giao đã rời space',
  bot_unavailable: 'Bot không còn làm nền được', stopped: 'Đã bấm dừng', issue_cancelled: 'Issue đã huỷ', issue_deleted: 'Issue đã xoá',
  table_archived: 'Bảng đã lưu trữ', runtime_lost: 'Hệ thống khởi động lại giữa chừng', budget_expired: 'Hết ngân sách', error: 'Bot gặp lỗi',
}
/** Danh sách mới nhất trước: mỗi dòng lấy lần chạy đầu tiên gặp. */
export function latestByRow(items: IssueWorkView[]): Map<string, IssueWorkView> {
  const out = new Map<string, IssueWorkView>()
  for (const w of items) if (!out.has(w.rowId)) out.set(w.rowId, w)
  return out
}
