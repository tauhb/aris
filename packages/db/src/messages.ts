import { and, arrayContains, desc, eq, gt, inArray, isNotNull, isNull, lt, lte, ne, notInArray, or, type SQL, sql } from 'drizzle-orm'
import { openJson, sealJson, unwrapSpaceKey } from './crypto.ts'
import { user } from './schema/auth.ts'
import { bot, groupRoute, message, messageReaction, run, spaceKey, thread } from './schema/app.ts'
import type { Tx } from './tenant.ts'
import { trackWaitingCard } from './waiting-cards.ts'

export type MessageBlock =
  | { type: 'text'; text: string }
  | { type: 'card'; card: Record<string, unknown> }
  | { type: 'file'; fileId: string; name: string; mime: string; size: number }
export type Reaction = { emoji: string; userIds: string[] }
export interface StoredMessage {
  id: string; seq: number; role: 'user' | 'bot' | 'system'
  blocks: MessageBlock[]; runId: string | null; createdAt: Date
  replyToId: string | null; reactions: Reaction[]
  /** Người gửi tin của người dùng; tin bot và tin hệ thống là null. */
  authorId: string | null
  /** Tin người dùng gửi từ Slack/Lark (chế độ Thành viên, GĐ 6E1); còn lại null. */
  via: 'slack' | 'lark' | 'telegram' | 'zalo_bot' | 'zalo_personal' | null
}

async function keyFor(tx: Tx, master: Buffer, spaceId: string): Promise<Buffer> {
  const [k] = await tx.select().from(spaceKey).where(eq(spaceKey.spaceId, spaceId))
  if (!k) throw new Error(`space ${spaceId} chưa có data key`)
  return unwrapSpaceKey(master, k.wrappedKey, spaceId)
}

const aad = (id: string, spaceId: string) => `message:${id}:${spaceId}`

/**
 * Cửa giải mã (GĐ 3 đợt 4, trò chuyện mật): việc nền chạy bằng kết nối hệ thống nên RLS không chặn được nó. Mọi hàm LẤY CHỮ của tin lọc dòng qua đây;
 * hàm nào gọi `decode` thẳng phải ghi vì sao an toàn (nơi gọi đọc qua RLS, chỉ đụng thẻ, hay chỉ ra con số).
 */
export const insightRows = <T extends { sealed: boolean }>(rows: T[]): T[] => rows.filter((r) => !r.sealed)

function decode(key: Buffer, row: typeof message.$inferSelect): StoredMessage {
  return {
    id: row.id, seq: row.seq, role: row.role as StoredMessage['role'], runId: row.runId, createdAt: row.createdAt,
    replyToId: row.replyToId, reactions: [], authorId: row.authorId, via: (row.via as StoredMessage['via']) ?? null,
    blocks: openJson<MessageBlock[]>(key, row.blocks, aad(row.id, row.spaceId)),
  }
}

export async function appendMessage(tx: Tx, master: Buffer, input: {
  threadId: string; role: StoredMessage['role']; blocks: MessageBlock[]
  runId?: string; authorId?: string; clientNonce?: string; replyToId?: string
  via?: 'slack' | 'lark' | 'telegram' | 'zalo_bot' | 'zalo_personal'
  /** Id cho trước (thẻ memory_saved dùng id tin làm id thẻ); thiếu thì sinh mới. */
  id?: string
}): Promise<StoredMessage> {
  const [th] = await tx.select().from(thread).where(eq(thread.id, input.threadId))
  if (!th) throw new Error('không tìm thấy thread')
  const key = await keyFor(tx, master, th.spaceId)
  if (input.clientNonce) {
    const [dup] = await tx.select().from(message).where(and(eq(message.threadId, th.id), eq(message.clientNonce, input.clientNonce)))
    if (dup) return decode(key, dup)
  }
  const [next] = await tx.update(thread).set({ nextSeq: sql`${thread.nextSeq} + 1` })
    .where(eq(thread.id, th.id)).returning({ seq: sql<number>`${thread.nextSeq} - 1` })
  // RLS: quản trị đọc được thread người khác nhưng không ghi được, nên không tăng được seq.
  if (!next) throw new Error('không ghi được vào thread')
  const { seq } = next
  const id = input.id ?? crypto.randomUUID()
  const [row] = await tx.insert(message).values({
    id, orgId: th.orgId, spaceId: th.spaceId, threadId: th.id, seq: Number(seq), role: input.role,
    blocks: sealJson(key, input.blocks, aad(id, th.spaceId)),
    runId: input.runId ?? null, authorId: input.authorId ?? null, clientNonce: input.clientNonce ?? null, replyToId: input.replyToId ?? null, via: input.via ?? null,
  }).returning()
  if (input.role === 'bot' || hasBudgetWait(input.blocks)) await trackWaitingCard(tx, { message: { id, orgId: th.orgId, spaceId: th.spaceId, threadId: th.id, runId: input.runId ?? null }, blocks: input.blocks })
  return decode(key, row)
}

