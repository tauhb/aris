import { randomUUID } from 'node:crypto'
import { and, asc, count, countDistinct, eq, gt, inArray, isNull, like, max, ne, or } from 'drizzle-orm'
import { open, seal, unwrapSpaceKey } from './crypto.ts'
import { bot, botGroup, botMessage, groupMember, message, routine, routineRun, run, spaceKey, thread } from './schema/app.ts'
import type { Tx } from './tenant.ts'

export type BotMessageKind = 'ask' | 'reply' | 'stopped' | 'handoff'
export type BotMessageResult = 'completed' | 'failed' | 'cancelled'
export interface BotMessage {
  id: string; orgId: string; spaceId: string; chainId: string; hop: number; kind: BotMessageKind; fromBotId: string; toBotId: string
  fromRunId: string | null; toRunId: string | null; text: string; resultStatus: BotMessageResult | null; result: string | null
  finishedAt: Date | null; deliveredRunId: string | null; createdAt: Date
  /** Người đứng sau việc giao; null khi không lần ra người. */
  originUserId: string | null
  /** Chuỗi bắt đầu từ tin của người: luật tần suất cặp bỏ qua. */
  fromHuman: boolean
}

const aad = (id: string, spaceId: string) => `bot_message:${id}:${spaceId}`
async function keyFor(tx: Tx, master: Buffer, spaceId: string): Promise<Buffer> {
  const [k] = await tx.select().from(spaceKey).where(eq(spaceKey.spaceId, spaceId))
  if (!k) throw new Error(`space ${spaceId} chưa có data key`)
  return unwrapSpaceKey(master, k.wrappedKey, spaceId)
}
function decode(key: Buffer, r: typeof botMessage.$inferSelect): BotMessage {
  return {
    ...r, kind: r.kind as BotMessageKind, resultStatus: r.resultStatus as BotMessageResult | null,
    text: open(key, r.text, aad(r.id, r.spaceId)), result: r.result ? open(key, r.result, `${aad(r.id, r.spaceId)}:result`) : null,
  }
}
async function decodeAll(tx: Tx, master: Buffer, rows: Array<typeof botMessage.$inferSelect>) {
  if (!rows.length) return []
  const key = await keyFor(tx, master, rows[0]!.spaceId)
  return rows.map((r) => decode(key, r))
}

