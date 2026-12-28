// Loại thao tác của kết nối (đọc hay ghi), dùng chung cho runtime và API.
/** Loại tính lại từ thao tác: OpenAPI GET/HEAD (thiếu phương thức là GET) đọc, còn lại ghi; GraphQL query đọc, mutation và loại lạ là ghi. */
export function derivedKind(op: { method?: unknown; graphql?: unknown }): 'read' | 'write' {
  if (op.graphql !== undefined && op.graphql !== null) return (op.graphql as { op?: unknown }).op === 'query' ? 'read' : 'write'
  const m = op.method === undefined || op.method === null ? 'GET' : String(op.method).toUpperCase()
  return m === 'GET' || m === 'HEAD' ? 'read' : 'write'
}

export type ToolKind = 'read' | 'write'

/**
 * Loại thao tác của Gmail và Lịch Google, đặt sẵn và đè lên chú thích của máy chủ (spec GĐ 5A, "Duyệt và nhiễm").
 * Tên ngoài bảng thì theo chú thích như nguồn khác. Thêm tên mới khi kiểm thật máy chủ MCP của Google.
 */
export const GOOGLE_TOOL_KINDS: Record<'google_gmail' | 'google_calendar', Readonly<Record<string, ToolKind>>> = {
  google_gmail: {
    search_messages: 'read', list_messages: 'read', get_message: 'read', search_threads: 'read', list_threads: 'read', get_thread: 'read',
    list_labels: 'read', get_label: 'read', list_drafts: 'read', get_draft: 'read', get_attachment: 'read', get_profile: 'read',
    send_message: 'write', reply_message: 'write', forward_message: 'write', create_draft: 'write', update_draft: 'write', send_draft: 'write', delete_draft: 'write',
    modify_message: 'write', modify_thread: 'write', label_message: 'write', unlabel_message: 'write', label_thread: 'write', unlabel_thread: 'write',
    trash_message: 'write', untrash_message: 'write', delete_message: 'write', trash_thread: 'write', untrash_thread: 'write', delete_thread: 'write',
    mark_read: 'write', mark_unread: 'write', create_label: 'write', update_label: 'write', delete_label: 'write',
  },
  google_calendar: {
    list_events: 'read', get_event: 'read', search_events: 'read', list_calendars: 'read', get_calendar: 'read',
    query_free_busy: 'read', find_free_time: 'read', list_colors: 'read', get_settings: 'read',
    create_event: 'write', update_event: 'write', patch_event: 'write', delete_event: 'write', move_event: 'write', quick_add_event: 'write',
    respond_to_event: 'write', create_calendar: 'write', update_calendar: 'write', delete_calendar: 'write',
  },
}

/** Đọc hay ghi: Gmail, Lịch theo bảng đặt sẵn; nguồn API theo trường kind của thao tác; còn lại `annotations.readOnlyHint === true` là đọc, mọi trường hợp khác là ghi. */
export function kindOf(connectorKind: string, tool: { name: string; annotations?: unknown; kind?: unknown; method?: unknown; graphql?: unknown }): ToolKind {
  // Nguồn API (5E): loại lưu trong thao tác lúc thêm nguồn, và loại runtime tính lại từ phương thức / loại GraphQL; lấy loại chặt hơn
  // (đọc chỉ khi cả hai là đọc). Thiếu hay lạ là ghi.
  if (connectorKind === 'openapi' || connectorKind === 'graphql') return tool.kind === 'read' && derivedKind(tool) === 'read' ? 'read' : 'write'
  if (connectorKind === 'google_gmail' || connectorKind === 'google_calendar') {
    const table = GOOGLE_TOOL_KINDS[connectorKind]
    // hasOwn: tên như `constructor` không được khớp nhầm thuộc tính của Object.prototype.
    if (Object.hasOwn(table, tool.name)) return table[tool.name]!
  }
  const a = tool.annotations
  return a !== null && typeof a === 'object' && (a as { readOnlyHint?: unknown }).readOnlyHint === true ? 'read' : 'write'
}
