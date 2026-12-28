import { and, count, desc, eq, inArray, isNotNull, isNull, lte, ne, or, sql } from 'drizzle-orm'
import { ownerTimezone } from './channels.ts'
import { open, seal, unwrapSpaceKey } from './crypto.ts'
import { diffMemory, logChanges, sourceOf, type ChangeNotes, type ChangeSource } from './memory-log.ts'
import { DEFAULT_TIMEZONE } from './schedule.ts'
import { bot, memoryChange, memoryDocument, memoryRevision, openWork, space, spaceKey } from './schema/app.ts'
import type { Db } from './client.ts'
import type { Tx } from './tenant.ts'

export const MEMORY_LIMITS = { doc: 16 * 1024, item: 500, revisions: 20, openWork: 50, promises: 10, title: 500, note: 2000, topic: 100, forgotten: 50, expYears: 3 } as const
export type MemoryScope = 'bot' | 'shared'
/** by: 'bot:<id>' | 'user:<id>' | 'review:<botId>' | 'system'; at: ISO; exp: YYYY-MM-DD (dùng được hết ngày này theo giờ sổ). Lưu trong comment cuối dòng nên tài liệu vẫn là Markdown thường. */
export interface MemoryItem { id: string; text: string; by?: string; at?: string; exp?: string }
/** Dòng "Đã quên" (NC7): chủ đề bot không tự học lại. Nằm dưới tiêu đề `## Đã quên` cuối sổ. */
export interface ForgottenTopic { id: string; topic: string; by?: string; at?: string }
export interface MemoryRevisionInfo { revision: number; at: Date; by: string; count: number }
export interface MemoryState { revision: number; items: MemoryItem[]; forgotten: ForgottenTopic[] }
/** Hàm đổi sổ của writeMemory: trả mảng thì giữ nguyên "Đã quên". `exp` trên mục trả về là chuẩn. */
export type MemoryChange = (items: MemoryItem[], forgotten: ForgottenTopic[]) => MemoryItem[] | { items: MemoryItem[]; forgotten: ForgottenTopic[] }
export type OpenWorkState = 'open' | 'done'
export interface OpenWorkItem { id: string; title: string; note: string | null; state: OpenWorkState; createdAt: Date; updatedAt: Date; doneAt: Date | null
  /** Người việc dở thuộc về (NC21); null với việc cũ chưa gắn người. */
  userId: string | null
  /** GĐ 4: hạn của lời hứa; null là việc thường. */
  dueAt: Date | null
  source: 'manual' | 'promise' }

export class MemoryError extends Error {
  constructor(readonly code: 'CONFLICT' | 'TOO_LARGE' | 'INVALID' | 'NOT_FOUND', message: string, readonly latest?: MemoryState) {
    super(message)
  }
}

export const FORGOTTEN_HEADING = '## Đã quên'
const ITEM = /^- \[([a-z0-9]{2,12})\] (.*?)(?: <!-- by=(\S+) at=(\S+)(?: exp=(\d{4}-\d{2}-\d{2}))? -->)?$/
const docAad = (id: string, spaceId: string) => `memory_document:${id}:${spaceId}`
const revAad = (id: string, rev: number, spaceId: string) => `memory_revision:${id}:${rev}:${spaceId}`
const workAad = (id: string, spaceId: string) => `open_work:${id}:${spaceId}`

/** Mục kiến thức (trước tiêu đề "Đã quên") và dòng "Đã quên" (sau tiêu đề); dòng khác bị bỏ qua. */
export function parseMemory(md: string): { items: MemoryItem[]; forgotten: ForgottenTopic[] } {
  const items: MemoryItem[] = []
  const forgotten: ForgottenTopic[] = []
  let below = false
  for (const raw of md.split('\n')) {
    const line = raw.trimEnd()
    if (line === FORGOTTEN_HEADING) { below = true; continue }
    const m = ITEM.exec(line)
    if (!m) continue
    const meta = m[3] ? { by: m[3], at: m[4]! } : {}
    if (below) forgotten.push({ id: m[1]!, topic: m[2]!, ...meta })
    else items.push({ id: m[1]!, text: m[2]!, ...meta, ...(m[5] ? { exp: m[5] } : {}) })
  }
  return { items, forgotten }
}

/** Mỗi mục một dòng `- [id] nội dung`; chỉ mục kiến thức (không gồm "Đã quên"). */
export const parseItems = (md: string): MemoryItem[] => parseMemory(md).items

