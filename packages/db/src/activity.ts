import { and, desc, eq, gte, inArray, isNull, lte, notInArray, or, sql, type SQL } from 'drizzle-orm'
import { open, seal, unwrapSpaceKey } from './crypto.ts'
import { waitingCardsOfRuns, waitingCardsOfThread, type WaitingCardKind } from './messages.ts'
import { bot, message, routineRun, run, spaceKey, thread } from './schema/app.ts'
import type { Tx } from './tenant.ts'

export const ACTIVITY_LIMITS = { title: 120, search: 500, page: 100 } as const
export type ActivityStatus = 'queued' | 'running' | 'needs_input' | 'needs_takeover' | 'completed' | 'failed' | 'cancelled'
export interface ActivityItem {
  runId: string; status: ActivityStatus
  /** 'user' | 'routine'; lượt routine có routine_run thì là nguồn cụ thể (schedule, webhook, github...). */
  source: string; routineId: string | null; title: string | null; toolCount: number; hadToolError: boolean; skipped: boolean
  /** Lý do lỗi đã rút gọn của lượt failed. */
  error: string | null
  /** Lý do kết thúc của lượt (vd. 'budget_exceeded' khi dừng vì chạm trần); null nếu không có. */
  endReason: string | null
  /** Loại thẻ đang chờ, không có nội dung thẻ. */
  waiting: { kind: WaitingCardKind; tool?: string } | null
  createdAt: Date; startedAt: Date | null; endedAt: Date | null; durationMs: number | null
  /** Tin đầu tiên của lượt, để mở đúng chỗ trong chat. */
  messageId: string | null; messageSeq: number | null
}
export interface BotWaiting { botId: string; runId: string; messageId: string; kind: WaitingCardKind; tool?: string; since?: string }
export class ActivityError extends Error {
  constructor(readonly code: 'INVALID', message: string) { super(message) }
}

/** `parked`: lượt đỗ chờ người duyệt, chưa xong; hiện là `needs_input`. */
const ACTIVE = ['queued', 'running', 'waiting', 'parked']
const titleAad = (id: string, spaceId: string) => `run_title:${id}:${spaceId}`

async function keyOf(tx: Tx, master: Buffer, spaceId: string): Promise<Buffer> {
  const [k] = await tx.select().from(spaceKey).where(eq(spaceKey.spaceId, spaceId))
  if (!k) throw new Error(`space ${spaceId} chưa có data key`)
  return unwrapSpaceKey(master, k.wrappedKey, spaceId)
}

/** Câu đầu của dòng có chữ đầu tiên. Gọi sau khi đã che bí mật: cắt trước thì mảnh giá trị không còn khớp để che. */
export function firstSentence(text: string, max: number = ACTIVITY_LIMITS.title): string | null {
  const line = text.split('\n').map((l) => l.trim()).find(Boolean)
  if (!line) return null
  const end = /[.!?…](?=\s)/.exec(line)
  return Array.from(end ? line.slice(0, end.index + 1) : line).slice(0, max).join('')
}

export async function setRunTitle(tx: Tx, master: Buffer, p: { runId: string; title: string }): Promise<void> {
  const [r] = await tx.select({ spaceId: run.spaceId }).from(run).where(eq(run.id, p.runId))
  if (!r) return
  const key = await keyOf(tx, master, r.spaceId)
  await tx.update(run).set({ title: seal(key, p.title, titleAad(p.runId, r.spaceId)) }).where(eq(run.id, p.runId))
}

const encodeCursor = (at: string, id: string) => Buffer.from(JSON.stringify([at, id])).toString('base64url')
function decodeCursor(c: string): [string, string] {
  try {
    const v = JSON.parse(Buffer.from(c, 'base64url').toString()) as unknown
    if (Array.isArray(v) && typeof v[1] === 'string' && typeof v[0] === 'string' && !Number.isNaN(Date.parse(v[0]))) return [v[0], v[1]]
  } catch { /* báo lỗi chung bên dưới */ }
  throw new ActivityError('INVALID', 'cursor không hợp lệ')
}

function statusCond(status: ActivityStatus, needs: Map<string, ActivityStatus>): SQL | undefined {
  const of = (s: ActivityStatus) => [...needs].filter(([, v]) => v === s).map(([k]) => k)
  const any = [...needs.keys()]
  switch (status) {
    case 'needs_input': case 'needs_takeover': return inArray(run.id, of(status))
    case 'running': return and(eq(run.status, 'running'), notInArray(run.id, any))
    case 'queued': return and(or(inArray(run.status, ['queued', 'waiting']), and(eq(run.status, 'parked'), eq(run.parkReason, 'model_outage'))), notInArray(run.id, any))
    default: return eq(run.status, status)
  }
}

