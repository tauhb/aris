// GĐ 6E3: phòng nhóm ở API. Đọc/sửa bằng aris_app (RLS phòng); ghép/rời phòng, cột hệ thống, liên hệ của kênh khác bằng systemDb
// chỉ sau khi đã kiểm quyền bằng RLS trong giao dịch của người gọi.
import { ORPCError } from '@orpc/server'
import { and, asc, eq, inArray, isNotNull, sql } from 'drizzle-orm'
import { ROOM_OWNER_TEXT, type MemberGroupT, type RoomOwnerInviteT, type RoomPatchT, type RoomT } from '@aris/contracts/channels'
import { channelSpaceKey, ensureRoomThread, findRoomFor, joinRoom, leaveRoom, openRoomText, roomExternalId, roomOwnerInvitesOf, schema, sealRoomText, withTenant, type Tx } from '@aris/db'
import { ChannelsError } from './client.ts'
import { type ChCtx, fromChannelsError, namesOf, needFeature } from './service.ts'

const { channel: C, channelRoom: R, channelThread: T, channelContact: K, channelMemberLink: L } = schema
/** Chỉ các cột aris_app được đọc (digest_due_at, digest_fails, pass_count, aris_thread_id: hệ thống). */
const roomCols = { id: R.id, spaceId: R.spaceId, platform: R.platform, audience: R.audience, title: R.title, primaryChannelId: R.primaryChannelId, listen: R.listen,
  instructions: R.instructions, autoPolicy: R.autoPolicy, digestHours: R.digestHours, ownerId: R.ownerId, ownerAcceptedAt: R.ownerAcceptedAt }
/** Thứ tự bot trong phòng: theo giờ vào phòng (giống roomBots của @aris/db). */
const joinOrder = [sql`${T.roomJoinedAt} asc nulls last`, asc(T.createdAt), asc(T.id)]
export const NO_ROOM = 'Không có phòng này'
const CANT_EDIT = 'Bạn không sửa được phòng này'
const OWNER_BAD = 'Chủ phòng phải là thành viên đã gắn tài khoản'
const LISTEN_OWNER_ONLY = 'Chỉ người nối kênh bật được "Mọi tin"'
const NO_GROUP = 'Không có nhóm này'

const pgCode = (e: unknown): string | undefined => {
  const x = e as { code?: string; cause?: { code?: string } }
  return x?.code ?? x?.cause?.code
}

/** Người gọi sửa được cài đặt phòng (aris_room_edit_ids, chạy dưới RLS của người gọi). */
export async function canEditRoom(tx: Tx, roomId: string): Promise<boolean> {
  const r = await tx.execute<{ ok: boolean }>(sql`select exists (select 1 from aris_room_edit_ids() x where x = ${roomId}) as ok`)
  return !!r.rows[0]?.ok
}

/** Liên hệ có ít nhất một tin trong phòng (dùng trong truy vấn systemDb; khách chỉ nhắn riêng với kênh khác của phòng không lọt). */
export const inRoomE = (roomId: string) => sql`exists (select 1 from channel_message rm where rm.room_id = ${roomId} and rm.contact_id = ${K.id} and rm.org_id = ${K.orgId})`
export const NOTICE_FAILED = 'Không gửi được câu báo vào nhóm, chưa bật Mọi tin'

/** Kênh có hội thoại trong phòng (systemDb: chỉ gọi sau khi RLS đã cho người gọi thấy phòng). */
export async function roomChannelIds(ctx: ChCtx, roomId: string): Promise<string[]> {
  const rows = await ctx.deps.systemDb.selectDistinct({ c: T.channelId }).from(T).where(and(eq(T.roomId, roomId), eq(T.orgId, ctx.orgId)))
  return rows.map((x) => x.c)
}