export function renderItems(items: MemoryItem[], o: { meta?: boolean } = {}): string {
  const meta = (i: MemoryItem) => (o.meta !== false && i.by && i.at ? ` <!-- by=${i.by} at=${i.at}${i.exp ? ` exp=${i.exp}` : ''} -->` : '')
  return items.map((i) => `- [${i.id}] ${i.text}${meta(i)}\n`).join('')
}

/** Cả sổ: mục kiến thức rồi khối "Đã quên" (chỉ khi có dòng). */
export function renderMemory(items: MemoryItem[], forgotten: ForgottenTopic[], o: { meta?: boolean } = {}): string {
  const body = renderItems(items, o)
  if (!forgotten.length) return body
  const meta = (f: ForgottenTopic) => (o.meta !== false && f.by && f.at ? ` <!-- by=${f.by} at=${f.at} -->` : '')
  return `${body}\n${FORGOTTEN_HEADING}\n${forgotten.map((f) => `- [${f.id}] ${f.topic}${meta(f)}\n`).join('')}`
}

const DAY = /^\d{4}-\d{2}-\d{2}$/
/** Ngày có thật dạng YYYY-MM-DD. */
export function validDay(s: string): boolean {
  if (!DAY.test(s)) return false
  const d = new Date(`${s}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s
}
const plusYears = (day: string, n: number) => `${Number(day.slice(0, 4)) + n}${day.slice(4)}`

/** Lỗi của một hạn dùng vừa đặt (null là hợp lệ). `today` là ngày hôm nay theo giờ sổ. */
export function checkExp(exp: string, today: string): string | null {
  if (!validDay(exp)) return 'hạn dùng phải là ngày dạng YYYY-MM-DD'
  if (exp < today) return 'hạn dùng đã qua'
  if (exp > plusYears(today, MEMORY_LIMITS.expYears)) return 'hạn dùng tối đa 3 năm'
  return null
}

/** Mục dùng được hết ngày `exp`; từ 0 giờ ngày sau là hết hạn. */
export const isExpired = (i: MemoryItem, today: string): boolean => !!i.exp && i.exp < today

/** Thường hoá, bỏ dấu (đ→d), bỏ dấu câu, gộp khoảng trắng. */
export const foldVi = (t: string): string =>
  t.normalize('NFD').replace(/\p{M}/gu, '').replace(/[đĐ]/g, 'd').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim()

/** Từ dừng ngắn (đã bỏ dấu) không tính khi khớp chủ đề. */
const STOP = new Set(['chuyen', 've', 'cai', 'la', 'cua', 'nhung', 'cac', 'mot', 'nhe', 'di', 'nha', 'viec', 'thu', 'do', 'nay', 'ay', 'kia'])
const topicWords = (topic: string): string[] => {
  const all = foldVi(topic).split(' ').filter(Boolean)
  const keep = all.filter((w) => !STOP.has(w))
  return keep.length ? keep : all
}

/** Chủ đề "Đã quên" đầu tiên mà mọi từ có nghĩa đều có trong nội dung (spec 6.3); không có thì null. */
export function matchesForgotten(text: string, topics: string[]): string | null {
  const words = new Set(foldVi(text).split(' '))
  for (const topic of topics) {
    const need = topicWords(topic)
    if (need.length && need.every((w) => words.has(w))) return topic
  }
  return null
}

/** id ngắn 4 ký tự, không trùng các id đang có. */
export function newItemId(taken: Iterable<string> = []): string {
  const used = new Set(taken)
  for (;;) {
    const id = Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => '0123456789abcdefghijklmnopqrstuvwxyz'[b % 36]).join('')
    if (!used.has(id)) return id
  }
}

export async function spaceKeyOf(tx: Tx | Db, master: Buffer, spaceId: string): Promise<Buffer> {
  const [k] = await tx.select().from(spaceKey).where(eq(spaceKey.spaceId, spaceId))
  if (!k) throw new Error(`space ${spaceId} chưa có data key`)
  return unwrapSpaceKey(master, k.wrappedKey, spaceId)
}

/** Ghi chú riêng của bot tách theo người: scope 'bot' cần cả botId và userId. */
function docWhere(p: { spaceId: string; scope: MemoryScope; botId?: string; userId?: string }) {
  if (p.scope === 'bot' && !p.botId) throw new MemoryError('INVALID', 'memory scope bot cần botId')
  if (p.scope === 'bot' && !p.userId) throw new MemoryError('INVALID', 'memory scope bot cần userId')
  if (p.scope === 'shared' && (p.botId || p.userId)) throw new MemoryError('INVALID', 'memory shared không gắn bot hay người')
  return p.scope === 'bot'
    ? and(eq(memoryDocument.spaceId, p.spaceId), eq(memoryDocument.scope, 'bot'), eq(memoryDocument.botId, p.botId!), eq(memoryDocument.userId, p.userId!))
    : and(eq(memoryDocument.spaceId, p.spaceId), eq(memoryDocument.scope, 'shared'), isNull(memoryDocument.botId))
}

/** Hàng memory_document của một sổ (đọc qua RLS nếu tx là withTenant); không có thì undefined. */
export async function memoryDocumentOf(tx: Tx, p: { spaceId: string; scope: MemoryScope; botId?: string; userId?: string }) {
  const [row] = await tx.select().from(memoryDocument).where(docWhere(p))
  return row
}

/** Múi giờ của sổ (spec 4.4): sổ riêng theo người của sổ, sổ chung theo chủ space; thiếu hoặc sai thì Asia/Ho_Chi_Minh. */
export async function bookTimezone(db: Pick<Db, 'select'>, p: { spaceId: string; scope: MemoryScope; userId?: string | null }): Promise<string> {
  let userId = p.scope === 'bot' ? p.userId ?? null : null
  if (p.scope === 'shared') {
    const [s] = await db.select({ ownerId: space.ownerId }).from(space).where(eq(space.id, p.spaceId))
    userId = s?.ownerId ?? null
  }
  return userId ? ownerTimezone(db as Db, userId) : DEFAULT_TIMEZONE
}

/** Bot phải thuộc đúng space; memory không bao giờ vượt space. */
async function assertBotInSpace(tx: Tx, spaceId: string, botId: string): Promise<void> {
  const [b] = await tx.select({ id: bot.id }).from(bot).where(and(eq(bot.id, botId), eq(bot.spaceId, spaceId)))
  if (!b) throw new MemoryError('NOT_FOUND', 'không tìm thấy bot trong space')
}

export async function readMemory(tx: Tx, master: Buffer, p: { spaceId: string; scope: MemoryScope; botId?: string; userId?: string }): Promise<MemoryState> {
  const [row] = await tx.select().from(memoryDocument).where(docWhere(p))
  if (!row) return { revision: 0, items: [], forgotten: [] }
  return { revision: row.revision, ...parseMemory(open(await spaceKeyOf(tx, master, row.spaceId), row.body, docAad(row.id, row.spaceId))) }
}

/**
 * Số mục của mọi tài liệu memory đọc được trong giao dịch (RLS lọc theo tổ chức và space của người xem): memory chung theo space,
 * ghi chú riêng của chính `userId` theo bot (lọc thêm userId, không chỉ dựa vào RLS). Giải mã chỉ để đếm, không trả nội dung.
 */
export async function memoryCounts(tx: Tx, master: Buffer, userId: string): Promise<{ shared: Map<string, number>; perBot: Map<string, number>; pendingShared: Map<string, number>; pendingPerBot: Map<string, number> }> {
  const rows = await tx.select({ id: memoryDocument.id, spaceId: memoryDocument.spaceId, scope: memoryDocument.scope, botId: memoryDocument.botId, body: memoryDocument.body })
    .from(memoryDocument)
    .where(or(and(eq(memoryDocument.scope, 'shared'), isNull(memoryDocument.botId)), and(eq(memoryDocument.scope, 'bot'), eq(memoryDocument.userId, userId))))
  const keys = new Map<string, Buffer>()
  const shared = new Map<string, number>(), perBot = new Map<string, number>()
  for (const r of rows) {
    const key = keys.get(r.spaceId) ?? await spaceKeyOf(tx, master, r.spaceId)
    keys.set(r.spaceId, key)
    let n: number
    // Một sổ hỏng không được làm mất cả cột: bỏ qua sổ đó (đếm như 0), không log nội dung.
    try { n = parseItems(open(key, r.body, docAad(r.id, r.spaceId))).length } catch { continue }
    if (r.scope === 'shared') shared.set(r.spaceId, n)
    else if (r.botId) perBot.set(r.botId, n)
  }
  // NC7: số đề xuất "Cần xem" đang chờ của mỗi sổ (không giải mã).
  const pendingShared = new Map<string, number>(), pendingPerBot = new Map<string, number>()
  const pend = rows.length ? await tx.select({ documentId: memoryChange.documentId, n: count() }).from(memoryChange)
    .where(and(inArray(memoryChange.documentId, rows.map((r) => r.id)), eq(memoryChange.kind, 'suggest'), eq(memoryChange.state, 'pending')))
    .groupBy(memoryChange.documentId) : []
  for (const p of pend) {
    const r = rows.find((x) => x.id === p.documentId)
    if (!r) continue
    if (r.scope === 'shared') pendingShared.set(r.spaceId, Number(p.n))
    else if (r.botId) pendingPerBot.set(r.botId, Number(p.n))
  }
  return { shared, perBot, pendingShared, pendingPerBot }
}

/**
 * Đóng đề xuất "Cần xem" đang chờ mà mục giữ đã mất hoặc mọi mục bỏ đã mất (state 'stale'), để số đếm khớp danh sách.
 * Không dùng 'dismissed' (nghĩa là "Giữ cả hai", không đề xuất lại) vì id 4 ký tự có thể được dùng lại cho mục khác.
 * Đọc cặp từ item_id ('<keep>><drop,…>'), không giải mã.
 */
export async function closeStaleSuggestions(tx: Tx, documentId: string, liveIds: Iterable<string>): Promise<number> {
  const live = new Set(liveIds)
  const rows = await tx.select({ id: memoryChange.id, itemId: memoryChange.itemId }).from(memoryChange)
    .where(and(eq(memoryChange.documentId, documentId), eq(memoryChange.kind, 'suggest'), eq(memoryChange.state, 'pending')))
  const stale = rows.filter((r) => {
    const [keep = '', drops = ''] = r.itemId.split('>')
    return !live.has(keep) || !drops.split(',').some((d) => live.has(d))
  }).map((r) => r.id)
  if (stale.length) await tx.update(memoryChange).set({ state: 'stale' }).where(inArray(memoryChange.id, stale))
  return stale.length
}

function validate(items: MemoryItem[], forgotten: ForgottenTopic[]): string {
  const ids = new Set<string>()
  for (const i of items) {
    if (!/^[a-z0-9]{2,12}$/.test(i.id) || ids.has(i.id)) throw new MemoryError('INVALID', 'id mục memory sai hoặc trùng')
    ids.add(i.id)
    if (!i.text.trim() || /[\r\n]/.test(i.text) || i.text.includes('<!--')) throw new MemoryError('INVALID', 'mục memory trống, nhiều dòng hoặc có <!--')
    if (i.text.length > MEMORY_LIMITS.item) throw new MemoryError('INVALID', `mỗi mục memory tối đa ${MEMORY_LIMITS.item} ký tự`)
    if (i.exp !== undefined && !validDay(i.exp)) throw new MemoryError('INVALID', 'hạn dùng phải là ngày dạng YYYY-MM-DD')
  }
  const fids = new Set<string>()
  for (const f of forgotten) {
    if (!/^[a-z0-9]{2,12}$/.test(f.id) || fids.has(f.id)) throw new MemoryError('INVALID', 'id dòng "Đã quên" sai hoặc trùng')
    fids.add(f.id)
    if (!f.topic.trim() || /[\r\n]/.test(f.topic) || f.topic.includes('<!--')) throw new MemoryError('INVALID', 'chủ đề "Đã quên" trống, nhiều dòng hoặc có <!--')
    if (f.topic.length > MEMORY_LIMITS.topic) throw new MemoryError('INVALID', `mỗi chủ đề "Đã quên" tối đa ${MEMORY_LIMITS.topic} ký tự`)
  }
  // Giới hạn 16 KiB tính trên nội dung (cả khối "Đã quên"), không tính comment.
  if (Buffer.byteLength(renderMemory(items, forgotten, { meta: false })) > MEMORY_LIMITS.doc) throw new MemoryError('TOO_LARGE', 'memory đã đầy 16 KiB, hãy xoá bớt mục cũ')
  return renderMemory(items, forgotten)
}

/**
 * Mục mới hoặc đổi nội dung thì ghi người ghi và thời điểm; mục giữ nguyên nội dung giữ người ghi cũ (chỉ đổi hạn cũng vậy).
 * `exp` lấy từ bản sau. Mục cũ không có người ghi mà nay có hạn thì nhận người ghi lần này (không có người ghi thì không ghi được hạn).
 */
function stamp(before: MemoryItem[], after: MemoryItem[], by: string, keepMeta: boolean, at: string): MemoryItem[] {
  const old = new Map(before.map((i) => [i.id, i]))
  return after.map(({ id, text, by: b, at: t, exp }) => {
    const e = exp ? { exp } : {}
    const prev = old.get(id)
    if (prev && prev.text === text) return prev.by ? { id, text, by: prev.by, at: prev.at!, ...e } : exp ? { id, text, by, at, exp } : { id, text }
    if (keepMeta && b && t) return { id, text, by: b, at: t, ...e }
    return { id, text, by, at, ...e }
  })
}

function stampTopics(before: ForgottenTopic[], after: ForgottenTopic[], by: string, keepMeta: boolean, at: string): ForgottenTopic[] {
  const old = new Map(before.map((f) => [f.id, f]))
  return after.map(({ id, topic, by: b, at: t }) => {
    const prev = old.get(id)
    if (prev && prev.topic === topic) return prev.by ? { id, topic, by: prev.by, at: prev.at! } : { id, topic }
    if (keepMeta && b && t) return { id, topic, by: b, at: t }
    return { id, topic, by, at }
  })
}

/** Ghi memory: kiểm baseRevision, giới hạn; tăng revision, lưu bản cũ và chỉ giữ 20 bản gần nhất. */
export async function writeMemory(tx: Tx, master: Buffer, p: {
  spaceId: string; scope: MemoryScope; botId?: string; userId?: string; baseRevision?: number; by: string; change: MemoryChange
  /** Giữ by/at có sẵn trên mục (khôi phục, chuyển ghi chú). */
  keepMeta?: boolean
  /** Nguồn ghi vào nhật ký; mặc định suy từ by (sourceOf). */
  source?: ChangeSource
  /** Lô của nhật ký; mặc định một lô mới. Ghi nhiều sổ cùng một lệnh (forget_topic) thì truyền chung. */
  batchId?: string
  /** Lý do chung cho mọi thao tác, hoặc theo id mục (notes). */
  reason?: string
  notes?: ChangeNotes
}): Promise<MemoryState & { batchId: string }> {
  const where = docWhere(p)
  if (p.botId) await assertBotInSpace(tx, p.spaceId, p.botId)
  const key = await spaceKeyOf(tx, master, p.spaceId)
  let [row] = await tx.select().from(memoryDocument).where(where).for('update')
  if (!row) {
    // Lần ghi đầu: tạo tài liệu rỗng; ai khác vừa tạo trước thì bỏ qua rồi đọc lại bản đó.
    const [sp] = await tx.select({ orgId: space.orgId }).from(space).where(eq(space.id, p.spaceId))
    if (!sp) throw new MemoryError('NOT_FOUND', 'không tìm thấy space')
    const id = crypto.randomUUID()
    await tx.insert(memoryDocument).values({ id, orgId: sp.orgId, spaceId: p.spaceId, scope: p.scope, botId: p.botId ?? null, userId: p.userId ?? null, body: seal(key, '', docAad(id, p.spaceId)), updatedBy: p.by }).onConflictDoNothing()
    ;[row] = await tx.select().from(memoryDocument).where(where).for('update')
  }
  const doc = row!
  const parsed = parseMemory(open(key, doc.body, docAad(doc.id, doc.spaceId)))
  const current: MemoryState = { revision: doc.revision, items: parsed.items, forgotten: parsed.forgotten }
  if (p.baseRevision !== undefined && p.baseRevision !== current.revision) throw new MemoryError('CONFLICT', 'memory đã đổi từ bản bạn đang sửa', current)
  const out = p.change(current.items.map((i) => ({ ...i })), current.forgotten.map((f) => ({ ...f })))
  const next = Array.isArray(out) ? { items: out, forgotten: current.forgotten } : out
  const at = new Date().toISOString()
  const items = stamp(current.items, next.items, p.by, !!p.keepMeta, at)
  // Quá 50 dòng "Đã quên" thì bỏ dòng cũ nhất (đầu danh sách).
  const forgotten = stampTopics(current.forgotten, next.forgotten.slice(-MEMORY_LIMITS.forgotten), p.by, !!p.keepMeta, at)
  const md = validate(items, forgotten)
  const revision = doc.revision + 1
  await tx.update(memoryDocument).set({ revision, body: seal(key, md, docAad(doc.id, doc.spaceId)), updatedAt: new Date(), updatedBy: p.by }).where(eq(memoryDocument.id, doc.id))
  await tx.insert(memoryRevision).values({ documentId: doc.id, orgId: doc.orgId, spaceId: doc.spaceId, revision, body: seal(key, md, revAad(doc.id, revision, doc.spaceId)), createdBy: p.by })
  await tx.delete(memoryRevision).where(and(eq(memoryRevision.documentId, doc.id), lte(memoryRevision.revision, revision - MEMORY_LIMITS.revisions)))
  const batchId = p.batchId ?? crypto.randomUUID()
  await logChanges(tx, key, {
    orgId: doc.orgId, spaceId: doc.spaceId, documentId: doc.id, revision, batchId, source: p.source ?? sourceOf(p.by), actor: p.by,
    ops: diffMemory(current, { items, forgotten }), reason: p.reason, notes: p.notes,
  })
  await closeStaleSuggestions(tx, doc.id, items.map((i) => i.id))
  return { revision, items, forgotten, batchId }
}

/** GĐ 4: việc của một người gồm việc gắn họ và việc cũ chưa gắn người. RLS áp cùng luật cho `aris_app`. */
const visibleTo = (userId: string) => or(eq(openWork.userId, userId), isNull(openWork.userId))

export async function listOpenWork(tx: Tx, master: Buffer, p: { spaceId: string; botId: string; userId: string; state?: OpenWorkState }): Promise<OpenWorkItem[]> {
  const rows = await tx.select().from(openWork)
    .where(and(eq(openWork.spaceId, p.spaceId), eq(openWork.botId, p.botId), visibleTo(p.userId), p.state ? eq(openWork.state, p.state) : undefined))
    .orderBy(desc(openWork.createdAt))
  if (!rows.length) return []
  const key = await spaceKeyOf(tx, master, p.spaceId)
  return rows.map((r) => ({
    id: r.id, title: open(key, r.title, workAad(r.id, r.spaceId)), note: r.note == null ? null : open(key, r.note, workAad(r.id, r.spaceId)),
    state: r.state as OpenWorkState, createdAt: r.createdAt, updatedAt: r.updatedAt, doneAt: r.doneAt, userId: r.userId, dueAt: r.dueAt, source: r.source as 'manual' | 'promise',
  }))
}

/** Việc dở của một người theo mọi bot đọc được (một truy vấn, index open_work_user_idx); chỉ giải mã title. */
export async function openWorkTitles(tx: Tx, master: Buffer, p: { userId: string; state: OpenWorkState }): Promise<Array<{ id: string; botId: string; title: string; updatedAt: Date; dueAt: Date | null; notifiedAt: Date | null }>> {
  const rows = await tx.select().from(openWork).where(and(eq(openWork.userId, p.userId), eq(openWork.state, p.state))).orderBy(desc(openWork.updatedAt))
  const keys = new Map<string, Awaited<ReturnType<typeof spaceKeyOf>>>()
  const out: Array<{ id: string; botId: string; title: string; updatedAt: Date; dueAt: Date | null; notifiedAt: Date | null }> = []
  for (const r of rows) {
    if (!keys.has(r.spaceId)) keys.set(r.spaceId, await spaceKeyOf(tx, master, r.spaceId))
    out.push({ id: r.id, botId: r.botId, title: open(keys.get(r.spaceId)!, r.title, workAad(r.id, r.spaceId)), updatedAt: r.updatedAt, dueAt: r.dueAt, notifiedAt: r.notifiedAt })
  }
  return out
}

/** Thêm việc (cần title) hoặc sửa việc của chính bot theo id. `due` đặt thì việc thành lời hứa và được đánh thức lại; null là bỏ hạn. */
async function assertPromiseRoom(tx: Tx, p: { botId: string; userId: string; id: string }): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`open_work:${p.botId}:${p.userId}`}))`)
  const [n] = await tx.select({ n: count() }).from(openWork)
    .where(and(eq(openWork.botId, p.botId), eq(openWork.userId, p.userId), eq(openWork.state, 'open'), isNotNull(openWork.dueAt), ne(openWork.id, p.id)))
  if ((n?.n ?? 0) >= MEMORY_LIMITS.promises) throw new MemoryError('TOO_LARGE', `đã có ${MEMORY_LIMITS.promises} lời hứa chưa xong với người này, hãy đóng bớt`)
}

