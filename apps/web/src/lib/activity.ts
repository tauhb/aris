import { type ActivityItem, toolLabel, type WaitingKind } from '@aris/contracts'
import type { z } from 'zod'
import { navigate } from './route.ts'

export type ActivityRow = z.infer<typeof ActivityItem>
export type RowDot = 'ok' | 'wait' | 'fail' | 'off'

const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1)

const FLEET_WAIT: Record<string, string> = { spawn_bot: 'Chờ duyệt tạo bot con', set_child_instructions: 'Chờ duyệt đổi chỉ dẫn', set_child_bot_model: 'Chờ duyệt đổi model', create_child_routine: 'Chờ duyệt đặt lịch', create_group: 'Chờ duyệt tạo nhóm', update_group: 'Chờ duyệt sửa nhóm' }

/** Bot đang chờ gì, không có nội dung thẻ. Dùng cho dòng bot và dòng hoạt động. */
export function waitingText(kind: WaitingKind, tool?: string): string {
  if (kind === 'ask') return 'Chờ bạn trả lời'
  if (kind === 'secret-request') return 'Chờ nhập bí mật'
  if (kind === 'connect') return 'Chờ bạn nối kết nối'
  if (kind === 'need') return 'Chờ bạn cầm máy'
  if (kind === 'app-public') return 'Chờ duyệt mở link công khai'
  if (tool && tool in FLEET_WAIT) return FLEET_WAIT[tool]!
  if (tool === 'use_tool') return 'Chờ duyệt thao tác kết nối'
  return tool ? `Chờ duyệt ${lower(toolLabel(tool))}` : 'Chờ duyệt lệnh'
}

export function fmtDuration(ms: number): string {
  const s = Math.max(1, Math.round(ms / 1000))
  const m = Math.floor(s / 60)
  return m ? `${m} phút${s % 60 ? ` ${s % 60} giây` : ''}` : `${s} giây`
}

const SOURCES: Record<string, string> = { user: 'Chat', webhook: 'Webhook', github: 'GitHub', bot_message: 'Bot khác', work: 'Việc nền', promise_check: 'Hẹn của bot' }
export const sourceLabel = (s: string) => SOURCES[s] ?? 'Lịch việc'

/** Lượt không có tiêu đề: tin chỉ có tệp, hoặc lượt từ trước khi có tiêu đề. Không đoán nội dung, chỉ nói nguồn. */
export const rowTitle = (r: ActivityRow) => r.title || `Lượt ${sourceLabel(r.source).toLowerCase()}`

export const rowDot = (r: ActivityRow): RowDot => {
  if (r.status === 'needs_input' || r.status === 'needs_takeover' || r.hadToolError) return 'wait'
  if (r.status === 'failed') return 'fail'
  if (r.status === 'cancelled' || r.skipped || r.status === 'queued') return 'off'
  return 'ok'
}

export function rowDetail(r: ActivityRow): string {
  if (r.waiting) return waitingText(r.waiting.kind, r.waiting.tool)
  switch (r.status) {
    case 'queued': return 'Đang xếp hàng'
    case 'running': return 'Đang chạy'
    case 'failed': return r.endReason === 'budget_exceeded' ? 'Dừng vì chạm trần' : r.error ? `Lỗi: ${r.error}` : 'Lỗi'
    case 'cancelled': return 'Đã huỷ'
    default: break
  }
  if (r.skipped) return 'Bỏ qua, không có gì mới'
  if (r.hadToolError) return 'Xong, có lỗi tool'
  const parts = [r.durationMs !== null ? fmtDuration(r.durationMs) : 'Xong', ...(r.toolCount ? [`${r.toolCount} tool`] : [])]
  return parts.join(' · ')
}

/** Bấm một lượt: mở đúng tin trong chat; Transcript cuộn tới neo rồi bỏ neo. */
export function openMessage(botId: string, messageId: string) {
  navigate(`/app/${botId}#msg-${messageId}`)
  window.dispatchEvent(new HashChangeEvent('hashchange'))
}
