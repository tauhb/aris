// Đọc nhật ký memory theo lô, hoàn tác, đề xuất "Cần xem", dọn 90 ngày (NC7).
import { and, desc, eq, inArray, lt, ne, sql } from 'drizzle-orm'
import { openJson, seal } from './crypto.ts'
import { memoryDocumentOf, MemoryError, readMemory, spaceKeyOf, writeMemory, type ForgottenTopic, type MemoryItem, type MemoryScope, type MemoryState } from './memory.ts'
import { changeAad, type ChangeBody, type ChangeKind, type ChangeSource, issueOf, type MemoryIssue } from './memory-log.ts'
import { memoryChange, memoryDocument } from './schema/app.ts'
import type { Db } from './client.ts'
import type { Tx } from './tenant.ts'

type Book = { spaceId: string; scope: MemoryScope; botId?: string; userId?: string }
export interface ChangeBatch {
  batchId: string; at: Date; source: ChangeSource; actor: string; undone: boolean
  ops: Array<{ kind: Exclude<ChangeKind, 'suggest'>; itemId: string; body: ChangeBody }>
}

/** Các lô của một sổ, mới trước; mỗi lô các thao tác theo thứ tự ghi. Không gồm đề xuất "Cần xem". */
export async function listChanges(tx: Tx, master: Buffer, p: Book & { before?: Date; limit?: number }): Promise<ChangeBatch[]> {
  const doc = await memoryDocumentOf(tx, p)
  if (!doc) return []
  const last = sql<string>`max(${memoryChange.createdAt})`
  const heads = await tx.select({ batchId: memoryChange.batchId, at: last }).from(memoryChange)
    .where(and(eq(memoryChange.documentId, doc.id), ne(memoryChange.kind, 'suggest'), p.before ? lt(memoryChange.createdAt, p.before) : undefined))
    .groupBy(memoryChange.batchId).orderBy(desc(last)).limit(p.limit ?? 30)
  if (!heads.length) return []
  const key = await spaceKeyOf(tx, master, doc.spaceId)
  const rows = await tx.select().from(memoryChange).where(and(eq(memoryChange.documentId, doc.id), inArray(memoryChange.batchId, heads.map((h) => h.batchId)))).orderBy(memoryChange.pos)
  return heads.map((h) => {
    const mine = rows.filter((r) => r.batchId === h.batchId && r.kind !== 'suggest')
    return {
      batchId: h.batchId, at: new Date(h.at), source: mine[0]!.source as ChangeSource, actor: mine[0]!.actor, undone: mine.some((r) => r.undoneAt),
      ops: mine.map((r) => ({ kind: r.kind as Exclude<ChangeKind, 'suggest'>, itemId: r.itemId, body: openJson<ChangeBody>(key, r.body, changeAad(r.id, r.spaceId)) })),
    }
  })
}

const sameItem = (x?: MemoryItem, y?: MemoryItem) => !!x && !!y && x.text === y.text && (x.exp ?? null) === (y.exp ?? null)

/**
 * Đảo các thao tác của một lô trên sổ hiện tại, từ thao tác cuối về đầu (spec 8):
 * add → xoá nếu mục vẫn như lúc thêm; remove → thêm lại nếu chưa có mục cùng id hoặc cùng nội dung; edit → trả bản trước nếu mục vẫn như sau lô;
 * forget_add/forget_remove tương tự cho dòng "Đã quên". Thao tác mà mục đã đổi sau lô thì bỏ qua (skipped).
 * Mục dựng lại giữ nguyên by/at (và exp) của bản `before`.
 */
