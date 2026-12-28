import type { GateResult } from '../approvals/gate.ts'
import { isSecretsCall } from '../secrets/redact.ts'

/** Danh sách trắng của lượt khách (spec 6D phần 2). Tool mới không tự vào đây. Khớp GUEST_ALLOWED của bridge. */
export const GUEST_TOOL_NAMES = ['list_customer_docs', 'read_customer_doc', 'send_customer_file', 'handoff', 'create_speech', 'web_search', 'web_fetch', 'pass_to_bot', 'kb_search'] as const
const WEB = new Set(['web_search', 'web_fetch'])
export const GUEST_TOOL_DENIED = 'Không có tool này khi trả lời khách.'
const DOCS_ONLY = 'Kênh này chỉ trả lời theo tài liệu, không tìm trên web.'
const NO_PEERS = 'Nhóm này không có bot khác để chuyển.'
const ENDED = 'Lượt trả lời khách đã kết thúc.'

/** Quyết định của cửa duyệt cho phiên khách: không thẻ, không luật, không chế độ duyệt của bot. turn thiếu là lượt đã kết thúc. */
export function guestVerdict(tool: string, turn: { docsOnly: boolean; peers?: number } | undefined): GateResult {
  if (!turn) return { verdict: 'deny', reason: ENDED }
  if (!(GUEST_TOOL_NAMES as readonly string[]).includes(tool)) return { verdict: 'deny', reason: GUEST_TOOL_DENIED }
  if (turn.docsOnly && WEB.has(tool)) return { verdict: 'deny', reason: DOCS_ONLY }
  if (tool === 'pass_to_bot' && !turn.peers) return { verdict: 'deny', reason: NO_PEERS }
  return { verdict: 'allow' }
}

/** Lời gọi bridge (computer.call) phiên khách được gửi tới runtime. Mọi thứ khác (memory.durable, skills.list, máy tính, kết nối…) bị chặn trước khi định tuyến. */
const CALLS = new Set(['approval.check', 'run.taint', 'run.inheritTaint', 'search.card', 'voice.speak', 'guest.docs.list', 'guest.docs.read', 'guest.file.send', 'guest.handoff', 'guest.pass', 'kb.search'])
export const guestCallAllowed = (tool: string) => CALLS.has(tool) || isSecretsCall(tool)
