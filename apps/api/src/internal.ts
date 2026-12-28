// GĐ 6E1: listener nội bộ của API cho apps/channels (chế độ Thành viên Slack/Lark). Chỉ nghe 127.0.0.1, xác thực bằng header x-aris-internal.
import { createHash, timingSafeEqual } from 'node:crypto'
import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { ORPCError } from '@orpc/server'
import { and, eq, isNull } from 'drizzle-orm'
import { isMemberKind } from '@aris/contracts/channels'
import { ensureRoomThread, schema } from '@aris/db'
import type { AppDeps } from './app.ts'
import { answerApproval, answerHuman } from './approvals.ts'
import { fmtK } from '@aris/contracts'
import { newSession, sessionTime, threadContext } from './new-session.ts'
import { sendMessage } from './send.ts'

const h = (s: string) => createHash('sha256').update(s).digest()
/** So thời gian hằng: băm hai phía về cùng độ dài trước khi so. */
const safeEqual = (a: string, b: string) => timingSafeEqual(h(a), h(b))
class Bad extends Error { constructor(public code: string, public status: 400 | 404) { super(code) } }
const str = (b: Record<string, unknown>, k: string, max = 20_000) => {
  const v = b[k]
  if (typeof v !== 'string' || !v || v.length > max) throw new Bad('BAD_REQUEST', 400)
  return v
}

/** Giới hạn thân request nội bộ (chữ tối đa 20.000 ký tự + phần còn lại). */
export const INTERNAL_BODY_MAX = 128 * 1024

/**
 * Kênh Slack/Lark ở chế độ Thành viên, đang nối; tài khoản Slack/Lark `externalUserId` đã gắn đúng với `userId` trên kênh này (channel_member_link);
 * người đó còn ở space của kênh và ở công ty (kiểm lại mỗi tin, không tin link cũ). Không thì NOT_FOUND / NOT_MEMBER.
 * Ngữ cảnh trả về là của chính người nhắn: mọi truy vấn sau đó chạy bằng RLS của người đó, không bao giờ bằng người nối.
 */
async function memberCtx(deps: AppDeps, channelId: string, externalUserId: string, userId: string) {
  const C = schema.channel, L = schema.channelMemberLink
  const [ch] = await deps.systemDb.select({ id: C.id, kind: C.kind, audience: C.audience, status: C.status, spaceId: C.spaceId, orgId: C.orgId, defaultBotId: C.defaultBotId })
    .from(C).where(eq(C.id, channelId))
  if (!ch || !isMemberKind(ch.kind) || ch.audience !== 'member' || ch.status !== 'connected') throw new Bad('NOT_FOUND', 404)
  const [link] = await deps.systemDb.select({ userId: L.userId }).from(L).where(and(eq(L.channelId, ch.id), eq(L.externalUserId, externalUserId), eq(L.userId, userId)))
  const [sm] = await deps.systemDb.select({ userId: schema.spaceMember.userId }).from(schema.spaceMember).where(and(eq(schema.spaceMember.spaceId, ch.spaceId), eq(schema.spaceMember.userId, userId)))
  const [om] = await deps.systemDb.select({ role: schema.member.role }).from(schema.member).where(and(eq(schema.member.organizationId, ch.orgId), eq(schema.member.userId, userId)))
  if (!link || !sm || !om) throw new Bad('NOT_MEMBER', 400)
  return { ch, ctx: { deps, tenant: { userId, orgId: ch.orgId }, user: { id: userId }, orgId: ch.orgId, role: om.role as 'owner' | 'admin' | 'member' } }
}

/** Dấu "đã dùng" ghi vào external_id của ghi chú chuyển lượt (Task 6B) khi API nhận passId. */
const PASS_USED = 'pass-used'

/** Bot phải ở space của kênh (bot mặc định có thể đã chuyển space; botId của thẻ do apps/channels gửi). */
async function botInSpace(deps: AppDeps, botId: string, spaceId: string): Promise<boolean> {
  const [b] = await deps.systemDb.select({ spaceId: schema.bot.spaceId }).from(schema.bot).where(eq(schema.bot.id, botId))
  return b?.spaceId === spaceId
}