export function reverseBatch(cur: { items: MemoryItem[]; forgotten: ForgottenTopic[] }, ops: Array<{ kind: ChangeKind; itemId: string; body: ChangeBody }>) {
  let items = cur.items.map((i) => ({ ...i }))
  let forgotten = cur.forgotten.map((f) => ({ ...f }))
  let undone = 0, skipped = 0
  for (const o of [...ops].reverse()) {
    const b = o.body.before, a = o.body.after
    if (o.kind === 'add') {
      const c = items.find((i) => i.id === o.itemId)
      if (c && sameItem(c, a)) { items = items.filter((i) => i !== c); undone++ } else skipped++
    } else if (o.kind === 'remove') {
      if (!b || items.some((i) => i.id === b.id || i.text === b.text)) { skipped++; continue }
      items.push({ ...b }); undone++
    } else if (o.kind === 'edit') {
      const c = items.find((i) => i.id === o.itemId)
      if (c && b && sameItem(c, a)) { items = items.map((i) => (i === c ? { ...b } : i)); undone++ } else skipped++
    } else if (o.kind === 'forget_add') {
      const c = forgotten.find((f) => f.id === o.itemId)
      if (c && a && c.topic === a.text) { forgotten = forgotten.filter((f) => f !== c); undone++ } else skipped++
    } else if (o.kind === 'forget_remove') {
      if (!b || forgotten.some((f) => f.id === b.id || f.topic === b.text)) { skipped++; continue }
      forgotten.push({ id: b.id, topic: b.text, ...(b.by && b.at ? { by: b.by, at: b.at } : {}) }); undone++
    }
  }
  return { items, forgotten, undone, skipped }
}

export interface UndoDoc { id: string; scope: MemoryScope; botId: string | null; userId: string | null; spaceId: string }

/**
 * Hoàn tác một lô qua MỌI sổ của lô (lô forget_topic chung batchId giữa sổ riêng và sổ chung; hoặc chỉ `documentId` nếu truyền).
 * Mỗi sổ: khoá dòng, kiểm undone_at riêng, đảo trên sổ hiện tại bằng một writeMemory riêng (nguồn undo, giữ người ghi của mục trả lại), đặt undone_at riêng.
 * `canUndo` xét quyền từng sổ (không truyền = cho phép); sổ không đủ quyền không ghi, không đặt undone_at, số thao tác của nó cộng vào `skipped`.
 * Không đảo được gì ở một sổ thì không ghi sổ nhưng vẫn đánh dấu sổ đó đã hoàn tác.
 * INVALID chỉ khi mọi sổ được xét đều đã hoàn tác; NOT_FOUND khi không có dòng nào.
 * Trả `books` (các sổ thực sự được ghi); `state`/`book` là của sổ đầu tiên được ghi (tương thích).
 */
export async function undoBatch(tx: Tx, master: Buffer, p: { batchId: string; by: string; documentId?: string; canUndo?: (doc: UndoDoc) => boolean | Promise<boolean> }) {
  const rows = await tx.select().from(memoryChange)
    .where(and(eq(memoryChange.batchId, p.batchId), ne(memoryChange.kind, 'suggest'), p.documentId ? eq(memoryChange.documentId, p.documentId) : undefined))
    .orderBy(memoryChange.createdAt, memoryChange.pos).for('update')
  if (!rows.length) throw new MemoryError('NOT_FOUND', 'không có lô này')
  const groups = new Map<string, typeof rows>()
  for (const r of rows) groups.set(r.documentId, [...(groups.get(r.documentId) ?? []), r])
  if ([...groups.values()].every((g) => g.some((r) => r.undoneAt))) throw new MemoryError('INVALID', 'lô này đã hoàn tác')
  let undone = 0, skipped = 0
  const books: Array<{ documentId: string; scope: MemoryScope; botId: string | null; state: MemoryState & { batchId: string } | null }> = []
  let first: { state: (MemoryState & { batchId: string }) | null; book: Book } | undefined
  for (const [documentId, g] of groups) {
    if (g.some((r) => r.undoneAt)) continue
    const [doc] = await tx.select().from(memoryDocument).where(eq(memoryDocument.id, documentId))
    if (!doc) { skipped += g.length; continue }
    const info: UndoDoc = { id: doc.id, scope: doc.scope as MemoryScope, botId: doc.botId, userId: doc.userId, spaceId: doc.spaceId }
    if (p.canUndo && !(await p.canUndo(info))) { skipped += g.length; continue }
    const key = await spaceKeyOf(tx, master, doc.spaceId)
    const ops = g.map((r) => ({ kind: r.kind as ChangeKind, itemId: r.itemId, body: openJson<ChangeBody>(key, r.body, changeAad(r.id, r.spaceId)) }))
    const book: Book = { spaceId: doc.spaceId, scope: info.scope, ...(doc.scope === 'bot' ? { botId: doc.botId!, userId: doc.userId! } : {}) }
    const r = reverseBatch(await readMemory(tx, master, book), ops)
    const state = r.undone ? await writeMemory(tx, master, { ...book, by: p.by, source: 'undo', keepMeta: true, change: () => ({ items: r.items, forgotten: r.forgotten }) }) : null
    // Hoàn tác dọn đêm: ghi khoá cặp (giữ, bỏ) đã bị người bác, để đêm sau không xoá lại đúng cặp đó.
    if (g[0]!.source === 'sweep') await dismissPairs(tx, key, doc, ops, p.by)
    await tx.update(memoryChange).set({ undoneAt: new Date() }).where(and(eq(memoryChange.batchId, p.batchId), eq(memoryChange.documentId, documentId)))
    undone += r.undone; skipped += r.skipped
    books.push({ documentId, scope: info.scope, botId: doc.botId, state })
    first ??= { state, book }
  }
  return { undone, skipped, books, state: first?.state ?? null, book: first?.book }
}

