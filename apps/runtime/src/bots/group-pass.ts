import { schema, type Db } from '@aris/db'
import { and, eq } from 'drizzle-orm'
import type { BridgeResult } from '../computers/bridge-calls.ts'
import { HandError } from '../computers/hub.ts'
import type { Projector } from '../projector.ts'
import { isGroupSession, type SessionKey } from '../session-key.ts'

export const isGroupPassCall = (tool: string) => tool === 'group.pass'

/** Vì sao lượt không còn im lặng được dù có `may_pass`: đã nhờ người xử lý một thẻ, hoặc đã có tin trong nhóm. null là im lặng được. */
export async function silenceBlock(db: Pick<Db, 'select'>, runId: string): Promise<string | null> {
  const c = schema.waitingCard, m = schema.message, r = schema.run
  const [card] = await db.select({ id: c.messageId }).from(c).where(eq(c.runId, runId)).limit(1)
  if (card) return 'Lượt này đã nhờ người dùng xử lý một thẻ. Hãy báo kết quả cho họ.'
  // message_user, message_bot đăng thẳng vào nhóm, không qua bước giữ chữ của projector nên cờ còn nguyên.
  const [said] = await db.select({ id: m.id }).from(m).innerJoin(r, and(eq(r.id, m.runId), eq(r.threadId, m.threadId))).where(and(eq(r.id, runId), eq(m.role, 'bot'))).limit(1)
  return said ? 'Lượt này đã đăng tin vào nhóm. Hãy trả lời như bình thường.' : null
}

/** GĐ 2: bot được đánh thức mà không có gì để nói. Chỉ lượt nhóm còn `may_pass`; lượt đã trả lời thì projector đã tắt cờ. */
export async function handleGroupPassCall(d: { db: Db; projector: Pick<Projector, 'idle' | 'unskipCount' | 'passRun'> }, scope: string, m: { callId: string; botId: string; session?: SessionKey; runId?: string }): Promise<BridgeResult> {
  try {
    if (!m.session || !isGroupSession(m.session) || !m.runId) throw new HandError('DENIED', 'pass chỉ dùng trong nhóm. Hãy trả lời như bình thường.')
    // Lấy trước mọi await: tin lái vào từ đây trở đi làm lời gọi này hết hiệu lực.
    const count = d.projector.unskipCount(m.runId)
    // Chữ của bước vừa rồi có thể còn trong hàng: đợi ghi xong mới biết lượt đã đăng tin chưa.
    await d.projector.idle(m.session)
    const [r] = await d.db.select().from(schema.run).where(eq(schema.run.id, m.runId))
    if (!r || r.botId !== m.botId || `space:${r.spaceId}` !== scope) throw new HandError('DENIED', 'lượt không thuộc bot này')
    if (!r.mayPass) throw new HandError('DENIED', 'Bạn được gọi đích danh hoặc đã trả lời rồi nên không im lặng được. Hãy trả lời như bình thường.')
    const block = await silenceBlock(d.db, r.id)
    if (block) throw new HandError('DENIED', block)
    if (!d.projector.passRun(r.id, count)) throw new HandError('DENIED', 'Vừa có người nhắn tiếp cho bạn. Hãy đọc tin mới rồi trả lời.')
    return { type: 'computer.result', callId: m.callId, ok: true, text: '{"passed":true}' }
  } catch (e) {
    return { type: 'computer.result', callId: m.callId, ok: false, text: `[${e instanceof HandError ? e.code : 'INTERNAL'}] ${(e as Error).message}` }
  }
}
