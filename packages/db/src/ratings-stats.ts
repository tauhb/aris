// NC20: thống kê đánh giá, danh sách đánh giá và nhãn "Cần xem" của bot.
import { and, desc, eq, gte, inArray, isNull, lt, or, sql, type SQL } from 'drizzle-orm'
import type { NeedsReview as NeedsReviewZ, RatingFilter as RatingFilterZ, RatingRow as RatingRowZ, RatingSummary as RatingSummaryZ } from '@aris/contracts'
import { bot, botGroup, botRating, botTestCase, channel, channelContact, channelMessage, message, thread } from './schema/app.ts'
import { user } from './schema/auth.ts'
import { open } from './crypto.ts'
import { spaceKeyOf } from './memory.ts'
import { decodeMessageRows } from './messages.ts'
import { REPORT_THREAD_KINDS } from './threads.ts'
import { HIDDEN_RATING_TEXT, ratingAad, ratingHiddenSql, textOfBlocks } from './ratings.ts'
import type { DbLike } from './bot-versions.ts'

type NeedsReview = typeof NeedsReviewZ._output
type RatingFilter = typeof RatingFilterZ._output
type RatingRow = typeof RatingRowZ._output
type RatingSummary = typeof RatingSummaryZ._output
const DAY = 86_400_000
/** Lượt lỗi: lượt chạy thật bị lỗi, trừ dừng vì chạm trần chi phí, lượt thử, và lượt ở thread không được đếm (trò chuyện mật). */
const FAILED = sql`r.status = 'failed' and coalesce(r.end_reason, '') <> 'budget_exceeded' and r.trigger <> 'test'
  and exists (select 1 from thread ft where ft.id = r.thread_id and ft.kind in (${sql.join(REPORT_THREAD_KINDS.map((k) => sql`${k}`), sql`, `)}))`
const arr = (ids: string[]) => sql`array[${sql.join(ids.map((i) => sql`${i}`), sql`, `)}]::text[]`
const rowsOf = <T>(res: unknown) => (res as { rows: T[] }).rows

/** Bot cần xem: có 👎 hoặc lượt lỗi sau mốc (phiên bản mới nhất không phải drift, lần bấm "Đã xem", hoặc 30 ngày trước). Chỉ trả bot có ít nhất một trong hai. `since` là mốc; `version` là số bản thật đã đặt mốc (null khi mốc là Đã xem hay sàn 30 ngày). */
export async function needsReviewFor(db: DbLike, botIds: string[], now = new Date()): Promise<Map<string, NeedsReview>> {
  const out = new Map<string, NeedsReview>()
  if (!botIds.length) return out
  const floor = new Date(now.getTime() - 30 * DAY).toISOString()
  const res = await db.execute(sql`
    with mark as (
      select b.id, lv.created_at as v_at, lv.version as v_no,
        greatest(coalesce(lv.created_at, '-infinity'::timestamptz), coalesce(b.review_cleared_at, '-infinity'::timestamptz), ${floor}::timestamptz) as at
      from bot b
      left join lateral (select v.created_at, v.version from bot_version v where v.bot_id = b.id and v.source <> 'drift' order by v.created_at desc, v.version desc limit 1) lv on true
      where b.id = any(${arr(botIds)}) and b.archived_at is null
    )
    select m.id, m.at as since, case when m.v_at is not null and m.v_at = m.at then m.v_no else null end as version,
      (select count(*)::int from bot_rating br where br.bot_id = m.id and br.value = -1 and br.created_at > m.at) as down,
      (select count(*)::int from run r where r.bot_id = m.id and ${FAILED} and r.created_at > m.at) as failed
    from mark m`)
  for (const r of rowsOf<{ id: string; down: number; failed: number; since: string | Date; version: number | null }>(res)) {
    if (r.down + r.failed > 0) out.set(r.id, { down: r.down, failed: r.failed, since: new Date(r.since), version: r.version })
  }
  return out
}

/** Bấm "Đã xem": đẩy mốc nhãn "Cần xem" tới `at`. */
export async function clearReview(db: DbLike, botId: string, at = new Date()): Promise<void> {
  await db.update(bot).set({ reviewClearedAt: at }).where(eq(bot.id, botId))
}

