// NC17: "Phiên mới" của chat riêng (web, /v1, Slack/Lark DM) và đồng hồ ngữ cảnh. Tách như stop.ts để /v1 và kênh dùng chung.
import { ORPCError } from '@orpc/server'
import { eq } from 'drizzle-orm'
import { gaugeOf, type ContextGauge } from '@aris/contracts'
import { DEFAULT_TIMEZONE, latestChatSession, privateSessionKey, schema, validTimezone, withTenant } from '@aris/db'
import { RuntimeError } from './runtime-client.ts'
import { ownThread, sendableBot, type UserCtx } from './send.ts'

async function threadOf(context: UserCtx, botId: string, apiThreadId: string | null) {
  return withTenant(context.deps.appDb, context.tenant, async (tx) => {
    const [b] = await tx.select().from(schema.bot).where(eq(schema.bot.id, botId))
    if (!b) throw new ORPCError('NOT_FOUND')
    let th: typeof schema.thread.$inferSelect
    if (apiThreadId) {
      const [at] = await tx.select().from(schema.thread).where(eq(schema.thread.id, apiThreadId))
      if (at?.kind !== 'api' || at.botId !== b.id || at.userId !== context.user.id) throw new ORPCError('NOT_FOUND')
      th = at
    } else th = await ownThread(tx, context, b.id)
    const s = await latestChatSession(tx, th.id)
    return { b, th, s, session: privateSessionKey(th, b) }
  })
}

export async function newSession(context: UserCtx, botId: string, apiThreadId: string | null): Promise<{ ok: true }> {
  const { b, session } = await threadOf(context, botId, apiThreadId)
  if (b.engine === 'agent') throw new ORPCError('PRECONDITION_FAILED', { message: 'Bot chạy bằng CLI chưa có phiên tách.' })
  try { await context.deps.runtime.newSession(session) } catch (e) {
    if (e instanceof RuntimeError && e.code === 'BUSY') throw new ORPCError('CONFLICT', { message: 'Bot đang chạy, đợi xong rồi mở phiên mới.' })
    throw e
  }
  return { ok: true }
}

/** Mở sẵn runner khi người này vào chat riêng. Kiểm quyền như gửi tin; runtime lỗi thì bỏ qua, lượt thật vẫn tự bật runner. */
export async function prewarm(context: UserCtx, botId: string): Promise<{ ok: true }> {
  const session = await withTenant(context.deps.appDb, context.tenant, async (tx) => {
    const b = await sendableBot(tx, context, botId)
    return b.engine === 'agent' ? null : privateSessionKey(await ownThread(tx, context, b.id), b)
  })
  if (session) await context.deps.runtime.prewarm(session).catch((e: Error) => console.warn(`[api] mở sẵn runner: ${e.name}`))
  return { ok: true }
}

export async function threadContext(context: UserCtx, botId: string, apiThreadId: string | null): Promise<{ gauge: ContextGauge | null; sessionStartedAt: string | null }> {
  const { s } = await threadOf(context, botId, apiThreadId)
  return { gauge: s ? gaugeOf(s) : null, sessionStartedAt: s ? s.startedAt.toISOString() : null }
}

/** Giờ bắt đầu phiên theo múi giờ cho trước: `HH:mm` nếu cùng ngày với `now`, không thì `dd/MM HH:mm`. */
export function fmtSessionTime(iso: string, timeZone: string, now: Date = new Date()): string {
  const parts = (d: Date) => Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone, hourCycle: 'h23', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
    .formatToParts(d).map((p) => [p.type, p.value]))
  const a = parts(new Date(iso)), b = parts(now)
  const hm = `${a.hour}:${a.minute}`
  return a.day === b.day && a.month === b.month && a.year === b.year ? hm : `${a.day}/${a.month} ${hm}`
}

/** Giờ bắt đầu phiên theo múi giờ hồ sơ của người xem (mặc định Asia/Ho_Chi_Minh). */
export async function sessionTime(iso: string, context: UserCtx): Promise<string> {
  const [prof] = await context.deps.systemDb.select({ tz: schema.userProfile.timezone }).from(schema.userProfile).where(eq(schema.userProfile.userId, context.user.id))
  return fmtSessionTime(iso, prof?.tz && validTimezone(prof.tz) ? prof.tz : DEFAULT_TIMEZONE)
}