export async function roomOf(tx: Tx, ctx: ChCtx, roomId: string): Promise<RoomT | null> {
  // RLS channel_room_read: dòng hiện ra nghĩa là phòng thuộc aris_room_ids() của người gọi.
  const [r] = await tx.select(roomCols).from(R).where(eq(R.id, roomId))
  if (!r) return null
  const rows = await tx.select({ channelId: C.id, channelName: C.name, botId: T.botId }).from(T).innerJoin(C, eq(C.id, T.channelId)).where(eq(T.roomId, roomId)).orderBy(...joinOrder)
  const botIds = rows.flatMap((x) => (x.botId ? [x.botId] : []))
  const bots = botIds.length ? await tx.select({ id: schema.bot.id, name: schema.bot.name, mascot: schema.bot.mascot }).from(schema.bot).where(inArray(schema.bot.id, botIds)) : []
  // Người gửi tự động: đọc bằng systemDb sau khi đã thấy phòng, chỉ liên hệ có ít nhất một tin trong phòng (không lộ khách riêng của kênh khác).
  const chans = await roomChannelIds(ctx, roomId)
  const autos = chans.length ? await ctx.deps.systemDb.selectDistinctOn([K.externalId], { contactId: K.id, name: K.displayName, source: K.automated }).from(K)
    .where(and(eq(K.orgId, ctx.orgId), inArray(K.channelId, chans), isNotNull(K.automated), inRoomE(roomId))).orderBy(K.externalId, asc(K.firstSeenAt), asc(K.id)) : []
  const key = await channelSpaceKey(tx, ctx.deps.env.masterKey, r.spaceId)
  const owner = r.ownerId ? { id: r.ownerId, name: (await namesOf(ctx, [r.ownerId])).get(r.ownerId) ?? '' } : null
  return {
    id: r.id, audience: r.audience as RoomT['audience'], title: r.title, platform: r.platform as RoomT['platform'], listen: r.listen as RoomT['listen'],
    instructions: r.instructions ? openRoomText(key, r.id, r.instructions) : '', autoPolicy: r.autoPolicy as RoomT['autoPolicy'], digestHours: r.digestHours as RoomT['digestHours'],
    bots: rows.map((x) => ({ channelId: x.channelId, channelName: x.channelName, bot: bots.find((b) => b.id === x.botId) ?? null, primary: x.channelId === r.primaryChannelId })),
    automated: autos.map((a) => ({ contactId: a.contactId, name: a.name, source: a.source as 'platform' | 'manual' })),
    owner, canEdit: await canEditRoom(tx, roomId), privacyHint: r.platform === 'telegram' && r.listen === 'all',
    ownerAccepted: r.audience === 'member' && !!r.ownerId && !!r.ownerAcceptedAt,
  }
}

/**
 * Sửa cài đặt phòng. RLS chặn người không có quyền (WITH CHECK: bot chính trong phòng, chủ phòng đã gắn, chủ phòng không tự trao phòng;
 * trigger: "Mọi tin" ở phòng Thành viên chỉ người nối). API kiểm sớm để trả câu rõ. Chỉ SET cột có trong patch
 * (không ghi lại owner_id/primary_channel_id cũ — tránh chạy đua với leaveRoom vừa bỏ chủ phòng).
 */