export async function ratingSummary(db: DbLike, p: { orgId: string; botIds?: string[]; days: 7 | 30 | 90; tz: string; now?: Date }): Promise<RatingSummary> {
  const now = p.now ?? new Date()
  const from = new Date(now.getTime() - p.days * DAY).toISOString()
  // Không truyền `now` thì dùng now() của Postgres: đồng hồ Node lệch vài ms sẽ làm mất đánh giá vừa tạo.
  const to = p.now ? sql`${now.toISOString()}::timestamptz` : sql`now()`
  const scope = (col: string) => (p.botIds ? sql`and ${sql.raw(col)} = any(${arr(p.botIds)})` : sql``)
  const [tot, days, bots, surf, failed, orgBots] = await Promise.all([
    db.execute(sql`select count(*)::int total, count(*) filter (where value = 1)::int up, count(*) filter (where value = -1)::int down, count(*) filter (where comment is not null)::int with_comment
      from bot_rating br where br.org_id = ${p.orgId} and br.created_at >= ${from}::timestamptz and br.created_at <= ${to} ${scope('br.bot_id')}`),
    db.execute(sql`select to_char(d, 'YYYY-MM-DD') as "day", coalesce(x.up, 0)::int up, coalesce(x.down, 0)::int down
      from generate_series((${from}::timestamptz at time zone ${p.tz})::date, (${to} at time zone ${p.tz})::date, interval '1 day') d
      left join (select (br.created_at at time zone ${p.tz})::date as "day", count(*) filter (where value = 1) as up, count(*) filter (where value = -1) as down
        from bot_rating br where br.org_id = ${p.orgId} and br.created_at >= ${from}::timestamptz and br.created_at <= ${to} ${scope('br.bot_id')} group by 1) x on x.day = d::date
      order by d`),
    db.execute(sql`select b.id, b.name, coalesce(x.up, 0)::int up, coalesce(x.down, 0)::int down, coalesce(f.n, 0)::int failed
      from bot b
      left join (select bot_id, count(*) filter (where value = 1) up, count(*) filter (where value = -1) down from bot_rating br
        where br.org_id = ${p.orgId} and br.created_at >= ${from}::timestamptz and br.created_at <= ${to} group by 1) x on x.bot_id = b.id
      left join (select bot_id, count(*) n from run r where r.org_id = ${p.orgId} and ${FAILED} and r.created_at >= ${from}::timestamptz and r.created_at <= ${to} group by 1) f on f.bot_id = b.id
      where b.org_id = ${p.orgId} ${scope('b.id')} and (x.bot_id is not null or f.bot_id is not null) order by b.name, b.id`),
    db.execute(sql`select surface, count(*) filter (where value = 1)::int up, count(*) filter (where value = -1)::int down from bot_rating br
      where br.org_id = ${p.orgId} and br.created_at >= ${from}::timestamptz and br.created_at <= ${to} ${scope('br.bot_id')} group by surface order by surface`),
    db.execute(sql`select count(*)::int n from run r where r.org_id = ${p.orgId} and ${FAILED} and r.created_at >= ${from}::timestamptz and r.created_at <= ${to} ${scope('r.bot_id')}`),
    p.botIds ? Promise.resolve(null) : db.select({ id: bot.id }).from(bot).where(and(eq(bot.orgId, p.orgId), isNull(bot.archivedAt))),
  ])
  const t = rowsOf<{ total: number; up: number; down: number; with_comment: number }>(tot)[0]!
  const botRows = rowsOf<{ id: string; name: string; up: number; down: number; failed: number }>(bots)
  const review = await needsReviewFor(db, p.botIds ?? orgBots!.map((b) => b.id), now)
  return {
    total: t.total, up: t.up, down: t.down, withComment: t.with_comment,
    satisfaction: t.up + t.down === 0 ? null : t.up / (t.up + t.down),
    failed: rowsOf<{ n: number }>(failed)[0]!.n,
    byDay: rowsOf<{ day: string; up: number; down: number }>(days),
    byBot: botRows.map((b) => ({ botId: b.id, name: b.name, up: b.up, down: b.down, failed: b.failed, needsReview: review.has(b.id) })),
    bySurface: rowsOf<{ surface: RatingRow['surface']; up: number; down: number }>(surf),
    needsReviewBots: review.size,
  }
}

