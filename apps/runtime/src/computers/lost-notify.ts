// GĐ 1 §7: máy do Aris cấp mất kết nối quá 2 phút thì báo, nối lại thì đóng. Tính từ DB nên sống qua restart; máy cá nhân không bao giờ báo.
import { and, eq, isNotNull, isNull, ne, sql } from 'drizzle-orm'
import { NOTIFY_EVENT, notifyIn, schema, type Db } from '@aris/db'

export const LOST_NOTIFY_MS = 2 * 60_000

const keyOf = (computerId: string) => `computer:${computerId}:lost`

export async function sweepLostComputers(db: Db, now = new Date()): Promise<void> {
  const c = schema.computer, n = schema.notification
  // `starting` và `error` vẫn là đang mất: bot gọi máy, bật lại chưa xong hoặc không được (stoppedReason chỉ xoá khi máy chạy lại).
  const lost = await db.select({ id: c.id, orgId: c.orgId, botId: c.botId, lostAt: c.lostAt, space: schema.space.name, spaceOwner: schema.space.ownerId, bot: schema.bot.name, botOwner: schema.bot.ownerId })
    .from(c).innerJoin(schema.space, eq(schema.space.id, c.spaceId)).leftJoin(schema.bot, eq(schema.bot.id, c.botId))
    .where(and(eq(c.target, 'sandbox'), ne(c.state, 'running'), eq(c.stoppedReason, 'lost'), isNotNull(c.lostAt), isNull(schema.bot.archivedAt), isNull(schema.bot.deletedAt)))
  // Máy dùng chung không thuộc bot nào: báo chủ space.
  const due = lost.map((x) => ({ ...x, key: keyOf(x.id), userId: x.botId ? x.botOwner! : x.spaceOwner }))
  // Đóng trước, theo từng người: máy đã trở lại hay bị xoá, bot đã lưu trữ, bot đã sang chủ khác.
  const keep = new Set(due.map((x) => `${x.userId} ${x.key}`))
  const open = await db.select({ id: n.id, userId: n.userId, key: n.dedupeKey }).from(n).where(and(eq(n.type, 'computer.lost'), isNull(n.resolvedAt)))
  for (const o of open) {
    if (keep.has(`${o.userId} ${o.key}`)) continue
    await db.update(n).set({ resolvedAt: now }).where(and(eq(n.id, o.id), isNull(n.resolvedAt)))
    await db.execute(sql`select pg_notify('aris_events', ${NOTIFY_EVENT(o.userId)})`)
  }
  for (const x of due) {
    if (now.getTime() - x.lostAt!.getTime() < LOST_NOTIFY_MS) continue
    try {
      await db.transaction((tx) => notifyIn(tx, {
        orgId: x.orgId, userIds: [x.userId], type: 'computer.lost', now,
        title: x.botId ? `Máy của bot ${x.bot} mất kết nối` : `Máy chung của ${x.space} mất kết nối`,
        body: x.space, link: x.botId ? `/app/${x.botId}` : undefined, dedupeKey: x.key,
      }))
    } catch (e) { console.error(`báo máy mất kết nối ${x.id}:`, (e as Error).message) }
  }
}
