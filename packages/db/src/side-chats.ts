// NC23b: hỏi ngang. title, question, answer mã hoá theo space; RLS chỉ cho người của cuộc.
// Hàm có Tx đi qua RLS (API); failOrphanSideEntries và deleteIdleSideChats dùng systemDb cho runtime.
import { randomUUID } from 'node:crypto'
import { and, asc, eq, inArray, lt, ne, notInArray, sql } from 'drizzle-orm'
import { SIDE_ERRORS, type SideChat, type SideEntry, type SideStatus } from '@aris/contracts'
import type { Db } from './client.ts'
import { open, seal, unwrapSpaceKey } from './crypto.ts'
import { sideChat, sideEntry, spaceKey } from './schema/app.ts'
import type { Tx } from './tenant.ts'

/** Cuộc đang có một câu trả lời chạy; API đổi thành CONFLICT. */
export class SideBusyError extends Error {
  readonly code = 'BUSY'
  constructor() { super('BUSY') }
}

const titleAad = (id: string, spaceId: string) => `side_chat:${id}:title:${spaceId}`
const questionAad = (id: string, spaceId: string) => `side_entry:${id}:question:${spaceId}`
const answerAad = (id: string, spaceId: string) => `side_entry:${id}:answer:${spaceId}`

async function keyFor(tx: Tx, master: Buffer, spaceId: string): Promise<Buffer> {
  const [k] = await tx.select().from(spaceKey).where(eq(spaceKey.spaceId, spaceId))
  if (!k) throw new Error(`space ${spaceId} chưa có data key`)
  return unwrapSpaceKey(master, k.wrappedKey, spaceId)
}

export async function createSideChat(tx: Tx, master: Buffer, p: { orgId: string; spaceId: string; threadId: string; userId: string; title: string }): Promise<string> {
  const id = randomUUID()
  const key = await keyFor(tx, master, p.spaceId)
  await tx.insert(sideChat).values({ id, orgId: p.orgId, spaceId: p.spaceId, threadId: p.threadId, userId: p.userId, title: seal(key, p.title, titleAad(id, p.spaceId)) })
  return id
}

/** Thêm câu hỏi vào cuộc. Khoá hàng cuộc để hai lời hỏi cùng lúc không cùng qua; còn mục answering thì ném SideBusyError. */
export async function addSideEntry(tx: Tx, master: Buffer, p: { chatId: string; question: string }): Promise<{ id: string; seq: number }> {
  const [chat] = await tx.select().from(sideChat).where(eq(sideChat.id, p.chatId)).for('update')
  if (!chat) throw new Error('không tìm thấy cuộc hỏi ngang')
  const [busy] = await tx.select({ id: sideEntry.id }).from(sideEntry).where(and(eq(sideEntry.sideChatId, chat.id), eq(sideEntry.status, 'answering'))).limit(1)
  if (busy) throw new SideBusyError()
  const [m] = await tx.select({ max: sql<number>`coalesce(max(${sideEntry.seq}), 0)::int` }).from(sideEntry).where(eq(sideEntry.sideChatId, chat.id))
  const seq = (m?.max ?? 0) + 1
  const id = randomUUID()
  const key = await keyFor(tx, master, chat.spaceId)
  await tx.insert(sideEntry).values({ id, sideChatId: chat.id, orgId: chat.orgId, spaceId: chat.spaceId, userId: chat.userId, seq, question: seal(key, p.question, questionAad(id, chat.spaceId)) })
  await tx.update(sideChat).set({ updatedAt: sql`now()` }).where(eq(sideChat.id, chat.id))
  return { id, seq }
}

/**
 * Ghi câu trả lời. Mặc định `done`; `answering` để ghi dần từng đoạn. Mục đã khép (done, failed, cancelled) thì bỏ qua, trả null. Không có `answer` thì giữ phần chữ đã ghi (đóng mục vì lỗi hay huỷ giữa chừng).
 */
export async function setSideAnswer(tx: Tx, master: Buffer, p: { entryId: string; answer?: string; status?: SideStatus; error?: string; model?: string }): Promise<{ chatId: string } | null> {
  const [e] = await tx.select().from(sideEntry).where(and(eq(sideEntry.id, p.entryId), eq(sideEntry.status, 'answering'))).for('update')
  if (!e) return null
  const status = p.status ?? 'done'
  const key = await keyFor(tx, master, e.spaceId)
  await tx.update(sideEntry).set({
    ...(p.answer !== undefined ? { answer: seal(key, p.answer, answerAad(e.id, e.spaceId)) } : {}), status, error: p.error ?? null, ...(p.model ? { model: p.model } : {}),
    finishedAt: status === 'answering' ? null : sql`now()`,
  }).where(eq(sideEntry.id, e.id))
  await tx.update(sideChat).set({ updatedAt: sql`now()` }).where(eq(sideChat.id, e.sideChatId))
  return { chatId: e.sideChatId }
}

