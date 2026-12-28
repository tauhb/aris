// Gửi tin người dùng cho bot: chat web, chỉ tay, và tin Slack/Lark ở chế độ Thành viên (GĐ 6E1) dùng chung một đường.
import { stillMember } from './leave-space.ts'
import { ORPCError } from '@orpc/server'
import { and, desc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm'
import { plainOf } from '@aris/contracts'
import { liveFile, appendEvent, appendMessage, ensureBotThread, listMessagesById, privateSessionKey, saveRunPrompt, schema, STOPPED, withTenant, type Tenant, type Tx } from '@aris/db'
import type { AppDeps } from './app.ts'
import { assertUsableModel } from './model-check.ts'
import { spaceOf } from './approvals.ts'

/**
 * `member`: tin Slack/Lark ở chế độ Thành viên — kênh, tài khoản và hội thoại kênh nơi tin tới. Chỉ lái (steer) lượt đang chạy khi lượt đó
 * chạy từ đúng chỗ này (channel_member_run khớp cả ba); không thì xếp lượt nối tiếp. Tin web (không có `member`) không lái lượt chạy từ kênh.
 */
export type SendInput = { botId: string; text: string; clientNonce: string; replyToId?: string; fileIds?: string[]; via?: 'slack' | 'lark' | 'telegram' | 'zalo_bot' | 'zalo_personal'
  member?: { channelId: string; externalUserId: string; channelThreadId: string }
  /**
   * GĐ 6E3: lượt phòng Thành viên (tin của nhóm, không phải chủ phòng tự gõ) — id thread phòng (kind 'room', của chủ phòng với bot chính, route nội bộ
   * đã ensureRoomThread). Lượt chạy ở thread/phiên riêng của phòng (`<bot>+<thread phòng>`), không bao giờ ở thread chat riêng của chủ phòng;
   * run trigger 'room', nhiễm, sàn Hỏi — runtime chỉ cho danh sách trắng tool.
   */
  roomThreadId?: string
  /** NC11: lượt từ khoá API ở thread 'api' của chính người đó với bot (hệ thống đã tạo sau khi kiểm khoá). trigger 'api', phiên `<bot>+<thread>`. */
  apiThreadId?: string
  /** NC16: thread 'test' của nháp (khung Chạy thử). Chỉ người tạo nháp hoặc người điều khiển bot gửi được; run trigger 'test', sàn Hỏi, phiên `<bot>+<thread>`. */
  testThreadId?: string
  /** GĐ 3 đợt 4: cuộc mật của chính người gửi (kind 'sealed'), phiên `<bot>+<thread>`. Không đi cùng id thread khác, tệp đính kèm hay kênh ngoài. */
  sealedThreadId?: string
  /** GĐ 4: cuộc chat việc nền của chính người gửi (kind 'work'), phiên `<bot>+<thread>`. Không đi cùng id thread khác hay kênh ngoài. */
  workThreadId?: string
  /** NC11: khoá đã tạo lượt (ghi vào run.api_key_id). */
  apiKeyId?: string }
/** run.trigger của lượt phòng Thành viên (khớp ROOM_TRIGGER của apps/runtime/src/approvals/room.ts). */
export const ROOM_TRIGGER = 'room'
const ROOM_TAINT = 'nhóm Slack/Lark'
/** Lượt phòng: trigger riêng (create_goal, save_skill, tool quản lý bot con tự từ chối; cửa duyệt áp danh sách trắng), nhiễm, sàn Hỏi. */
const ROOM_RUN = { trigger: ROOM_TRIGGER, tainted: true, approvalFloor: 'ask' } as const
/** Lượt thử (NC16): trigger riêng, sàn Hỏi (như lượt phòng, không nhiễm). */
const TEST_RUN = { trigger: 'test', approvalFloor: 'ask' } as const
/** Thread thử chỉ gửi và dừng được khi là luồng chạy thử của nháp hiện tại của bot (loại luồng của bộ thử hay luồng cũ đã thay thì NOT_FOUND). */
export async function isCurrentDraftThread(db: Pick<Tx, 'select'>, botId: string, threadId: string): Promise<boolean> {
  const [tt] = await db.select({ purpose: schema.botTestThread.purpose }).from(schema.botTestThread).where(and(eq(schema.botTestThread.threadId, threadId), eq(schema.botTestThread.botId, botId)))
  if (tt?.purpose !== 'draft') return false
  const [d] = await db.select({ t: schema.botDraft.testThreadId }).from(schema.botDraft).where(eq(schema.botDraft.botId, botId))
  return d?.t === threadId
}
export type UserCtx = { deps: AppDeps; tenant: Tenant; user: { id: string } }
export type SendResult = { messageId: string; runId: string; mode: 'steer' | 'followup'; threadId: string; eventSeq: number; duplicate: boolean }

/** Lời xếp hàng không tới được runtime: lượt còn `waiting` thành lỗi kèm `run.failed` (giống failUnwoken của nhóm). */
export const QUEUE_FAILED = 'Không xếp được lượt cho bot, hãy gửi lại'
async function failQueued(context: UserCtx, threadId: string, runId: string) {
  const R = schema.run
  await withTenant(context.deps.appDb, context.tenant, async (tx) => {
    const failed = await tx.update(R).set({ status: 'failed', error: { message: QUEUE_FAILED }, endedAt: new Date() })
      .where(and(eq(R.id, runId), eq(R.status, 'waiting'))).returning({ id: R.id })
    for (const f of failed) await appendEvent(tx, context.deps.env.masterKey, { threadId, runId: f.id, event: { type: 'run.failed', runId: f.id, error: QUEUE_FAILED } })
  }).catch((e) => console.error(`[api] đánh lỗi lượt chờ ${runId}: ${(e as Error).name}`))
}

/**
 * Lượt đang chạy có nhận tin này lái vào không. Web và Slack/Lark dùng chung thread riêng `<bot>+<người>`, nhưng câu trả lời của lượt chạy từ kênh
 * được relay ra đúng hội thoại kênh đó: tin web lái vào thì câu trả lời web bị đăng lên Slack/Lark (có thể là nhóm), tin kênh lái vào lượt web thì
 * lượt web đổi đích. Lượt từ kênh nhận biết bằng tin người có `via` (ghi cùng transaction, không chờ channel_member_run) hoặc dòng channel_member_run.
 */
export async function canSteer(tx: Tx, context: UserCtx, runId: string, member: SendInput['member']): Promise<boolean> {
  // Lượt Theo dõi (có trần lượt model) chạy lặng lẽ, chỉ đọc: tin của người không được lái vào (trả lời sẽ bị giữ chữ, dính trần) mà xếp hàng sau.
  const [cap] = await context.deps.systemDb.select({ max: schema.run.maxModelCalls }).from(schema.run).where(eq(schema.run.id, runId))
  if (cap?.max != null) return false
  const R = schema.channelMemberRun
  const [mr] = await context.deps.systemDb.select({ channelId: R.channelId, externalUserId: R.externalUserId, channelThreadId: R.channelThreadId }).from(R).where(eq(R.runId, runId))
  if (member) return !!mr && mr.channelId === member.channelId && mr.externalUserId === member.externalUserId && mr.channelThreadId === member.channelThreadId
  if (mr) return false
  const [fromChannel] = await tx.select({ id: schema.message.id }).from(schema.message).where(and(eq(schema.message.runId, runId), isNotNull(schema.message.via))).limit(1)
  return !fromChannel
}

export const quoteOf = (m: { blocks: Array<{ type: string; text?: string }> }) =>
  plainOf(m.blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n')).slice(0, 300)

/** Thread riêng của người đang xem với bot, tạo lười. */
export async function ownThread(tx: Tx, context: UserCtx, botId: string) {
  return ensureBotThread(tx, { botId, userId: context.user.id })
}

/**
 * GĐ 3 đợt 4: cuộc mật của chính người gọi với bot, đọc bằng RLS của họ. Mọi đường dùng chung hàm này.
 * `mixed`: các tham số chỉ thread khác đi kèm; có cái nào thì NOT_FOUND, không đoán người gọi muốn thread nào.
 */
export async function ownSealedThread(tx: Tx, context: UserCtx, botId: string, threadId: string, mixed: unknown[] = []) {
  const [th] = await tx.select().from(schema.thread).where(eq(schema.thread.id, threadId))
  if (mixed.some((v) => v) || th?.kind !== 'sealed' || th.botId !== botId || th.userId !== context.user.id) throw new ORPCError('NOT_FOUND')
  return th
}

/** GĐ 4: cuộc chat việc nền của chính người gọi với bot, cùng cách kiểm với cuộc mật. */
export async function ownWorkThread(tx: Tx, context: UserCtx, botId: string, threadId: string, mixed: unknown[] = []) {
  const [th] = await tx.select().from(schema.thread).where(eq(schema.thread.id, threadId))
  if (mixed.some((v) => v) || th?.kind !== 'work' || th.botId !== botId || th.userId !== context.user.id) throw new ORPCError('NOT_FOUND')
  return th
}

/** Việc nền còn mở của thread; `issue_work` chỉ kết nối hệ thống đọc được hết. */
export async function openWorkOfThread(context: UserCtx, threadId: string): Promise<string | null> {
  const W = schema.issueWork
  const [w] = await context.deps.systemDb.select({ id: W.id }).from(W).where(and(eq(W.threadId, threadId), isNull(W.endedAt))).limit(1)
  return w?.id ?? null
}

/** Bot người này nhắn được; không thì ném đúng lỗi của việc gửi tin. */
export async function sendableBot(tx: Tx, context: UserCtx, botId: string) {
  const [b] = await tx.select().from(schema.bot).where(eq(schema.bot.id, botId))
  if (!b) throw new ORPCError('NOT_FOUND')
  if (b.archivedAt) throw new ORPCError('PRECONDITION_FAILED', { message: 'Bot đang lưu trữ, khôi phục trong Cài đặt → Đã lưu trữ.' })
  // Bot CLI chạy một phiên trên máy của chủ bot: không có thread riêng cho người khác.
  if (b.engine === 'agent' && b.ownerId !== context.user.id) throw new ORPCError('PRECONDITION_FAILED', { message: 'Bot chạy bằng CLI trên máy chỉ nhận tin của chủ bot.' })
  await assertUsableModel(context.deps.systemDb, b)
  return b
}

/**
 * Gửi tin và Dừng cùng một thread đi lần lượt. Thứ tự khoá ở mọi nơi: khoá này → hàng `run` → hàng `thread` (khoá thread trước rồi mới tới lượt thì khoá chéo với runtime).
 */
export async function lockThreadRuns(tx: Tx, threadId: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`thread-runs:${threadId}`}))`)
}

/**
 * Lượt người cùng chỗ còn xếp hàng (chưa từng đỗ): tin mới lái vào lượt đang chạy thì bot đọc nó trước lượt đó, nên phải xếp sau.
 * Lượt của chỗ khác (web ↔ Slack/Lark) không chắn.
 */
async function queuedAhead(tx: Tx, context: UserCtx, threadId: string, member: SendInput['member']) {
  const R = schema.run
  const rows = await tx.select({ id: R.id }).from(R).where(and(eq(R.threadId, threadId), eq(R.status, 'waiting'), eq(R.parkedMs, 0), inArray(R.trigger, ['user', ROOM_TRIGGER, 'api'])))
  for (const r of rows) if (await canSteer(tx, context, r.id, member)) return true
  return false
}

/**
 * Gửi tin người dùng cho bot: tạo run hoặc steer run đang chạy. Chạy bằng RLS của chính người gửi (context.tenant).
 * Trùng clientNonce thì không tạo lượt mới (duplicate: true, eventSeq: 0).
 */
export async function sendMessage(context: UserCtx, input: SendInput): Promise<SendResult> {
  const master = context.deps.env.masterKey
  const result = await withTenant(context.deps.appDb, context.tenant, async (tx) => {
    // Khoá đầu tiên của giao dịch (cùng thứ tự với lần gỡ: member rồi mới tới thread, lượt) nên tin tới giữa lúc gỡ không thành lượt mới.
    await stillMember(tx, context.tenant.orgId, context.user.id)
    const b = await sendableBot(tx, context, input.botId)
    let th
    if (input.workThreadId !== undefined) {
      th = await ownWorkThread(tx, context, b.id, input.workThreadId, [input.sealedThreadId, input.roomThreadId, input.apiThreadId, input.testThreadId, input.member, input.via])
    } else if (input.sealedThreadId !== undefined) {
      th = await ownSealedThread(tx, context, b.id, input.sealedThreadId, [input.roomThreadId, input.apiThreadId, input.testThreadId, input.member, input.via])
      if (b.engine === 'agent') throw new ORPCError('PRECONDITION_FAILED', { message: 'Bot chạy bằng CLI trên máy không có trò chuyện mật.' })
      // Tệp gửi vào chat được chép lên máy của bot, phiên khác của bot đọc được.
      if (input.fileIds?.length) throw new ORPCError('BAD_REQUEST', { message: 'Trò chuyện mật chưa nhận tệp đính kèm.' })
    } else if (input.roomThreadId) {
      // Thread phòng đọc bằng RLS của chủ phòng (chỉ người của thread đọc được); phải đúng loại, đúng bot, đúng người.
      const [rt] = await tx.select().from(schema.thread).where(eq(schema.thread.id, input.roomThreadId))
      if (rt?.kind !== 'room' || rt.botId !== b.id || rt.userId !== context.user.id || !rt.roomId) throw new ORPCError('NOT_FOUND')
      // Bot CLI chỉ có một phiên trên máy chủ bot: không chạy lượt phòng.
      if (b.engine === 'agent') throw new ORPCError('PRECONDITION_FAILED', { message: 'Bot chạy bằng CLI trên máy không trả lời trong phòng.' })
      th = rt
    } else if (input.apiThreadId) {
      // Thread API đọc bằng RLS của chủ thread; phải đúng loại, đúng bot, đúng người.
      const [at] = await tx.select().from(schema.thread).where(eq(schema.thread.id, input.apiThreadId))
      if (at?.kind !== 'api' || at.botId !== b.id || at.userId !== context.user.id) throw new ORPCError('NOT_FOUND')
      if (b.engine === 'agent') throw new ORPCError('PRECONDITION_FAILED', { message: 'Bot chạy bằng CLI trên máy không chạy qua API.' })
      th = at
    } else if (input.testThreadId) {
      // Thread thử: RLS ẩn thread khỏi người không phải chủ thread, quản trị hay chủ bot, nên kiểm quyền bằng systemDb trước để trả FORBIDDEN đúng.
      const [meta] = await context.deps.systemDb.select({ kind: schema.thread.kind, botId: schema.thread.botId, userId: schema.thread.userId }).from(schema.thread).where(eq(schema.thread.id, input.testThreadId))
      if (meta?.kind !== 'test' || meta.botId !== b.id || !(await isCurrentDraftThread(context.deps.systemDb, b.id, input.testThreadId))) throw new ORPCError('NOT_FOUND')
      const control = b.ownerId === context.user.id || (await spaceOf({ ...context, orgId: b.orgId }, b.spaceId)).admin
      if (meta.userId !== context.user.id && !control) throw new ORPCError('FORBIDDEN', { message: 'Chỉ người tạo nháp, chủ bot hoặc quản trị space chạy thử được' })
      const [tt] = await tx.select().from(schema.thread).where(eq(schema.thread.id, input.testThreadId))
      if (!tt) throw new ORPCError('NOT_FOUND')
      if (b.engine === 'agent') throw new ORPCError('PRECONDITION_FAILED', { message: 'Bot chạy bằng CLI trên máy không chạy thử trong nháp.' })
      th = tt
    } else th = await ownThread(tx, context, b.id)
    // Khoá trước khi đọc lượt đang chạy: tin web và tin Slack/Lark (hay hai hội thoại kênh của cùng người) tới cùng lúc không cùng thấy
    // "không có lượt" rồi cùng thành followup (bridge gán runId mới cho phần còn lại của lượt kia → trả lời web bị relay ra kênh).
    await lockThreadRuns(tx, th.id)
    // `key share`: thread không bị xoá giữa chừng, mà không chặn runtime ghi sự kiện (nó giữ hàng lượt rồi mới tới thread).
    const locked = await tx.select({ id: schema.thread.id }).from(schema.thread).where(eq(schema.thread.id, th.id)).for('key share')
    // Cuộc mật có thể vừa bị xoá trong lúc chờ khoá: không ghi vào thread không còn.
    if (input.sealedThreadId !== undefined && !locked.length) throw new ORPCError('NOT_FOUND')
    const session = privateSessionKey(th, b)
    const [dup] = await tx.select().from(schema.message).where(and(eq(schema.message.threadId, th.id), eq(schema.message.clientNonce, input.clientNonce)))
    if (dup) return { messageId: dup.id, runId: dup.runId ?? '', mode: 'followup' as const, prompt: false, promptMode: 'followup' as 'steer' | 'followup' | 'queue', promptText: input.text, files: [], session, threadId: th.id, eventSeq: 0, duplicate: true }
    let quoted = ''
    if (input.replyToId) {
      const [target] = await listMessagesById(tx, master, th.id, input.replyToId)
      if (!target) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy tin được trả lời' })
      quoted = `> ${quoteOf(target)}\n\n`
    }
    const files = []
    for (const fid of input.fileIds ?? []) {
      // Bỏ cờ "chưa gửi" ngay trong câu đọc: lượt dọn hay lệnh bỏ chip chạy cùng lúc không xoá được tệp đã gắn vào tin.
      const [f] = await tx.update(schema.file).set({ unsent: false }).where(and(eq(schema.file.id, fid), eq(schema.file.botId, b.id), eq(schema.file.createdBy, context.user.id), liveFile))
        .returning({ id: schema.file.id, name: schema.file.name, mime: schema.file.mime, size: schema.file.size })
      if (!f) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy tệp đính kèm' })
      files.push(f)
    }
    const blocks = [
      ...(input.text.trim() ? [{ type: 'text' as const, text: input.text }] : []),
      ...files.map((f) => ({ type: 'file' as const, fileId: f.id, name: f.name, mime: f.mime, size: f.size })),
    ]
    const [active] = await tx.select().from(schema.run)
      .where(and(eq(schema.run.threadId, th.id), inArray(schema.run.status, ['queued', 'running'])))
      // Giữ hàng lượt tới khi commit: lượt đang chuyển sang chạy (đổi trạng thái rồi bỏ lời đã lưu) phải thấy lời ta lưu cho tin lái, không thì lời còn sót
      // và bị gửi lần hai khi lượt đỗ. `no key update`: tin, sự kiện tham chiếu lượt vẫn ghi được.
      .orderBy(desc(schema.run.createdAt)).limit(1).for('no key update')
    // GĐ 4: còn việc mở trong thread thì tin mới xếp hàng: không lái vào lượt việc nền, không huỷ thẻ đang đỗ của nó.
    const behindWork = input.workThreadId !== undefined && !!(await openWorkOfThread(context, th.id))
    // Lượt đã bấm Dừng mà chưa dừng xong: không lái vào, tin sẽ mất theo lượt đó. Tin đi thành lượt mới, chờ lượt cũ kết thúc.
    const stopping = active?.endReason === STOPPED
    // Lượt thử (nháp) và bot CLI không có hàng lượt.
    const ahead = !behindWork && !input.testThreadId && b.engine !== 'agent' && await queuedAhead(tx, context, th.id, input.member)
    const steer = !behindWork && !ahead && !!active && !stopping && await canSteer(tx, context, active.id, input.member)
    // Lượt đang chạy là của chỗ khác (web ↔ Slack/Lark): lượt mới xếp hàng chờ lượt kia xong (runtime `queue`), không lái, không huỷ thẻ đang chờ của lượt kia.
    // Bot CLI không có hàng lượt: báo bận. Lượt thử (nháp) đang dừng cũng vậy: lời của nó không được giữ ở DB nên xếp hàng có thể mất.
    if (active && !steer && (b.engine === 'agent' || (stopping && input.testThreadId))) throw new ORPCError('CONFLICT', { message: 'Bot đang trả lời một tin khác, thử lại sau.' })
    // Người dùng đã nhắn vào lượt nhận việc: họ đang chờ câu trả lời nên phải được báo khi xong.
    if (steer && active?.quiet) await tx.update(schema.run).set({ quiet: false }).where(eq(schema.run.id, active.id))
    // Thread phòng chỉ có lượt phòng; phòng thủ: tin phòng lái vào lượt đang chạy thì lượt đó từ đây cũng là lượt phòng (không hạ lại).
    const room = !!input.roomThreadId
    if (steer && room) await tx.update(schema.run).set({ ...ROOM_RUN, taintSource: sql`coalesce(${schema.run.taintSource}, ${ROOM_TAINT})` }).where(eq(schema.run.id, active!.id))
    const runId = steer ? active!.id
      : (await tx.insert(schema.run).values({ orgId: b.orgId, spaceId: b.spaceId, threadId: th.id, botId: b.id, userId: context.user.id, ...(active || behindWork || ahead ? { status: 'waiting' } : {}),
          ...(room ? { ...ROOM_RUN, taintSource: ROOM_TAINT } : {}),
          ...(input.testThreadId ? TEST_RUN : {}),
          ...(input.apiThreadId ? { trigger: 'api', apiKeyId: input.apiKeyId ?? null } : {}) }).returning())[0].id
    const msg = await appendMessage(tx, master, { threadId: th.id, role: 'user', blocks, runId, authorId: context.user.id, clientNonce: input.clientNonce, replyToId: input.replyToId, via: input.via })
    const ev = await appendEvent(tx, master, { threadId: th.id, runId, event: { type: 'thread.message.created', message: msg } })
    const prompt = (steer ? 'steer' : active || behindWork || ahead ? 'queue' : 'followup') as 'steer' | 'followup' | 'queue'
    // Giữ lời nhắn cho tới khi lượt chạy: runtime khởi động lại thì gửi lại đúng thứ tự. Lượt đã chạy thì hàm ở DB bỏ qua; lượt thử (nháp) không giữ.
    if (!input.testThreadId) await saveRunPrompt(tx, master, { runId, spaceId: b.spaceId, prompt: { text: quoted + input.text, files: files.map((f) => ({ id: f.id, name: f.name })) } })
    return { messageId: msg.id, runId, mode: (steer ? 'steer' : 'followup') as 'steer' | 'followup', prompt: true, promptMode: prompt, promptText: quoted + input.text, files: files.map((f) => ({ id: f.id, name: f.name })), session, threadId: th.id, eventSeq: ev.seq, duplicate: false }
  })
  if (result.prompt) {
    try {
      await context.deps.runtime.prompt({ botId: result.session, runId: result.runId, text: result.promptText, mode: result.promptMode, files: result.files })
    } catch (e) {
      // Lượt xếp hàng chưa tới runtime: không ai gửi nó nữa, đánh lỗi để người nhắn biết mà gửi lại (relay kênh cũng đóng lượt).
      if (result.promptMode === 'queue') await failQueued(context, result.threadId, result.runId)
      throw e
    }
  }
  return { messageId: result.messageId, runId: result.runId, mode: result.mode, threadId: result.threadId, eventSeq: result.eventSeq, duplicate: result.duplicate }
}