export async function addBotMessage(tx: Tx, master: Buffer, p: { orgId: string; spaceId: string; chainId?: string; hop: number; kind: BotMessageKind; fromBotId: string; toBotId: string; fromRunId: string | null; toRunId: string | null; text: string; at?: Date; originUserId?: string | null; callId?: string; fromHuman?: boolean }): Promise<BotMessage> {
  const id = randomUUID()
  const key = await keyFor(tx, master, p.spaceId)
  const { at, ...rest } = p
  const [r] = await tx.insert(botMessage).values({ ...rest, id, chainId: p.chainId ?? id, text: seal(key, p.text, aad(id, p.spaceId)), ...(at ? { createdAt: at } : {}) }).returning()
  return decode(key, r!)
}
/** Lời giao đã tạo cho đúng lời gọi tool này (lời gọi bị phát lại), nếu có. */
export async function botMessageByCall(tx: Tx, master: Buffer, p: { fromRunId: string; callId: string }): Promise<BotMessage | null> {
  const rows = await tx.select().from(botMessage).where(and(eq(botMessage.fromRunId, p.fromRunId), eq(botMessage.callId, p.callId))).limit(1)
  return (await decodeAll(tx, master, rows))[0] ?? null
}
/** Tin cũ nhất đưa tới lượt đó. */
export async function byToRun(tx: Tx, master: Buffer, toRunId: string): Promise<BotMessage | null> {
  const rows = await tx.select().from(botMessage).where(eq(botMessage.toRunId, toRunId)).orderBy(asc(botMessage.createdAt)).limit(1)
  return (await decodeAll(tx, master, rows))[0] ?? null
}
/** Một tin theo id, trong đúng space. id đến từ lời gọi của model nên không tin, phải kèm space. */
export async function botMessageById(tx: Tx, master: Buffer, p: { id: string; spaceId: string }): Promise<BotMessage | null> {
  const rows = await tx.select().from(botMessage).where(and(eq(botMessage.id, p.id), eq(botMessage.spaceId, p.spaceId))).limit(1)
  return (await decodeAll(tx, master, rows))[0] ?? null
}
export async function asksOfRun(tx: Tx, master: Buffer, fromRunId: string): Promise<BotMessage[]> {
  return decodeAll(tx, master, await tx.select().from(botMessage).where(and(eq(botMessage.fromRunId, fromRunId), eq(botMessage.kind, 'ask'))).orderBy(asc(botMessage.createdAt)))
}
/** Số lần một lượt đã bị chặn khi giao việc (tin 'stopped'): tính chung với tin 'ask' vào trần gửi của lượt. */
export async function stoppedCountOfRun(tx: Tx, fromRunId: string): Promise<number> {
  const [r] = await tx.select({ n: count() }).from(botMessage).where(and(eq(botMessage.fromRunId, fromRunId), eq(botMessage.kind, 'stopped')))
  return r?.n ?? 0
}
/** Lần chuyển lượt của một lượt: tính chung vào trần gửi của lượt. */
export async function handoffCountOfRun(tx: Tx, fromRunId: string): Promise<number> {
  const [r] = await tx.select({ n: count() }).from(botMessage).where(and(eq(botMessage.fromRunId, fromRunId), eq(botMessage.kind, 'handoff')))
  return r?.n ?? 0
}
export async function listChain(tx: Tx, master: Buffer, chainId: string): Promise<BotMessage[]> {
  return decodeAll(tx, master, await tx.select().from(botMessage).where(eq(botMessage.chainId, chainId)).orderBy(asc(botMessage.createdAt)))
}
/** Số lượt khác nhau đã nhận tin trong chuỗi. */
export async function countChainRuns(tx: Tx, chainId: string): Promise<number> {
  const [r] = await tx.select({ n: countDistinct(botMessage.toRunId) }).from(botMessage).where(eq(botMessage.chainId, chainId))
  return r?.n ?? 0
}
/** Chuỗi đã bị ngắt (có ít nhất một dòng 'stopped'): cầu dao của NC5. */
export async function chainStopped(tx: Tx, chainId: string): Promise<boolean> {
  const [r] = await tx.select({ n: count() }).from(botMessage).where(and(eq(botMessage.chainId, chainId), eq(botMessage.kind, 'stopped')))
  return (r?.n ?? 0) > 0
}
/** Số đợt giao việc (ask/handoff) tới một bot trong chuỗi: mỗi lượt gửi khác nhau là một đợt; nhiều lời giao cùng một lượt tính một đợt. `exceptRunId`: lượt đang gửi, không tính. */
export async function countRoundsInChain(tx: Tx, chainId: string, botId: string, exceptRunId: string): Promise<number> {
  const [r] = await tx.select({ n: countDistinct(botMessage.fromRunId) }).from(botMessage)
    .where(and(eq(botMessage.chainId, chainId), eq(botMessage.toBotId, botId), inArray(botMessage.kind, ['ask', 'handoff']), ne(botMessage.fromRunId, exceptRunId)))
  return r?.n ?? 0
}
/** Số lần giao ('ask' và 'handoff') giữa hai bot, hai chiều, từ `since`, xuyên mọi chuỗi. Dòng 'stopped' và dòng của chuỗi do người khởi (from_human) không tính. */
export async function countPairSends(tx: Tx, p: { a: string; b: string; since: Date }): Promise<number> {
  const pair = or(and(eq(botMessage.fromBotId, p.a), eq(botMessage.toBotId, p.b)), and(eq(botMessage.fromBotId, p.b), eq(botMessage.toBotId, p.a)))
  const [r] = await tx.select({ n: count() }).from(botMessage).where(and(pair, inArray(botMessage.kind, ['ask', 'handoff']), eq(botMessage.fromHuman, false), gt(botMessage.createdAt, p.since)))
  return r?.n ?? 0
}
/**
 * Số lần bot tự chạy mà không có tin của người, tính từ `since` hoặc từ lượt hay tin nhắn người gần nhất trong luồng bot của cùng chủ, cùng space nếu muộn hơn.
 * Tin của người nào trong các luồng đó cũng đếm lại (dòng báo bảo mọi người đang xem nhắn một câu); khác với "chỉ chủ bot" và đã ghi nhận là khác biệt đã biết.
 * Đếm bảng run chứ không đếm bot_message: lượt không sinh tin nào vẫn phải tính. Lịch do người đặt không tính, lịch do bot đặt có tính. Lượt do workflow giao (trigger 'workflow') không tính: người đã đặt workflow chạy. Việc nền của issue (trigger 'work') cũng không tính: người đã bấm giao. Trigger mới mặc định có tính.
 */