/** Danh sách đánh giá mới nhất trước; con trỏ `<iso>|<id>`. Đánh giá ở chat riêng của chủ cũ vẫn có dòng (khớp số đếm) nhưng che nhận xét, câu trả lời và liên kết. */
export async function listRatings(db: DbLike, master: Buffer, p: { orgId: string; botIds?: string[]; filter: RatingFilter; cursor?: string | null; limit?: number; now?: Date }): Promise<{ rows: RatingRow[]; next: string | null }> {
  const limit = Math.min(Math.max(p.limit ?? 20, 1), 50)
  const now = p.now ?? new Date()
  const f = p.filter
  const conds: SQL[] = [eq(botRating.orgId, p.orgId), gte(botRating.createdAt, new Date(now.getTime() - f.days * DAY))]
  if (p.botIds) conds.push(inArray(botRating.botId, p.botIds))
  if (f.botId) conds.push(eq(botRating.botId, f.botId))
  if (f.value) conds.push(eq(botRating.value, f.value))
  if (f.withComment) conds.push(sql`${botRating.comment} is not null`)
  if (f.surface) conds.push(eq(botRating.surface, f.surface))
  if (p.cursor) {
    // Con trỏ giữ nguyên chuỗi created_at của Postgres (có micro giây); Date của JS chỉ có mili giây nên sẽ bỏ sót dòng.
    const i = p.cursor.indexOf('|')
    const at = p.cursor.slice(0, i); const id = p.cursor.slice(i + 1)
    if (i > 0 && id) conds.push(sql`(${botRating.createdAt} < ${at}::timestamptz or (${botRating.createdAt} = ${at}::timestamptz and ${botRating.id} < ${id}))`)
  }
  const found = await db.select({ r: botRating, cur: sql<string>`${botRating.createdAt}::text`, botName: bot.name, testCaseId: botTestCase.id, hidden: ratingHiddenSql }).from(botRating)
    .innerJoin(bot, eq(bot.id, botRating.botId)).leftJoin(botTestCase, eq(botTestCase.ratingId, botRating.id))
    .where(and(...conds)).orderBy(desc(botRating.createdAt), desc(botRating.id)).limit(limit + 1)
  const page = found.slice(0, limit)
  const last = page[page.length - 1]
  const next = found.length > limit && last ? `${last.cur}|${last.r.id}` : null

  // Khoá space, nội dung tin, người chấm và liên kết gom theo lô.
  const keys = new Map<string, Buffer>()
  const keyOf = async (spaceId: string) => { let k = keys.get(spaceId); if (!k) { k = await spaceKeyOf(db, master, spaceId); keys.set(spaceId, k) } return k }
  const mIds = page.flatMap((x) => (x.r.messageId ? [x.r.messageId] : []))
  const cIds = page.flatMap((x) => (x.r.channelMessageId ? [x.r.channelMessageId] : []))
  const msgs = mIds.length ? await db.select({ m: message, kind: thread.kind, userId: thread.userId }).from(message).innerJoin(thread, eq(thread.id, message.threadId)).where(inArray(message.id, mIds)) : []
  const cmsgs = cIds.length ? await db.select({ id: channelMessage.id, threadId: channelMessage.threadId, text: channelMessage.text, spaceId: channel.spaceId }).from(channelMessage).innerJoin(channel, eq(channel.id, channelMessage.channelId)).where(inArray(channelMessage.id, cIds)) : []
  const answers = new Map<string, string>()
  const bySpace = new Map<string, Array<typeof message.$inferSelect>>()
  for (const x of msgs) bySpace.set(x.m.spaceId, [...(bySpace.get(x.m.spaceId) ?? []), x.m])
  for (const [spaceId, rows] of bySpace) for (const d of await decodeMessageRows(db as never, master, spaceId, rows)) answers.set(d.id, textOfBlocks(d.blocks))
  for (const c of cmsgs) answers.set(c.id, c.text ? open(await keyOf(c.spaceId), c.text, `channel_message:${c.id}`) : '')
  const threadOf = new Map(msgs.map((x) => [x.m.id, x]))
  const groups = msgs.length ? await db.select({ id: botGroup.id, threadId: botGroup.threadId }).from(botGroup).where(inArray(botGroup.threadId, [...new Set(msgs.map((x) => x.m.threadId))])) : []
  const groupOf = new Map(groups.map((g) => [g.threadId, g.id]))
  const cthread = new Map(cmsgs.map((c) => [c.id, c.threadId]))
  const userIds = [...new Set(page.flatMap((x) => (x.r.rater.startsWith('user:') ? [x.r.rater.slice(5)] : [])))]
  const contactIds = [...new Set(page.flatMap((x) => (x.r.rater.startsWith('contact:') ? [x.r.rater.slice(8)] : [])))]
  const users = new Map((userIds.length ? await db.select({ id: user.id, name: user.name }).from(user).where(inArray(user.id, userIds)) : []).map((u) => [u.id, u.name]))
  const contacts = new Map((contactIds.length ? await db.select({ id: channelContact.id, name: channelContact.displayName }).from(channelContact).where(inArray(channelContact.id, contactIds)) : []).map((c) => [c.id, c.name]))

  const rows: RatingRow[] = []
  for (const x of page) {
    const r = x.r
    const key = await keyOf(r.spaceId)
    const rater: RatingRow['rater'] = r.rater.startsWith('user:') ? { kind: 'user', name: users.get(r.rater.slice(5)) ?? '' }
      : r.rater.startsWith('contact:') ? { kind: 'contact', name: contacts.get(r.rater.slice(8)) || 'Khách' } : { kind: 'visitor', name: 'Khách website' }
    let link: RatingRow['link'] = null
    if (r.messageId && !x.hidden) {
      const t = threadOf.get(r.messageId)
      // Tin mật không chấm được; dòng lọt vào cũng không đưa liên kết tới cuộc mật.
      if (t && !t.m.sealed) {
        const gid = t.kind === 'group' ? groupOf.get(t.m.threadId) : undefined
        link = t.kind === 'group' ? (gid ? { kind: 'group', groupId: gid } : null) : { kind: 'thread', botId: r.botId, userId: t.userId }
      }
    } else if (r.channelMessageId && cthread.has(r.channelMessageId)) link = { kind: 'channel', channelThreadId: cthread.get(r.channelMessageId)! }
    rows.push({
      id: r.id, botId: r.botId, botName: x.botName, value: r.value as 1 | -1, comment: r.comment === null || x.hidden ? null : open(key, r.comment, ratingAad(r.id, r.spaceId)),
      surface: r.surface as RatingRow['surface'], createdAt: r.createdAt, rater, answer: x.hidden ? HIDDEN_RATING_TEXT : (answers.get(r.messageId ?? r.channelMessageId!) ?? '').slice(0, 200), link, testCaseId: x.testCaseId,
    })
  }
  return { rows, next }
}