export async function upsertOpenWork(tx: Tx, master: Buffer, p: {
  spaceId: string; botId: string; userId: string; id?: string; title?: string; note?: string | null; state?: OpenWorkState; due?: Date | null; runId?: string | null
}): Promise<{ id: string; state: OpenWorkState }> {
  if (p.title !== undefined && (!p.title.trim() || p.title.length > MEMORY_LIMITS.title)) throw new MemoryError('INVALID', `tên việc trống hoặc quá ${MEMORY_LIMITS.title} ký tự`)
  if (p.note && p.note.length > MEMORY_LIMITS.note) throw new MemoryError('INVALID', `ghi chú việc tối đa ${MEMORY_LIMITS.note} ký tự`)
  await assertBotInSpace(tx, p.spaceId, p.botId)
  const key = await spaceKeyOf(tx, master, p.spaceId)
  const id = p.id ?? crypto.randomUUID()
  const sealed = {
    ...(p.title !== undefined ? { title: seal(key, p.title, workAad(id, p.spaceId)) } : {}),
    ...(p.note !== undefined ? { note: p.note == null ? null : seal(key, p.note, workAad(id, p.spaceId)) } : {}),
  }
  const promise = p.due === undefined ? {} : { dueAt: p.due, source: p.due ? 'promise' : 'manual', checkRunId: null, notifiedAt: null }
  // Lượt ghi nội dung hay hạn: lượt đánh thức lấy dấu nhiễm từ đây.
  const from = p.runId && (p.due || p.title !== undefined) ? { runId: p.runId } : {}
  // Trần đếm theo cặp bot và người; khoá theo cặp để hai lời ghi song song không cùng lọt.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`open_work:${p.botId}:${p.userId}`}))`)
  const pair = and(eq(openWork.botId, p.botId), eq(openWork.userId, p.userId), eq(openWork.state, 'open'))
  if (p.id) {
    const mine = and(eq(openWork.id, id), eq(openWork.spaceId, p.spaceId), eq(openWork.botId, p.botId), visibleTo(p.userId))
    // Không khoá dòng: khoá tư vấn theo cặp ở trên đã xếp hàng các lời ghi của người này.
    const [cur] = await tx.select({ state: openWork.state, dueAt: openWork.dueAt }).from(openWork).where(mine)
    if (!cur) throw new MemoryError('NOT_FOUND', 'không tìm thấy việc')
    const due = p.due === undefined ? cur.dueAt : p.due
    if (due && (p.state ?? cur.state) === 'open' && !(cur.state === 'open' && cur.dueAt)) await assertPromiseRoom(tx, { botId: p.botId, userId: p.userId, id })
    // Việc cũ chưa gắn người được hẹn hạn thì thuộc về người đang hẹn, để biết báo ai.
    await tx.update(openWork).set({ ...sealed, ...promise, ...from, ...(p.due ? { userId: p.userId } : {}), updatedAt: new Date() }).where(mine)
    if (p.state) await setOpenWorkState(tx, { spaceId: p.spaceId, botId: p.botId, userId: p.userId, id, state: p.state })
    return { id, state: p.state ?? (cur.state as OpenWorkState) }
  }
  if (!p.title) throw new MemoryError('INVALID', 'việc mới cần tên')
  const [n] = await tx.select({ n: count() }).from(openWork).where(pair)
  if ((n?.n ?? 0) >= MEMORY_LIMITS.openWork) throw new MemoryError('TOO_LARGE', `đã có ${MEMORY_LIMITS.openWork} việc chưa xong, hãy đóng bớt`)
  const state = p.state ?? 'open'
  if (p.due && state === 'open') await assertPromiseRoom(tx, { botId: p.botId, userId: p.userId, id })
  const [sp] = await tx.select({ orgId: space.orgId }).from(space).where(eq(space.id, p.spaceId))
  await tx.insert(openWork).values({ id, orgId: sp!.orgId, spaceId: p.spaceId, botId: p.botId, userId: p.userId, title: sealed.title!, note: sealed.note ?? null, ...promise, ...from, state, doneAt: state === 'done' ? new Date() : null })
  return { id, state }
}