/** Nguồn ghi ở chính lượt chạy (không qua routine_run). */
const RUN_TRIGGERS = new Set(['user', 'routine', 'bot_message', 'work', 'promise_check'])
function triggerCond(trigger: string): SQL {
  return RUN_TRIGGERS.has(trigger) ? eq(run.trigger, trigger) : eq(routineRun.trigger, trigger)
}

/** Câu lỗi trong lý do kết thúc của dsh, dạng { message }, { error: { message } } hoặc { kind: 'error', failure: { message } } (dạng turn/end thật của dsh). */
function reasonMessage(v: unknown): string | null {
  const o = v as { message?: unknown; error?: unknown; failure?: unknown } | null
  if (typeof o?.message === 'string' && o.message) return o.message
  if (typeof o?.error === 'string' && o.error) return o.error
  if (o?.error && typeof o.error === 'object') return reasonMessage(o.error)
  return o?.failure && typeof o.failure === 'object' ? reasonMessage(o.failure) : null
}

/** Lý do kết thúc của lượt lỗi thành chữ cho người đọc; không nhận ra thì giữ nguyên JSON để còn tra được. */
export const runFailureText = (reason: unknown): string => reasonMessage(reason) ?? JSON.stringify(reason ?? {})

/** Lượt cũ ghi nguyên JSON của lý do kết thúc; chỉ lấy câu lỗi. */
function shortError(e: unknown): string | null {
  let m = (e as { message?: unknown } | null)?.message
  if (typeof m !== 'string' || !m) return null
  try {
    m = reasonMessage(JSON.parse(m)) ?? m
  } catch { /* không phải JSON: dùng nguyên câu */ }
  return (m as string).split('\n')[0]!.slice(0, 120)
}

// Đỗ chờ model không chờ người: còn đang xếp hàng.
const baseStatus = (s: string, parkReason?: string | null): ActivityStatus => (s === 'waiting' || (s === 'parked' && parkReason === 'model_outage') ? 'queued' : s === 'parked' ? 'needs_input' : s as ActivityStatus)
const norm = (s: string) => s.normalize('NFC').toLocaleLowerCase('vi')

/**
 * Hoạt động của một bot, mới trước. `from`, `to` tính cả hai đầu.
 * Tìm chữ: giải mã tối đa 500 lượt kể từ cursor rồi lọc trong bộ nhớ.
 */
