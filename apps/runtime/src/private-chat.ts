// NC17: phiên chat riêng là phiên của chủ bot `<bot>` hoặc phiên `<bot>+<thread>` của thread kind 'bot' | 'api'. Nhóm, khách, phòng, bot CLI không có phiên tách.
import { ownerThreadOf, schema, type Db } from '@aris/db'
import { eq } from 'drizzle-orm'
import { isPrivateKind } from './session-renew.ts'
import { guestThreadOf, isGroupSession, personThreadOf, realBot, type SessionKey } from './session-key.ts'

export async function privateChatOf(db: Db, key: SessionKey): Promise<{ threadId: string; segment: number } | null> {
  if (isGroupSession(key) || guestThreadOf(key)) return null
  const [b] = await db.select({ segment: schema.bot.segment, engine: schema.bot.engine }).from(schema.bot).where(eq(schema.bot.id, realBot(key)))
  if (!b || b.engine === 'agent') return null
  const person = personThreadOf(key)
  if (!person) {
    const th = await db.transaction((tx) => ownerThreadOf(tx, realBot(key)))
    return { threadId: th.id, segment: b.segment }
  }
  const [th] = await db.select({ kind: schema.thread.kind, segment: schema.thread.segment }).from(schema.thread).where(eq(schema.thread.id, person))
  return th && isPrivateKind(th.kind) ? { threadId: person, segment: th.segment } : null
}