/**
 * Phục vụ màn hình, giải mã cả tin mật: nơi gọi đọc qua RLS (chỉ người của thread thấy dòng). Việc nền lấy chữ dùng các hàm có insightRows.
 *
 * Tin của thread, thứ tự tăng. `beforeSeq`: `limit` tin trước số đó. `aroundSeq`: tối đa 40 tin seq ≤ số đó và 20 tin sau (cửa sổ quanh một tin tìm thấy); `hasMore` nói còn tin cũ hơn cửa sổ.
 */
export async function listMessages(tx: Tx, master: Buffer, input: { threadId: string; beforeSeq?: number; aroundSeq?: number; limit?: number }): Promise<StoredMessage[]> {
  return (await listMessagesPage(tx, master, input)).messages
}

export async function listMessagesPage(tx: Tx, master: Buffer, input: { threadId: string; beforeSeq?: number; aroundSeq?: number; limit?: number }): Promise<{ messages: StoredMessage[]; hasMore: boolean }> {
  const [th] = await tx.select().from(thread).where(eq(thread.id, input.threadId))
  if (!th) return { messages: [], hasMore: false }
  const key = await keyFor(tx, master, th.spaceId)
  let rows: Array<typeof message.$inferSelect>, hasMore: boolean
  if (input.aroundSeq !== undefined) {
    const back = await tx.select().from(message).where(and(eq(message.threadId, th.id), lte(message.seq, input.aroundSeq))).orderBy(desc(message.seq)).limit(AROUND_BEFORE + 1)
    hasMore = back.length > AROUND_BEFORE
    const fwd = await tx.select().from(message).where(and(eq(message.threadId, th.id), gt(message.seq, input.aroundSeq))).orderBy(message.seq).limit(AROUND_AFTER)
    rows = [...back.slice(0, AROUND_BEFORE).reverse(), ...fwd]
  } else {
    const limit = Math.min(Math.max(input.limit ?? 50, 1), 200)
    const where = input.beforeSeq
      ? and(eq(message.threadId, th.id), lt(message.seq, input.beforeSeq))
      : eq(message.threadId, th.id)
    const got = await tx.select().from(message).where(where).orderBy(desc(message.seq)).limit(limit + 1)
    hasMore = got.length > limit
    rows = got.slice(0, limit).reverse()
  }
  const msgs = rows.map((r) => decode(key, r))
  const rx = await reactionsOf(tx, msgs.map((m) => m.id))
  return { messages: msgs.map((m) => ({ ...m, reactions: rx.get(m.id) ?? [] })), hasMore }
}

const AROUND_BEFORE = 40, AROUND_AFTER = 20

const QUIET_CARDS = new Set(['model_switch', 'model_return', 'session_divider'])

/**
 * Số tin chưa đọc: mọi tin không phải của người dùng sau mốc đã đọc, trừ thẻ chuyển model, quay lại model và vạch chia phiên (thông báo phụ, không đáng gọi người dùng quay lại).
 * Loại thẻ nằm trong khối mã hoá nên chỉ giải mã các tin hệ thống, tin của bot đếm bằng SQL.
 * `readerId` (nhóm, nhiều người chung thread): tin của người khác cũng là chưa đọc, tin của chính người đọc thì không.
 */
