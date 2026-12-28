// NC17: dòng phiên của thread chat riêng. Chỉ runtime ghi (chủ DB); aris_app đọc qua RLS của thread.
import { and, desc, eq, gte, inArray, lte } from 'drizzle-orm'
import type { SessionReason } from '@aris/contracts'
import { openJson, unwrapSpaceKey } from './crypto.ts'
import { insightRows } from './messages.ts'
import { chatSession, message, spaceKey, thread } from './schema/app.ts'
import type { Tx } from './tenant.ts'

export type ChatSessionRow = typeof chatSession.$inferSelect

async function threadScope(tx: Tx, threadId: string) {
  const [th] = await tx.select({ orgId: thread.orgId, spaceId: thread.spaceId }).from(thread).where(eq(thread.id, threadId))
  if (!th) throw new Error('không tìm thấy thread')
  return th
}

export async function currentChatSession(tx: Tx, p: { threadId: string; segment: number; now: Date }): Promise<ChatSessionRow> {
  const [cur] = await tx.select().from(chatSession).where(and(eq(chatSession.threadId, p.threadId), eq(chatSession.segment, p.segment)))
  if (cur) return cur
  const sc = await threadScope(tx, p.threadId)
  const [row] = await tx.insert(chatSession).values({ ...sc, threadId: p.threadId, segment: p.segment, reason: 'first', startedAt: p.now })
    .onConflictDoNothing({ target: [chatSession.threadId, chatSession.segment] }).returning()
  if (row) return row
  const [again] = await tx.select().from(chatSession).where(and(eq(chatSession.threadId, p.threadId), eq(chatSession.segment, p.segment)))
  return again!
}

/** Phiên mở lại (conflict) bắt đầu không có số đo: số cũ ≥ 60% sẽ kích đổi phiên 'full' ngay lần nữa. */
export async function openChatSession(tx: Tx, p: { threadId: string; segment: number; reason: SessionReason; handoffSource: 'helper' | 'fallback' | null; now: Date; forkMessageId?: string | null }): Promise<ChatSessionRow> {
  const sc = await threadScope(tx, p.threadId)
  const [row] = await tx.insert(chatSession).values({ ...sc, threadId: p.threadId, segment: p.segment, reason: p.reason, handoffSource: p.handoffSource, startedAt: p.now, forkMessageId: p.forkMessageId ?? null })
    .onConflictDoUpdate({ target: [chatSession.threadId, chatSession.segment], set: { reason: p.reason, handoffSource: p.handoffSource, startedAt: p.now, forkMessageId: p.forkMessageId ?? null, lastInputTokens: null, contextWindow: null, lastTurnAt: null } }).returning()
  return row!
}

export async function noteTurn(tx: Tx, p: { threadId: string; segment: number; now: Date; inputTokens?: number; contextWindow?: number }): Promise<void> {
  await currentChatSession(tx, p)
  await tx.update(chatSession).set({ lastTurnAt: p.now, ...(p.inputTokens !== undefined ? { lastInputTokens: p.inputTokens } : {}), ...(p.contextWindow !== undefined ? { contextWindow: p.contextWindow } : {}) })
    .where(and(eq(chatSession.threadId, p.threadId), eq(chatSession.segment, p.segment)))
}

export async function latestChatSession(tx: Tx, threadId: string): Promise<ChatSessionRow | null> {
  const [row] = await tx.select().from(chatSession).where(eq(chatSession.threadId, threadId)).orderBy(desc(chatSession.segment)).limit(1)
  return row ?? null
}

async function linesText(tx: Tx, master: Buffer, all: Array<typeof message.$inferSelect>, maxChars: number): Promise<string> {
  const rows = insightRows(all)
  if (!rows.length) return ''
  const [k] = await tx.select().from(spaceKey).where(eq(spaceKey.spaceId, rows[0]!.spaceId))
  if (!k) throw new Error('space chưa có data key')
  const key = unwrapSpaceKey(master, k.wrappedKey, rows[0]!.spaceId)
  const lines: string[] = []
  for (const r of rows) {
    const blocks = openJson<Array<{ type: string; text?: string }>>(key, r.blocks, `message:${r.id}:${r.spaceId}`)
    const text = blocks.filter((b) => b.type === 'text').map((b) => b.text ?? '').join('\n').trim()
    if (text) lines.push(`${r.role === 'user' ? 'Người dùng' : 'Bot'}: ${text}`)
  }
  const text = lines.join('\n')
  return text.length > maxChars ? text.slice(-maxChars) : text
}

/** Tin người/bot của thread từ `since` (đến seq `upToSeq` nếu có), cắt từ cuối `maxChars`; dùng cho nháp skill và dự phòng rẽ nhánh. */
export async function sessionMessagesText(tx: Tx, master: Buffer, p: { threadId: string; since: Date; maxChars: number; upToSeq?: number }): Promise<string> {
  const rows = await tx.select().from(message)
    .where(and(eq(message.threadId, p.threadId), gte(message.createdAt, p.since), inArray(message.role, ['user', 'bot']), p.upToSeq === undefined ? undefined : lte(message.seq, p.upToSeq))).orderBy(message.seq)
  return linesText(tx, master, rows, p.maxChars)
}

/** `limit` tin người/bot gần nhất có seq ≤ upToSeq (thứ tự tăng), cắt từ cuối `maxChars`. */
export async function messagesTextUpTo(tx: Tx, master: Buffer, p: { threadId: string; upToSeq: number; limit: number; maxChars: number }): Promise<string> {
  const rows = await tx.select().from(message)
    .where(and(eq(message.threadId, p.threadId), lte(message.seq, p.upToSeq), inArray(message.role, ['user', 'bot']))).orderBy(desc(message.seq)).limit(p.limit)
  return linesText(tx, master, rows.reverse(), p.maxChars)
}

/** Phiên chứa tin: phiên có started_at ≤ createdAt của tin, segment lớn nhất. Null khi không có tin hoặc chưa có dòng phiên nào. */
export async function sessionOfMessage(tx: Tx, p: { threadId: string; messageId: string }): Promise<{ segment: number; startedAt: Date; seq: number; createdAt: Date } | null> {
  const [m] = await tx.select({ seq: message.seq, createdAt: message.createdAt }).from(message).where(and(eq(message.id, p.messageId), eq(message.threadId, p.threadId)))
  if (!m) return null
  const [s] = await tx.select({ segment: chatSession.segment, startedAt: chatSession.startedAt }).from(chatSession)
    .where(and(eq(chatSession.threadId, p.threadId), lte(chatSession.startedAt, m.createdAt))).orderBy(desc(chatSession.segment)).limit(1)
  return s ? { segment: s.segment, startedAt: s.startedAt, seq: m.seq, createdAt: m.createdAt } : null
}
