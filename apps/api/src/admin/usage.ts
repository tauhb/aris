import { ORPCError } from '@orpc/server'
import { and, asc, eq, inArray, sql } from 'drizzle-orm'
import { notificationPolicyOf, schema } from '@aris/db'
import { needAdmin, type AdminCtx } from './guard.ts'
import { byName } from './members.ts'
import { moneyOf } from '../budget/routes.ts'

/** Tháng hiện tại (YYYY-MM) theo múi giờ `tz`. */
export const monthNow = (tz: string, now = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit' }).format(now).slice(0, 7)

/** Người giả cho dòng embedding Kho chạy nền (bù vector, không gắn người): hiện thành dòng riêng "Kho kiến thức (nền)", tính vào tổng token. */
export const KB_BACKGROUND_USER = 'kb:background'
export const KB_BACKGROUND_NAME = 'Kho kiến thức (nền)'

/**
 * Một công thức cho Tổng quan và Usage theo người, theo (người, bot) trong tháng `month` (NC15b: múi giờ công ty, như trần chi tiêu; [đầu tháng, đầu tháng sau)):
 * lượt là số run_id khác nhau của dòng 'turn'; token là vào + ra + đọc cache + ghi cache.
 * Người của dòng là usage_record.user_id; dữ liệu cũ chưa có user_id quy về chủ bot (bot đã xoá hẳn và không có người thì bỏ).
 * Dòng Kho (bot_id 'kb:…') không có người là việc nền: quy về KB_BACKGROUND_USER.
 */
export async function usageByPerson(sys: AdminCtx['deps']['systemDb'], orgId: string, month: string, tz: string) {
  const u = schema.usageRecord
  const start = sql`((${`${month}-01`})::date::timestamp at time zone ${tz})`
  const end = sql`(((${`${month}-01`})::date + interval '1 month')::timestamp at time zone ${tz})`
  const who = sql<string>`coalesce(${u.userId}, ${schema.bot.ownerId}, case when ${u.botId} like 'kb:%' then ${KB_BACKGROUND_USER} end)`
  return sys.select({
    userId: who, botId: u.botId,
    turns: sql`count(distinct ${u.runId}) filter (where ${u.kind} = 'turn')`.mapWith(Number),
    tokens: sql`coalesce(sum(${u.inputTokens}::bigint + ${u.outputTokens} + ${u.cacheReadTokens} + ${u.cacheWriteTokens}), 0)`.mapWith(Number),
    readChars: sql`coalesce(sum(${u.units}) filter (where ${u.kind} = 'tts_read'), 0)`.mapWith(Number),
    createChars: sql`coalesce(sum(${u.units}) filter (where ${u.kind} = 'tts_create'), 0)`.mapWith(Number),
    sttSeconds: sql`coalesce(sum(${u.units}) filter (where ${u.kind} = 'stt'), 0)`.mapWith(Number),
    costUsd: sql`coalesce(sum(${u.costUsd}), 0)`.mapWith(Number),
  }).from(u).leftJoin(schema.bot, eq(schema.bot.id, u.botId))
    .where(and(eq(u.orgId, orgId), sql`${u.createdAt} >= ${start}`, sql`${u.createdAt} < ${end}`, sql`${who} is not null`))
    .groupBy(sql`1, 2`)
}

/** Usage theo người trong một tháng (công thức ở usageByPerson). Có chi phí (USD) theo bảng giá của công ty. */
export async function adminUsage(ctx: AdminCtx, input: { month: string }) {
  needAdmin(ctx)
  const mm = Number(input.month.slice(5))
  if (mm < 1 || mm > 12) throw new ORPCError('BAD_REQUEST', { message: 'Tháng không hợp lệ' })
  const sys = ctx.deps.systemDb
  // Cùng tháng với Ngân sách và trần: theo múi giờ công ty, không theo người xem.
  const { timezone: tz } = await notificationPolicyOf(sys, ctx.orgId)
  const rows = await usageByPerson(sys, ctx.orgId, input.month, tz)
  const people = [...new Set(rows.map((r) => r.userId))]
  const botIds = [...new Set(rows.map((r) => r.botId))]
  const names = new Map((people.length ? await sys.select({ id: schema.user.id, name: schema.user.name }).from(schema.user).where(inArray(schema.user.id, people)) : []).map((p) => [p.id, p.name]))
  const bots = botIds.length ? await sys.select({ id: schema.bot.id, name: schema.bot.name, mascot: schema.bot.mascot }).from(schema.bot).where(inArray(schema.bot.id, botIds)) : []
  const depts = people.length
    ? await sys.select({ userId: schema.memberDepartment.userId, name: schema.department.name }).from(schema.memberDepartment).innerJoin(schema.department, eq(schema.department.id, schema.memberDepartment.departmentId))
      .where(and(eq(schema.memberDepartment.orgId, ctx.orgId), inArray(schema.memberDepartment.userId, people))).orderBy(asc(schema.department.name))
    : []
  const out = people.map((userId) => {
    const mine = rows.filter((r) => r.userId === userId)
    return {
      userId, name: userId === KB_BACKGROUND_USER ? KB_BACKGROUND_NAME : names.get(userId) ?? '',
      departments: depts.filter((d) => d.userId === userId).map((d) => d.name).sort((a, b) => byName({ name: a }, { name: b })),
      bots: bots.filter((b) => mine.some((m) => m.botId === b.id)).sort(byName),
      turns: mine.reduce((n, r) => n + r.turns, 0), tokens: mine.reduce((n, r) => n + r.tokens, 0),
      readChars: mine.reduce((n, r) => n + r.readChars, 0), createChars: mine.reduce((n, r) => n + r.createChars, 0), sttSeconds: mine.reduce((n, r) => n + r.sttSeconds, 0), costUsd: mine.reduce((n, r) => n + r.costUsd, 0),
    }
  }).sort((a, b) => b.tokens - a.tokens || byName(a, b))
  return {
    totals: { turns: out.reduce((n, r) => n + r.turns, 0), tokens: out.reduce((n, r) => n + r.tokens, 0), people: out.filter((r) => r.userId !== KB_BACKGROUND_USER).length, costUsd: out.reduce((n, r) => n + r.costUsd, 0) },
    rows: out,
    money: await moneyOf(sys, ctx.orgId),
  }
}