export async function countUnread(tx: Tx, master: Buffer, spaceId: string, threadId: string, afterSeq: number, o: { readerId?: string } = {}): Promise<number> {
  const after = and(eq(message.threadId, threadId), gt(message.seq, afterSeq))
  const others = unreadOthers(o.readerId)
  const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(message).where(and(after, others))
  const system = await tx.select().from(message).where(and(after, eq(message.role, 'system')))
  if (!system.length) return n
  const key = await keyFor(tx, master, spaceId)
  // Gồm cả tin mật: chỉ ra con số.
  return n + system.filter((r) => !decode(key, r).blocks.some((b) => b.type === 'card' && QUIET_CARDS.has(String(b.card.kind)))).length
}

/** Tin không phải của người đọc (trừ tin hệ thống, đếm riêng vì phải giải mã). */
function unreadOthers(readerId?: string) {
  const notUser = and(ne(message.role, 'user'), ne(message.role, 'system'))
  return readerId ? or(notUser, and(eq(message.role, 'user'), ne(message.authorId, readerId))) : notUser
}

/** countUnread cho nhiều thread trong vài câu truy vấn (danh sách nhóm ở sidebar). Thread không có tin chưa đọc thì 0. */
export async function countUnreadMany(tx: Tx, master: Buffer, items: Array<{ threadId: string; afterSeq: number }>, o: { readerId?: string } = {}): Promise<Map<string, number>> {
  const out = new Map(items.map((i) => [i.threadId, 0]))
  if (!items.length) return out
  const after = or(...items.map((i) => and(eq(message.threadId, i.threadId), gt(message.seq, i.afterSeq))))
  const counts = await tx.select({ threadId: message.threadId, n: sql<number>`count(*)::int` }).from(message).where(and(after, unreadOthers(o.readerId))).groupBy(message.threadId)
  for (const c of counts) out.set(c.threadId, c.n)
  const system = await tx.select().from(message).where(and(after, eq(message.role, 'system')))
  const keys = new Map<string, Buffer>()
  for (const r of system) {
    let key = keys.get(r.spaceId)
    if (!key) { key = await keyFor(tx, master, r.spaceId); keys.set(r.spaceId, key) }
    if (!decode(key, r).blocks.some((b) => b.type === 'card' && QUIET_CARDS.has(String(b.card.kind)))) out.set(r.threadId, (out.get(r.threadId) ?? 0) + 1)
  }
  return out
}

/** Tin cuối của từng thread, đã giải mã, không kèm cảm xúc. Thread chưa có tin thì không có trong Map. */
export async function lastMessages(tx: Tx, master: Buffer, threadIds: string[]): Promise<Map<string, StoredMessage>> {
  const out = new Map<string, StoredMessage>()
  if (!threadIds.length) return out
  const rows = insightRows(await tx.selectDistinctOn([message.threadId]).from(message).where(inArray(message.threadId, threadIds)).orderBy(message.threadId, desc(message.seq)))
  const keys = new Map<string, Buffer>()
  for (const r of rows) {
    let key = keys.get(r.spaceId)
    if (!key) { key = await keyFor(tx, master, r.spaceId); keys.set(r.spaceId, key) }
    out.set(r.threadId, decode(key, r))
  }
  return out
}

/** Một tin theo id, đã giải mã, kể cả tin mật: dùng cho màn hình và cập nhật thẻ. Nơi gọi đọc qua RLS, hoặc chỉ đụng thẻ của đúng lượt, đúng người. */
export async function readMessage(tx: Tx, master: Buffer, id: string): Promise<StoredMessage | null> {
  const [row] = await tx.select().from(message).where(eq(message.id, id))
  return row ? decode(await keyFor(tx, master, row.spaceId), row) : null
}

/** Chữ trong các tin người dùng của một lượt chạy, cũ trước. Không gồm tin của bot hay output tool. */
export async function runUserTexts(tx: Tx, master: Buffer, runId: string): Promise<string[]> {
  const rows = insightRows(await tx.select().from(message).where(and(eq(message.runId, runId), eq(message.role, 'user'))).orderBy(message.seq))
  if (!rows.length) return []
  const key = await keyFor(tx, master, rows[0].spaceId)
  return rows.map((r) => decode(key, r).blocks.filter((b) => b.type === 'text').map((b) => (b as { text: string }).text).join('\n'))
}