/** Ghi dòng 'suggest' state 'dismissed' cho từng cặp (giữ, bỏ) của các thao tác xoá có `keep`; cặp đã có thì thôi. */
async function dismissPairs(tx: Tx, key: Buffer, doc: typeof memoryDocument.$inferSelect, ops: Array<{ kind: ChangeKind; itemId: string; body: ChangeBody }>, by: string) {
  const pairs = ops.filter((o) => o.kind === 'remove' && o.body.keep).map((o) => ({ keep: o.body.keep!, drop: o.itemId, reason: o.body.reason, issue: issueOf(o.body) }))
  if (!pairs.length) return
  const have = await dismissedPairs(tx, doc.id)
  const batchId = crypto.randomUUID()
  for (const x of pairs) {
    const itemId = suggestKey(x.keep, [x.drop])
    if (have.has(itemId)) continue
    have.add(itemId)
    const id = crypto.randomUUID()
    const body: ChangeBody = { keep: x.keep, drop: [x.drop], ...(x.reason ? { reason: x.reason } : {}), ...(x.issue ? { issue: x.issue } : {}) }
    await tx.insert(memoryChange).values({
      id, orgId: doc.orgId, spaceId: doc.spaceId, documentId: doc.id, batchId, revision: doc.revision, source: 'undo', actor: by,
      kind: 'suggest', itemId, state: 'dismissed', body: seal(key, JSON.stringify(body), changeAad(id, doc.spaceId)),
    })
  }
}

/** Khoá các đề xuất đã bị bác ('dismissed': "Giữ cả hai" hoặc hoàn tác dọn đêm) của một sổ. */
export async function dismissedPairs(tx: Tx, documentId: string): Promise<Set<string>> {
  const rows = await tx.select({ itemId: memoryChange.itemId }).from(memoryChange)
    .where(and(eq(memoryChange.documentId, documentId), eq(memoryChange.kind, 'suggest'), eq(memoryChange.state, 'dismissed')))
  return new Set(rows.map((r) => r.itemId))
}

export interface MemorySuggestion { id: string; keep: string; drop: string[]; reason: string; issue: MemoryIssue; at: Date }
/** Khoá chống trùng của đề xuất: '<keep>><drop sắp xếp, phẩy>'. */
export const suggestKey = (keep: string, drop: string[]) => `${keep}>${[...drop].sort().join(',')}`

