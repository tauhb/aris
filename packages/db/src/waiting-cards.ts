import { and, asc, eq, gt, isNull, lte, sql } from 'drizzle-orm'
import { readMessage, WAITING_CARD_KINDS, type MessageBlock, type WaitingCardKind } from './messages.ts'
import { recipientsOf, syncDelegate } from './card-recipients.ts'
import { usagePerson } from './usage-person.ts'
import { notifyIn } from './notifications.ts'
import { bot, botGroup, channelRoom, computer, computerDevice, run, space, spaceMember, thread, waitingCard, waitingCardRecipient, approvalDecision } from './schema/app.ts'
import type { Tx } from './tenant.ts'

/** Thẻ duyệt, câu hỏi, bí mật, kết nối và máy ngoài sống 24 giờ (D9 nâng cả thẻ kết nối). */
export const CARD_TTL_MS = 24 * 60 * 60_000
/** Nhắc đúng một lần ở 4 giờ. */
export const CARD_REMIND_MS = 4 * 60 * 60_000
/** Thẻ nhờ cầm máy giữ chỗ trên máy nên chỉ sống 30 phút và không nhắc. */
const NEED_TTL_MS = 30 * 60_000

export interface WaitingCardRow {
  messageId: string; orgId: string; spaceId: string; threadId: string; botId: string; runId: string | null
  kind: WaitingCardKind; assigneeUserId: string; createdAt: Date; expiresAt: Date; remindAt: Date | null
}

const toRow = (r: typeof waitingCard.$inferSelect): WaitingCardRow => ({
  messageId: r.messageId, orgId: r.orgId, spaceId: r.spaceId, threadId: r.threadId, botId: r.botId, runId: r.runId,
  kind: r.kind as WaitingCardKind, assigneeUserId: r.assigneeUserId, createdAt: r.createdAt, expiresAt: r.expiresAt, remindAt: r.remindAt,
})

const CARD_NOTIFICATIONS: Record<WaitingCardKind, { type: string; title: (bot: string) => string }> = (() => {
  const approval = { type: 'card.approval', title: (b: string) => `${b} đang chờ bạn duyệt` }
  return {
    'tool-approval': approval, approval, 'app-public': approval,
    ask: { type: 'card.question', title: (b) => `${b} đang chờ bạn trả lời` },
    'secret-request': { type: 'card.secret', title: (b) => `${b} đang chờ bạn đưa bí mật` },
    connect: { type: 'card.connection', title: (b) => `${b} đang chờ bạn nối tài khoản` },
    need: { type: 'card.takeover', title: (b) => `${b} nhờ bạn cầm máy` },
    budget_stop: { type: 'card.budget', title: (b) => `${b} dừng chờ ngân sách` },
  }
})()

/** Trò chuyện mật (GĐ 3 đợt 4): thông báo hiện trên màn hình khoá nên không mang tên bot, loại việc hay nội dung. */
export const SEALED_NOTIFICATION_TITLE = 'Bạn có tin mới trong cuộc trò chuyện mật'

export const cardNotificationType = (kind: WaitingCardKind): string => CARD_NOTIFICATIONS[kind].type

/**
 * Báo người nhận của một thẻ còn mở (§7). Nội dung chỉ có tên bot, loại việc, tên nhóm: chữ này hiện trên màn hình khoá và đi qua máy chủ bên thứ ba.
 * Một lượt, một loại, một người: một thông báo đang mở. Khoá tư vấn cùng với trigger đóng thẻ để không còn thông báo mở cho thẻ đã đóng.
 */