/** Tệp người dùng đính kèm vào tin của lượt, theo dạng runtime gửi cho bot. */
export async function runUserFiles(tx: Tx, master: Buffer, runId: string): Promise<Array<{ id: string; name: string }>> {
  const rows = insightRows(await tx.select().from(message).where(and(eq(message.runId, runId), eq(message.role, 'user'))).orderBy(message.seq))
  if (!rows.length) return []
  const key = await keyFor(tx, master, rows[0].spaceId)
  return rows.flatMap((r) => decode(key, r).blocks.flatMap((b) => (b.type === 'file' ? [{ id: b.fileId, name: b.name }] : [])))
}

/** Các tin của người đã gọi lượt này theo nhật ký chọn bot, cũ trước. Rỗng: lượt không do tin nhóm gọi. */
export async function wakeSeqsOfRun(tx: Tx, runId: string): Promise<number[]> {
  const [r] = await tx.select({ threadId: run.threadId }).from(run).where(eq(run.id, runId))
  if (!r) return []
  const rows = await tx.select({ seq: message.seq }).from(groupRoute).innerJoin(message, eq(message.id, groupRoute.messageId))
    .where(and(eq(groupRoute.threadId, r.threadId), arrayContains(groupRoute.runIds, [runId]))).orderBy(message.seq)
  return rows.map((x) => x.seq)
}

/**
 * Tin đã đánh thức lượt nhóm: tin đầu tiên gọi lượt theo nhật ký chọn bot. Không có nhật ký thì lấy
 * tin người mới nhất của thread tạo không muộn hơn lượt (API ghi lượt và tin trong cùng transaction).
 * Chỉ lượt do người mở (`trigger = 'user'`); lượt do bot giao không có tin người đánh thức.
 */
export async function wakeTextOfRun(tx: Tx, master: Buffer, runId: string): Promise<string | null> {
  const [r] = await tx.select({ threadId: run.threadId, trigger: run.trigger }).from(run).where(eq(run.id, runId))
  if (r?.trigger !== 'user') return null
  // So trong SQL: Date của JS chỉ tới mili giây, mà lượt và tin cùng transaction có cùng created_at tới micro giây.
  // Ưu tiên tin cùng transaction với lượt (created_at bằng nhau): một transaction khác bắt đầu sớm hơn mà ghi sau có thể có seq lớn hơn.
  const createdOfRun = sql`(select ${run.createdAt} from ${run} where ${run.id} = ${runId})`
  const latest = (cmp: SQL) => tx.select().from(message)
    .where(and(eq(message.threadId, r.threadId), eq(message.role, 'user'), cmp))
    .orderBy(desc(message.seq)).limit(1)
  // Lượt do router mở được tạo sau tin gọi nó, nên không dò theo giờ được: hỏi nhật ký trước.
  const [seq] = await wakeSeqsOfRun(tx, runId)
  const [m] = seq !== undefined
    ? await tx.select().from(message).where(and(eq(message.threadId, r.threadId), eq(message.seq, seq)))
    : (await latest(sql`${message.createdAt} = ${createdOfRun}`)).concat(await latest(sql`${message.createdAt} <= ${createdOfRun}`))
  if (!m || m.sealed) return null
  const key = await keyFor(tx, master, m.spaceId)
  return decode(key, m).blocks.filter((b) => b.type === 'text').map((b) => (b as { text: string }).text).join('\n') || null
}

/** Các thẻ trong tin hệ thống của một lượt, cũ trước. Trạng thái nằm trong khối mã hoá nên phải giải mã. */
export async function runSystemCards(tx: Tx, master: Buffer, runId: string): Promise<Array<Record<string, unknown>>> {
  const rows = insightRows(await tx.select().from(message).where(and(eq(message.runId, runId), eq(message.role, 'system'))).orderBy(message.seq))
  if (!rows.length) return []
  const key = await keyFor(tx, master, rows[0].spaceId)
  return rows.flatMap((r) => decode(key, r).blocks.flatMap((b) => (b.type === 'card' ? [b.card] : [])))
}