export async function setOpenWorkState(tx: Tx, p: { spaceId: string; botId: string; userId: string; id: string; state: OpenWorkState }): Promise<void> {
  const now = new Date()
  const mine = and(eq(openWork.id, p.id), eq(openWork.spaceId, p.spaceId), eq(openWork.botId, p.botId), visibleTo(p.userId))
  if (p.state === 'open') {
    // Mở lại việc có hạn là thêm một lời hứa đang mở: cùng trần với lúc đặt hạn.
    const [cur] = await tx.select({ state: openWork.state, dueAt: openWork.dueAt, userId: openWork.userId }).from(openWork).where(mine)
    if (cur?.state === 'done' && cur.dueAt && cur.userId) await assertPromiseRoom(tx, { botId: p.botId, userId: cur.userId, id: p.id })
  }
  const done = await tx.update(openWork).set({ state: p.state, updatedAt: now, doneAt: p.state === 'done' ? now : null }).where(mine).returning({ id: openWork.id })
  if (!done.length) throw new MemoryError('NOT_FOUND', 'không tìm thấy việc')
}

/** Các bản đã lưu, mới nhất trước. */
export async function listRevisions(tx: Tx, master: Buffer, p: { spaceId: string; scope: MemoryScope; botId?: string; userId?: string }): Promise<MemoryRevisionInfo[]> {
  const doc = await memoryDocumentOf(tx, p)
  if (!doc) return []
  const key = await spaceKeyOf(tx, master, doc.spaceId)
  const rows = await tx.select().from(memoryRevision).where(eq(memoryRevision.documentId, doc.id)).orderBy(desc(memoryRevision.revision))
  return rows.map((r) => ({ revision: r.revision, at: r.createdAt, by: r.createdBy, count: parseItems(open(key, r.body, revAad(doc.id, r.revision, doc.spaceId))).length }))
}

