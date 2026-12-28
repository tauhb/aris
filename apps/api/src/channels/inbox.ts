// GĐ 6D: hộp thư Hội thoại khách. Mọi truy vấn chạy bằng aris_app: RLS chỉ cho người nối và người trực thấy hội thoại.
import { randomUUID } from 'node:crypto'
import { ORPCError } from '@orpc/server'
import { and, asc, desc, eq, gte, inArray, isNull, lt, ne, notInArray, or, sql, type AnyColumn, type SQL } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { CARE, formatOpen, inWorkHours, isRoomKind, isWindowKind, nextOpen, PAID_TITLE, REASON_LABEL, replyWindow, sendFailText, zaloOaOverflow, zaloOaParts, type HandoffReason, type InboxFilterT, type InboxMessageT, type InboxSearchItemT, type InboxSummaryT, type InboxThreadDetailT, type InboxThreadT } from '@aris/contracts/channels'
import { liveFile, CUSTOMER_FOLDER, channelSpaceKey, closeHandoff, featureOn, joinRoom, listFolderFiles, localDay, markHandoffAnswered, markRoomContactAutomated, open, openChannelText, ownerTimezone, roomExternalId, schema, sealChannelText, withTenant, type Tx } from '@aris/db'
import { replySubject } from '@aris/contracts/mail-auto'
import type { MailOriginalT } from '@aris/contracts/channels'
import { type ChCtx, fromChannelsError, namesOf, needFeature, staffChannel, usableBot } from './service.ts'
import { canEditRoom, inRoomE, roomChannelIds, roomOf } from './rooms.ts'

/** NC4 Email: tiêu đề và toàn văn channel_mail niêm bằng khoá space với AAD riêng của bảng. */
const openMail = (key: Buffer, messageId: string, sealed: string) => open(key, sealed, `channel_mail:${messageId}`)
const { channel, channelHandoff: H, channelThread: T, channelContact: K, channelMessage: M, channelOutbox: O, channelRead: R } = schema
const MT = alias(T, 'mt')
const NO_THREAD = 'Không có hội thoại này'
const PAGE = 50
const MSG_PAGE = 100

// Điều kiện lọc nằm trong SQL (không quét rồi lọc ở bộ nhớ), nên trang và số đếm không phụ thuộc nhau.
const draftsE = sql`exists (select 1 from channel_message dm where dm.thread_id = ${T.id} and dm.draft and dm.direction = 'out')`
const failedE = sql`exists (select 1 from channel_outbox fo where fo.state = 'failed' and fo.channel_id = ${T.channelId} and exists (select 1 from channel_message fm where fm.id = fo.message_id and fm.thread_id = ${T.id}))`
const needsE = or(eq(T.state, 'needs_human'), eq(T.state, 'limited'), draftsE, failedE)!
const strangerE = and(eq(T.kind, 'direct'), eq(K.state, 'new'))!
/** GĐ 6E3: giờ tin cuối của dòng — dòng phòng lấy tin cuối của mọi hội thoại cùng phòng người xem thấy (RLS); không phòng thì của chính nó. */
const lastE = sql<Date | null>`coalesce((select max(t3.last_message_at) from channel_thread t3 where t3.room_id = ${T.roomId}), ${T.lastMessageAt})`
/** NC8a: hội thoại chưa có tin nào (widget mở phiên rồi chưa gõ: last_message_at trống) không hiện ở danh sách, không vào số đếm. Mở thẳng theo id vẫn được. */
const hasMsgE = sql`${lastE} is not null`
const unreadE = (me: string) => sql`(${lastE} is not null and coalesce((select r.read_at from channel_read r where r.thread_id = ${T.id} and r.user_id = ${me}), 'epoch'::timestamptz) < ${lastE})`
const filterE = (f: InboxFilterT, me: string) => ({
  all: undefined, needs: needsE, mine: eq(T.assigneeId, me), strangers: strangerE, groups: eq(T.state, 'pending_group'),
} as Record<InboxFilterT, SQL | undefined>)[f]
/** Hộp thư chỉ có hội thoại khách: kênh chế độ Thành viên (GĐ 6E1) là thread riêng của từng thành viên với bot, người trực không thấy. */
const guestOf = (col: AnyColumn) => sql`${col} in (select gc.id from channel gc where gc.audience = 'guest')`
/**
 * Hội thoại nguồn Thành viên (đã có lượt chạy từ kênh: channel_member_run) không bao giờ vào hộp thư, kể cả khi kênh đã đổi về Khách.
 * channel_member_run không GRANT cho aris_app nên đọc id bằng systemDb theo công ty, chỉ dùng để loại ra (không lộ gì thêm).
 */
export async function memberThreadIds(ctx: ChCtx): Promise<string[]> {
  const rows = await ctx.deps.systemDb.selectDistinct({ id: schema.channelMemberRun.channelThreadId }).from(schema.channelMemberRun).where(eq(schema.channelMemberRun.orgId, ctx.orgId))
  return rows.map((r) => r.id)
}
/**
 * GĐ 6E3: một dòng mỗi phòng — dòng của bot chính nếu người xem thấy được, không thì hội thoại vào phòng sớm nhất. Truy vấn con chạy dưới RLS nên chỉ so với hội thoại
 * người xem thấy. Nhóm chờ duyệt chưa có room_id nên vẫn là dòng riêng "Chờ duyệt".
 */
const joinedE = (col: string) => sql.raw(`coalesce(${col}.room_joined_at, 'infinity'::timestamptz)`)
const roomOneE = sql`(${T.roomId} is null or not exists (select 1 from channel_thread t2 join channel_room r2 on r2.id = t2.room_id
  where t2.room_id = ${T.roomId} and t2.id <> ${T.id} and (
    (t2.channel_id = r2.primary_channel_id and ${T.channelId} is distinct from r2.primary_channel_id)
    or ((t2.channel_id = r2.primary_channel_id) is not distinct from (${T.channelId} = r2.primary_channel_id)
      and (${joinedE('t2')}, t2.id) < (coalesce(${T.roomJoinedAt}, 'infinity'::timestamptz), ${T.id})))))`
async function guestE(ctx: ChCtx, oneRowPerRoom = true): Promise<SQL> {
  const ids = await memberThreadIds(ctx)
  return and(guestOf(T.channelId), ids.length ? notInArray(T.id, ids) : undefined, oneRowPerRoom ? roomOneE : undefined)!
}
/** Tin thuộc hội thoại khách: kênh đang ở Khách và hội thoại không phải nguồn Thành viên. */
async function guestMessage(ctx: ChCtx, col: AnyColumn): Promise<SQL> {
  const ids = await memberThreadIds(ctx)
  const notMember = ids.length ? sql` and gm.thread_id not in (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})` : sql``
  return sql`${col} in (select gm.id from channel_message gm join channel gc on gc.id = gm.channel_id where gc.audience = 'guest'${notMember})`
}
const msKey = (col: AnyColumn | SQL) => sql<string>`floor(extract(epoch from ${col}) * 1000)::bigint::text`