export async function roomUpdate(ctx: ChCtx, input: { roomId: string; patch: RoomPatchT }): Promise<RoomT> {
  await needFeature(ctx)
  // Bật "Mọi tin" ở phòng Thành viên: kiểm quyền, gửi câu báo vào nhóm TRƯỚC, rồi mới lưu (kiểm lại trong giao dịch ghi).
  // Gửi lỗi: không đổi listen, báo NOTICE_FAILED. Không phải bật "Mọi tin": một giao dịch như thường.
  const apply = (write: boolean) => withTenant(ctx.deps.appDb, ctx.tenant, async (tx) => {
    const cur = await roomOf(tx, ctx, input.roomId)
    if (!cur) throw new ORPCError('NOT_FOUND', { message: NO_ROOM })
    if (!cur.canEdit) throw new ORPCError('FORBIDDEN', { message: CANT_EDIT })
    const p = input.patch
    if (p.primaryChannelId !== undefined && !cur.bots.some((b) => b.channelId === p.primaryChannelId)) throw new ORPCError('BAD_REQUEST', { message: 'Bot chính phải là bot trong phòng' })
    const ownsChannel = async () => {
      const owners = await tx.select({ ownerId: C.ownerId }).from(C).where(inArray(C.id, cur.bots.map((b) => b.channelId)))
      return owners.some((o) => o.ownerId === ctx.user.id)
    }
    if (p.ownerId !== undefined) {
      if (cur.audience !== 'member') throw new ORPCError('BAD_REQUEST', { message: 'Phòng khách không có chủ phòng' })
      const primary = cur.bots.find((b) => b.primary)
      const [c] = primary ? await tx.select({ ownerId: C.ownerId }).from(C).where(eq(C.id, primary.channelId)) : []
      if (c?.ownerId !== ctx.user.id) throw new ORPCError('FORBIDDEN', { message: 'Chỉ người nối kênh đổi được chủ phòng' })
    }
    // "Mọi tin" ở phòng Thành viên: chỉ người nối một kênh trong phòng bật (chủ phòng không có chỗ bật riêng trong 6E3); tắt thì ai sửa được phòng cũng tắt được.
    const turningOn = p.listen === 'all' && cur.listen !== 'all'
    if (turningOn && cur.audience === 'member' && !(await ownsChannel())) throw new ORPCError('FORBIDDEN', { message: LISTEN_OWNER_ONLY })
    // Chủ phòng chưa tự nhận (GĐ 6E3): không bật được "Mọi tin". Đổi chủ phòng trong cùng lần sửa: chọn chính mình = đã nhận, chọn người khác = chưa.
    const acceptedAfter = p.ownerId !== undefined && p.ownerId !== (cur.owner?.id ?? null) ? p.ownerId === ctx.user.id : cur.ownerAccepted
    if (turningOn && cur.audience === 'member' && !acceptedAfter) throw new ORPCError('BAD_REQUEST', { message: ROOM_OWNER_TEXT.notAccepted })
    const set: Partial<typeof R.$inferInsert> = {}
    if (p.primaryChannelId !== undefined) set.primaryChannelId = p.primaryChannelId
    if (p.listen !== undefined) set.listen = p.listen
    if (p.autoPolicy !== undefined) set.autoPolicy = p.autoPolicy
    if (p.digestHours !== undefined) set.digestHours = p.digestHours
    if (p.ownerId !== undefined) set.ownerId = p.ownerId
    // Bỏ chủ phòng: lượt "Mọi tin" chạy trong thread của chủ phòng, không còn chủ thì về "Chỉ khi được nhắc" (như leaveRoom).
    if (p.ownerId === null) set.listen = 'mention'
    if (p.instructions !== undefined) {
      const [sp] = await tx.select({ s: R.spaceId }).from(R).where(eq(R.id, input.roomId))
      const key = await channelSpaceKey(tx, ctx.deps.env.masterKey, sp!.s)
      set.instructions = p.instructions.trim() ? sealRoomText(key, input.roomId, p.instructions.trim()) : null
    }
    const notice = cur.audience === 'member' && turningOn && set.listen === 'all'
    if (!Object.keys(set).length) return false
    if (!write) return notice
    let done: Array<{ id: string }>
    try {
      done = await tx.update(R).set(set).where(eq(R.id, input.roomId)).returning({ id: R.id })
    } catch (e) {
      if (pgCode(e) === '42501' && turningOn && /Chủ phòng chưa nhận/.test(String((e as { cause?: { message?: string } }).cause?.message ?? (e as Error).message))) throw new ORPCError('BAD_REQUEST', { message: ROOM_OWNER_TEXT.notAccepted })
      if (pgCode(e) === '42501' && turningOn) throw new ORPCError('FORBIDDEN', { message: LISTEN_OWNER_ONLY })
      const ownerTouched = p.ownerId !== undefined || (cur.audience === 'member' && cur.owner && p.primaryChannelId !== undefined)
      throw new ORPCError(ownerTouched ? 'BAD_REQUEST' : 'FORBIDDEN', { message: ownerTouched ? OWNER_BAD : CANT_EDIT })
    }
    if (!done.length) throw new ORPCError('FORBIDDEN', { message: CANT_EDIT })
    return notice
  })
  if (await apply(false)) {
    try { await ctx.deps.channels.roomListenOn({ roomId: input.roomId }) } catch (e) {
      if (e instanceof ChannelsError && e.code === 'FORBIDDEN') fromChannelsError(e)
      throw new ORPCError('SERVICE_UNAVAILABLE', { message: NOTICE_FAILED })
    }
  }
  await apply(true)
  // Phòng Thành viên rời chính sách Gom: chữ tin tự động giữ tạm cho gói gom không còn ai dùng → xoá (nhóm Thành viên chỉ giữ mã tin).
  if (input.patch.autoPolicy !== undefined && input.patch.autoPolicy !== 'digest') await clearMemberDigestText(ctx, input.roomId)
  return withTenant(ctx.deps.appDb, ctx.tenant, async (tx) => {
    const r = await roomOf(tx, ctx, input.roomId)
    if (!r) throw new ORPCError('NOT_FOUND', { message: NO_ROOM })
    return r
  })
}

