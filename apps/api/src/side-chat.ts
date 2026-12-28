// NC23b: hỏi ngang. Chỉ trong chat riêng của chính người gọi với bot; kết quả do runtime ghi qua DB.
import { ORPCError } from '@orpc/server'
import { and, eq, sql } from 'drizzle-orm'
import { SIDE_ERRORS, SIDE_QUESTION_MAX, SIDE_TITLE_CHARS, type SideChat } from '@aris/contracts'
import { addSideEntry, createSideChat, deleteSideChat, listSideChats, privateSessionKey, schema, setSideAnswer, sidePairs, SideBusyError, withTenant, type Tx } from '@aris/db'
import { ownThread, type UserCtx } from './send.ts'
import type { AppDeps } from './app.ts'
import type { Tenant } from '@aris/db'

type StreamCtx = { deps: AppDeps; headers: Headers; orgId: string; tenant: Tenant; user: { id: string } }

/** Bot + thread riêng của người gọi; nhóm, bot CLI, bot lưu trữ bị chặn. */
const notifyChat = (tx: Tx, chatId: string) => tx.execute(sql`select pg_notify('aris_events', ${`side:${chatId}`})`)

async function privateOf(tx: Tx, context: UserCtx, botId: string) {
  const [b] = await tx.select().from(schema.bot).where(eq(schema.bot.id, botId))
  if (!b) {
    const [g] = await tx.select({ id: schema.botGroup.id }).from(schema.botGroup).where(eq(schema.botGroup.id, botId))
    if (g) throw new ORPCError('FORBIDDEN', { message: SIDE_ERRORS.group })
    throw new ORPCError('NOT_FOUND')
  }
  if (b.archivedAt) throw new ORPCError('PRECONDITION_FAILED', { message: 'Bot đang lưu trữ, khôi phục trong Cài đặt → Đã lưu trữ.' })
  if (b.engine === 'agent') throw new ORPCError('FORBIDDEN', { message: SIDE_ERRORS.cli })
  const th = await ownThread(tx, context, b.id)
  if (th.kind !== 'bot' || th.userId !== context.user.id) throw new ORPCError('FORBIDDEN', { message: SIDE_ERRORS.group })
  return { b, th }
}

export const sideList = (context: UserCtx, input: { botId: string }): Promise<SideChat[]> =>
  withTenant(context.deps.appDb, context.tenant, async (tx) => {
    const { th } = await privateOf(tx, context, input.botId)
    return listSideChats(tx, context.deps.env.masterKey, { threadId: th.id, userId: context.user.id })
  })

export async function sideAsk(context: UserCtx, input: { botId: string; chatId?: string; question: string }): Promise<{ chatId: string; entryId: string }> {
  const question = input.question.trim()
  if (!question) throw new ORPCError('BAD_REQUEST', { message: 'Viết câu hỏi' })
  if (question.length > SIDE_QUESTION_MAX) throw new ORPCError('BAD_REQUEST', { message: `Câu hỏi dài quá ${SIDE_QUESTION_MAX} ký tự` })
  const master = context.deps.env.masterKey
  const r = await withTenant(context.deps.appDb, context.tenant, async (tx) => {
    const { b, th } = await privateOf(tx, context, input.botId)
    let chatId = input.chatId
    if (chatId) {
      const [c] = await tx.select({ id: schema.sideChat.id }).from(schema.sideChat).where(and(eq(schema.sideChat.id, chatId), eq(schema.sideChat.threadId, th.id), eq(schema.sideChat.userId, context.user.id)))
      if (!c) throw new ORPCError('NOT_FOUND')
    } else {
      const title = [...question.normalize('NFC')].slice(0, SIDE_TITLE_CHARS).join('').trim()
      chatId = await createSideChat(tx, master, { orgId: b.orgId, spaceId: b.spaceId, threadId: th.id, userId: context.user.id, title })
    }
    const entry = await addSideEntry(tx, master, { chatId, question }).catch((e) => { throw e instanceof SideBusyError ? new ORPCError('CONFLICT', { message: SIDE_ERRORS.busy }) : e })
    const pairs = await sidePairs(tx, master, chatId, entry.id)
    await notifyChat(tx, chatId)
    return { b, th, chatId, entryId: entry.id, pairs }
  })
  try {
    await context.deps.runtime.sideAsk(privateSessionKey(r.th, r.b), { entryId: r.entryId, chatId: r.chatId, question, pairs: r.pairs, userId: context.user.id })
  } catch (e) {
    // Mục không được kẹt 'answering' (cuộc sẽ BUSY mãi).
    await withTenant(context.deps.appDb, context.tenant, async (tx) => {
      await setSideAnswer(tx, master, { entryId: r.entryId, answer: '', status: 'failed', error: 'Không kết nối được bot' })
      await notifyChat(tx, r.chatId)
    }).catch(() => {})
    throw new ORPCError('SERVICE_UNAVAILABLE', { message: 'Không kết nối được bot' })
  }
  return { chatId: r.chatId, entryId: r.entryId }
}