type Row = Awaited<ReturnType<typeof scanRows>>[number]
/** Thẻ chuyển người đang mở của hội thoại, hoặc của bất kỳ hội thoại nào cùng phòng (hộp thư hiện một dòng mỗi phòng). */
const openHandoffE = sql`h.closed_at is null and (h.thread_id = ${T.id} or h.thread_id in (select ht.id from channel_thread ht where ht.room_id = ${T.roomId}))`
const rowSelect = (me: string) => ({
  t: T, channelName: channel.name, channelKind: channel.kind, spaceId: channel.spaceId, ownerId: channel.ownerId, contactName: K.displayName, contactState: K.state, contactFirst: K.firstSeenAt,
  contactLastIn: K.lastInboundAt, contactFreeSent: K.freeSent, contactAvatar: K.avatarFileId, contactInfo: K.contactInfo, lastPage: K.lastPage,
  needs: sql<boolean>`${needsE}`, failed: sql<boolean>`${failedE}`, stranger: sql<boolean>`coalesce(${strangerE}, false)`, unread: sql<boolean>`${unreadE(me)}`,
  key: msKey(lastE), lastAt: sql<string | null>`${lastE}`,
  // NC4: lần chuyển người đang mở (mới nhất của phòng): lý do và đã nhắc chưa.
  reason: sql<string | null>`(select h.reason from channel_handoff h where ${openHandoffE} order by h.created_at desc limit 1)`,
  reminded: sql<boolean>`coalesce((select h.reminded_at is not null from channel_handoff h where ${openHandoffE} order by h.created_at desc limit 1), false)`,
})
const ts = (d: Date) => sql`${d.toISOString()}::timestamptz`
/** Ký tự đại diện của LIKE trong chữ người gõ: thoát để `%`, `_` khớp đúng chữ đó. */
const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`)
// Tên khách (riêng) hoặc tiêu đề (nhóm), gập không dấu — cùng cách hiện tên ở toThreads.
const nameFoldE = sql`aris_fold(coalesce(${K.displayName}, '') || ' ' || coalesce(${T.title}, ''))`
async function scanRows(tx: Tx, ctx: ChCtx, o: { channelId?: string; threadId?: string; filter?: InboxFilterT; before?: Date; at?: Date; limit?: number; since?: Date; match?: string; ids?: string[]; reason?: HandoffReason }) {
  return tx.select(rowSelect(ctx.user.id)).from(T).innerJoin(channel, eq(channel.id, T.channelId)).leftJoin(K, eq(K.id, T.contactId))
    // Mở thẳng một hội thoại theo id (kể cả hội thoại không phải dòng đại diện của phòng) vẫn được; RLS vẫn áp.
    // Lọc theo kênh: mỗi kênh một hội thoại mỗi nhóm, nên bỏ gộp phòng để dòng phòng hiện qua hội thoại của kênh lọc.
    // GĐ 7 P2: lấy theo id (Gần đây của ⌘K) giống mở một hội thoại — không gộp phòng; tìm theo chữ giống hộp thư — một dòng mỗi phòng.
    .where(and(await guestE(ctx, !o.threadId && !o.channelId && !o.ids), o.threadId ? undefined : hasMsgE, o.channelId ? eq(T.channelId, o.channelId) : undefined, o.threadId ? eq(T.id, o.threadId) : undefined, o.filter ? filterE(o.filter, ctx.user.id) : undefined,
      o.reason ? sql`exists (select 1 from channel_handoff h where ${openHandoffE} and h.reason = ${o.reason})` : undefined,
      o.before ? sql`${lastE} < ${ts(o.before)}` : undefined, o.at ? sql`(${lastE} >= ${ts(o.at)} and ${lastE} < ${ts(new Date(o.at.getTime() + 1))})` : undefined,
      o.since ? sql`${lastE} > ${ts(o.since)}` : undefined,
      o.match ? sql`${nameFoldE} like '%' || aris_fold(${likeEscape(o.match)}) || '%' escape '\\'` : undefined,
      o.ids ? inArray(T.id, o.ids) : undefined))
    .orderBy(sql`${lastE} desc nulls last`, desc(T.id)).limit(o.limit ?? 1)
}

/** Phân trang theo (mốc thời gian đến mili giây, id): con trỏ là mốc của dòng cuối trang. Dòng cùng mili giây với dòng cuối được đưa hết vào trang để không sót. */
async function timePage<R>(size: number, fetch: (limit: number, f: { before?: Date; at?: Date }) => Promise<R[]>, keyOf: (r: R) => number, idOf: (r: R) => string, before?: Date): Promise<{ page: R[]; next: Date | null }> {
  const rows = await fetch(size + 1, { before })
  if (rows.length <= size) return { page: rows, next: null }
  const last = keyOf(rows[size - 1]!)
  let page = rows.slice(0, size)
  let more = true
  if (keyOf(rows[size]!) === last) {
    const ties = await fetch(1000, { at: new Date(last) })
    const tied = new Set(ties.map(idOf))
    page = [...page.filter((r) => !tied.has(idOf(r)) && keyOf(r) !== last), ...ties]
    more = (await fetch(1, { before: new Date(last) })).length > 0
  }
  return { page, next: more ? new Date(last) : null }
}

/** Tin người trực của Messenger/Instagram/Zalo OA không có dòng hàng đợi: gõ thẳng trên nền tảng (echo), không biết ai gõ. */
const TYPED_ON = { messenger: 'Gõ từ Facebook', instagram: 'Gõ từ Instagram', zalo_oa: 'Gõ từ Zalo OA' } as const
const typedOnPlatform = (kind: string, ob: string | null) => (ob === null && isWindowKind(kind) ? TYPED_ON[kind] : null)

/** Thời hạn trả lời của hội thoại (chỉ hội thoại riêng của kênh có thời hạn). */
const windowOf = (r: Row, now = new Date()) =>
  r.t.kind === 'direct' ? replyWindow(r.channelKind, { lastInboundAt: r.contactLastIn ?? null, freeSent: r.contactFreeSent ?? 0 }, now) : { state: 'none' as const, until: null }

const needsHuman = (r: Row) => r.needs
const stranger = (r: Row) => r.stranger
const unread = (r: Row) => r.unread

/** Chữ tin cuối: dòng phòng lấy tin cuối của cả phòng (bỏ ghi chú hệ thống), dòng khác của chính hội thoại (cũng bỏ ghi chú hệ thống, vd. ghi chú nguồn của bot). */
async function lastTexts(tx: Tx, ctx: ChCtx, rows: Row[]): Promise<Map<string, string | null>> {
  if (!rows.length) return new Map()
  const plain = rows.filter((r) => !r.t.roomId), roomed = rows.filter((r) => r.t.roomId)
  const a = plain.length ? await tx.selectDistinctOn([M.threadId], { id: M.id, key: M.threadId, text: M.text, fileId: M.fileId }).from(M)
    .where(and(inArray(M.threadId, plain.map((r) => r.t.id)), eq(M.draft, false), ne(M.sender, 'system'))).orderBy(M.threadId, desc(M.createdAt)) : []
  const b = roomed.length ? await tx.selectDistinctOn([M.roomId], { id: M.id, key: M.roomId, text: M.text, fileId: M.fileId }).from(M)
    .where(and(inArray(M.roomId, roomed.map((r) => r.t.roomId!)), eq(M.draft, false), ne(M.sender, 'system'))).orderBy(M.roomId, desc(M.createdAt)) : []
  const keys = new Map<string, Buffer>()
  const out = new Map<string, string | null>()
  const put = async (r: Row, l: { id: string; text: string | null; fileId: string | null }) => {
    if (!keys.has(r.spaceId)) keys.set(r.spaceId, await channelSpaceKey(tx, ctx.deps.env.masterKey, r.spaceId))
    out.set(r.t.id, l.text ? openChannelText(keys.get(r.spaceId)!, l.id, l.text).slice(0, 200) : l.fileId ? '[Tệp]' : null)
  }
  for (const l of a) await put(plain.find((r) => r.t.id === l.key)!, l)
  for (const l of b) for (const r of roomed.filter((x) => x.t.roomId === l.key)) await put(r, l)
  return out
}

async function toThreads(tx: Tx, ctx: ChCtx, rows: Row[]): Promise<InboxThreadT[]> {
  const texts = await lastTexts(tx, ctx, rows)
  const names = await namesOf(ctx, rows.flatMap((r) => (r.t.assigneeId ? [r.t.assigneeId] : [])))
  return rows.map((r) => ({
    id: r.t.id, channelId: r.t.channelId, channelKind: r.channelKind as InboxThreadT['channelKind'], channelName: r.channelName, kind: r.t.kind as 'direct' | 'group',
    title: r.t.kind === 'group' ? r.t.title ?? 'Nhóm' : r.contactName ?? 'Khách', state: r.t.state as InboxThreadT['state'],
    needsHuman: needsHuman(r), stranger: stranger(r), lastText: texts.get(r.t.id) ?? null, lastAt: r.lastAt ? new Date(r.lastAt) : null, unread: unread(r),
    assignee: r.t.assigneeId ? { id: r.t.assigneeId, name: names.get(r.t.assigneeId) ?? '' } : null,
    avatarFileId: r.contactAvatar ?? null,
    roomId: r.t.roomId ?? null,
    reason: (r.reason as HandoffReason | null) ?? null, reasonLabel: r.reason ? REASON_LABEL[r.reason as HandoffReason] ?? null : null, reminded: r.reminded,
  }))
}

const ALL_FILTERS: InboxFilterT[] = ['all', 'needs', 'mine', 'strangers', 'groups']

/** Số đếm theo toàn bộ hội thoại người này thấy (không theo trang), một truy vấn. */
async function countThreads(tx: Tx, ctx: ChCtx, channelId?: string) {
  const me = ctx.user.id
  const f = (e: SQL | undefined) => (e ? sql<number>`(count(*) filter (where ${e}))::int` : sql<number>`count(*)::int`)
  const [r] = await tx.select({
    all: f(undefined), needs: f(needsE), mine: f(eq(T.assigneeId, me)), strangers: f(strangerE), groups: f(eq(T.state, 'pending_group')), unread: f(unreadE(me)),
  }).from(T).leftJoin(K, eq(K.id, T.contactId)).where(and(await guestE(ctx, !channelId), hasMsgE, channelId ? eq(T.channelId, channelId) : undefined)) as [Record<InboxFilterT | 'unread', number>]
  return r
}

export async function inboxList(ctx: ChCtx, input: { filter: InboxFilterT; reason?: HandoffReason; channelId?: string; before?: Date }) {
  await needFeature(ctx)
  return withTenant(ctx.deps.appDb, ctx.tenant, async (tx) => {
    const c = await countThreads(tx, ctx, input.channelId)
    const counts = Object.fromEntries(ALL_FILTERS.map((k) => [k, c[k]])) as Record<InboxFilterT, number>
    const { page, next } = await timePage(PAGE, (limit, p) => scanRows(tx, ctx, { channelId: input.channelId, filter: input.filter, reason: input.reason, limit, ...p }),
      (r) => Number(r.key), (r) => r.t.id, input.before)
    return { items: await toThreads(tx, ctx, page), counts, next }
  })
}

/** GĐ 7 P2: Khách của bảng ⌘K. Cùng scanRows/RLS của inboxList (không thêm, không bớt); chỉ trả tên, kênh, tên space. */
export async function inboxSearch(ctx: ChCtx, input: { q: string } | { ids: string[] }): Promise<{ items: InboxSearchItemT[] }> {
  await needFeature(ctx)
  return withTenant(ctx.deps.appDb, ctx.tenant, async (tx) => {
    const rows = await scanRows(tx, ctx, 'q' in input ? { match: input.q, limit: 8 } : { ids: input.ids, limit: 8 })
    const spaceIds = [...new Set(rows.map((r) => r.spaceId).filter((x): x is string => !!x))]
    const spaces = spaceIds.length ? await tx.select({ id: schema.space.id, name: schema.space.name }).from(schema.space).where(inArray(schema.space.id, spaceIds)) : []
    const nameOf = new Map(spaces.map((s) => [s.id, s.name]))
    return {
      items: rows.map((r) => ({
        id: r.t.id, channelId: r.t.channelId, channelKind: r.channelKind as InboxSearchItemT['channelKind'], channelName: r.channelName, kind: r.t.kind as 'direct' | 'group',
        title: r.t.kind === 'group' ? r.t.title ?? 'Nhóm' : r.contactName ?? 'Khách',
        spaceName: (r.spaceId && nameOf.get(r.spaceId)) || null,
      })),
    }
  })
}

/** Hội thoại người trực được thấy (RLS: kênh mình trực hoặc qua phòng); không thì NOT_FOUND. */
async function threadRow(tx: Tx, ctx: ChCtx, threadId: string): Promise<Row> {
  const [r] = await scanRows(tx, ctx, { threadId })
  if (!r) throw new ORPCError('NOT_FOUND', { message: NO_THREAD })
  return r
}
/**
 * GĐ 6E3: thủ tục ghi chỉ cho hội thoại của chính kênh mình (người nối/người trực). threadRow nay trả cả hội thoại thấy qua phòng,
 * nên thủ tục nào không áp cả phòng phải gọi hàm này (staffChannel: NOT_FOUND khi không trực kênh của hội thoại).
 */
async function ownThreadRow(tx: Tx, ctx: ChCtx, threadId: string): Promise<Row> {
  const r = await threadRow(tx, ctx, threadId)
  await staffChannel(tx, ctx, r.t.channelId)
  return r
}
export const NOT_ROOM_STAFF = 'Bạn không trực kênh nào trong phòng này'
/**
 * Hội thoại để gửi tin của người trực ở hội thoại có phòng: hội thoại trong phòng có kênh người đó trực — ưu tiên kênh bot chính,
 * không thì hội thoại vào phòng sớm nhất (room_joined_at). Không trực kênh nào trong phòng: FORBIDDEN. Không phòng: kênh của chính hội thoại.
 */
async function sendRow(tx: Tx, ctx: ChCtx, r: Row): Promise<Row> {
  if (!r.t.roomId) { await staffChannel(tx, ctx, r.t.channelId); return r }
  const [t] = await tx.select({ id: T.id }).from(T).innerJoin(schema.channelRoom, eq(schema.channelRoom.id, T.roomId))
    .where(and(eq(T.roomId, r.t.roomId), sql`${T.channelId} in (select aris_channel_ids())`))
    .orderBy(sql`(${T.channelId} = ${schema.channelRoom.primaryChannelId}) desc nulls last`, sql`${T.roomJoinedAt} asc nulls last`, asc(T.createdAt), asc(T.id)).limit(1)
  if (!t) throw new ORPCError('FORBIDDEN', { message: NOT_ROOM_STAFF })
  return t.id === r.t.id ? r : threadRow(tx, ctx, t.id)
}

export async function inboxThread(ctx: ChCtx, input: { threadId: string; before?: Date }): Promise<InboxThreadDetailT> {
  await needFeature(ctx)
  return withTenant(ctx.deps.appDb, ctx.tenant, async (tx) => {
    const r = await threadRow(tx, ctx, input.threadId)
    // GĐ 6E3: hội thoại có phòng hiện tin của cả phòng (mọi bot) cộng tin riêng của hội thoại này trước khi vào phòng.
    const { page: msgs, next: olderThan } = await timePage(MSG_PAGE, (limit, p) => tx.select({ m: M, key: msKey(M.createdAt), contactName: K.displayName, fName: schema.file.name, fMime: schema.file.mime, fSize: schema.file.size, ob: O.state, obErr: O.lastError, mBot: MT.botId, mailSubject: schema.channelMail.subject, mailFolder: schema.channelMail.folder, mailCcOnly: schema.channelMail.ccOnly })
      .from(M).leftJoin(K, eq(K.id, M.contactId)).leftJoin(schema.file, and(eq(schema.file.id, M.fileId), liveFile)).leftJoin(O, eq(O.messageId, M.id)).leftJoin(MT, eq(MT.id, M.threadId)).leftJoin(schema.channelMail, eq(schema.channelMail.messageId, M.id))
      .where(and(r.t.roomId ? or(eq(M.roomId, r.t.roomId), eq(M.threadId, r.t.id)) : eq(M.threadId, r.t.id), sql`not (${M.draft} and ${M.direction} = 'in')`, p.before ? lt(M.createdAt, p.before) : undefined, p.at ? and(gte(M.createdAt, p.at), lt(M.createdAt, new Date(p.at.getTime() + 1))) : undefined))
      .orderBy(desc(M.createdAt), desc(M.id)).limit(limit), (x) => Number(x.key), (x) => x.m.id, input.before)
    const key = await channelSpaceKey(tx, ctx.deps.env.masterKey, r.spaceId)
    const staffNames = await namesOf(ctx, msgs.flatMap((x) => (x.m.staffId ? [x.m.staffId] : [])))
    // Kênh của hội thoại: người xem thấy hội thoại qua phòng (không trực kênh này) vẫn đọc được kênh (thành viên space, channel_read).
    const [c] = await tx.select({ id: channel.id, ownerId: channel.ownerId, spaceId: channel.spaceId, defaultBotId: channel.defaultBotId, hoursFrom: channel.hoursFrom, hoursTo: channel.hoursTo }).from(channel).where(eq(channel.id, r.t.channelId))
    if (!c) throw new ORPCError('NOT_FOUND', { message: NO_THREAD })
    const bots = await tx.select({ id: schema.bot.id, name: schema.bot.name, mascot: schema.bot.mascot }).from(schema.bot)
      .where(and(eq(schema.bot.spaceId, c.spaceId), sql`${schema.bot.archivedAt} is null and ${schema.bot.deletedAt} is null and ${schema.bot.engine} <> 'agent'`)).orderBy(asc(schema.bot.name))
    // Bot mặc định của kênh đứng đầu: ô chọn "Cho bot trả lời"/"Duyệt" lấy bot đầu danh sách làm giá trị sẵn.
    bots.sort((a, b) => Number(b.id === c.defaultBotId) - Number(a.id === c.defaultBotId))
    // Tin bot trong phòng: bot của hội thoại chứa tin (tên + linh vật trên bong bóng); bot đã lưu trữ thì tra riêng.
    const msgBotIds = [...new Set(msgs.flatMap((x) => (x.m.sender === 'bot' && x.mBot && !bots.some((b) => b.id === x.mBot) ? [x.mBot] : [])))]
    const extraBots = msgBotIds.length ? await tx.select({ id: schema.bot.id, name: schema.bot.name, mascot: schema.bot.mascot }).from(schema.bot).where(inArray(schema.bot.id, msgBotIds)) : []
    const botOf = (id: string | null) => (id ? bots.find((b) => b.id === id) ?? extraBots.find((b) => b.id === id) ?? null : null)
    // Nháp trong phòng có thể do bot kênh khác soạn: chỉ người trực kênh của nháp gửi/bỏ được (web ẩn nút với người khác).
    const draftChannels = [...new Set(msgs.flatMap((x) => (x.m.draft ? [x.m.channelId] : [])))]
    const mineDraft = new Set(draftChannels.length ? (await tx.select({ id: channel.id }).from(channel).where(and(inArray(channel.id, draftChannels), sql`${channel.id} in (select aris_channel_ids())`))).map((x) => x.id) : [])
    const messages: InboxMessageT[] = msgs.slice().reverse().map((x) => ({
      id: x.m.id, direction: x.m.direction as 'in' | 'out', sender: x.m.sender as InboxMessageT['sender'],
      senderName: x.m.sender === 'contact' ? x.contactName : x.m.sender === 'staff' ? typedOnPlatform(r.channelKind, x.ob) ?? staffNames.get(x.m.staffId ?? '') ?? null : null,
      // Tin gửi ra không chữ, không thẻ là tin chỉ có tệp: tệp đã xoá (dọn hẳn thì fileId cũng mất) thì nói rõ thay vì bong bóng trống.
      text: x.m.text ? openChannelText(key, x.m.id, x.m.text) : x.m.direction === 'out' && !x.fName && !x.m.card ? '[Tệp đã xoá]' : null,
      file: x.m.fileId && x.fName ? { id: x.m.fileId, name: x.fName, mime: x.fMime!, size: x.fSize! } : null,
      draft: x.m.draft, failed: x.ob === 'failed', pending: x.ob === 'queued', contactId: x.m.contactId, createdAt: x.m.createdAt, failText: x.ob === 'failed' ? sendFailText(x.obErr) : null,
      bot: x.m.sender === 'bot' ? botOf(x.mBot ?? r.t.botId) : null,
      draftMine: !x.m.draft || mineDraft.has(x.m.channelId),
      subject: x.mailSubject ? openMail(key, x.m.id, x.mailSubject) : null, mailFolder: (x.mailFolder as InboxMessageT['mailFolder']) ?? null, ccOnly: x.mailFolder ? x.mailCcOnly : null,
      voice: x.m.voiceState ? { state: x.m.voiceState as 'pending' | 'done' | 'failed', seconds: x.m.voiceSec ?? null, transcript: x.m.transcript ? openChannelText(key, x.m.id, x.m.transcript) : null } : null,
    }))
    const staffIds = await staffIdsOf(tx, ctx, r)
    const names = await namesOf(ctx, staffIds)
    const [base] = await toThreads(tx, ctx, [r])
    const tz = await ownerTimezone(ctx.deps.systemDb, c.ownerId)
    // NC4: thẻ chuyển người (dòng mở). Chữ tóm tắt/gợi ý mã hoá bằng khoá space, giải mã cùng cách chữ tin; RLS chỉ cho người trực của kênh đọc.
    const [h] = await tx.select().from(H).where(and(r.t.roomId ? inArray(H.threadId, tx.select({ id: T.id }).from(T).where(eq(T.roomId, r.t.roomId))) : eq(H.threadId, r.t.id), isNull(H.closedAt))).orderBy(desc(H.createdAt)).limit(1)
    const hours = { from: c.hoursFrom, to: c.hoursTo }
    const timed = c.hoursFrom !== null && c.hoursTo !== null
    const now = new Date()
    const handoff = h ? {
      reason: h.reason as HandoffReason, reasonLabel: REASON_LABEL[h.reason as HandoffReason], source: h.source as 'bot' | 'system', briefState: h.briefState as 'ready' | 'pending' | 'none',
      createdAt: h.createdAt, summary: h.summary ? openChannelText(key, h.id, h.summary) : null, suggestedReply: h.suggestedReply ? openChannelText(key, h.id, h.suggestedReply) : null,
      afterHours: h.reason === 'after_hours' || (timed && !inWorkHours(hours, tz, h.createdAt)),
    } : null
    const workHours = timed ? { inside: inWorkHours(hours, tz, now), openLabel: formatOpen(hours, tz, nextOpen(hours, tz, now), now) } : null
    // NC4 Email: người nhận thư trả lời = địa chỉ trả lời của thư khách mới nhất; tiêu đề "Re: …" (một lần).
    let mailTo: InboxThreadDetailT['mailTo'] = null
    if (r.channelKind === 'email') {
      const [lm] = await tx.select({ id: schema.channelMail.messageId, subject: schema.channelMail.subject, replyTo: schema.channelMail.replyTo, fromAddr: schema.channelMail.fromAddr }).from(schema.channelMail)
        .where(and(eq(schema.channelMail.threadId, r.t.id), eq(schema.channelMail.folder, 'inbox'))).orderBy(desc(schema.channelMail.createdAt), desc(schema.channelMail.messageId)).limit(1)
      if (lm) mailTo = { address: lm.replyTo || lm.fromAddr, subject: replySubject(lm.subject ? openMail(key, lm.id, lm.subject) : null) }
    }
    return {
      ...base!, handoff, workHours, mailTo,
      contact: r.t.contactId && r.contactName ? { id: r.t.contactId, name: r.contactName, firstSeenAt: r.contactFirst!, state: r.contactState as 'new' | 'allowed' | 'blocked', avatarFileId: r.contactAvatar ?? null } : null,
      contactInfo: r.channelKind === 'web_widget' ? r.contactInfo ?? null : null, lastPage: r.channelKind === 'web_widget' ? r.lastPage ?? null : null,
      replyWindow: windowOf(r),
      bot: bots.find((b) => b.id === r.t.botId) ?? null, bots, staff: staffIds.map((id) => ({ id, name: names.get(id) ?? '' })),
      humanUntil: r.t.humanUntil, overrideToday: r.t.limitOverrideDay === localDay(new Date(), tz), messages, hasOlder: olderThan !== null,
      room: r.t.roomId ? await roomOf(tx, ctx, r.t.roomId) : null, joinRoom: await joinRoomHint(tx, r),
    }
  })
}

/** Nhóm chờ duyệt mà space đã có phòng cùng nhóm (bot khác của space đã ở đó): "Vào phòng sẵn có <tên>". RLS phòng: chỉ phòng người xem thấy. */
async function joinRoomHint(tx: Tx, r: Row): Promise<{ title: string } | null> {
  if (r.t.state !== 'pending_group' || r.t.kind !== 'group' || !isRoomKind(r.channelKind)) return null
  const [c0] = await tx.select({ externalRef: channel.externalRef }).from(channel).where(eq(channel.id, r.t.channelId))
  const [rm] = await tx.select({ title: schema.channelRoom.title }).from(schema.channelRoom).where(and(eq(schema.channelRoom.platform, r.channelKind),
    eq(schema.channelRoom.externalId, roomExternalId({ kind: r.channelKind, externalRef: c0?.externalRef ?? null }, r.t.externalId)), eq(schema.channelRoom.spaceId, r.spaceId)))
  return rm ? { title: rm.title } : null
}

/**
 * Người trực của hội thoại. Có phòng: người nối và người trực của mọi kênh trong phòng (người phụ trách áp cả phòng) — đọc bằng systemDb
 * vì channel_member chỉ hiện kênh mình trực; chỉ gọi sau khi RLS đã cho thấy hội thoại. Không phòng: như cũ (RLS).
 */
async function staffIdsOf(tx: Tx, ctx: ChCtx, r: Row): Promise<string[]> {
  if (!r.t.roomId) {
    const c = await staffChannel(tx, ctx, r.t.channelId)
    return [c.ownerId, ...(await tx.select({ u: schema.channelMember.userId }).from(schema.channelMember).where(eq(schema.channelMember.channelId, c.id))).map((s) => s.u)]
  }
  const chans = await roomChannelIds(ctx, r.t.roomId)
  if (!chans.length) return []
  const sys = ctx.deps.systemDb
  const owners = await sys.select({ u: channel.ownerId }).from(channel).where(and(inArray(channel.id, chans), eq(channel.orgId, ctx.orgId))).orderBy(asc(channel.createdAt))
  const members = await sys.select({ u: schema.channelMember.userId }).from(schema.channelMember).where(and(inArray(schema.channelMember.channelId, chans), eq(schema.channelMember.orgId, ctx.orgId)))
  return [...new Set([...owners.map((x) => x.u), ...members.map((x) => x.u)])]
}

const ok = { ok: true as const }
const PENDING = 'Duyệt nhóm này trước đã'
const DRAFT_HUMAN_ONLY = 'Quá 24 giờ: chỉ người trực tự gõ trả lời được.'
const DRAFT_OVER_FREE = 'Nháp dài hơn số tin miễn phí còn lại: tự gõ trả lời.'
const notPending = (r: Row) => { if (r.t.state === 'pending_group') throw new ORPCError('BAD_REQUEST', { message: PENDING }) }
const setT = (tx: Tx, id: string, patch: Partial<typeof T.$inferInsert>) => tx.update(T).set(patch).where(eq(T.id, id))
/**
 * GĐ 6E3: khoá dòng phòng (FOR UPDATE) trước mọi khoá hội thoại của phòng — cùng thứ tự với apps/channels (ingest, lượt phòng, gom),
 * tránh deadlock khi người trực thao tác đúng lúc lượt phòng ghi. RLS channel_room_update (người trực của một kênh trong phòng khách) cho khoá.
 */
const lockRoom = async (tx: Tx, roomId: string | null | undefined) => {
  if (!roomId) return
  const got = await tx.select({ id: schema.channelRoom.id }).from(schema.channelRoom).where(eq(schema.channelRoom.id, roomId)).for('update')
  // RLS đổi mà không khoá được: lộ ra thay vì âm thầm mất thứ tự khoá (chỉ id phòng).
  if (!got.length) console.warn(`[api] không khoá được phòng ${roomId}`)
}
/** GĐ 6E3: hội thoại có phòng áp mọi hội thoại của phòng (RLS channel_thread_room cho phép), khoá dòng phòng trước; không thì chỉ hội thoại này. */
const setScope = async (tx: Tx, r: Row, patch: Partial<typeof T.$inferInsert>, where?: SQL) => {
  await lockRoom(tx, r.t.roomId)
  await tx.update(T).set(patch).where(and(r.t.roomId ? eq(T.roomId, r.t.roomId) : eq(T.id, r.t.id), where))
}

/** Hạn bot im khi người trực trả lời hay tiếp quản: yield_min phút của kênh (cột đã cấp SELECT cho aris_app, qua RLS). */
const holdMs = async (tx: Tx, r: Row): Promise<Date> => {
  const [c] = await tx.select({ yieldMin: channel.yieldMin }).from(channel).where(eq(channel.id, r.t.channelId))
  return new Date(Date.now() + (c?.yieldMin ?? 10) * 60_000)
}

/** NC4: nhịp gõ của người trực. Chỉ hội thoại của kênh mình trực; bot dời lượt tới CARE.typingHoldMs sau nhịp cuối (trần ở apps/channels). */
export async function channelsTyping(ctx: ChCtx, input: { threadId: string; typing: boolean }) {
  await needFeature(ctx)
  await withTenant(ctx.deps.appDb, ctx.tenant, async (tx) => {
    const r = await ownThreadRow(tx, ctx, input.threadId)
    await setScope(tx, r, { staffTypingUntil: input.typing ? new Date(Date.now() + CARE.typingHoldMs) : null })
  })
  return ok
}

export async function inboxSend(ctx: ChCtx, input: { threadId: string; text?: string; fileId?: string; paid?: boolean }) {
  await needFeature(ctx)
  await withTenant(ctx.deps.appDb, ctx.tenant, async (tx) => {
    const shown = await threadRow(tx, ctx, input.threadId)
    if (shown.t.state === 'pending_group') throw new ORPCError('BAD_REQUEST', { message: 'Duyệt nhóm trước khi trả lời' })
    // GĐ 6E3: ở dòng phòng, tin đi qua hội thoại trong phòng mà người gửi trực (tin vẫn ghi room_id); RLS chèn tin đòi kênh mình trực.
    const r = await sendRow(tx, ctx, shown)
    if (r.t.state === 'pending_group') throw new ORPCError('BAD_REQUEST', { message: 'Duyệt nhóm trước khi trả lời' })
    // Khoá phòng trước khi chèn tin (khoá khoá ngoại lên hội thoại) và trước setScope.
    await lockRoom(tx, r.t.roomId)
    // GĐ 6E2: không gửi khi đã hết hạn; Zalo OA ngoài khoảng miễn phí phải xác nhận tính phí (hàng đợi kiểm lại trước khi gửi).
    const w = windowOf(r)
    if (w.state === 'closed') throw new ORPCError('BAD_REQUEST', { message: 'Đã hết hạn trả lời' })
    // Zalo OA còn hạn miễn phí nhưng tin này vượt 8 tin miễn phí (chữ dài Zalo cắt nhiều phần): xác nhận như hạn paid.
    const parts = input.fileId ? 1 : zaloOaParts({ text: input.text ?? '' })
    const needPaid = w.state === 'paid' || zaloOaOverflow(r.channelKind, w, r.contactFreeSent ?? 0, parts)
    if (needPaid && !input.paid) throw new ORPCError('PRECONDITION_FAILED', { message: PAID_TITLE })
    if (input.fileId) {
      const [f] = await tx.select({ id: schema.file.id }).from(schema.file).where(and(eq(schema.file.id, input.fileId), eq(schema.file.botId, r.t.botId ?? ''), eq(schema.file.folder, CUSTOMER_FOLDER), liveFile))
      if (!f) throw new ORPCError('BAD_REQUEST', { message: 'Chỉ gửi được tệp trong "Cho khách" của bot' })
    }
    const key = await channelSpaceKey(tx, ctx.deps.env.masterKey, r.spaceId)
    const id = randomUUID()
    await tx.insert(M).values({ id, orgId: ctx.orgId, channelId: r.t.channelId, threadId: r.t.id, direction: 'out', sender: 'staff', staffId: ctx.user.id,
      text: input.text ? sealChannelText(key, id, input.text) : null, fileId: input.fileId ?? null, paidOk: needPaid && !!input.paid, roomId: r.t.roomId ?? null })
    await tx.insert(O).values({ orgId: ctx.orgId, channelId: r.t.channelId, messageId: id })
    // Người trực gửi tin: tiếp quản, bot im yield_min phút của kênh (mỗi tin dời lại); có phòng thì cả phòng. Gửi tin xong là hết "đang gõ".
    await setScope(tx, r, { state: 'human', humanUntil: await holdMs(tx, r), turnDueAt: null, staffTypingUntil: null })
    return r.t.id
  }).then((threadId) => markHandoffAnswered(ctx.deps.systemDb, threadId, ctx.user.id, new Date()))
  await ctx.deps.channels.kick()
  return ok
}

export async function inboxTakeover(ctx: ChCtx, input: { threadId: string }) {
  await needFeature(ctx)
  await withTenant(ctx.deps.appDb, ctx.tenant, async (tx) => { const r = await threadRow(tx, ctx, input.threadId); notPending(r); await setScope(tx, r, { state: 'human', humanUntil: await holdMs(tx, r), turnDueAt: null }); return r.t.id })
    .then((threadId) => markHandoffAnswered(ctx.deps.systemDb, threadId, ctx.user.id, new Date()))
  return ok
}

/** Trả cho bot: không tự trả lời bù; lượt kế tiếp bot đọc các tin trong lúc tiếp quản. */
export async function inboxRelease(ctx: ChCtx, input: { threadId: string }) {
  await needFeature(ctx)
  const released = await withTenant(ctx.deps.appDb, ctx.tenant, async (tx) => {
    const r = await threadRow(tx, ctx, input.threadId)
    // Chỉ hội thoại đang do người trực giữ mới trả về bot; trạng thái khác (nhóm chờ duyệt, cần người, giới hạn) giữ nguyên.
    await setScope(tx, r, { state: 'bot', humanUntil: null }, eq(T.state, 'human'))
    return r.t.state === 'human' ? r.t.id : null
  })
  if (released) await closeHandoff(ctx.deps.systemDb, released, new Date())
  return ok
}

export async function inboxAssign(ctx: ChCtx, input: { threadId: string; userId: string | null }) {
  await needFeature(ctx)
  await withTenant(ctx.deps.appDb, ctx.tenant, async (tx) => {
    const r = await threadRow(tx, ctx, input.threadId)
    // Có phòng: người trực của một kênh bất kỳ trong phòng; người phụ trách áp cả phòng (email báo đúng người dù tin tới qua bot nào).
    if (input.userId && !(await staffIdsOf(tx, ctx, r)).includes(input.userId)) throw new ORPCError('BAD_REQUEST', { message: 'Người này không trực kênh' })
    await setScope(tx, r, { assigneeId: input.userId })
    return input.userId && input.userId !== r.t.assigneeId ? r.t.id : null
  }).then((threadId) => (threadId ? markHandoffAnswered(ctx.deps.systemDb, threadId, input.userId, new Date()) : undefined))
  return ok
}

export async function inboxSetBot(ctx: ChCtx, input: { threadId: string; botId: string }) {
  await needFeature(ctx)
  await withTenant(ctx.deps.appDb, ctx.tenant, async (tx) => { const r = await ownThreadRow(tx, ctx, input.threadId); notPending(r); await usableBot(tx, ctx, input.botId, r.spaceId); await setT(tx, r.t.id, { botId: input.botId }) })
  return ok
}

/** Ai đang nhắn tới → Cho bot trả lời: khách thành allowed, bot trả lời ngay các tin đang chờ. */
export async function inboxAllowStranger(ctx: ChCtx, input: { threadId: string; botId: string }) {
  await needFeature(ctx)
  await withTenant(ctx.deps.appDb, ctx.tenant, async (tx) => {
    const r = await ownThreadRow(tx, ctx, input.threadId)
    if (r.t.kind !== 'direct' || r.contactState !== 'new' || !r.t.contactId) throw new ORPCError('BAD_REQUEST', { message: 'Chỉ áp cho khách mới nhắn tới' })
    await usableBot(tx, ctx, input.botId, r.spaceId)
    await tx.update(K).set({ state: 'allowed' }).where(eq(K.id, r.t.contactId))
    await setT(tx, r.t.id, { botId: input.botId, state: 'bot', turnDueAt: new Date() })
  })
  return ok
}

export async function inboxBlock(ctx: ChCtx, input: { threadId: string; contactId?: string }) {
  await needFeature(ctx)
  const blocked = await withTenant(ctx.deps.appDb, ctx.tenant, async (tx): Promise<string | null> => {
    const r = await threadRow(tx, ctx, input.threadId)
    const target = r.t.kind === 'group' ? input.contactId : r.t.contactId
    if (!target) throw new ORPCError('BAD_REQUEST', { message: 'Chọn thành viên cần chặn' })
    if (r.t.kind === 'group') {
      const [seen] = await tx.select({ id: M.id }).from(M).where(and(r.t.roomId ? eq(M.roomId, r.t.roomId) : eq(M.threadId, r.t.id), eq(M.contactId, target))).limit(1)
      if (!seen) throw new ORPCError('BAD_REQUEST', { message: 'Thành viên này chưa nhắn trong nhóm' })
    }
    if (r.t.kind === 'group' && r.t.roomId) {
      // Có phòng: chặn mọi dòng liên hệ cùng mã người trong các kênh của phòng. aris_app chỉ sửa liên hệ kênh mình trực, nên kiểm quyền sửa phòng
      // bằng RLS (aris_room_edit_ids) rồi ghi bằng systemDb. Liên hệ đã nhắn trong phòng nên RLS channel_contact_room cho đọc mã người.
      if (!(await canEditRoom(tx, r.t.roomId))) throw new ORPCError('FORBIDDEN', { message: 'Bạn không sửa được phòng này' })
      const [k] = await tx.select({ ext: K.externalId }).from(K).where(eq(K.id, target))
      if (!k) throw new ORPCError('NOT_FOUND', { message: 'Không có khách này' })
      const chans = await roomChannelIds(ctx, r.t.roomId)
      await ctx.deps.systemDb.update(K).set({ state: 'blocked' }).where(and(eq(K.orgId, ctx.orgId), eq(K.externalId, k.ext), inArray(K.channelId, chans)))
      return null
    }
    await staffChannel(tx, ctx, r.t.channelId)
    const done = await tx.update(K).set({ state: 'blocked' }).where(and(eq(K.id, target), eq(K.channelId, r.t.channelId))).returning({ id: K.id })
    if (!done.length) throw new ORPCError('NOT_FOUND', { message: 'Không có khách này' })
    if (r.t.kind === 'direct') await setT(tx, r.t.id, { turnDueAt: null })
    return r.t.kind === 'direct' ? r.t.id : null
  })
  if (blocked) await closeHandoff(ctx.deps.systemDb, blocked, new Date())
  return ok
}

export async function inboxApproveGroup(ctx: ChCtx, input: { threadId: string; botId: string }) {
  await needFeature(ctx)
  const kind = await withTenant(ctx.deps.appDb, ctx.tenant, async (tx) => {
    const r = await ownThreadRow(tx, ctx, input.threadId)
    if (r.t.state !== 'pending_group') throw new ORPCError('BAD_REQUEST', { message: 'Nhóm này đã được duyệt' })
    await usableBot(tx, ctx, input.botId, r.spaceId)
    await setT(tx, r.t.id, { state: 'bot', botId: input.botId })
    return r.channelKind
  })
  // GĐ 6E3: duyệt xong thì vào phòng của nhóm (tạo nếu chưa có). systemDb chỉ chạy sau khi RLS đã cho duyệt hội thoại này.
  if (isRoomKind(kind)) await ctx.deps.systemDb.transaction(async (tx) => { await joinRoom(tx, { threadId: input.threadId, audience: 'guest' }) })
  return ok
}

/** GĐ 6E3: đánh dấu / bỏ đánh dấu người gửi tự động — mọi dòng liên hệ cùng mã người trong các kênh của phòng. */
export async function inboxMarkAutomated(ctx: ChCtx, input: { threadId: string; contactId: string; automated: boolean }) {
  await needFeature(ctx)
  const p = await withTenant(ctx.deps.appDb, ctx.tenant, async (tx) => {
    const r = await threadRow(tx, ctx, input.threadId)
    if (!r.t.roomId) throw new ORPCError('BAD_REQUEST', { message: 'Chỉ áp cho nhóm có phòng' })
    if (!(await canEditRoom(tx, r.t.roomId))) throw new ORPCError('FORBIDDEN', { message: 'Bạn không sửa được phòng này' })
    return { roomId: r.t.roomId }
  })
  // Cột automated chỉ systemDb ghi. Chỉ nhận liên hệ có ít nhất một tin trong phòng (khách chỉ nhắn riêng với kênh khác: không).
  const [k] = await ctx.deps.systemDb.select({ ext: K.externalId }).from(K).where(and(eq(K.id, input.contactId), eq(K.orgId, ctx.orgId), inRoomE(p.roomId)))
  if (!k) throw new ORPCError('NOT_FOUND', { message: 'Không có khách này' })
  await markRoomContactAutomated(ctx.deps.systemDb, { roomId: p.roomId, externalId: k.ext, automated: input.automated })
  return ok
}

export async function inboxRejectGroup(ctx: ChCtx, input: { threadId: string }) {
  await needFeature(ctx)
  await withTenant(ctx.deps.appDb, ctx.tenant, async (tx) => {
    // GĐ 6E3: chỉ nhóm chờ duyệt (chưa có phòng) của kênh mình — leave chạy systemDb, xoá hội thoại và cho bot rời nhóm.
    const r = await ownThreadRow(tx, ctx, input.threadId)
    if (r.t.kind !== 'group') throw new ORPCError('BAD_REQUEST', { message: 'Không phải nhóm' })
    if (r.t.state !== 'pending_group') throw new ORPCError('BAD_REQUEST', { message: 'Chỉ từ chối được nhóm đang chờ duyệt' })
  })
  try { await ctx.deps.channels.leave({ threadId: input.threadId }) } catch (e) { fromChannelsError(e) }
  return ok
}

/**
 * Cho tiếp hôm nay: bỏ giới hạn ngày tới hết ngày (múi giờ của người nối); giới hạn giờ vẫn áp.
 * Không hẹn lượt: tin lúc chạm giới hạn đã đánh đọc (không trả lời dồn), tin khách mới tự hẹn lượt.
 */
export async function inboxOverrideToday(ctx: ChCtx, input: { threadId: string }) {
  await needFeature(ctx)
  await withTenant(ctx.deps.appDb, ctx.tenant, async (tx) => {
    const r = await ownThreadRow(tx, ctx, input.threadId)
    const today = localDay(new Date(), await ownerTimezone(ctx.deps.systemDb, r.ownerId))
    if (!r.t.roomId) { await setT(tx, r.t.id, { limitOverrideDay: today, ...(r.t.state === 'limited' ? { state: 'bot' } : {}) }); return }
    // GĐ 6E3: giới hạn áp cả phòng nên cho tiếp cũng áp cả phòng (khoá phòng trước): mọi hội thoại nhận cho tiếp hôm nay, "limited" về "bot".
    await setScope(tx, r, { limitOverrideDay: today })
    await setScope(tx, r, { state: 'bot' }, eq(T.state, 'limited'))
  })
  return ok
}

export async function inboxRetry(ctx: ChCtx, input: { messageId: string }) {
  await needFeature(ctx)
  await withTenant(ctx.deps.appDb, ctx.tenant, async (tx) => {
    const done = await tx.update(O).set({ state: 'queued', attempts: 0, nextAt: new Date(), lastError: null })
      .where(and(eq(O.messageId, input.messageId), eq(O.state, 'failed'), guestOf(O.channelId), await guestMessage(ctx, O.messageId))).returning({ id: O.id })
    if (!done.length) throw new ORPCError('NOT_FOUND', { message: 'Không có tin lỗi này' })
  })
  await ctx.deps.channels.kick()
  return ok
}

export async function inboxDraftSend(ctx: ChCtx, input: { messageId: string; text?: string }) {
  await needFeature(ctx)
  await withTenant(ctx.deps.appDb, ctx.tenant, async (tx) => {
    const [m] = await tx.select({ id: M.id, threadId: M.threadId, channelId: M.channelId, text: M.text, fileId: M.fileId }).from(M).where(and(eq(M.id, input.messageId), eq(M.draft, true), eq(M.direction, 'out')))
    if (!m) throw new ORPCError('NOT_FOUND', { message: 'Không có nháp này' })
    const r = await ownThreadRow(tx, ctx, m.threadId)
    // GĐ 6E2: nháp do bot soạn chỉ gửi khi còn trong hạn miễn phí. Hạn `human` (Meta quá 24 giờ): tag HUMAN_AGENT chỉ dành cho tin
    // người trực tự gõ, nên từ chối. draftSend không có cờ xác nhận tính phí: Zalo OA đang tính phí thì từ chối; nháp không bao giờ mang paid_ok.
    const w = windowOf(r)
    if (w.state === 'closed') throw new ORPCError('BAD_REQUEST', { message: 'Đã hết hạn trả lời' })
    if (w.state === 'human') throw new ORPCError('BAD_REQUEST', { message: DRAFT_HUMAN_ONLY })
    if (w.state === 'paid') throw new ORPCError('PRECONDITION_FAILED', { message: PAID_TITLE })
    const key = await channelSpaceKey(tx, ctx.deps.env.masterKey, r.spaceId)
    if (r.channelKind === 'zalo_oa' && w.state === 'free') {
      const body = input.text ?? (m.text ? openChannelText(key, m.id, m.text) : '')
      const parts = m.fileId && !input.text ? 1 : zaloOaParts({ text: body })
      if (zaloOaOverflow(r.channelKind, w, r.contactFreeSent ?? 0, parts)) throw new ORPCError('BAD_REQUEST', { message: DRAFT_OVER_FREE })
    }
    const text = input.text ? sealChannelText(key, m.id, input.text) : undefined
    const done = await tx.update(M).set({ draft: false, ...(text ? { text } : {}) }).where(and(eq(M.id, m.id), eq(M.draft, true))).returning({ id: M.id })
    if (!done.length) throw new ORPCError('NOT_FOUND', { message: 'Không có nháp này' })
    await tx.insert(O).values({ orgId: ctx.orgId, channelId: m.channelId, messageId: m.id })
  })
  await ctx.deps.channels.kick()
  return ok
}

export async function inboxDraftDiscard(ctx: ChCtx, input: { messageId: string }) {
  await needFeature(ctx)
  await withTenant(ctx.deps.appDb, ctx.tenant, async (tx) => {
    const done = await tx.delete(M).where(and(eq(M.id, input.messageId), eq(M.draft, true), eq(M.direction, 'out'), await guestMessage(ctx, M.id))).returning({ id: M.id })
    if (!done.length) throw new ORPCError('NOT_FOUND', { message: 'Không có nháp này' })
  })
  return ok
}

export async function inboxMarkRead(ctx: ChCtx, input: { threadId: string }) {
  await needFeature(ctx)
  await withTenant(ctx.deps.appDb, ctx.tenant, async (tx) => {
    await threadRow(tx, ctx, input.threadId)
    await tx.insert(R).values({ threadId: input.threadId, userId: ctx.user.id, orgId: ctx.orgId }).onConflictDoUpdate({ target: [R.threadId, R.userId], set: { readAt: new Date() } })
  })
  return ok
}

/** Mục thanh trái và thông báo trình duyệt: chỉ id hội thoại, tên kênh, loại việc. */
export async function inboxSummary(ctx: ChCtx): Promise<InboxSummaryT> {
  // Không ném lỗi: thanh trái hỏi mỗi vài giây; tắt thì ẩn mục (off: true).
  if (!(await featureOn(ctx.deps.systemDb, ctx.orgId, 'customer_care'))) return { show: false, off: true, unread: 0, needs: 0, alerts: [] }
  return withTenant(ctx.deps.appDb, ctx.tenant, async (tx) => {
    const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(channel).where(and(sql`${channel.id} in (select aris_channel_ids())`, eq(channel.audience, 'guest'))) as [{ n: number }]
    if (!n) return { show: false, off: false, unread: 0, needs: 0, alerts: [] }
    const c = await countThreads(tx, ctx)
    const rows = await scanRows(tx, ctx, { since: new Date(Date.now() - 30 * 60_000), limit: 200 })
    const alerts = rows.flatMap((r) => {
      const kind = r.t.state === 'pending_group' ? 'group' : stranger(r) ? 'stranger' : r.t.state === 'limited' ? 'limited' : r.failed ? 'failed' : needsHuman(r) ? 'needs' : null
      return kind ? [{ threadId: r.t.id, channelName: r.channelName, kind, at: r.t.lastMessageAt! } as const] : []
    }).slice(0, 20)
    return { show: true, off: false, unread: c.unread, needs: c.needs, alerts }
  })
}

/** NC4 Email: thư gốc đầy đủ của một tin. RLS channel_mail chỉ cho người trực của kênh thấy dòng: không thấy thì NOT_FOUND (cũng cho tin không phải thư). Tệp: các tin tệp cùng hội thoại mang mã thư + ":f<n>". */
export async function inboxMailOriginal(ctx: ChCtx, input: { messageId: string }): Promise<MailOriginalT> {
  await needFeature(ctx)
  return withTenant(ctx.deps.appDb, ctx.tenant, async (tx) => {
    const [m] = await tx.select({ mail: schema.channelMail, ext: M.externalId, spaceId: channel.spaceId }).from(schema.channelMail)
      .innerJoin(M, eq(M.id, schema.channelMail.messageId)).innerJoin(channel, eq(channel.id, schema.channelMail.channelId))
      .where(eq(schema.channelMail.messageId, input.messageId))
    if (!m) throw new ORPCError('NOT_FOUND', { message: 'Không có thư này' })
    const key = await channelSpaceKey(tx, ctx.deps.env.masterKey, m.spaceId)
    const prefix = m.ext ? `${m.ext}:f` : null
    const files = prefix ? await tx.select({ id: schema.file.id, name: schema.file.name }).from(M).innerJoin(schema.file, and(eq(schema.file.id, M.fileId), liveFile))
      .where(and(eq(M.threadId, m.mail.threadId), sql`left(${M.externalId}, ${prefix.length}) = ${prefix}`)).orderBy(asc(M.createdAt), asc(M.id)) : []
    return {
      from: m.mail.fromAddr, to: m.mail.toAddrs, cc: m.mail.ccAddrs, at: m.mail.sentAt ? m.mail.sentAt.toISOString() : null,
      subject: m.mail.subject ? openMail(key, m.mail.messageId, m.mail.subject) : null,
      text: m.mail.fullText ? openMail(key, m.mail.messageId, m.mail.fullText) : '', files,
    }
  })
}

export async function inboxCustomerFiles(ctx: ChCtx, input: { threadId: string }) {
  await needFeature(ctx)
  return withTenant(ctx.deps.appDb, ctx.tenant, async (tx) => {
    // Cùng hội thoại gửi như inboxSend (dòng phòng: hội thoại trong phòng người xem trực, ưu tiên bot chính): tệp chọn được thì gửi được.
    const shown = await threadRow(tx, ctx, input.threadId)
    const r = await sendRow(tx, ctx, shown).catch((e: unknown) => { if (e instanceof ORPCError && e.code === 'FORBIDDEN') return null; throw e })
    if (!r?.t.botId) return []
    return (await listFolderFiles(tx, { botId: r.t.botId, folder: CUSTOMER_FOLDER })).map((f) => ({ id: f.id, name: f.name, size: f.size }))
  })
}
