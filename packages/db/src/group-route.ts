import type { GroupRouteT, RouteReason } from '@aris/contracts'
import { and, desc, eq, inArray, isNull, lt, sql } from 'drizzle-orm'
import { credentialsForSpace, directlyCallable } from './credential-scope.ts'
import { runLastBotText, type WaitingCardKind } from './messages.ts'
import { companyModelRefs } from './org-policy.ts'
import { STOPPED } from './parked.ts'
import { groupRoute, message, orgPolicy, run, waitingCard } from './schema/app.ts'
import type { Db } from './client.ts'
import type { Tx } from './tenant.ts'

export interface RouteDraft {
  messageId: string; status: 'pending' | 'decided'; stage: 'rule' | 'fallback' | null; reason: RouteReason; errorCode: string | null
  candidateBotIds: string[]; selectedBotIds: string[]; runIds: string[]
}
const arr = (v: string[]) => (v.length ? sql`array[${sql.join(v.map((x) => sql`${x}`), sql`, `)}]::text[]` : sql`'{}'::text[]`)

/** Ghi dòng log của tin, cùng transaction với tin. Đi qua hàm definer vì aris_app chỉ được đọc bảng này. */
export async function addGroupRoute(tx: Tx, p: RouteDraft): Promise<void> {
  await tx.execute(sql`select aris_add_group_route(${p.messageId}, ${p.status}, ${p.stage}, ${p.reason}, ${p.errorCode}, ${arr(p.candidateBotIds)}, ${arr(p.selectedBotIds)}, ${arr(p.runIds)})`)
}
/** Các dòng chọn bot của những tin này, theo dạng gửi cho màn hình. */
export async function groupRoutesOf(tx: Tx, messageIds: string[]): Promise<GroupRouteT[]> {
  if (!messageIds.length) return []
  const rows = await tx.select().from(groupRoute).where(inArray(groupRoute.messageId, messageIds))
  return rows.map((x) => ({ messageId: x.messageId, status: x.status, reason: x.reason, botIds: x.selectedBotIds, runIds: x.runIds }))
}
/** Nút Dừng cả nhóm: tin chưa chọn được bot thì thôi. Trả các dòng vừa huỷ để báo `group.routed`. */
export async function cancelGroupRoutes(tx: Tx, threadId: string): Promise<GroupRouteT[]> {
  const r = await tx.execute<{ id: string }>(sql`select aris_cancel_group_routes(${threadId}) as id`)
  return groupRoutesOf(tx, r.rows.map((x) => x.id))
}
export async function pruneGroupRoutes(db: Pick<Db, 'delete'>, before: Date): Promise<void> {
  await db.delete(groupRoute).where(lt(groupRoute.createdAt, before))
}

/** Công ty có Model phụ còn gọi được ở space này không. Cùng điều kiện với helperFor của runtime. */
export async function helperUsable(db: Pick<Db, 'select'>, orgId: string, spaceId: string): Promise<boolean> {
  const [p] = await db.select({ h: orgPolicy.helperModel }).from(orgPolicy).where(eq(orgPolicy.orgId, orgId))
  if (!p?.h) return false
  return companyModelRefs((await credentialsForSpace(db, orgId, spaceId)).filter(directlyCallable)).some((m) => m.ref === p.h)
}

/** Bot giữ lượt nói thêm chừng này sau khi lượt của nó kết thúc. */
export const FLOOR_MS = 10 * 60_000
export type GroupWake = { botId: string; runId: string; mode: 'new' | 'steer' | 'none' }

/** Lượt còn thẻ chờ mở (`kind`: chỉ loại đó). Gọi bằng kết nối hệ thống: RLS ẩn thẻ của người khác. */
export async function hasOpenCardOfRun(db: Pick<Db, 'select'>, runId: string, kind?: WaitingCardKind): Promise<boolean> {
  return (await db.select({ id: waitingCard.messageId }).from(waitingCard)
    .where(and(eq(waitingCard.runId, runId), isNull(waitingCard.closedAt), kind ? eq(waitingCard.kind, kind) : undefined)).limit(1)).length > 0
}

/**
 * Lái vào lượt đang có hay mở lượt mới cho một bot (spec GĐ 2 §3.4). Nơi gọi đã khoá hàng nhóm.
 * Lời người khác chỉ vào lượt khi họ gọi đích danh bot và lượt không chờ thẻ: lái vào sẽ huỷ thẻ và làm lượt mất kết nối riêng.
 */
