import { FLEET_TOOLS } from '../bots/fleet.ts'
import { SETTINGS_TOOL } from '../bot-settings.ts'
import { RUN_WORKFLOW_TOOL, TABLE_WRITE_TOOLS, WORKFLOW_SAVE_TOOL } from './classify.ts'

/**
 * NC16: phiên chạy thử (nháp hoặc câu thử) không được giao việc cho bot khác, không gửi ra ngoài, không đổi cài đặt, không lưu skill.
 * Tool tên theo bridge (`message_user` là tin gửi người dùng giữa lượt: kênh ngoài cũng nhận qua đó). Tool mới không tự vào đây.
 */
export const TEST_TOOL_NAMES = ['message_bot', 'handoff_to_bot', 'pass', SETTINGS_TOOL, 'propose_bot_restore', 'message_user', 'save_skill', 'request_approval',
  // Lịch, nhắc hẹn, trang App: duyệt xong vẫn tạo thứ lâu dài dưới bot thật.
  'schedule_create', 'schedule_update', 'schedule_cancel', 'remind_me', 'routine_skip', 'publish_app', 'request_public_app',
  // Bảng dữ liệu (NC18): ghi vào bảng thật của space; tool đọc vẫn dùng được.
  ...TABLE_WRITE_TOOLS,
  // Dựng nháp quy trình (NC24): ghi vào quy trình thật của space.
  WORKFLOW_SAVE_TOOL,
  // Bot gọi quy trình (NC25b): lần chạy thật dưới tên người dùng.
  RUN_WORKFLOW_TOOL] as const
/** Tool ghi trí nhớ: phiên thử từ chối ngay (không hiện thẻ duyệt rồi mới từ chối). */
const TEST_MEMORY_WRITES = ['remember', 'save_shared_memory', 'forget_memory', 'forget_topic', 'open_work_update'] as const
export const isTestMemoryWrite = (tool: string) => (TEST_MEMORY_WRITES as readonly string[]).includes(tool)
export const TEST_TOOL_DENIED = 'Đang chạy thử: không giao việc cho bot khác, không gửi ra ngoài, không đổi cài đặt'
export const TEST_AUTO_DENIED = 'Bộ câu thử tự từ chối thao tác cần duyệt'

export function testVerdict(tool: string): 'deny' | null {
  return (TEST_TOOL_NAMES as readonly string[]).includes(tool) || FLEET_TOOLS.has(tool) ? 'deny' : null
}