/** Câu trả lời của bot trong một lượt: nối các khối text của tin bot theo thứ tự. Có `beforeSeq` thì chỉ tính các tin trước số đó. */
export async function runBotText(tx: Tx, master: Buffer, runId: string, beforeSeq?: number): Promise<string> {
  const rows = insightRows(await tx.select().from(message).where(and(eq(message.runId, runId), eq(message.role, 'bot'), beforeSeq === undefined ? undefined : lt(message.seq, beforeSeq))).orderBy(message.seq))
  if (!rows.length) return ''
  const key = await keyFor(tx, master, rows[0].spaceId)
  return rows.map((r) => decode(key, r).blocks.filter((b) => b.type === 'text').map((b) => (b as { text: string }).text).join('\n')).filter(Boolean).join('\n')
}

/** Chữ của tin bot có chữ CUỐI CÙNG trong lượt (câu trả lời cuối), cắt tối đa `max` ký tự. */
export async function runLastBotText(tx: Tx, master: Buffer, runId: string, max = 1500): Promise<string> {
  const rows = insightRows(await tx.select().from(message).where(and(eq(message.runId, runId), eq(message.role, 'bot'))).orderBy(desc(message.seq)))
  if (!rows.length) return ''
  const key = await keyFor(tx, master, rows[0].spaceId)
  for (const r of rows) {
    const t = decode(key, r).blocks.filter((b) => b.type === 'text').map((b) => (b as { text: string }).text).join('\n')
    if (t.trim()) return t.slice(0, max)
  }
  return ''
}

/** Kết quả một lượt cho kênh: chữ của tin bot có chữ cuối cùng (không cắt) và mọi tệp bot gửi trong lượt. */
export async function runBotOutput(tx: Tx, master: Buffer, runId: string): Promise<{ text: string; files: Array<{ fileId: string; name: string; mime: string; size: number }> }> {
  const rows = insightRows(await tx.select().from(message).where(and(eq(message.runId, runId), eq(message.role, 'bot'))).orderBy(message.seq))
  if (!rows.length) return { text: '', files: [] }
  const key = await keyFor(tx, master, rows[0]!.spaceId)
  let text = ''
  const files: Array<{ fileId: string; name: string; mime: string; size: number }> = []
  for (const r of rows) {
    const blocks = decode(key, r).blocks
    for (const b of blocks) {
      if (b.type === 'file') files.push({ fileId: b.fileId, name: b.name, mime: b.mime, size: b.size })
    }
    const t = blocks.filter((b) => b.type === 'text').map((b) => (b as { text: string }).text).join('\n')
    if (t.trim()) text = t
  }
  return { text, files }
}

/** Tin đầu tiên của thread kể từ lúc một lượt được tạo. So trong DB vì cả hai mốc đều lấy giờ DB. */
export async function firstMessageSince(tx: Tx, threadId: string, sinceRunId: string, role?: 'user'): Promise<{ seq: number; at: Date } | null> {
  const [row] = await tx.select({ seq: message.seq, at: message.createdAt }).from(message)
    .where(and(eq(message.threadId, threadId), role ? eq(message.role, role) : undefined, sql`${message.createdAt} >= (select ${run.createdAt} from ${run} where ${run.id} = ${sinceRunId})`))
    .orderBy(message.seq).limit(1)
  return row ?? null
}

/** Thẻ chờ ngân sách là tin hệ thống, không phải tin bot. Thẻ để biết (không có `state`) không phải thẻ chờ. */
const hasBudgetWait = (blocks: MessageBlock[]) => blocks.some((b) => b.type === 'card' && b.card.kind === 'budget_stop' && typeof b.card.state === 'string')

/** Loại thẻ khiến bot phải chờ người. */
export const WAITING_CARD_KINDS = ['tool-approval', 'ask', 'secret-request', 'connect', 'need', 'approval', 'app-public', 'budget_stop'] as const
export type WaitingCardKind = typeof WAITING_CARD_KINDS[number]
export interface WaitingCard { runId: string; messageId: string; kind: WaitingCardKind; tool?: string; since?: string }

