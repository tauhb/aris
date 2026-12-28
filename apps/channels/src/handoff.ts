import { randomUUID } from 'node:crypto'
import { and, eq, isNull } from 'drizzle-orm'
import type { HandoffReason } from '@aris/contracts/channels'
import { channelSpaceKey, closeHandoff, markHandoffAnswered, openChannelText, schema, sealChannelText, type ChannelRow, type ChannelThreadRow, type Db, type Tx } from '@aris/db'
import type { Deps } from './deps.ts'
import { setThread } from './store.ts'

type Q = Db | Tx
const H = schema.channelHandoff

export interface OpenHandoffInput { reason: HandoffReason; source: 'bot' | 'system'; summary?: string | null; suggestedReply?: string | null; briefPending?: boolean }

/**
 * Điểm vào duy nhất cho mọi lần chuyển người: đặt needs_human, ghi một dòng channel_handoff (tối đa một dòng mở mỗi hội thoại; đã mở thì giữ dòng cũ).
 * Không gửi báo người trực (nơi gọi làm sau giao dịch). NC5 "leo thang lên người" cũng gọi hàm này.
 */
export async function openHandoff(tx: Tx, d: Deps, ch: ChannelRow, th: ChannelThreadRow, p: OpenHandoffInput, at: Date): Promise<{ id: string; created: boolean }> {
  await setThread(tx, th.id, { state: 'needs_human', turnDueAt: null, turnFirstAt: null })
  const [cur] = await tx.select({ id: H.id }).from(H).where(and(eq(H.threadId, th.id), isNull(H.closedAt)))
  if (cur) return { id: cur.id, created: false }
  const id = randomUUID()
  const key = p.summary || p.suggestedReply ? await channelSpaceKey(tx, d.master, ch.spaceId) : null
  await tx.insert(H).values({
    id, orgId: ch.orgId, channelId: ch.id, threadId: th.id, reason: p.reason, source: p.source,
    summary: key && p.summary ? sealChannelText(key, id, p.summary) : null,
    suggestedReply: key && p.suggestedReply ? sealChannelText(key, id, p.suggestedReply) : null,
    briefState: p.briefPending ? 'pending' : p.summary || p.suggestedReply ? 'ready' : 'none', createdAt: at,
  })
  return { id, created: true }
}

export { closeHandoff, markHandoffAnswered }

export async function readHandoff(q: Q, d: Pick<Deps, 'master'>, ch: ChannelRow, threadId: string) {
  const [r] = await q.select().from(H).where(and(eq(H.threadId, threadId), isNull(H.closedAt)))
  if (!r) return null
  const key = r.summary || r.suggestedReply ? await channelSpaceKey(q, d.master, ch.spaceId) : null
  return { id: r.id, reason: r.reason, source: r.source, briefState: r.briefState, createdAt: r.createdAt, answeredAt: r.answeredAt, remindStage: r.remindStage,
    summary: key && r.summary ? openChannelText(key, r.id, r.summary) : null, suggestedReply: key && r.suggestedReply ? openChannelText(key, r.id, r.suggestedReply) : null }
}
