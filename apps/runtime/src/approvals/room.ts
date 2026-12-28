import type { GateResult } from './gate.ts'

/**
 * GĐ 6E3: lượt phòng ở nhóm Slack/Lark chế độ Thành viên ("Mọi tin", gom). Lượt chạy trong thread riêng của chủ phòng nhưng do tin của người khác trong
 * nhóm kích hoạt (API đặt run.trigger = 'room', nhiễm, sàn Hỏi). Cửa duyệt chỉ cho danh sách trắng này: trả lời (tin, giọng nói) và chuyển lượt;
 * không đọc lịch sử, tìm lịch sử, trí nhớ (đọc/ghi), tệp, kết nối/use_tool, máy, shell, trình duyệt, web. Tool mới không tự vào đây.
 */
export const ROOM_TRIGGER = 'room'
export const ROOM_TOOL_NAMES = ['message_user', 'create_speech', 'pass_to_bot'] as const
export const ROOM_TOOL_DENIED = 'Không có tool này khi trả lời trong nhóm: lượt do tin của nhóm kích hoạt nên chỉ được trả lời, không đọc dữ liệu riêng của chủ phòng.'

export function roomVerdict(tool: string): GateResult | null {
  return (ROOM_TOOL_NAMES as readonly string[]).includes(tool) ? null : { verdict: 'deny', reason: ROOM_TOOL_DENIED }
}