/** Thẻ đang chờ của các lượt trong một space, cũ trước. Trạng thái nằm trong khối mã hoá nên phải giải mã.
 * Các hàm đọc thẻ dưới đây giải mã cả tin mật: chỉ trả khối thẻ, cho màn hình (qua RLS) và cho runtime đổi trạng thái thẻ của chính lượt đó; thiếu chúng thì thẻ hỏng. */
export async function waitingCardsOfRuns(tx: Tx, master: Buffer, spaceId: string, runIds: string[]): Promise<WaitingCard[]> {
  if (!runIds.length) return []
  const rows = await tx.select().from(message).where(and(inArray(message.runId, runIds), inArray(message.role, ['bot', 'system']))).orderBy(message.seq)
  if (!rows.length) return []
  const key = await keyFor(tx, master, spaceId)
  const out: WaitingCard[] = []
  for (const r of rows) {
    for (const b of decode(key, r).blocks) {
      if (b.type !== 'card' || b.card.state !== 'waiting' || !WAITING_CARD_KINDS.includes(b.card.kind as WaitingCardKind)) continue
      // Tin hệ thống chỉ tính thẻ chờ ngân sách.
      if (r.role === 'system' && b.card.kind !== 'budget_stop') continue
      out.push({
        runId: r.runId!, messageId: r.id, kind: b.card.kind as WaitingCardKind,
        ...(typeof b.card.tool === 'string' ? { tool: b.card.tool } : {}), ...(typeof b.card.since === 'string' ? { since: b.card.since } : {}),
      })
    }
  }
  return out
}

/**
 * Thẻ đang chờ trong các tin bot gần nhất của luồng, cũ trước, thuộc lượt ở trạng thái nào cũng được: lượt của cha xong rồi mà con vẫn đang chờ duyệt.
 * Trạng thái nằm trong khối mã hoá nên không lọc được bằng SQL, phải giải mã; giới hạn số tin vì danh sách bot gọi hàm này cho mọi bot, 15 giây một lần.
 */
export async function waitingCardsOfThread(tx: Tx, master: Buffer, spaceId: string, threadId: string, scan = 200): Promise<WaitingCard[]> {
  const rows = await tx.select().from(message).where(and(eq(message.threadId, threadId), inArray(message.role, ['bot', 'system']), isNotNull(message.runId))).orderBy(desc(message.seq)).limit(scan)
  if (!rows.length) return []
  const key = await keyFor(tx, master, spaceId)
  const out: WaitingCard[] = []
  for (const r of rows.reverse()) {
    for (const b of decode(key, r).blocks) {
      if (b.type !== 'card' || b.card.state !== 'waiting' || !WAITING_CARD_KINDS.includes(b.card.kind as WaitingCardKind)) continue
      // Tin hệ thống chỉ tính thẻ chờ ngân sách.
      if (r.role === 'system' && b.card.kind !== 'budget_stop') continue
      out.push({
        runId: r.runId!, messageId: r.id, kind: b.card.kind as WaitingCardKind,
        ...(typeof b.card.tool === 'string' ? { tool: b.card.tool } : {}), ...(typeof b.card.since === 'string' ? { since: b.card.since } : {}),
      })
    }
  }
  return out
}

/** Thẻ còn `waiting` của lượt đã kết thúc trong các tin bot gần nhất của luồng, kèm nội dung thẻ để đổi trạng thái. */
export async function waitingCardsOfEndedRuns(tx: Tx, master: Buffer, spaceId: string, threadId: string, scan = 500): Promise<Array<{ messageId: string; card: Record<string, unknown> }>> {
  const rows = await tx.select({ message }).from(message).innerJoin(run, eq(run.id, message.runId))
    .where(and(eq(message.threadId, threadId), eq(message.role, 'bot'), notInArray(run.status, ['queued', 'running', 'waiting', 'parked']))).orderBy(desc(message.seq)).limit(scan)
  if (!rows.length) return []
  const key = await keyFor(tx, master, spaceId)
  return rows.flatMap((r) => decode(key, r.message).blocks.flatMap((b) => (b.type === 'card' && b.card.state === 'waiting' && WAITING_CARD_KINDS.includes(b.card.kind as WaitingCardKind) ? [{ messageId: r.message.id, card: b.card }] : [])))
}