export async function notifyCard(tx: Tx, card: WaitingCardRow, reminder = false, now = new Date(), /** Chỉ báo cho những người này (người nhận vừa thêm); mặc định mọi người nhận. */ only?: string[]): Promise<void> {
  const [key] = await tx.select({ k: waitingCard.notificationKey }).from(waitingCard).where(eq(waitingCard.messageId, card.messageId))
  if (!key?.k) return
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key.k}, 0))`)
  // Đọc lại sau khi khoá: thẻ đã đóng thì thôi, người nhận lấy theo dòng hiện tại. Bot đã lưu trữ hay xoá thì hộp "Chờ bạn" không có thẻ này nên không báo.
  const [c] = await tx.select({ orgId: waitingCard.orgId, userId: waitingCard.assigneeUserId, bot: bot.name, threadKind: thread.kind, space: space.name, group: botGroup.name, room: channelRoom.title })
    .from(waitingCard).innerJoin(bot, eq(bot.id, waitingCard.botId)).innerJoin(thread, eq(thread.id, waitingCard.threadId))
    .innerJoin(space, eq(space.id, waitingCard.spaceId)).leftJoin(channelRoom, eq(channelRoom.id, thread.roomId)).leftJoin(botGroup, eq(botGroup.threadId, thread.id))
    .where(and(eq(waitingCard.messageId, card.messageId), isNull(waitingCard.closedAt), isNull(bot.archivedAt), isNull(bot.deletedAt)))
  if (!c) return
  const n = CARD_NOTIFICATIONS[card.kind]
  const sealed = c.threadKind === 'sealed'
  const title = sealed ? SEALED_NOTIFICATION_TITLE : n.title(c.bot)
  // Cuộc mật chỉ có một người: không báo cho người nhận thêm nào.
  const extra = sealed ? [] : (await recipientsOf(tx, card.messageId)).map((r) => r.userId).filter((u) => u !== c.userId)
  const send = async (userIds: string[], body: string) => {
    const to = only ? userIds.filter((u) => only.includes(u)) : userIds
    if (to.length) await notifyIn(tx, {
      orgId: c.orgId, userIds: to, type: n.type, now, body,
      title: reminder && !sealed ? `Nhắc lại: ${title}` : title,
      link: `/app/waiting?card=${card.messageId}`,
      dedupeKey: reminder ? `${key.k}:remind` : key.k!,
    })
  }
  await send([c.userId], sealed ? '' : c.threadKind === 'group' ? c.group ?? c.space : c.threadKind === 'room' ? c.room ?? c.space : c.threadKind === 'work' ? 'Việc nền' : 'Chat riêng')
  // Người nhận thêm không thuộc cuộc chat: không cho biết tên nhóm hay phòng.
  await send(extra, 'Cần bạn duyệt')
}

type CardFields = Record<string, unknown>
/** Thẻ mà ngay cả người của thread riêng cũng không bấm được: runtime và API chỉ nhận chủ bot hoặc quản trị space. */
const CONTROL_KINDS = new Set(['secret-request', 'need', 'app-public'])
const needsControl = (c: CardFields) => CONTROL_KINDS.has(String(c.kind)) || c.tool === 'update_bot_settings'

/** Vai của người này với bot: điều khiển được (chủ bot, chủ hoặc quản trị space), chỉ là thành viên, hay không còn trong space. */
async function roleOf(tx: Tx, userId: string, p: { spaceId: string; botOwnerId: string }): Promise<'control' | 'member' | null> {
  if (userId === p.botOwnerId) return 'control'
  const [s] = await tx.select({ o: space.ownerId }).from(space).where(and(eq(space.id, p.spaceId), eq(space.ownerId, userId)))
  if (s) return 'control'
  const [m] = await tx.select({ role: spaceMember.role }).from(spaceMember).where(and(eq(spaceMember.spaceId, p.spaceId), eq(spaceMember.userId, userId)))
  return !m ? null : m.role === 'owner' || m.role === 'admin' ? 'control' : 'member'
}

/**
 * Người nhận (§4): người sở hữu kết nối riêng, chủ máy, người của thread riêng, người khởi động lượt nhóm, chủ bot; mỗi người phải bấm được thẻ.
 * Luật bấm theo đúng runtime (`canDecide`, `ExternalApprovals.canDecide`, `SecretRequests.check`): báo cho người không bấm được thì thẻ chờ hết hạn mà người bấm được không hay biết.
 */
async function assigneeOf(tx: Tx, p: { spaceId: string; threadId: string; runId: string | null; botId: string; card: CardFields }): Promise<string> {
  const [b] = await tx.select({ ownerId: bot.ownerId }).from(bot).where(eq(bot.id, p.botId))
  if (!b) throw new Error('không tìm thấy bot của thẻ')
  const role = (u: string) => roleOf(tx, u, { spaceId: p.spaceId, botOwnerId: b.ownerId })
  const [th] = await tx.select({ userId: thread.userId, kind: thread.kind, ownerHidden: thread.ownerHidden }).from(thread).where(eq(thread.id, p.threadId))
  // Trò chuyện mật: mọi loại thẻ chỉ của người trong cuộc, kể cả khi họ đã rời space hay không bấm được. Không bao giờ sang chủ bot.
  if (th?.kind === 'sealed') {
    if (!th.userId) throw new Error('cuộc trò chuyện mật không còn người')
    return th.userId
  }
  // Chờ ngân sách: người đứng sau lượt, kể cả trong nhóm.
  if (p.card.kind === 'budget_stop') {
    const u = p.runId ? await usagePerson(tx, { botId: p.botId, runId: p.runId }) : null
    return u && await role(u) ? u : b.ownerId
  }
  if (typeof p.card.onlyUserId === 'string' && await role(p.card.onlyUserId)) return p.card.onlyUserId
  const person = th?.userId ?? null
  const isGroup = th?.kind === 'group'
  // Phòng, thread việc nền và thread giữ lại của chủ cũ: chủ bot không đọc được nên thẻ ở lại với người của thread (việc nền: kể cả khi họ đã rời space, thẻ đóng theo lượt bị dừng hoặc hết hạn).
  if (person && th?.kind === 'work') return person
  // Người đó đã rời cũng vậy: thẻ không sang chủ bot.
  if (person && (th?.kind === 'room' || th?.ownerHidden)) return person
  if (person && th?.kind === 'api' && !(await role(person))) return person
  let starter: string | null = null
  if (p.runId && isGroup) {
    const [r] = await tx.select({ startedBy: run.startedBy }).from(run).where(eq(run.id, p.runId))
    starter = r?.startedBy ?? null
  }
  const [pc] = p.card.kind === 'approval' && typeof p.card.computerId === 'string'
    ? await tx.select({ target: computer.target, owner: computerDevice.ownerUserId }).from(computer).leftJoin(computerDevice, eq(computerDevice.computerId, computer.id)).where(eq(computer.id, p.card.computerId)) : []
  if (pc?.target === 'device') {
    // Máy cá nhân: chỉ chủ máy bấm được, miễn là họ đọc được thread này.
    if (pc.owner && (isGroup || pc.owner === person) && await role(pc.owner)) return pc.owner
    return b.ownerId
  }
  const control = isGroup || !!pc || needsControl(p.card)
  for (const u of [person, starter]) {
    const r = u && await role(u)
    if (u && (r === 'control' || (r && !control))) return u
  }
  return b.ownerId
}

/**
 * Gọi trong transaction ghi tin của bot. Thẻ chờ: thêm dòng (ghi lại cùng thẻ không đổi hạn).
 * Thẻ đã có kết quả: đặt closed_at. Tin không có thẻ thuộc loại chờ: không làm gì.
 * aris_app (API) chỉ đóng được, qua `aris_close_waiting_card`; thẻ chờ chỉ do hệ thống tạo.
 */
export async function trackWaitingCard(tx: Tx, p: { message: { id: string; orgId: string; spaceId: string; threadId: string; runId: string | null }; blocks: MessageBlock[]; now?: Date }): Promise<void> {
  const cards = p.blocks.flatMap((b) => (b.type === 'card' && (WAITING_CARD_KINDS as readonly string[]).includes(String(b.card.kind)) ? [b.card] : []))
  const card = cards.find((c) => c.state === 'waiting') ?? cards[0]
  if (!card) return
  const isApp = (await tx.execute<{ u: string }>(sql`select current_user as u`)).rows[0]?.u === 'aris_app'
  const m = p.message
  if (card.state !== 'waiting') {
    if (isApp) await tx.execute(sql`select aris_close_waiting_card(${m.id})`)
    else await tx.update(waitingCard).set({ closedAt: p.now ?? new Date() }).where(and(eq(waitingCard.messageId, m.id), isNull(waitingCard.closedAt)))
    return
  }
  if (isApp) return
  // Thread nhóm không có bot_id: lấy bot từ thẻ, rồi từ lượt.
  const [th] = await tx.select({ botId: thread.botId, kind: thread.kind }).from(thread).where(eq(thread.id, m.threadId))
  const [r] = m.runId ? await tx.select({ botId: run.botId }).from(run).where(eq(run.id, m.runId)) : []
  const botId = typeof card.botId === 'string' ? card.botId : th?.botId ?? r?.botId
  if (!botId) return
  const kind = String(card.kind) as WaitingCardKind
  const now = p.now ?? new Date()
  const assigneeUserId = await assigneeOf(tx, { spaceId: m.spaceId, threadId: m.threadId, runId: m.runId, botId, card })
  const [added] = await tx.insert(waitingCard).values({
    // Thread thử của bot tự từ chối tool cần duyệt, không có người chờ để báo.
    notificationKey: th?.kind === 'test' ? null : `card:${m.runId ?? m.id}:${cardNotificationType(kind)}`,
    messageId: m.id, orgId: m.orgId, spaceId: m.spaceId, threadId: m.threadId, botId, runId: m.runId, kind, assigneeUserId,
    createdAt: now, expiresAt: kind === 'budget_stop' && typeof card.expiresAt === 'string' ? new Date(card.expiresAt) : new Date(now.getTime() + (kind === 'need' ? NEED_TTL_MS : CARD_TTL_MS)),
    remindAt: kind === 'need' ? null : new Date(now.getTime() + CARD_REMIND_MS),
  }).onConflictDoNothing().returning()
  // Ghi lại cùng thẻ (đỗ, nối lại, khởi động lại) không thêm dòng nên không báo lần hai.
  if (added) {
    await notifyCard(tx, toRow(added), false, now)
    // Thẻ chờ ngân sách không giao cho người duyệt thay.
    if (kind !== 'budget_stop' && typeof card.id === 'string') await syncDelegate(tx, { messageId: m.id, at: 'created', now, decisionId: card.id })
  }
}

/** Thẻ đang mở của một người, hạn gần nhất trước. */
export async function openCardsOf(tx: Tx, userId: string): Promise<WaitingCardRow[]> {
  const rows = await tx.select().from(waitingCard).where(and(eq(waitingCard.assigneeUserId, userId), isNull(waitingCard.closedAt))).orderBy(asc(waitingCard.expiresAt))
  return rows.map(toRow)
}

/** Nhận các thẻ đến hạn nhắc. Đồng thời nhiều nơi gọi thì mỗi dòng chỉ một nơi nhận được. */
export async function claimReminders(tx: Tx, now: Date): Promise<WaitingCardRow[]> {
  const rows = await tx.update(waitingCard).set({ remindedAt: now })
    .where(and(isNull(waitingCard.remindedAt), isNull(waitingCard.closedAt), lte(waitingCard.remindAt, now), gt(waitingCard.expiresAt, now))).returning()
  // Cùng giao dịch với việc nhận lời nhắc: runtime chết giữa chừng không làm mất người duyệt thay. Lời nhắc gửi sau sẽ tới cả họ.
  for (const r of rows) await syncDelegate(tx, { messageId: r.messageId, at: 'reminder', now })
  return rows.map(toRow)
}

/** Thẻ còn mở mà quá hạn. Việc đóng thẻ do nơi xử lý, vì thẻ nóng và thẻ đỗ đóng khác nhau. */
export async function expiredCards(tx: Tx, now: Date): Promise<WaitingCardRow[]> {
  const rows = await tx.select().from(waitingCard).where(and(isNull(waitingCard.closedAt), lte(waitingCard.expiresAt, now))).orderBy(asc(waitingCard.expiresAt))
  return rows.map(toRow)
}

/**
 * Người nhận đã rời space: chuyển thẻ mở sang chủ bot và báo chủ bot (trigger tắt thông báo của người cũ). Trừ thẻ ở thread chủ bot không đọc được (việc nền, mật, phòng, API, thread giữ lại của chủ cũ).
 * Thẻ có nêu người duyệt thì chuyển sang người được nêu còn lại, không sang chủ bot; không còn ai thì cho hết hạn ngay. Trả số thẻ đã chuyển.
 */
export async function reassignLeavers(tx: Tx): Promise<number> {
  const res = await tx.execute<{ message_id: string; owner_id: string; named: string | null; has_named: boolean; forwarded: boolean }>(sql`
    SELECT w.message_id, b.owner_id, d.approver_ids IS NOT NULL AS has_named, d.forwarded_at IS NOT NULL AS forwarded,
      (SELECT a FROM unnest(d.approver_ids) a JOIN space_member m ON m.space_id = w.space_id AND m.user_id = a LIMIT 1) AS named
    FROM waiting_card w
    JOIN bot b ON b.id = w.bot_id
    LEFT JOIN approval_decision d ON d.card_message_id = w.message_id AND d.verdict = 'ask'
    WHERE w.closed_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM space_member sm WHERE sm.space_id = w.space_id AND sm.user_id = w.assignee_user_id)
      AND NOT EXISTS (SELECT 1 FROM space s WHERE s.id = w.space_id AND s.owner_id = w.assignee_user_id)
      AND NOT EXISTS (SELECT 1 FROM thread t WHERE t.id = w.thread_id AND (t.kind IN ('work', 'sealed')
        OR (t.user_id = w.assignee_user_id AND (t.kind IN ('room', 'api') OR t.owner_hidden))))`)
  let moved = 0
  for (const r of res.rows) {
    // Thẻ chưa gửi: người của chat chưa đồng ý cho ai đọc, nên không chuyển cho người được nêu.
    const next = r.has_named ? (r.forwarded ? r.named : null) : r.owner_id
    if (!next) {
      await tx.update(waitingCard).set({ expiresAt: new Date() }).where(eq(waitingCard.messageId, r.message_id))
      continue
    }
    const [row] = await tx.select().from(waitingCard).where(eq(waitingCard.messageId, r.message_id))
    if (!row || row.assigneeUserId === next) continue
    await reassign(tx, row, next)
    moved++
  }
  return moved
}

/** Đổi người nhận: người duyệt thay của người cũ thôi nhận, tính lại theo người mới. */
async function reassign(tx: Tx, row: typeof waitingCard.$inferSelect, assigneeUserId: string): Promise<void> {
  await tx.update(waitingCard).set({ assigneeUserId }).where(eq(waitingCard.messageId, row.messageId))
  await tx.delete(waitingCardRecipient).where(and(eq(waitingCardRecipient.messageId, row.messageId), eq(waitingCardRecipient.reason, 'delegate')))
  await notifyCard(tx, toRow({ ...row, assigneeUserId }))
  await syncDelegate(tx, { messageId: row.messageId, at: 'created', now: new Date() })
}

/** Bot đổi chủ (gọi sau khi đã ghi chủ mới): tính lại người nhận của các thẻ mở đang giao cho chủ cũ. Dừng bot không đóng thẻ ở nhóm, thẻ đỗ và thẻ Cần bạn. */
export async function reassignFormerOwner(tx: Tx, master: Buffer, p: { botId: string; from: string }): Promise<void> {
  const rows = await tx.select().from(waitingCard).where(and(eq(waitingCard.botId, p.botId), eq(waitingCard.assigneeUserId, p.from), isNull(waitingCard.closedAt)))
  for (const row of rows) {
    const card = (await readMessage(tx, master, row.messageId))?.blocks.flatMap((b) => (b.type === 'card' ? [b.card] : [])).find((c) => c.state === 'waiting')
    if (!card) continue
    // Thẻ đã gửi cho người được nêu không đi theo chủ bot.
    const [named] = await tx.select({ ids: approvalDecision.approverIds, at: approvalDecision.forwardedAt }).from(approvalDecision)
      .where(and(eq(approvalDecision.cardMessageId, row.messageId), eq(approvalDecision.verdict, 'ask')))
    if (named?.at && named.ids?.includes(p.from)) continue
    const assigneeUserId = await assigneeOf(tx, { ...row, card })
    if (assigneeUserId === p.from) continue
    await reassign(tx, row, assigneeUserId)
  }
}