const M = schema.channelMessage
/** Xoá chữ tin vào còn giữ của phòng Thành viên (chỉ tin tự động chờ gom mới có chữ), đánh đã đọc. systemDb: chỉ gọi sau khi đã sửa được phòng. */
async function clearMemberDigestText(ctx: ChCtx, roomId: string): Promise<void> {
  await ctx.deps.systemDb.update(M).set({ text: null, seenByBot: true })
    .where(and(eq(M.roomId, roomId), eq(M.orgId, ctx.orgId), eq(M.direction, 'in'), isNotNull(M.text), sql`exists (select 1 from channel_room r where r.id = ${roomId} and r.audience = 'member')`))
}

async function groupsOf(tx: Tx, ctx: ChCtx, channelId: string): Promise<MemberGroupT[]> {
  const rows = await tx.select({ id: T.id, title: T.title, roomId: T.roomId }).from(T).where(and(eq(T.channelId, channelId), eq(T.kind, 'group'))).orderBy(asc(T.title), asc(T.id))
  const out: MemberGroupT[] = []
  for (const t of rows) out.push({ threadId: t.id, title: t.title ?? 'Nhóm', room: t.roomId ? await roomOf(tx, ctx, t.roomId) : null })
  return out
}

export async function memberGroups(ctx: ChCtx, input: { channelId: string }): Promise<MemberGroupT[]> {
  await needFeature(ctx)
  return withTenant(ctx.deps.appDb, ctx.tenant, async (tx) => {
    const [c] = await tx.select({ audience: C.audience }).from(C).where(eq(C.id, input.channelId))
    if (!c) throw new ORPCError('NOT_FOUND', { message: 'Không có kênh này' })
    if (c.audience !== 'member') return []
    return groupsOf(tx, ctx, input.channelId)
  })
}

/**
 * Bật/tắt Phòng cho một nhóm Thành viên: chỉ người nối kênh. Bật cần chủ phòng đã gắn tài khoản ở kênh bot chính
 * (phòng sẵn có: bot chính của phòng; chưa có: kênh này) và còn ở space — kiểm TRƯỚC joinRoom (joinRoom không tự kiểm).
 */