export async function sideCancel(context: UserCtx, entryId: string): Promise<{ ok: true }> {
  const [e] = await withTenant(context.deps.appDb, context.tenant, (tx) =>
    tx.select({ id: schema.sideEntry.id }).from(schema.sideEntry).where(and(eq(schema.sideEntry.id, entryId), eq(schema.sideEntry.userId, context.user.id))))
  if (!e) throw new ORPCError('NOT_FOUND')
  await context.deps.runtime.sideCancel(e.id)
  return { ok: true }
}

export async function sideClose(context: UserCtx, chatId: string): Promise<{ ok: true }> {
  const answering = await withTenant(context.deps.appDb, context.tenant, async (tx) => {
    const [c] = await tx.select({ id: schema.sideChat.id }).from(schema.sideChat).where(and(eq(schema.sideChat.id, chatId), eq(schema.sideChat.userId, context.user.id)))
    if (!c) throw new ORPCError('NOT_FOUND')
    return tx.select({ id: schema.sideEntry.id }).from(schema.sideEntry).where(and(eq(schema.sideEntry.sideChatId, chatId), eq(schema.sideEntry.status, 'answering')))
  })
  for (const e of answering) await context.deps.runtime.sideCancel(e.id).catch(() => {})
  await withTenant(context.deps.appDb, context.tenant, (tx) => deleteSideChat(tx, chatId))
  return { ok: true }
}

async function readChat(context: StreamCtx, chatId: string): Promise<SideChat> {
  return withTenant(context.deps.appDb, context.tenant, async (tx) => {
    const [c] = await tx.select({ threadId: schema.sideChat.threadId }).from(schema.sideChat).where(and(eq(schema.sideChat.id, chatId), eq(schema.sideChat.userId, context.user.id)))
    if (!c) throw new ORPCError('NOT_FOUND')
    const chat = (await listSideChats(tx, context.deps.env.masterKey, { threadId: c.threadId, userId: context.user.id })).find((x) => x.id === chatId)
    if (!chat) throw new ORPCError('NOT_FOUND')
    return chat
  })
}

/** Yield cuộc lúc đầu, rồi mỗi khi updatedAt đổi; thoát khi mất quyền hoặc cuộc bị xoá. */
export async function* sideEvents(context: StreamCtx, chatId: string, signal?: AbortSignal) {
  let checkedAt = Date.now()
  let last: string | null = null
  while (!signal?.aborted) {
    // Thành viên kiểm ở mọi vòng (bị gỡ khỏi công ty là ngừng nhận ngay); phiên đăng nhập kiểm theo chu kỳ.
    const [m] = await context.deps.systemDb.select({ id: schema.member.id }).from(schema.member).where(and(eq(schema.member.userId, context.tenant.userId), eq(schema.member.organizationId, context.orgId)))
    if (!m) throw new ORPCError('UNAUTHORIZED')
    if (Date.now() - checkedAt >= context.deps.env.reauthMs) {
      if (!(await context.deps.auth.api.getSession({ headers: context.headers }))) throw new ORPCError('UNAUTHORIZED')
      checkedAt = Date.now()
    }
    const wake = context.deps.events.waitFor(`side:${chatId}`, Math.min(15_000, context.deps.env.reauthMs), signal)
    // Cuộc bị đóng giữa chừng thì kết thúc luồng; lần đọc đầu mà không có thì báo NOT_FOUND.
    const chat = await readChat(context, chatId).catch((e) => { if (last !== null && e instanceof ORPCError && e.code === 'NOT_FOUND') return null; throw e })
    if (!chat) return
    if (chat.updatedAt !== last) { last = chat.updatedAt; yield chat }
    await wake
  }
}