/** Route nội bộ cho apps/channels. userId do apps/channels khớp email trong space của kênh; ở đây kiểm lại quyền bằng RLS của chính người đó. */
export function internalApp(deps: AppDeps, o: { secret: string }): Hono {
  if (o.secret.length < 32) throw new Error('ARIS_INTERNAL_SECRET cần ít nhất 32 ký tự')
  const app = new Hono()
  app.get('/health', (c) => c.json({ ok: true }))
  app.use('/internal/*', async (c, next) => {
    if (!safeEqual(c.req.header('x-aris-internal') ?? '', o.secret)) return c.json({ code: 'FORBIDDEN' }, 403)
    await next()
  })
  app.use('/internal/*', bodyLimit({ maxSize: INTERNAL_BODY_MAX, onError: (c) => c.json({ code: 'BAD_REQUEST' }, 413) }))
  const wrap = (fn: (b: Record<string, unknown>) => Promise<unknown>) => async (c: Context) => {
    try {
      const b = await c.req.json().catch(() => null)
      if (!b || typeof b !== 'object' || Array.isArray(b)) throw new Bad('BAD_REQUEST', 400)
      return c.json((await fn(b as Record<string, unknown>)) ?? { ok: true })
    } catch (e) {
      if (e instanceof Bad) return c.json({ code: e.code }, e.status)
      // Bot lưu trữ, bot CLI, hết model, không thấy bot (RLS): lượt không chạy được với bot này.
      // Bot CLI đang chạy lượt của chỗ khác (CONFLICT): bận, thử lại sau.
      if (e instanceof ORPCError) return c.json({ code: e.code === 'PRECONDITION_FAILED' || e.code === 'NOT_FOUND' ? 'NO_BOT' : e.code === 'FORBIDDEN' ? 'NOT_MEMBER' : e.code === 'CONFLICT' ? 'BUSY' : 'BAD_REQUEST', message: e.message }, e.code === 'CONFLICT' ? 409 : 400)
      console.error(`[api] route nội bộ lỗi: ${(e as Error).name}`)
      return c.json({ code: 'INTERNAL' }, 500)
    }
  }
  // NC17: /moi, /phien trong tin nhắn riêng Slack/Lark. Trả câu cố định để apps/channels gửi lại người nhắn.
  app.post('/internal/member/session', wrap(async (b) => {
    const { ch, ctx } = await memberCtx(deps, str(b, 'channelId', 64), str(b, 'externalUserId', 128), str(b, 'userId', 64))
    if (!ch.defaultBotId || !(await botInSpace(deps, ch.defaultBotId, ch.spaceId))) throw new Bad('NO_BOT', 400)
    const op = str(b, 'op', 8)
    if (op === 'new') {
      try { await newSession(ctx, ch.defaultBotId, null); return { text: 'Đã sang phiên mới.' } } catch (e) {
        if (e instanceof ORPCError && e.code === 'CONFLICT') return { text: 'Bot đang chạy, nhắn /moi lại sau khi xong.' }
        throw e
      }
    }
    if (op === 'status') {
      const c = await threadContext(ctx, ch.defaultBotId, null)
      if (!c.gauge) return { text: 'Phiên này chưa có lượt nào.' }
      const pct = Math.round((c.gauge.usedTokens / c.gauge.window) * 100)
      return { text: `Phiên bắt đầu ${await sessionTime(c.gauge.sessionStartedAt, ctx)}, đã dùng ${pct}% ngữ cảnh (${fmtK(c.gauge.usedTokens)}/${fmtK(c.gauge.window)}).` }
    }
    throw new Bad('BAD_REQUEST', 400)
  }))
  app.post('/internal/member/message', wrap(async (b) => {
    const via = str(b, 'via', 16)
    if (!isMemberKind(via)) throw new Bad('BAD_REQUEST', 400)
    const text = str(b, 'text'), clientNonce = str(b, 'clientNonce', 64)
    const externalUserId = str(b, 'externalUserId', 128), channelThreadId = str(b, 'channelThreadId', 64)
    const { ch, ctx } = await memberCtx(deps, str(b, 'channelId', 64), externalUserId, str(b, 'userId', 64))
    if (via !== ch.kind) throw new Bad('BAD_REQUEST', 400)
    // GĐ 6E3: lượt phòng — chỉ chủ phòng của đúng phòng Thành viên, kênh này là bot chính, hội thoại nhóm thuộc phòng và kênh này.
    // Lượt chạy bằng quyền chủ phòng (RLS của người đó): không tin tham số của apps/channels, đối chiếu DB.
    // Task 6B — lượt của bot được chuyển (`passId`): kênh không cần là bot chính, nhưng phải có ghi chú chuyển lượt (tin hệ thống của phòng, đích = kênh này).
    const passId = b.passId !== undefined ? str(b, 'passId', 64) : undefined
    if (passId !== undefined && b.roomId === undefined) throw new Bad('BAD_REQUEST', 400)
    if (b.roomId !== undefined) {
      const roomId = str(b, 'roomId', 64), Rm = schema.channelRoom, Th = schema.channelThread, Ms = schema.channelMessage
      const [rm] = await deps.systemDb.select({ audience: Rm.audience, ownerId: Rm.ownerId, accepted: Rm.ownerAcceptedAt, primary: Rm.primaryChannelId, orgId: Rm.orgId, spaceId: Rm.spaceId }).from(Rm).where(eq(Rm.id, roomId))
      const [gt] = await deps.systemDb.select({ id: Th.id }).from(Th).where(and(eq(Th.id, channelThreadId), eq(Th.roomId, roomId), eq(Th.channelId, ch.id), eq(Th.kind, 'group')))
      const [note] = passId ? await deps.systemDb.select({ id: Ms.id }).from(Ms)
        .where(and(eq(Ms.id, passId), eq(Ms.roomId, roomId), eq(Ms.targetChannelId, ch.id), eq(Ms.sender, 'system'), eq(Ms.direction, 'out'), isNull(Ms.externalId))) : []
      const placeOk = passId ? !!note : rm?.primary === ch.id
      if (!rm || rm.audience !== 'member' || rm.ownerId !== ctx.user.id || !placeOk || rm.orgId !== ch.orgId || rm.spaceId !== ch.spaceId || !gt) throw new Bad('NOT_FOUND', 404)
      // Chủ phòng chưa tự nhận: không chạy lượt phòng (nhắc tên vẫn chạy như 6E1, không qua nhánh này).
      if (!rm.accepted) throw new Bad('NOT_ACCEPTED', 400)
    }
    if (!ch.defaultBotId || !(await botInSpace(deps, ch.defaultBotId, ch.spaceId))) throw new Bad('NO_BOT', 400)
    // Thread phòng riêng (kind 'room', của chủ phòng với bot của kênh này: bot chính, hay bot được chuyển lượt), không phải thread chat riêng của chủ phòng.
    let roomThreadId: string | undefined
    if (b.roomId !== undefined) {
      const rt = await deps.systemDb.transaction((tx) => ensureRoomThread(tx, b.roomId as string, passId ? ch.defaultBotId! : undefined))
      if (!rt || rt.botId !== ch.defaultBotId || rt.userId !== ctx.user.id) throw new Bad('NOT_FOUND', 404)
      roomThreadId = rt.id
    }
    // passId dùng một lần: nhận nguyên tử ghi chú chuyển lượt (external_id của ghi chú hệ thống không dùng vào việc khác); lần hai → NOT_FOUND.
    // Gửi lượt lỗi thì trả lại để apps/channels thử lại được.
    const Ms = schema.channelMessage
    if (passId) {
      const [claimed] = await deps.systemDb.update(Ms).set({ externalId: PASS_USED }).where(and(eq(Ms.id, passId), isNull(Ms.externalId))).returning({ id: Ms.id })
      if (!claimed) throw new Bad('NOT_FOUND', 404)
    }
    // Hội thoại kênh nơi tin tới: chỉ lái lượt đang chạy từ đúng kênh + tài khoản + hội thoại này (send.ts canSteer).
    const r = await sendMessage(ctx, { botId: ch.defaultBotId, text, clientNonce, via, member: { channelId: ch.id, externalUserId, channelThreadId }, ...(roomThreadId ? { roomThreadId } : {}) })
      .catch(async (e: unknown) => {
        if (passId) await deps.systemDb.update(Ms).set({ externalId: null }).where(and(eq(Ms.id, passId), eq(Ms.externalId, PASS_USED))).catch(() => {})
        throw e
      })
    // Trùng clientNonce mà tin cũ không gắn lượt: chỉ trả cờ duplicate, không trả runId rỗng.
    return { threadId: r.threadId, ...(r.runId ? { runId: r.runId } : {}), messageId: r.messageId, eventSeq: r.eventSeq, botId: ch.defaultBotId, duplicate: r.duplicate }
  }))
  app.post('/internal/member/answer', wrap(async (b) => {
    const { ch, ctx } = await memberCtx(deps, str(b, 'channelId', 64), str(b, 'externalUserId', 128), str(b, 'userId', 64))
    const botId = str(b, 'botId', 64), cardId = str(b, 'cardId', 64), runId = str(b, 'runId', 64)
    // Thẻ phải thuộc một lượt chạy từ kênh này của chính người này với đúng bot đó.
    const R = schema.channelMemberRun
    const [run] = await deps.systemDb.select({ runId: R.runId }).from(R)
      .where(and(eq(R.runId, runId), eq(R.channelId, ch.id), eq(R.userId, ctx.user.id), eq(R.botId, botId)))
    if (!run || !(await botInSpace(deps, botId, ch.spaceId))) throw new Bad('NOT_FOUND', 404)
    // personOnly: runtime chỉ nhận người của thread nơi thẻ hiện, không có đường chủ bot/quản trị duyệt thay qua kênh.
    if (b.kind === 'approval') {
      const decision = str(b, 'decision', 8)
      if (decision !== 'once' && decision !== 'deny') throw new Bad('BAD_REQUEST', 400)
      await answerApproval(ctx, { botId, cardId, decision }, { personOnly: true })
    } else if (b.kind === 'ask') await answerHuman(ctx, { botId, cardId, answer: str(b, 'answer', 2000) }, { personOnly: true })
    else throw new Bad('BAD_REQUEST', 400)
  }))
  return app
}