export async function listActivity(tx: Tx, master: Buffer, f: {
  botId: string; status?: ActivityStatus; trigger?: string; from?: Date; to?: Date; text?: string; cursor?: string; limit: number
  /**
   * Có thì chỉ lượt theo thread của lượt: thread riêng của người đó (thread chưa gắn người là của chủ bot, như threadPerson)
   * và thread nhóm. Không xét run.user_id: lượt không gắn người ở thread chủ bot (lịch do bot tạo) không lộ cho người khác.
   */
  userId?: string
}): Promise<{ items: ActivityItem[]; next?: string }> {
  const cursor = f.cursor ? decodeCursor(f.cursor) : undefined
  const limit = Math.min(Math.max(f.limit, 1), ACTIVITY_LIMITS.page)
  const [b] = await tx.select({ spaceId: bot.spaceId, ownerId: bot.ownerId }).from(bot).where(eq(bot.id, f.botId))
  if (!b) return { items: [] }

  const own = f.userId === b.ownerId ? or(eq(thread.userId, f.userId), isNull(thread.userId)) : f.userId ? eq(thread.userId, f.userId) : undefined
  // Không lọc người (quản trị space): vẫn chỉ lượt ở thread người xem đọc được. Gọi qua kết nối tenant thì RLS thread_read áp vào câu con,
  // nên thread owner_hidden của chủ cũ (sau khi chuyển chủ bot) không lộ tiêu đề lượt cho chủ bot hiện tại.
  const person = f.userId
    ? inArray(run.threadId, tx.select({ id: thread.id }).from(thread).where(or(eq(thread.kind, 'group'), and(eq(thread.kind, 'bot'), eq(thread.botId, f.botId), own), and(eq(thread.kind, 'work'), eq(thread.botId, f.botId), eq(thread.userId, f.userId)))))
    : inArray(run.threadId, tx.select({ id: thread.id }).from(thread))
  const active = await tx.select({ id: run.id }).from(run).where(and(eq(run.botId, f.botId), inArray(run.status, ACTIVE), person))
  const needs = new Map<string, ActivityStatus>()
  const cards = new Map<string, { kind: WaitingCardKind; tool?: string; messageId: string }>()
  for (const c of await waitingCardsOfRuns(tx, master, b.spaceId, active.map((r) => r.id))) {
    if (c.kind === 'need') needs.set(c.runId, 'needs_takeover')
    else if (!needs.has(c.runId)) needs.set(c.runId, 'needs_input')
    if (c.kind === 'need' || !cards.has(c.runId)) cards.set(c.runId, { kind: c.kind, tool: c.tool, messageId: c.messageId })
  }

  const q = f.text?.trim() ? norm(f.text.trim()) : undefined
  const rows = await tx.select({ r: run, source: routineRun.trigger, routineId: routineRun.routineId, at: sql<string>`${run.createdAt}::text` })
    .from(run).leftJoin(routineRun, eq(routineRun.runId, run.id))
    .where(and(
      eq(run.botId, f.botId),
      person,
      f.status ? statusCond(f.status, needs) : undefined,
      f.trigger ? triggerCond(f.trigger) : undefined,
      f.from ? gte(run.createdAt, f.from) : undefined,
      f.to ? lte(run.createdAt, f.to) : undefined,
      // So theo text của timestamptz vì Date của JS mất phần micro giây.
      cursor ? sql`(${run.createdAt}, ${run.id}) < (${cursor[0]}::timestamptz, ${cursor[1]})` : undefined,
    ))
    .orderBy(desc(run.createdAt), desc(run.id))
    .limit(q ? ACTIVITY_LIMITS.search : limit + 1)

  const key = await keyOf(tx, master, b.spaceId)
  const hits: Array<{ row: typeof rows[number]; title: string | null }> = []
  for (const row of rows) {
    const title = row.r.title ? open(key, row.r.title, titleAad(row.r.id, row.r.spaceId)) : null
    if (q && !(title && norm(title).includes(q))) continue
    hits.push({ row, title })
    if (hits.length > limit) break
  }
  const more = hits.length > limit
  const page = hits.slice(0, limit)

  const firsts = page.length ? await tx.selectDistinctOn([message.runId], { runId: message.runId, id: message.id, seq: message.seq })
    .from(message).where(inArray(message.runId, page.map((h) => h.row.r.id))).orderBy(message.runId, message.seq) : []
  const firstOf = new Map(firsts.map((m) => [m.runId, m]))

  const items = page.map(({ row: { r, source, routineId }, title }): ActivityItem => {
    const m = firstOf.get(r.id)
    const card = needs.has(r.id) ? cards.get(r.id) : undefined
    return {
      runId: r.id, status: needs.get(r.id) ?? baseStatus(r.status, r.parkReason), source: source ?? r.trigger, routineId: routineId ?? null, title,
      toolCount: r.toolCount, hadToolError: r.hadToolError, skipped: r.skipped, error: r.status === 'failed' ? shortError(r.error) : null, endReason: r.endReason ?? null,
      waiting: card ? { kind: card.kind, ...(card.tool ? { tool: card.tool } : {}) } : null, createdAt: r.createdAt, startedAt: r.startedAt, endedAt: r.endedAt,
      durationMs: r.startedAt && r.endedAt ? r.endedAt.getTime() - r.startedAt.getTime() : null,
      // Lượt đang chờ mở đúng thẻ đang chờ.
      messageId: card?.messageId ?? m?.id ?? null, messageSeq: m?.seq ?? null,
    }
  })
  const last = page.at(-1)?.row
  return { items, ...(more && last ? { next: encodeCursor(last.at, last.r.id) } : {}) }
}

/**
 * Bot nào đang chờ người: mỗi thread một dòng là thẻ chờ lâu nhất, lượt của thẻ ở trạng thái nào cũng được. Không trả nội dung thẻ.
 * Có userId: mỗi bot nhiều nhất một dòng (thread riêng của người đó). Không có userId: một bot có thể ra nhiều dòng
 * (mỗi thread riêng đang chờ một dòng), nơi gọi cần gom theo botId nếu chỉ hỏi "bot có đang chờ không".
 */
export async function botsWaiting(tx: Tx, master: Buffer, spaceIds: string[], userId?: string): Promise<BotWaiting[]> {
  if (!spaceIds.length) return []
  // Có userId: chỉ thread riêng của người đó (thread cũ chưa gắn người là của chủ bot). Không có: mọi thread bot (runtime xem trạng thái bot).
  const mine = userId ? or(eq(thread.userId, userId), and(isNull(thread.userId), eq(bot.ownerId, userId))) : undefined
  const threads = await tx.select({ botId: bot.id, spaceId: bot.spaceId, threadId: thread.id }).from(bot)
    .innerJoin(thread, eq(thread.botId, bot.id))
    .where(and(inArray(bot.spaceId, spaceIds), isNull(bot.archivedAt), eq(thread.kind, 'bot'), mine))
  const out: BotWaiting[] = []
  for (const t of threads) {
    const [card] = await waitingCardsOfThread(tx, master, t.spaceId, t.threadId)
    if (card) out.push({ botId: t.botId, ...card })
  }
  return out
}