export async function countSelfWakes(tx: Tx, p: { botId: string; since: Date }): Promise<number> {
  const [b] = await tx.select({ ownerId: bot.ownerId, spaceId: bot.spaceId }).from(bot).where(eq(bot.id, p.botId))
  if (!b) return 0
  // Mốc đếm lại: lượt người mở, hoặc tin người nhắn vào luồng của bot cùng chủ. Tin nhắn giữa lúc bot đang chạy gắn vào lượt đó và không tạo lượt 'user'.
  const [u] = await tx.select({ at: max(run.createdAt) }).from(run).innerJoin(bot, eq(bot.id, run.botId))
    .where(and(eq(run.spaceId, b.spaceId), eq(bot.ownerId, b.ownerId), eq(run.trigger, 'user'), gt(run.createdAt, p.since)))
  const [m] = await tx.select({ at: max(message.createdAt) }).from(message).innerJoin(thread, eq(thread.id, message.threadId)).innerJoin(bot, eq(bot.id, thread.botId))
    .where(and(eq(message.spaceId, b.spaceId), eq(bot.ownerId, b.ownerId), eq(message.role, 'user'), gt(message.createdAt, p.since)))
  // Tin người ở thread nhóm có bot đang là thành viên cũng đếm lại.
  const [g] = await tx.select({ at: max(message.createdAt) }).from(message)
    .innerJoin(botGroup, eq(botGroup.threadId, message.threadId)).innerJoin(groupMember, eq(groupMember.groupId, botGroup.id))
    .where(and(eq(groupMember.botId, p.botId), isNull(groupMember.removedAt), eq(message.role, 'user'), gt(message.createdAt, p.since)))
  const from = [u?.at, m?.at, g?.at].reduce<Date>((a, x) => (x && x > a ? x : a), p.since)
  const [r] = await tx.select({ n: count() }).from(run)
    .leftJoin(routineRun, eq(routineRun.runId, run.id)).leftJoin(routine, eq(routine.id, routineRun.routineId))
    .where(and(eq(run.botId, p.botId), gt(run.createdAt, from), ne(run.trigger, 'user'), ne(run.trigger, 'workflow'), ne(run.trigger, 'work'), or(ne(run.trigger, 'routine'), like(routine.createdBy, 'bot:%'))))
  return r?.n ?? 0
}
/** Ghi kết quả của tin 'ask'; false nếu đã ghi rồi. */
export async function recordResult(tx: Tx, master: Buffer, p: { id: string; spaceId: string; status: BotMessageResult; result: string; at: Date }): Promise<boolean> {
  const key = await keyFor(tx, master, p.spaceId)
  const rows = await tx.update(botMessage).set({ resultStatus: p.status, result: seal(key, p.result, `${aad(p.id, p.spaceId)}:result`), finishedAt: p.at })
    .where(and(eq(botMessage.id, p.id), isNull(botMessage.finishedAt))).returning({ id: botMessage.id })
  return rows.length > 0
}
/** Giành quyền giao kết quả về bot gửi; trả các id giành được, tránh giao trùng. */
export async function claimDelivery(tx: Tx, p: { ids: string[]; runId: string }): Promise<string[]> {
  if (!p.ids.length) return []
  const rows = await tx.update(botMessage).set({ deliveredRunId: p.runId }).where(and(inArray(botMessage.id, p.ids), isNull(botMessage.deliveredRunId))).returning({ id: botMessage.id })
  return rows.map((r) => r.id)
}
