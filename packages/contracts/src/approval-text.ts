/** Tên dễ đọc của tool cho thẻ duyệt và bảng luật; tool lạ hiện tên gốc. */
export const TOOL_LABELS: Record<string, string> = {
  '*': 'Mọi tool',
  shell: 'Chạy lệnh', write_file: 'Ghi tệp', edit_file: 'Sửa tệp', attach_file: 'Gửi tệp', read_file: 'Đọc tệp',
  list_files: 'Xem thư mục', search_files: 'Tìm tệp', open_path: 'Mở tệp', launch_app: 'Mở ứng dụng',
  browser_navigate: 'Mở trang', browser_act: 'Thao tác trên trang', browser_snapshot: 'Đọc trang',
  kb_search: 'Tìm trong Kho',
  list_tables: 'Xem danh sách bảng', describe_table: 'Xem cấu trúc bảng', query_table: 'Đọc dòng bảng', get_row: 'Đọc một dòng bảng',
  add_rows: 'Thêm dòng vào bảng', update_row: 'Sửa dòng bảng', delete_rows: 'Xoá dòng bảng', create_table: 'Tạo bảng', change_table_columns: 'Đổi cột bảng',
  list_issues: 'Xem danh sách issue', get_issue: 'Đọc một issue', create_issue: 'Tạo issue', update_issue: 'Sửa issue', claim_issue: 'Nhận issue', start_issue_work: 'Làm nền một issue',
  list_workflows: 'Xem danh sách quy trình', get_workflow: 'Đọc nháp quy trình', workflow_guide: 'Đọc hướng dẫn dựng quy trình', save_workflow_draft: 'Dựng nháp quy trình',
  run_workflow: 'Chạy quy trình', workflow_run_status: 'Xem lần chạy quy trình',
  computer_act: 'Dùng chuột và phím', computer_observe: 'Chụp màn hình', fill_secret: 'Điền bí mật', secret_request: 'Gọi API bằng bí mật', request_secret: 'Xin bí mật', request_approval: 'Yêu cầu của bot',
  web_fetch: 'Tải trang web', web_search: 'Tìm trên web', save_shared_memory: 'Ghi memory chung',
  remember: 'Ghi nhớ', forget_memory: 'Xoá ghi nhớ', forget_topic: 'Quên chủ đề', open_work_update: 'Cập nhật việc đang làm', request_takeover: 'Nhờ người',
  todo_write: 'Ghi việc cần làm', subagent: 'Giao việc cho agent con', update_bot_settings: 'Đổi cài đặt',
  spawn_bot: 'Tạo bot con', set_child_instructions: 'Đổi chỉ dẫn bot con', set_child_bot_model: 'Đổi model bot con', create_child_routine: 'Đặt lịch cho bot con',
  publish_app: 'Đăng trang App', list_apps: 'Xem danh sách trang App', read_app: 'Đọc trang App', request_public_app: 'Xin mở link công khai trang App',
  list_bot_versions: 'Xem lịch sử phiên bản', propose_bot_restore: 'Đề xuất quay về phiên bản',
}

/** Tool hay gặp trong ô thêm luật. */
export const RULE_TOOLS = ['*', 'shell', 'write_file', 'edit_file', 'browser_navigate', 'browser_act', 'computer_act', 'fill_secret', 'launch_app', 'open_path', 'attach_file', 'web_fetch', 'save_shared_memory']

export const toolLabel = (tool: string) => TOOL_LABELS[tool] ?? tool