export async function setRoom(ctx: ChCtx, input: { channelId: string; threadId: string; enabled: boolean; ownerId?: string }): Promise<MemberGroupT> {
  await needFeature(ctx)
  await withTenant(ctx.deps.appDb, ctx.tenant, async (tx) => {
    const [c] = await tx.select({ ownerId: C.ownerId, audience: C.audience, spaceId: C.spaceId, kind: C.kind, externalRef: C.externalRef }).from(C).where(eq(C.id, input.channelId))
    if (!c) throw new ORPCError('NOT_FOUND', { message: 'Không có kênh này' })
    if (c.ownerId !== ctx.user.id) throw new ORPCError('FORBIDDEN', { message: 'Chỉ người nối kênh bật được Phòng' })
    if (c.audience !== 'member') throw new ORPCError('BAD_REQUEST', { message: 'Chỉ nhóm của kênh Thành viên' })
    const [t] = await tx.select({ id: T.id, externalId: T.externalId, roomId: T.roomId }).from(T).where(and(eq(T.id, input.threadId), eq(T.channelId, input.channelId), eq(T.kind, 'group')))
    if (!t) throw new ORPCError('NOT_FOUND', { message: NO_GROUP })
    if (!input.enabled) return
    if (!input.ownerId) throw new ORPCError('BAD_REQUEST', { message: 'Chọn chủ phòng' })
    const sys = ctx.deps.systemDb
    const existing = t.roomId
      ? (await sys.select({ primary: R.primaryChannelId }).from(R).where(eq(R.id, t.roomId)))[0] ?? null
      : await findRoomFor(sys, { orgId: ctx.orgId, platform: c.kind, externalId: roomExternalId(c, t.externalId) }).then((r) => (r ? { primary: r.primaryChannelId } : null))
    const primary = existing?.primary ?? input.channelId
    // systemDb: link ở kênh bot chính của người khác không đọc được bằng RLS; chỉ là kiểm, đã qua kiểm người nối ở trên.
    const [l] = await sys.select({ u: L.userId }).from(L).innerJoin(schema.spaceMember, and(eq(schema.spaceMember.userId, L.userId), eq(schema.spaceMember.spaceId, c.spaceId)))
      .where(and(eq(L.channelId, primary), eq(L.userId, input.ownerId), eq(L.orgId, ctx.orgId)))
    if (!l) throw new ORPCError('BAD_REQUEST', { message: OWNER_BAD })
  })
  const left = await ctx.deps.systemDb.transaction(async (tx) => {
    // Người nối chọn chính mình: coi như đã nhận; chọn người khác: người đó phải tự bấm Nhận (roomOwnerInvites → acceptRoomOwner).
    if (input.enabled) { await joinRoom(tx, { threadId: input.threadId, audience: 'member', ownerId: input.ownerId!, ownerAccepted: input.ownerId === ctx.user.id }); return null }
    // Tắt Phòng: chữ tin tự động giữ tạm cho Gom ở hội thoại nhóm này (kênh Thành viên) xoá cùng lúc rời phòng.
    await tx.update(M).set({ text: null, seenByBot: true }).where(and(eq(M.threadId, input.threadId), eq(M.direction, 'in'), isNotNull(M.text)))
    return leaveRoom(tx, { threadId: input.threadId })
  })
  // Tắt Phòng ở bot chính mà chủ phòng không dùng được ở bot chính mới: leaveRoom đã bỏ chủ phòng và "Mọi tin"; báo người nối kênh bot chính mới
  // (sau giao dịch, lỗi gửi không làm hỏng việc tắt).
  if (left?.ownerCleared) await ctx.deps.channels.roomOwnerCleared({ roomId: left.roomId }).catch(() => console.error(`[api] báo mất chủ phòng lỗi: phòng ${left.roomId}`))
  const g = (await memberGroups(ctx, { channelId: input.channelId })).find((x) => x.threadId === input.threadId)
  if (!g) throw new ORPCError('NOT_FOUND', { message: NO_GROUP })
  return g
}

/** GĐ 6E3: phòng Thành viên mà người gọi được chọn làm chủ phòng, chưa nhận (RLS: chủ phòng thấy phòng của mình; tên kênh: thành viên space đọc). */
export async function roomOwnerInvites(ctx: ChCtx): Promise<RoomOwnerInviteT[]> {
  await needFeature(ctx)
  return withTenant(ctx.deps.appDb, ctx.tenant, async (tx) => {
    const rows = await roomOwnerInvitesOf(tx, { orgId: ctx.orgId, userId: ctx.user.id })
    const ids = rows.flatMap((r) => (r.channelId ? [r.channelId] : []))
    const names = new Map(ids.length ? (await tx.select({ id: C.id, name: C.name }).from(C).where(inArray(C.id, ids))).map((c) => [c.id, c.name]) : [])
    return rows.map((r) => ({ roomId: r.roomId, title: r.title, channelId: r.channelId, channelName: (r.channelId && names.get(r.channelId)) || '' }))
  })
}