/** Ghi một đề xuất "Cần xem" (spec 7.3); đã có đề xuất cùng cặp đang chờ hoặc đã bị "Giữ cả hai" thì thôi. */
export async function addSuggestion(tx: Tx, master: Buffer, p: { documentId: string; keep: string; drop: string[]; reason: string; issue: MemoryIssue }): Promise<'added' | 'exists'> {
  const itemId = suggestKey(p.keep, p.drop)
  const [dup] = await tx.select({ id: memoryChange.id }).from(memoryChange)
    .where(and(eq(memoryChange.documentId, p.documentId), eq(memoryChange.kind, 'suggest'), eq(memoryChange.itemId, itemId), inArray(memoryChange.state, ['pending', 'dismissed']))).limit(1)
  if (dup) return 'exists'
  const [doc] = await tx.select().from(memoryDocument).where(eq(memoryDocument.id, p.documentId))
  if (!doc) throw new MemoryError('NOT_FOUND', 'không còn sổ')
  const id = crypto.randomUUID()
  const body: ChangeBody = { keep: p.keep, drop: p.drop, reason: p.reason, issue: p.issue }
  await tx.insert(memoryChange).values({
    id, orgId: doc.orgId, spaceId: doc.spaceId, documentId: doc.id, batchId: crypto.randomUUID(), revision: doc.revision, source: 'sweep', actor: 'system',
    kind: 'suggest', itemId, state: 'pending', body: seal(await spaceKeyOf(tx, master, doc.spaceId), JSON.stringify(body), changeAad(id, doc.spaceId)),
  })
  return 'added'
}

/** Đề xuất đang chờ của một sổ, cũ trước. */
export async function listSuggestions(tx: Tx, master: Buffer, p: Book): Promise<MemorySuggestion[]> {
  const doc = await memoryDocumentOf(tx, p)
  if (!doc) return []
  const rows = await tx.select().from(memoryChange).where(and(eq(memoryChange.documentId, doc.id), eq(memoryChange.kind, 'suggest'), eq(memoryChange.state, 'pending'))).orderBy(memoryChange.createdAt)
  if (!rows.length) return []
  const key = await spaceKeyOf(tx, master, doc.spaceId)
  return rows.map((r) => {
    const b = openJson<ChangeBody>(key, r.body, changeAad(r.id, r.spaceId))
    return { id: r.id, keep: b.keep!, drop: b.drop ?? [], reason: b.reason ?? '', issue: issueOf(b) ?? 'duplicate', at: r.createdAt }
  })
}

/** "Xoá mục cũ" (drop): xoá các mục drop còn tồn tại (nguồn user), đặt accepted. "Giữ cả hai": đặt dismissed. Đề xuất đã xử lý thì NOT_FOUND. */
export async function resolveSuggestion(tx: Tx, master: Buffer, p: { id: string; documentId: string; action: 'drop' | 'keep_both'; by: string }) {
  const [row] = await tx.select().from(memoryChange).where(and(eq(memoryChange.id, p.id), eq(memoryChange.documentId, p.documentId), eq(memoryChange.kind, 'suggest'))).for('update')
  if (row?.state !== 'pending') throw new MemoryError('NOT_FOUND', 'không còn đề xuất này')
  const [doc] = await tx.select().from(memoryDocument).where(eq(memoryDocument.id, p.documentId))
  if (!doc) throw new MemoryError('NOT_FOUND', 'không còn đề xuất này')
  let state: (MemoryState & { batchId: string }) | null = null
  if (p.action === 'drop') {
    const b = openJson<ChangeBody>(await spaceKeyOf(tx, master, doc.spaceId), row.body, changeAad(row.id, row.spaceId))
    const drop = new Set(b.drop ?? [])
    const book: Book = { spaceId: doc.spaceId, scope: doc.scope as MemoryScope, ...(doc.scope === 'bot' ? { botId: doc.botId!, userId: doc.userId! } : {}) }
    state = await writeMemory(tx, master, { ...book, by: p.by, source: 'user', reason: b.reason, change: (items) => items.filter((i) => !drop.has(i.id)) })
  }
  await tx.update(memoryChange).set({ state: p.action === 'drop' ? 'accepted' : 'dismissed' }).where(eq(memoryChange.id, row.id))
  return { state }
}

/** Xoá dòng nhật ký cũ hơn mốc (giữ 90 ngày), kể cả đề xuất còn chờ quá 90 ngày. */
export async function pruneMemoryChanges(db: Db, olderThan: Date): Promise<number> {
  const r = await db.delete(memoryChange).where(lt(memoryChange.createdAt, olderThan))
  return r.rowCount ?? 0
}
