// Bảng nhãn rủi ro của mọi tool bot (GĐ 3, mục 3). Thuần, web dùng chung để hiện lý do.

/** read: chỉ xem. safe: không hỏi kể cả khi lượt đã nhiễm. normal: chỉ hỏi khi nhiễm. risky: luôn hỏi. */
export type ToolRisk = 'read' | 'safe' | 'normal' | 'risky'
export interface ToolRiskRow { tool: string; risk: ToolRisk; reason: string; /** Luôn hỏi ở mọi mức. */ always?: true; /** Nhãn còn tuỳ tham số, xét ở runtime; `risk` là nhãn nặng nhất. */ byArgs?: true }

const rows = (risk: ToolRisk, reason: string, tools: string, extra: Pick<ToolRiskRow, 'always' | 'byArgs'> = {}): ToolRiskRow[] =>
  tools.split(' ').map((tool) => ({ tool, risk, reason, ...extra }))

export const TOOL_RISKS: readonly ToolRiskRow[] = [
  // Máy tính của bot
  ...rows('read', 'Chỉ xem tệp trong máy của bot', 'list_files read_file search_files'),
  ...rows('read', 'Chỉ xem màn hình', 'browser_snapshot computer_observe'),
  ...rows('normal', 'Ghi trong máy riêng của bot', 'write_file edit_file'),
  ...rows('normal', 'Gửi tệp vào chính cuộc chat', 'attach_file'),
  ...rows('normal', 'Mở trên máy của bot', 'open_path launch_app'),
  ...rows('normal', 'Mở trang web', 'browser_navigate'),
  ...rows('risky', 'Bấm trên trang web có thể gửi, mua hoặc xoá', 'browser_act', { byArgs: true }),
  ...rows('risky', 'Điều khiển chuột và phím tự do trên máy của bot', 'computer_act'),
  ...rows('risky', 'Lệnh shell gửi ra ngoài, nguy hiểm hoặc dùng bí mật', 'shell', { byArgs: true }),
  ...rows('risky', 'Dùng mật khẩu đã lưu', 'fill_secret'),
  ...rows('normal', 'Chỉ nhờ người cầm máy', 'request_takeover'),
  // Trí nhớ, lịch sử, người, bí mật
  ...rows('read', 'Đọc dữ liệu của chính phiên', 'read_result recall_memory search_history read_history'),
  ...rows('normal', 'Ghi trong Aris, có nhật ký và hoàn tác', 'remember forget_memory forget_topic open_work_update save_shared_memory'),
  ...rows('normal', 'Lưu skill của chủ bot, có phiên bản', 'save_skill'),
  ...rows('safe', 'Chỉ nói với người của cuộc chat', 'ask_user message_user request_secret'),
  ...rows('risky', 'Gọi dịch vụ ngoài bằng bí mật đã lưu', 'secret_request', { always: true }),
  ...rows('risky', 'Bot xin người quyết một việc', 'request_approval', { always: true }),
  // Bot, lịch, cài đặt
  ...rows('read', 'Chỉ xem bot, lịch và phiên bản', 'list_bots read_bot_message list_bot_versions schedule_list'),
  ...rows('normal', 'Xem và xếp mục bot con', 'list_fleet organize_bot'),
  ...rows('normal', 'Nhắn hoặc giao việc cho bot khác', 'message_bot handoff_to_bot'),
  ...rows('safe', 'Chỉ đổi cách trả lời của lượt này', 'pass pass_to_bot routine_skip watch_report'),
  ...rows('normal', 'Nhắc hẹn một lần', 'remind_me'),
  ...rows('risky', 'Đặt, sửa hoặc dừng lịch chạy tự động', 'schedule_create schedule_update schedule_cancel'),
  ...rows('risky', 'Thêm bot, đổi quyền hoặc chi phí', 'spawn_bot set_child_instructions set_child_bot_model create_child_routine create_group update_group', { always: true }),
  ...rows('risky', 'Bot tự đổi cài đặt của mình', 'update_bot_settings', { always: true }),
  ...rows('safe', 'Chỉ đăng thẻ để người quyết', 'propose_bot_restore request_public_app'),
  // Kết nối, Kho, web
  ...rows('read', 'Chỉ xem', 'find_tool kb_search list_mcp_resources list_mcp_resource_templates read_mcp_resource'),
  ...rows('read', 'Chỉ đọc web', 'web_fetch web_search'),
  ...rows('risky', 'Ghi hoặc gửi trên ứng dụng ngoài', 'use_tool', { byArgs: true }),
  // Nội dung, Bảng, quy trình
  ...rows('safe', 'Chỉ hiện trong chat', 'render_plot draft_variants create_speech'),
  ...rows('read', 'Chỉ xem', 'list_voices list_apps read_app'),
  ...rows('risky', 'Mở dữ liệu Bảng vào trang', 'publish_app', { byArgs: true }),
  ...rows('read', 'Chỉ xem bảng dữ liệu', 'list_tables describe_table query_table get_row'),
  ...rows('risky', 'Ghi dòng làm chạy việc tự động khác', 'add_rows update_row', { byArgs: true }),
  ...rows('risky', 'Xoá dòng hoặc đổi cấu trúc bảng', 'delete_rows create_table change_table_columns', { always: true }),
  ...rows('read', 'Chỉ xem issue', 'list_issues get_issue'),
  ...rows('risky', 'Ghi dòng làm chạy việc tự động khác', 'create_issue update_issue claim_issue', { byArgs: true }),
  ...rows('normal', 'Mở việc nền cho chính bot làm issue', 'start_issue_work'),
  ...rows('read', 'Chỉ xem quy trình', 'list_workflows get_workflow workflow_guide workflow_run_status'),
  ...rows('read', 'Nộp kết quả cho bước đang giao', 'workflow_result'),
  ...rows('risky', 'Dựng quy trình tự động', 'save_workflow_draft', { always: true }),
  ...rows('risky', 'Chạy quy trình dưới tên bạn', 'run_workflow'),
  // Tool gốc của dsh
  ...rows('read', 'Chỉ đọc trạng thái của phiên', 'skill get_goal list_agents'),
  ...rows('normal', 'Chỉ đổi trạng thái trong phiên', 'todo_write working_directory create_goal update_goal'),
  ...rows('normal', 'Giao việc cho agent con, vẫn qua cửa duyệt', 'subagent subagent_fork workflow send_message interrupt_agent'),
  ...rows('risky', 'Kết thúc chế độ lập kế hoạch', 'exit_plan_mode'),
  // Lượt trả lời khách
  ...rows('read', 'Chỉ xem tài liệu dành cho khách', 'list_customer_docs read_customer_doc'),
  ...rows('risky', 'Gửi tệp cho người ngoài', 'send_customer_file'),
  ...rows('safe', 'Chuyển cho người thật', 'handoff'),
]

const BY_TOOL = new Map(TOOL_RISKS.map((r) => [r.tool, r]))
/** Tool không có trong bảng: undefined. Nơi gọi phải coi là rủi ro. */
export function toolRisk(tool: string): ToolRiskRow | undefined {
  return BY_TOOL.get(tool)
}
