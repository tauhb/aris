export type ToolPerm = 'read' | 'write' | 'send'
/** Thao tác Gmail tính là gửi (spec 5D, "Quyền kết nối công ty"). */
export const GMAIL_SEND_OPS: ReadonlySet<string> = new Set(['send_message', 'reply_message', 'forward_message', 'send_draft'])
export const PERM_LABEL: Record<ToolPerm, string> = { read: 'Đọc', write: 'Ghi', send: 'Gửi' }
const READ_VERBS = new Set(['GET', 'LIST', 'FETCH', 'SEARCH'])
/** Động từ ghi: có ở bất kỳ chỗ nào trong tên hành động Composio thì là ghi (CREATE_TASK_LIST, DELETE_LIST, ADD_MEMBER_TO_LIST). */
const WRITE_VERBS = new Set([
  'CREATE', 'DELETE', 'UPDATE', 'ADD', 'REMOVE', 'POST', 'PATCH', 'PUT', 'SET', 'INSERT', 'MOVE', 'ARCHIVE', 'UPLOAD', 'REPLY', 'FORWARD', 'MODIFY', 'EDIT',
  'CANCEL', 'ASSIGN', 'INVITE', 'SHARE', 'TRASH', 'MARK', 'APPLY', 'MERGE', 'COPY', 'RENAME', 'ENABLE', 'DISABLE', 'START', 'STOP', 'RUN', 'EXECUTE',
  'TRIGGER', 'PUBLISH', 'SCHEDULE', 'SUBMIT', 'SYNC', 'SAVE', 'IMPORT', 'APPROVE', 'REFUND', 'NOTIFY', 'COMMENT', 'CLEAR', 'REVOKE',
  'UPSERT', 'WRITE', 'REPLACE', 'RESTORE', 'RESET', 'CLOSE', 'REOPEN', 'RESOLVE', 'REJECT', 'DECLINE', 'ACCEPT', 'CONFIRM', 'COMPLETE', 'DISMISS',
  'LOCK', 'UNLOCK', 'PIN', 'UNPIN', 'TAG', 'UNTAG', 'LABEL', 'ATTACH', 'DETACH', 'LINK', 'UNLINK', 'FOLLOW', 'UNFOLLOW', 'SUBSCRIBE', 'UNSUBSCRIBE',
  'BLOCK', 'UNBLOCK', 'MUTE', 'BAN', 'KICK', 'TRANSFER', 'PAY', 'CHARGE', 'CONVERT', 'DUPLICATE', 'DEPLOY', 'RESTART', 'REACT', 'LIKE', 'SNOOZE', 'UNARCHIVE',
])

/** Loại quyền của một tool: Gmail theo bảng, Composio theo tên hành động (đóng khi không rõ), còn lại theo đọc/ghi (readOnlyHint). Không rõ là ghi. */
export function toolPerm(connectorKind: string, tool: { name: string; kind: 'read' | 'write' }): ToolPerm {
  if (connectorKind === 'google_gmail' && GMAIL_SEND_OPS.has(tool.name)) return 'send'
  if (connectorKind === 'composio_app') {
    const words = tool.name.toUpperCase().split(/[^A-Z0-9]+/)
    // Đóng khi không rõ: từ nào chứa SEND (SEND, RESEND, SENDS…) cũng là gửi; động từ ghi ở đâu cũng là ghi; chỉ đọc khi động từ ngay sau tiền tố app là GET/LIST/FETCH/SEARCH.
    if (words.some((w) => w.includes('SEND'))) return 'send'
    if (words.some((w) => WRITE_VERBS.has(w))) return 'write'
    return READ_VERBS.has(words[1] ?? '') ? 'read' : 'write'
  }
  return tool.kind
}

/** Chữ quyền của kết nối dùng chung theo thứ tự Đọc, ghi, gửi: "Chỉ đọc", "Đọc, gửi", "Ghi"… (một nguồn cho web và API). */
export function permText(perms: readonly string[] | null | undefined): string {
  const order: ToolPerm[] = ['read', 'write', 'send']
  const have = order.filter((p) => (perms ?? []).includes(p))
  if (have.length === 1 && have[0] === 'read') return 'Chỉ đọc'
  return have.map((p, i) => (i ? PERM_LABEL[p].toLowerCase() : PERM_LABEL[p])).join(', ')
}