/** Thẻ `kind` còn `running` trong các tin bot gần nhất của luồng. Trạng thái nằm trong khối mã hoá nên phải giải mã. */
async function runningCardsOf(tx: Tx, master: Buffer, spaceId: string, threadId: string, kind: string, scan: number): Promise<Array<{ messageId: string; card: Record<string, unknown> }>> {
  const rows = await tx.select().from(message).where(and(eq(message.threadId, threadId), eq(message.role, 'bot'))).orderBy(desc(message.seq)).limit(scan)
  if (!rows.length) return []
  const key = await keyFor(tx, master, spaceId)
  return rows.flatMap((r) => decode(key, r).blocks.flatMap((b) => (b.type === 'card' && b.card.kind === kind && b.card.state === 'running' ? [{ messageId: r.id, card: b.card }] : [])))
}

/** Thẻ subagent còn `running` trong các tin bot gần nhất của luồng. */
export function runningSubagentCards(tx: Tx, master: Buffer, spaceId: string, threadId: string, scan = 500) {
  return runningCardsOf(tx, master, spaceId, threadId, 'subagent', scan)
}

/** Thẻ mục tiêu còn `running` trong các tin bot gần nhất của luồng. */
export function runningGoalCards(tx: Tx, master: Buffer, spaceId: string, threadId: string, scan = 500) {
  return runningCardsOf(tx, master, spaceId, threadId, 'goal', scan)
}

/** Như `decodeMessageRows` nhưng tách đôi: lấy khoá space trong giao dịch, còn giải mã từng dòng thì sau khi đã trả kết nối. Tin mật trả null. */
export async function messageDecoder(tx: Tx, master: Buffer, spaceId: string): Promise<(row: typeof message.$inferSelect) => StoredMessage | null> {
  const key = await keyFor(tx, master, spaceId)
  return (row) => (insightRows([row]).length ? decode(key, row) : null)
}

/** Giải mã nhiều dòng message của MỘT space bằng khoá space lấy một lần (tìm transcript quét hàng nghìn tin). Không kèm cảm xúc. Bỏ tin mật trừ khi nơi gọi khai `sealed: true`. */
export async function decodeMessageRows(tx: Tx, master: Buffer, spaceId: string, rows: Array<typeof message.$inferSelect>, o: { sealed?: boolean } = {}): Promise<StoredMessage[]> {
  const wanted = o.sealed ? rows : insightRows(rows)
  if (!wanted.length) return []
  const key = await keyFor(tx, master, spaceId)
  return wanted.map((r) => decode(key, r))
}

/** Một tin theo id, chỉ khi nó thuộc đúng luồng. Kể cả tin mật: nơi gọi đã kiểm người của luồng. */
export async function listMessagesById(tx: Tx, master: Buffer, threadId: string, id: string): Promise<StoredMessage[]> {
  const [th] = await tx.select().from(thread).where(eq(thread.id, threadId))
  if (!th) return []
  const rows = await tx.select().from(message).where(and(eq(message.threadId, threadId), eq(message.id, id)))
  if (!rows.length) return []
  const key = await keyFor(tx, master, th.spaceId)
  return rows.map((r) => decode(key, r))
}

export async function reactionsOf(tx: Tx, messageIds: string[]): Promise<Map<string, Reaction[]>> {
  const out = new Map<string, Reaction[]>()
  if (!messageIds.length) return out
  const rows = await tx.select().from(messageReaction).where(inArray(messageReaction.messageId, messageIds)).orderBy(messageReaction.createdAt)
  for (const r of rows) {
    const list = out.get(r.messageId) ?? []
    const hit = list.find((x) => x.emoji === r.emoji)
    if (hit) hit.userIds.push(r.userId)
    else list.push({ emoji: r.emoji, userIds: [r.userId] })
    out.set(r.messageId, list)
  }
  return out
}