export async function openWake(tx: Tx, p: { orgId: string; spaceId: string; threadId: string; botId: string; userId: string; direct: boolean; mayPass: boolean; hasOpenCard(runId: string): Promise<boolean> }): Promise<GroupWake & {
  /** Gọi đích danh mà phải mở lượt riêng vì lượt của người khác còn thẻ mở: nơi gọi báo cho nhóm, không đưa cờ đi tiếp. */
  waitsCard: boolean
}> {
  const rows = await tx.select().from(run).where(and(eq(run.threadId, p.threadId), eq(run.botId, p.botId), inArray(run.status, ['waiting', 'queued', 'running']))).orderBy(desc(run.createdAt))
  // Lượt chờ do bot khác giao việc cũng mang startedBy là người gốc nhưng đọc tin qua đường khác: dùng chung thì tin của người có thể mất.
  // Lượt đỗ nối lại (parkedMs > 0) cũng vậy: nó chạy bằng câu báo kết quả duyệt, không đọc nhóm.
  const found = rows.find((r) => r.status === 'waiting' && r.trigger === 'user' && r.startedBy === p.userId && r.parkedMs === 0)
  // Khoá rồi đọc lại: lượt còn chờ thì chỉ rời hàng và đọc nhóm được sau khi transaction này commit, nên thấy tin đang gửi.
  // Vừa rời hàng thì có thể đã đọc nhóm: coi là lượt đang sống.
  const [mine] = found ? await tx.select().from(run).where(eq(run.id, found.id)).for('update') : []
  const mineWaiting = mine?.status === 'waiting' ? mine : undefined
  // Lượt đã bấm Dừng mà chưa dừng xong thì không lái vào: tin sẽ mất theo lượt đó.
  const live = mine?.status === 'queued' || mine?.status === 'running' ? mine : rows.find((r) => r.status !== 'waiting' && r.endReason !== STOPPED)
  const card = !!live && live.startedBy !== p.userId && p.direct && (await p.hasOpenCard(live.id))
  const steer = !!live && (live.startedBy === p.userId || (p.direct && !card))
  const hit = mineWaiting ?? (steer ? live : undefined)
  if (!hit) {
    const [row] = await tx.insert(run).values({ orgId: p.orgId, spaceId: p.spaceId, threadId: p.threadId, botId: p.botId, status: 'waiting', startedBy: p.userId, mayPass: p.mayPass }).returning({ id: run.id })
    return { botId: p.botId, runId: row!.id, mode: 'new', waitsCard: card }
  }
  const patch = {
    // Người dùng đã nhắn vào lượt nhận việc: họ đang chờ câu trả lời nên phải được báo khi xong.
    ...(hit.quiet ? { quiet: false } : {}),
    ...(hit.startedBy !== p.userId && !hit.othersJoined ? { othersJoined: true } : {}),
    ...(hit.mayPass && !p.mayPass ? { mayPass: false } : {}),
  }
  if (Object.keys(patch).length) await tx.update(run).set(patch).where(eq(run.id, hit.id))
  // Lượt chờ do floor hay router mở thì chưa ai báo lý do chờ: lần đầu gọi đích danh mới báo (may_pass vừa tắt nên không lặp).
  return { botId: p.botId, runId: hit.id, mode: hit.status === 'waiting' ? 'none' : 'steer', waitsCard: card && !!mineWaiting?.mayPass && !p.mayPass }
}

/** Bot có thẻ hỏi mở trong lượt đang sống do chính người này khởi động. */
export async function askingBots(tx: Tx, p: { threadId: string; userId: string; hasOpenQuestion(runId: string): Promise<boolean> }): Promise<string[]> {
  const live = await tx.select({ id: run.id, botId: run.botId }).from(run).where(and(eq(run.threadId, p.threadId), eq(run.startedBy, p.userId), inArray(run.status, ['queued', 'running'])))
  const ids: string[] = []
  for (const r of live) if (await p.hasOpenQuestion(r.id)) ids.push(r.botId)
  return ids
}

/** Bot đang giữ lượt nói với người này. Gọi TRƯỚC khi ghi tin mới. */
export async function groupFloor(tx: Tx, master: Buffer, p: { threadId: string; userId: string; now?: Date
  /** Lượt có thẻ hỏi (ask_user) đang mở. Hỏi bằng kết nối hệ thống, như hasOpenCard: thẻ có thể giao cho người khác. */
  hasOpenQuestion(runId: string): Promise<boolean> }): Promise<{ botId: string; asked: boolean } | null> {
  // Tin ack của chính người này (cảm ơn, ok) không đánh thức ai: lùi qua chúng tới tin đã đánh thức bot.
  let before: number | undefined, rt: typeof groupRoute.$inferSelect | undefined, acked = false
  for (;;) {
    const [last] = await tx.select({ id: message.id, seq: message.seq, authorId: message.authorId }).from(message)
      .where(and(eq(message.threadId, p.threadId), eq(message.role, 'user'), before === undefined ? undefined : lt(message.seq, before))).orderBy(desc(message.seq)).limit(1)
    if (!last || last.authorId !== p.userId) return null
    ;[rt] = await tx.select().from(groupRoute).where(eq(groupRoute.messageId, last.id))
    if (rt?.status !== 'decided' || rt.reason !== 'ack') break
    before = last.seq; acked = true
  }
  if (rt?.status !== 'decided' || rt.selectedBotIds.length !== 1 || !rt.runIds.length) return null
  const botId = rt.selectedBotIds[0]!, runId = rt.runIds[0]!
  const [r] = await tx.select({ status: run.status, endedAt: run.endedAt, skipped: run.skipped, startedBy: run.startedBy }).from(run).where(eq(run.id, runId))
  if (!r || r.skipped) return null
  if (r.endedAt && (p.now ?? new Date()).getTime() - r.endedAt.getTime() > FLOOR_MS) return null
  // Thẻ hỏi chỉ tính ở lượt của chính người nhắn: lượt người khác thì lời đáp không vào được, chỉ xếp sau thẻ.
  const openQuestion = async () => r.startedBy === p.userId && await p.hasOpenQuestion(runId)
  // Đã lùi qua tin ack thì chỉ còn giữ lượt nói khi thẻ hỏi còn mở.
  if (acked) return await openQuestion() ? { botId, asked: true } : null
  // Đọc cả tin: câu hỏi thường nằm ở cuối.
  return { botId, asked: (await runLastBotText(tx, master, runId, Infinity)).includes('?') || await openQuestion() }
}
