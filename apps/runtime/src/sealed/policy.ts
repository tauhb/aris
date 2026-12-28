// GĐ 3 đợt 4: trò chuyện mật chỉ đọc dữ liệu và hỏi người. Danh sách trắng: tool hay lời gọi mới không tự vào.
import type { Db } from '@aris/db'
import type { BridgeResult } from '../computers/bridge-calls.ts'
import { personThreadOf, type SessionKey } from '../session-key.ts'
import { isSealedSession } from '../session-thread.ts'

/** Bridge giữ một bản y hệt (`SEALED_ALLOWED`), test so khớp hai nơi. */
export const SEALED_TOOL_NAMES = [
  // Không có search_files: mẫu tìm nằm trong dòng lệnh của tiến trình trên máy, phiên khác của bot đọc được.
  'list_files', 'read_file', 'read_result',
  'recall_memory', 'search_history', 'read_history',
  'kb_search', 'list_tables', 'describe_table', 'query_table', 'get_row',
  'ask_user',
] as const
/** Đóng theo quyết định 25/12: tham số `use_tool` đi ra ngoài, chủ bot lấy được nội dung. true (cả ở bridge) là mở lại. */
export const SEALED_ALLOW_USE_TOOL = false
export const SEALED_TOOL_DENIED = 'Trò chuyện mật chỉ đọc được dữ liệu và hỏi người dùng.'

const TOOLS = new Set<string>(SEALED_TOOL_NAMES)
const USE_TOOLS = new Set(['find_tool', 'use_tool'])
/** Lời gọi runtime ứng với các tool trên, cộng lời gọi nội bộ của bridge. */
const CALLS = new Set([
  'list_files', 'read_file', 'memory.recall_memory', 'kb.search', 'table.list', 'table.describe', 'table.query', 'table.get', 'human.ask',
  'memory.durable', 'approval.check', 'secrets.redact', 'run.taint',
])
const USE_CALLS = new Set(['connectors.find', 'connectors.use'])

export const sealedToolAllowed = (tool: string, useTool: boolean = SEALED_ALLOW_USE_TOOL): boolean => TOOLS.has(tool) || (useTool && USE_TOOLS.has(tool))
export const sealedCallAllowed = (call: string, useTool: boolean = SEALED_ALLOW_USE_TOOL): boolean => CALLS.has(call) || (useTool && USE_CALLS.has(call))

/**
 * Chốt của định tuyến cho phiên `<bot>+<thread>`. Trả undefined: không cần tra, đi tiếp đồng bộ. Trả lời hứa: null là cho qua, còn lại là kết quả từ chối.
 * Chỉ nhớ phiên KHÔNG mật (loại thread không đổi); phiên mật tra lại mỗi lần để chat đã xoá không còn gọi được gì.
 */
export function createSealedScreen(db: Db, useTool: boolean = SEALED_ALLOW_USE_TOOL) {
  const plain = new Set<SessionKey>()
  return (session: SessionKey, m: { callId: string; tool: string }): Promise<BridgeResult | null> | undefined => {
    if (!personThreadOf(session) || plain.has(session)) return undefined
    const deny = (): BridgeResult => m.tool === 'approval.check'
      // Bridge đọc JSON quyết định; ok:false sẽ thành "Chưa kiểm được quyền chạy thao tác: …".
      ? { type: 'computer.result', callId: m.callId, ok: true, text: JSON.stringify({ verdict: 'deny', reason: SEALED_TOOL_DENIED }) }
      : { type: 'computer.result', callId: m.callId, ok: false, text: `[DENIED] ${SEALED_TOOL_DENIED}` }
    return isSealedSession(db, session).then((sealed) => {
      if (!sealed) { plain.add(session); return null }
      return sealedCallAllowed(m.tool, useTool) ? null : deny()
    }, (e: Error) => {
      console.error('[runtime] không tra được loại thread của phiên:', e.name)
      return deny()
    })
  }
}
