import { and, eq } from 'drizzle-orm'
import { ownerThreadOf, privateSessionKey, schema, type Db, type Tx } from '@aris/db'
import { asSession, groupSession, guestSession, guestThreadOf, isGuestSession, personThreadOf, realBot, threadOfSession, type SessionKey } from './session-key.ts'

/** Cột cần cho sessionOfThread; truy vấn phải join thread và bot của lượt. */
export const runSessionCols = { botId: schema.run.botId, threadId: schema.run.threadId, threadKind: schema.thread.kind, threadUserId: schema.thread.userId, ownerId: schema.bot.ownerId }

/**
 * Phiên của một thread: thread kênh (GĐ 6D) là phiên khách; thread nhóm là phiên nhóm; thread riêng của chủ bot (hay chưa gắn người) là `<bot>`; thread riêng của người khác
 * là `<bot>+<thread>`; thread phòng (GĐ 6E3, kind 'room') luôn `<bot>+<thread phòng>` — phiên riêng của phòng, kể cả khi chủ phòng là chủ bot.
 */
export function sessionOfThread(r: { botId: string; threadId: string; threadKind: string; threadUserId: string | null; ownerId: string }): SessionKey {
  if (r.threadKind === 'channel') return guestSession(r.botId, r.threadId)
  if (r.threadKind === 'group') return groupSession(r.botId, r.threadId)
  return asSession(privateSessionKey({ id: r.threadId, userId: r.threadUserId, kind: r.threadKind }, { id: r.botId, ownerId: r.ownerId }))
}

/**
 * Phiên `<bot>+<thread>` là phiên của thread phòng (GĐ 6E3): lượt do tin nhóm Slack/Lark kích hoạt, chạy thay chủ phòng nhưng KHÔNG phải phiên riêng của chủ phòng —
 * không trí nhớ riêng chèn sẵn, không kết nối theo người, không đặt lịch theo người. Chỗ nào suy "phiên `+` = phiên riêng của một người" phải hỏi hàm này.
 */
export async function isRoomSession(db: Db, key: SessionKey): Promise<boolean> {
  const id = personThreadOf(key)
  if (!id) return false
  const [th] = await db.select({ kind: schema.thread.kind }).from(schema.thread).where(eq(schema.thread.id, id))
  return th?.kind === 'room'
}

/** Phiên `<bot>+<thread>` của thread API (NC11, kind 'api'): lượt do khoá API của chủ thread gây ra. */
export async function isApiSession(db: Db, key: SessionKey): Promise<boolean> {
  const id = personThreadOf(key)
  if (!id) return false
  const [th] = await db.select({ kind: schema.thread.kind }).from(schema.thread).where(eq(schema.thread.id, id))
  return th?.kind === 'api'
}

/** Phiên của thread trò chuyện mật (GĐ 3 đợt 4, kind 'sealed'). Thread không còn thì ném lỗi: không biết loại thì không được coi là chat thường. */
export async function isSealedSession(db: Db | Tx, key: SessionKey): Promise<boolean> {
  const id = personThreadOf(key)
  if (!id) return false
  const [th] = await db.select({ kind: schema.thread.kind }).from(schema.thread).where(eq(schema.thread.id, id))
  if (!th) throw new Error(`không còn thread ${id} của phiên`)
  return th.kind === 'sealed'
}

/** Thread phòng của phiên còn đang dùng (channel_room.aris_thread_id trỏ tới) và người này đúng là chủ phòng hiện tại. */
export async function roomSessionOwnedBy(db: Db, key: SessionKey, userId: string): Promise<boolean> {
  const id = personThreadOf(key)
  if (!id) return false
  const [r] = await db.select({ ownerId: schema.channelRoom.ownerId, accepted: schema.channelRoom.ownerAcceptedAt, userId: schema.thread.userId }).from(schema.thread)
    .innerJoin(schema.channelRoom, eq(schema.channelRoom.arisThreadId, schema.thread.id)).where(and(eq(schema.thread.id, id), eq(schema.thread.kind, 'room')))
  return !!r && !!r.accepted && r.ownerId === userId && r.userId === userId
}

/** Phiên của một lượt, đọc từ thread của lượt; không có lượt thì undefined. */
export async function sessionOfRunId(db: Db, runId: string): Promise<SessionKey | undefined> {
  const [r] = await db.select(runSessionCols).from(schema.run).innerJoin(schema.thread, eq(schema.thread.id, schema.run.threadId))
    .innerJoin(schema.bot, eq(schema.bot.id, schema.run.botId)).where(eq(schema.run.id, runId))
  return r && sessionOfThread(r)
}

/** Thread của khoá phiên. Khoá `<bot>` là thread chủ bot (tạo nếu chưa có). */
export async function threadOfKey(db: Db, key: SessionKey): Promise<string> {
  const id = threadOfSession(key) ?? personThreadOf(key) ?? guestThreadOf(key)
  if (id) return id
  return db.transaction(async (tx) => (await ownerThreadOf(tx, realBot(key))).id)
}

/** Người của phiên: phiên riêng người khác là user_id của thread; khoá `<bot>` và phiên nhóm là chủ bot. */
export async function personOfSession(db: Db, key: SessionKey): Promise<string> {
  // Phiên khách không có người của aris: đóng an toàn, không lùi về chủ bot (trí nhớ, quyền duyệt theo người).
  if (isGuestSession(key)) throw new Error('phiên khách không có người')
  const [b] = await db.select({ ownerId: schema.bot.ownerId }).from(schema.bot).where(eq(schema.bot.id, realBot(key)))
  if (!b) throw new Error(`không có bot ${realBot(key)}`)
  const p = personThreadOf(key)
  if (!p) return b.ownerId
  const [th] = await db.select({ userId: schema.thread.userId }).from(schema.thread).where(eq(schema.thread.id, p))
  return th?.userId ?? b.ownerId
}