export async function listSideChats(tx: Tx, master: Buffer, p: { threadId: string; userId: string }): Promise<SideChat[]> {
  const chats = await tx.select().from(sideChat).where(and(eq(sideChat.threadId, p.threadId), eq(sideChat.userId, p.userId))).orderBy(asc(sideChat.createdAt), asc(sideChat.id))
  if (!chats.length) return []
  const entries = await tx.select().from(sideEntry).where(inArray(sideEntry.sideChatId, chats.map((c) => c.id))).orderBy(asc(sideEntry.seq))
  const keys = new Map<string, Buffer>()
  const keyOf = async (spaceId: string) => keys.get(spaceId) ?? (keys.set(spaceId, await keyFor(tx, master, spaceId)), keys.get(spaceId)!)
  const out: SideChat[] = []
  for (const c of chats) {
    const key = await keyOf(c.spaceId)
    out.push({
      id: c.id, title: open(key, c.title, titleAad(c.id, c.spaceId)), createdAt: c.createdAt.toISOString(), updatedAt: c.updatedAt.toISOString(),
      entries: entries.filter((e) => e.sideChatId === c.id).map((e): SideEntry => ({
        id: e.id, seq: e.seq, question: open(key, e.question, questionAad(e.id, e.spaceId)), answer: e.answer == null ? null : open(key, e.answer, answerAad(e.id, e.spaceId)),
        status: e.status, error: e.error, createdAt: e.createdAt.toISOString(), finishedAt: e.finishedAt?.toISOString() ?? null,
      })),
    })
  }
  return out
}

/** Các cặp hỏi đáp đã xong của cuộc (trừ mục đang hỏi), theo seq, để đi kèm câu hỏi mới. */
export async function sidePairs(tx: Tx, master: Buffer, chatId: string, exceptEntryId: string): Promise<Array<{ question: string; answer: string }>> {
  const rows = await tx.select().from(sideEntry).where(and(eq(sideEntry.sideChatId, chatId), eq(sideEntry.status, 'done'), ne(sideEntry.id, exceptEntryId))).orderBy(asc(sideEntry.seq))
  const out: Array<{ question: string; answer: string }> = []
  const keys = new Map<string, Buffer>()
  for (const e of rows) {
    if (e.answer == null) continue
    const key = keys.get(e.spaceId) ?? (keys.set(e.spaceId, await keyFor(tx, master, e.spaceId)), keys.get(e.spaceId)!)
    out.push({ question: open(key, e.question, questionAad(e.id, e.spaceId)), answer: open(key, e.answer, answerAad(e.id, e.spaceId)) })
  }
  return out
}

/** Lúc runtime khởi động: mục answering không còn lời gọi nào chạy (không nằm trong except) thì thành failed. */
export async function failOrphanSideEntries(db: Db, p: { except: Set<string> }): Promise<number> {
  const keep = [...p.except]
  return db.transaction(async (tx) => {
    const rows = await tx.update(sideEntry).set({ status: 'failed', error: SIDE_ERRORS.restart, finishedAt: sql`now()` })
      .where(and(eq(sideEntry.status, 'answering'), keep.length ? notInArray(sideEntry.id, keep) : undefined)).returning({ id: sideEntry.id, chatId: sideEntry.sideChatId })
    // side.subscribe chỉ phát khi updated_at đổi, nên cuộc có mục bị dọn cũng phải được bump.
    if (rows.length) await tx.update(sideChat).set({ updatedAt: sql`now()` }).where(inArray(sideChat.id, [...new Set(rows.map((r) => r.chatId))]))
    return rows.length
  })
}

/** Xoá cuộc không hoạt động từ `before` (mục xoá theo cascade), tối đa `limit` cuộc mỗi lần. */
export async function deleteIdleSideChats(db: Db, p: { before: Date; limit: number }): Promise<number> {
  const ids = db.select({ id: sideChat.id }).from(sideChat).where(lt(sideChat.updatedAt, p.before)).orderBy(asc(sideChat.updatedAt)).limit(p.limit)
  const rows = await db.delete(sideChat).where(inArray(sideChat.id, ids)).returning({ id: sideChat.id })
  return rows.length
}

/** Xoá một cuộc (mục xoá theo cascade). Chạy dưới RLS nên chỉ xoá được cuộc của chính mình. */
export async function deleteSideChat(tx: Tx, chatId: string): Promise<boolean> {
  const rows = await tx.delete(sideChat).where(eq(sideChat.id, chatId)).returning({ id: sideChat.id })
  return rows.length > 0
}
