import type { GroupRouteT, Message, RouteReason } from '@aris/contracts'

const NOBODY = 'Không bot nào trả lời. @ bot nếu cần.'
/** Dòng nhỏ dưới tin của người; null là không cần nói gì. */
export function routeLine(r: GroupRouteT, skippedRuns: string[]): string | null {
  if (r.status === 'pending') return 'Đang chọn bot…'
  if (r.status === 'expired') return 'Chưa chọn được bot. Hãy @ bot cần hỏi.'
  if (r.status === 'cancelled' || r.reason === 'person_addressed' || r.reason === 'ack') return null
  return r.runIds.every((id) => skippedRuns.includes(id)) ? NOBODY : null
}

type Line = Pick<Message, 'id' | 'role' | 'runId' | 'blocks'>
/** Tin là thẻ một bot chuyển việc cho bot khác trong nhóm. */
const isHandoff = (m: Line) => m.blocks.some((x) => x.type === 'card' && (x as { card?: { kind?: string } }).card?.kind === 'handoff')

/** Tin của người → dòng nhỏ dưới tin, cho cả luồng. */
export function routeLines(messages: Line[], routes: Record<string, GroupRouteT>, skippedRuns: string[]): Map<string, string> {
  // Bot chuyển việc rồi mới im lặng: bot nhận việc sẽ trả lời, nên không tính là im.
  const passedOn = new Set(messages.filter(isHandoff).map((m) => m.runId))
  const silent = skippedRuns.filter((id) => !passedOn.has(id))
  const out = new Map<string, string>()
  messages.forEach((m, i) => {
    const r = routes[m.id]
    const next = messages[i + 1]
    // Máy chủ đăng ghi chú "chưa nhận việc được" ngay sau tin, cùng transaction và không thuộc lượt nào: đã nói lý do rồi.
    const noted = r?.reason === 'no_candidate' && next?.role === 'system' && !next.runId
    const line = r && !noted ? routeLine(r, silent) : null
    if (line) out.set(m.id, line)
  })
  return out
}

const WHY: Record<RouteReason, string> = {
  everyone: 'Tin gọi mọi bot trong nhóm.',
  direct: 'Tin gọi đúng bot này.',
  multi_direct: 'Tin gọi nhiều bot, trong đó có bot này.',
  floor: 'Bot này đang nói chuyện dở với người gửi.',
  needs_model: 'Không gọi bot nào và chưa hỏi được Model phụ, nên bot chính trả lời.',
  fits_role: 'Việc này hợp với phần việc của bot.',
  continues_topic: 'Tin nối tiếp chuyện bot đang làm.',
  named_in_text: 'Tin có nhắc tên bot.',
  person_addressed: 'Tin gửi cho người khác.',
  ack: 'Tin chỉ là câu xã giao.',
  no_candidate: 'Không bot nào nhận được việc.',
  people_talking: 'Mọi người đang nói với nhau.',
  no_fit: 'Không bot nào hợp việc này.',
  stale: 'Nhóm vừa thay đổi trong lúc chọn bot.',
  expired: 'Chọn bot quá lâu nên đã bỏ.',
}
export const routeWhy = (reason: RouteReason) => WHY[reason]

/** Tin bot → dòng chọn bot đã gọi nó. Nhiều tin có thể chung một lượt (nhắn thêm lúc bot đang làm): lấy tin gần nhất trước câu trả lời. */
export function routesByAnswer(messages: Array<Pick<Message, 'id' | 'role' | 'runId'>>, routes: Record<string, GroupRouteT>): Map<string, GroupRouteT> {
  const lastOfRun = new Map<string, GroupRouteT>()
  const out = new Map<string, GroupRouteT>()
  for (const m of messages) {
    for (const id of routes[m.id]?.runIds ?? []) lastOfRun.set(id, routes[m.id]!)
    const r = m.role === 'bot' && m.runId ? lastOfRun.get(m.runId) : undefined
    if (r) out.set(m.id, r)
  }
  return out
}
