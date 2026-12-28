/** Tên thao tác dễ đọc trên thẻ duyệt cho các thao tác Gmail, Lịch hay gặp; thao tác khác hiện tên gốc. */
export const CONNECTOR_OP_TITLES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  google_gmail: {
    send_message: 'Gửi thư', reply_message: 'Trả lời thư', forward_message: 'Chuyển tiếp thư', search_messages: 'Tìm thư', list_messages: 'Liệt kê thư', get_message: 'Đọc thư',
    search_threads: 'Tìm chuỗi thư', get_thread: 'Đọc chuỗi thư', create_draft: 'Tạo thư nháp', update_draft: 'Sửa thư nháp', send_draft: 'Gửi thư nháp', delete_draft: 'Xoá thư nháp',
    trash_message: 'Bỏ thư vào thùng rác', delete_message: 'Xoá thư', trash_thread: 'Bỏ chuỗi thư vào thùng rác', delete_thread: 'Xoá chuỗi thư',
    modify_message: 'Đổi nhãn thư', modify_thread: 'Đổi nhãn chuỗi thư', mark_read: 'Đánh dấu đã đọc', mark_unread: 'Đánh dấu chưa đọc',
  },
  google_calendar: {
    list_events: 'Xem lịch', get_event: 'Xem sự kiện', search_events: 'Tìm sự kiện', create_event: 'Tạo sự kiện', update_event: 'Sửa sự kiện', patch_event: 'Sửa sự kiện',
    delete_event: 'Xoá sự kiện', move_event: 'Dời sự kiện', quick_add_event: 'Thêm nhanh sự kiện', respond_to_event: 'Trả lời lời mời', query_free_busy: 'Xem giờ rảnh', find_free_time: 'Tìm giờ rảnh',
  },
}

/** Tên dễ đọc của một thao tác (thẻ duyệt, danh sách luật "Luôn cho phép"); không có trong bảng thì tên gốc. */
export const opTitle = (kind: string, op: string): string => CONNECTOR_OP_TITLES[kind]?.[op] ?? op

/** Khoá luật use_tool (`<connectorId>:<thao tác>`, hay `…@<người sở hữu>` cho kết nối riêng) tách ra; không đúng dạng thì null. */
export function parseUseToolKey(key: string): { connectorId: string; op: string; owner?: string } | null {
  const m = /^([^:?\s]+):([^@\s]+)(?:@(\S+))?$/.exec(key)
  return m ? { connectorId: m[1]!, op: m[2]!, ...(m[3] ? { owner: m[3] } : {}) } : null
}