/** Người gọi đúng là chủ phòng của phòng Thành viên này (RLS của người gọi: phòng hiện ra nghĩa là thuộc aris_room_ids). */
async function assertRoomOwner(ctx: ChCtx, roomId: string): Promise<void> {
  const [r] = await withTenant(ctx.deps.appDb, ctx.tenant, (tx) => tx.select({ audience: R.audience, ownerId: R.ownerId }).from(R).where(eq(R.id, roomId)))
  if (!r || r.audience !== 'member' || r.ownerId !== ctx.user.id) throw new ORPCError('NOT_FOUND', { message: NO_ROOM })
}

/**
 * Chủ phòng tự nhận: chỉ chính owner_id, còn ở space, còn gắn tài khoản ở kênh bot chính. Đặt owner_accepted_at và tạo thread phòng
 * (kind 'room', của chủ phòng với bot chính, tách khỏi chat riêng). systemDb sau khi đã kiểm, khoá dòng phòng và kiểm lại trong giao dịch.
 */
export async function acceptRoomOwner(ctx: ChCtx, input: { roomId: string }): Promise<{ ok: true }> {
  await needFeature(ctx)
  await assertRoomOwner(ctx, input.roomId)
  const res = await ctx.deps.systemDb.transaction(async (tx) => {
    const [r] = await tx.select({ ownerId: R.ownerId, audience: R.audience, primary: R.primaryChannelId, spaceId: R.spaceId, orgId: R.orgId, accepted: R.ownerAcceptedAt }).from(R).where(eq(R.id, input.roomId)).for('update')
    if (!r || r.audience !== 'member' || r.ownerId !== ctx.user.id || r.orgId !== ctx.orgId) return 'gone' as const
    const [l] = r.primary ? await tx.select({ u: L.userId }).from(L).innerJoin(schema.spaceMember, and(eq(schema.spaceMember.userId, L.userId), eq(schema.spaceMember.spaceId, r.spaceId)))
      .where(and(eq(L.channelId, r.primary), eq(L.userId, ctx.user.id), eq(L.orgId, ctx.orgId))) : []
    if (!l) return 'bad' as const
    if (!r.accepted) await tx.update(R).set({ ownerAcceptedAt: sql`now()` as unknown as Date }).where(and(eq(R.id, input.roomId), eq(R.ownerId, ctx.user.id)))
    // Kênh bot chính chưa có bot (hay bot khác space): chưa tạo thread, lượt phòng đầu tiên tạo (API nội bộ gọi lại ensureRoomThread).
    await ensureRoomThread(tx, input.roomId)
    return 'ok' as const
  })
  if (res === 'gone') throw new ORPCError('NOT_FOUND', { message: NO_ROOM })
  if (res === 'bad') throw new ORPCError('BAD_REQUEST', { message: OWNER_BAD })
  return { ok: true }
}

/** Chủ phòng từ chối (hay thôi làm chủ phòng): ô chủ phòng trống, "Mọi tin" về "Chỉ khi được nhắc"; báo người nối kênh bot chính (kiểu room_owner_declined). */
export async function declineRoomOwner(ctx: ChCtx, input: { roomId: string }): Promise<{ ok: true }> {
  await needFeature(ctx)
  await assertRoomOwner(ctx, input.roomId)
  // systemDb: sau khi bỏ chủ phòng, người gọi (không nối kênh) không còn quyền sửa phòng nên RLS WITH CHECK không cho tự ghi.
  const done = await ctx.deps.systemDb.update(R).set({ ownerId: null, listen: 'mention' })
    .where(and(eq(R.id, input.roomId), eq(R.ownerId, ctx.user.id), eq(R.audience, 'member'), eq(R.orgId, ctx.orgId))).returning({ id: R.id })
  if (!done.length) throw new ORPCError('NOT_FOUND', { message: NO_ROOM })
  await ctx.deps.channels.roomOwnerCleared({ roomId: input.roomId, declined: true }).catch(() => console.error(`[api] báo chủ phòng từ chối lỗi: phòng ${input.roomId}`))
  return { ok: true }
}