export async function toggleReaction(tx: Tx, input: { messageId: string; userId: string; emoji: string; on: boolean }): Promise<Reaction[]> {
  const [m] = await tx.select().from(message).where(eq(message.id, input.messageId))
  if (!m) throw new Error('không tìm thấy tin nhắn')
  if (input.on) {
    await tx.insert(messageReaction).values({ messageId: m.id, userId: input.userId, orgId: m.orgId, spaceId: m.spaceId, emoji: input.emoji }).onConflictDoNothing()
  } else {
    await tx.delete(messageReaction).where(and(eq(messageReaction.messageId, m.id), eq(messageReaction.userId, input.userId), eq(messageReaction.emoji, input.emoji)))
  }
  return (await reactionsOf(tx, [m.id])).get(m.id) ?? []
}

/** Thay khối của một tin (thẻ đổi trạng thái); trả tin mới để phát sự kiện thread.message.updated. */
export async function updateMessageBlocks(tx: Tx, master: Buffer, input: { messageId: string; blocks: MessageBlock[] }): Promise<StoredMessage & { threadId: string }> {
  const [row] = await tx.select().from(message).where(eq(message.id, input.messageId))
  if (!row) throw new Error('không tìm thấy tin')
  const key = await keyFor(tx, master, row.spaceId)
  const [next] = await tx.update(message).set({ blocks: sealJson(key, input.blocks, aad(row.id, row.spaceId)) }).where(eq(message.id, row.id)).returning()
  if (row.role === 'bot' || hasBudgetWait(input.blocks)) await trackWaitingCard(tx, { message: { id: row.id, orgId: row.orgId, spaceId: row.spaceId, threadId: row.threadId, runId: row.runId }, blocks: input.blocks })
  return { ...decode(key, next), threadId: row.threadId }
}

export interface GroupLine { id: string; seq: number; role: 'user' | 'bot'; text: string; author: string; botId: string | null; runId: string | null; replyToId: string | null }

const lineText = (blocks: MessageBlock[]) => blocks.flatMap((b) => b.type === 'text' ? [b.text] : b.type === 'file' ? [`[tệp: ${b.name}]`] : []).join('\n')

/**
 * Tin của người và của bot trong một khoảng seq của thread nhóm, kèm tác giả. Tin hệ thống không vào: nó có thể mang chữ của lượt bị chặn.
 * `limit` giữ các tin mới nhất; `total` là số tin trong khoảng trước khi cắt, để báo số tin bị ẩn.
 */
export async function groupLines(tx: Tx, master: Buffer, p: { threadId: string; afterSeq: number; uptoSeq?: number; limit: number; selfBotId?: string }): Promise<{ lines: GroupLine[]; total: number }> {
  const [th] = await tx.select({ spaceId: thread.spaceId }).from(thread).where(eq(thread.id, p.threadId))
  if (!th) return { lines: [], total: 0 }
  const key = await keyFor(tx, master, th.spaceId)
  const where = and(
    eq(message.threadId, p.threadId), inArray(message.role, ['user', 'bot']), gt(message.seq, p.afterSeq),
    ...(p.uptoSeq !== undefined ? [lte(message.seq, p.uptoSeq)] : []),
    ...(p.selfBotId ? [or(eq(message.role, 'user'), isNull(run.botId), ne(run.botId, p.selfBotId))] : []),
  )
  const rows = await tx.select({ m: message, botId: run.botId, botName: bot.name, userName: user.name }).from(message)
    .leftJoin(run, eq(run.id, message.runId)).leftJoin(bot, eq(bot.id, run.botId)).leftJoin(user, eq(user.id, message.authorId))
    .where(where).orderBy(desc(message.seq))
  const lines = rows.filter((r) => !r.m.sealed).map((r) => {
    const stored = decode(key, r.m)
    const isUser = stored.role === 'user'
    return { id: stored.id, seq: stored.seq, role: stored.role as 'user' | 'bot', text: lineText(stored.blocks), author: isUser ? (r.userName ?? 'Người dùng') : (r.botName ?? 'Bot'), botId: isUser ? null : r.botId, runId: stored.runId, replyToId: stored.replyToId }
  }).filter((l) => l.text)
  return { lines: lines.slice(0, p.limit).reverse(), total: lines.length }
}