/** Khôi phục một bản cũ thành revision mới (bản cũ vẫn còn trong lịch sử). */
export async function restoreRevision(tx: Tx, master: Buffer, p: {
  spaceId: string; scope: MemoryScope; botId?: string; userId?: string; revision: number; baseRevision?: number; by: string
}): Promise<MemoryState> {
  const doc = await memoryDocumentOf(tx, p)
  const [rev] = doc ? await tx.select().from(memoryRevision).where(and(eq(memoryRevision.documentId, doc.id), eq(memoryRevision.revision, p.revision))) : []
  if (!doc || !rev) throw new MemoryError('NOT_FOUND', 'không tìm thấy bản cần khôi phục')
  const { items, forgotten } = parseMemory(open(await spaceKeyOf(tx, master, doc.spaceId), rev.body, revAad(doc.id, rev.revision, doc.spaceId)))
  return writeMemory(tx, master, { spaceId: p.spaceId, scope: p.scope, botId: p.botId, userId: p.userId, baseRevision: p.baseRevision, by: p.by, keepMeta: true, change: () => ({ items, forgotten }) })
}

export async function deleteOpenWork(tx: Tx, p: { spaceId: string; botId: string; userId: string; id: string }): Promise<void> {
  const done = await tx.delete(openWork).where(and(eq(openWork.id, p.id), eq(openWork.spaceId, p.spaceId), eq(openWork.botId, p.botId), visibleTo(p.userId))).returning({ id: openWork.id })
  if (!done.length) throw new MemoryError('NOT_FOUND', 'không tìm thấy việc')
}

/** Trước khi xoá bot: nối ghi chú của một người với bot vào memory chung (giữ người ghi), rồi xoá đúng tài liệu ghi chú đó. */
export async function moveBotMemoryToShared(tx: Tx, master: Buffer, p: { spaceId: string; botId: string; userId: string; by: string }): Promise<{ moved: number; revision: number | null }> {
  const mine = await readMemory(tx, master, { spaceId: p.spaceId, scope: 'bot', botId: p.botId, userId: p.userId })
  let revision: number | null = null
  if (mine.items.length) {
    const r = await writeMemory(tx, master, {
      spaceId: p.spaceId, scope: 'shared', by: p.by, keepMeta: true,
      change: (items) => {
        const taken = new Set(items.map((i) => i.id))
        const add = mine.items.map((i) => { const id = taken.has(i.id) ? newItemId(taken) : i.id; taken.add(id); return { ...i, id } })
        return [...items, ...add]
      },
    })
    revision = r.revision
  }
  await tx.delete(memoryDocument).where(docWhere({ spaceId: p.spaceId, scope: 'bot', botId: p.botId, userId: p.userId }))
  return { moved: mine.items.length, revision }
}
