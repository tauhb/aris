import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lt, lte, or, sql } from 'drizzle-orm'
import { ActivityError } from './activity.ts'
import type { Db } from './client.ts'
import { openBytes, openRaw, sealBytes, sealRaw, unwrapSpaceKey } from './crypto.ts'
import { bot, dataTable, file, fileChunk, spaceKey } from './schema/app.ts'
import type { Tx } from './tenant.ts'

export interface FileMeta { id: string; name: string; mime: string; size: number }
export const MAX_FILE_BYTES = 10 * 1024 * 1024
/** Chỉ tệp tải lên trong chat và tệp bot gửi (attach_file) được tới mức này, qua saveFile. */
export const CHAT_FILE_BYTES = 50 * 1024 * 1024
export const FILE_CHUNK_BYTES = 1024 * 1024
const TRASH_MS = 30 * 86_400_000
const STALE_UPLOAD_MS = 2 * 3_600_000
/** Tệp dùng được: đã tải xong và không nằm trong thùng rác. Mọi nơi đọc bảng file phải lọc theo đây. */
export const liveFile = and(eq(file.ready, true), isNull(file.deletedAt))!

async function keyOf(tx: Tx, master: Buffer, spaceId: string) {
  const [k] = await tx.select().from(spaceKey).where(eq(spaceKey.spaceId, spaceId))
  if (!k) throw new Error(`space ${spaceId} chưa có data key`)
  return unwrapSpaceKey(master, k.wrappedKey, spaceId)
}
const aad = (id: string, spaceId: string) => `file:${id}:${spaceId}`
const chunkAad = (id: string, spaceId: string, idx: number, total: number) => `${aad(id, spaceId)}:${idx}/${total}`

export async function putFile(tx: Tx, master: Buffer, input: { botId: string | null; tableId?: string; name: string; mime: string; data: Buffer; createdBy: string | null; folder?: 'guest-docs' | 'guest-uploads' | 'app-page' | 'table' }): Promise<FileMeta> {
  if (input.data.length > MAX_FILE_BYTES) throw new Error('tệp vượt 10 MB')
  let orgId: string, spaceId: string
  if (input.tableId) {
    const [tb] = await tx.select({ orgId: dataTable.orgId, spaceId: dataTable.spaceId, archivedAt: dataTable.archivedAt }).from(dataTable).where(eq(dataTable.id, input.tableId))
    if (!tb || tb.archivedAt) throw new Error('không tìm thấy bảng')
    ;({ orgId, spaceId } = tb)
    if (input.botId) {
      const [b] = await tx.select({ orgId: bot.orgId, spaceId: bot.spaceId }).from(bot).where(eq(bot.id, input.botId))
      if (!b || b.orgId !== orgId || b.spaceId !== spaceId) throw new Error('bot không cùng space với bảng')
    }
  } else {
    if (!input.botId) throw new Error('thiếu bot hoặc bảng')
    const [b] = await tx.select().from(bot).where(eq(bot.id, input.botId))
    if (!b) throw new Error('không tìm thấy bot')
    ;({ orgId, spaceId } = b)
  }
  const id = crypto.randomUUID()
  const key = await keyOf(tx, master, spaceId)
  await tx.insert(file).values({
    id, orgId, spaceId, botId: input.botId, tableId: input.tableId ?? null, name: input.name.slice(0, 200), mime: input.mime || 'application/octet-stream',
    size: input.data.length, data: sealBytes(key, input.data, aad(id, spaceId)), createdBy: input.createdBy, folder: input.folder ?? null,
  })
  return { id, name: input.name.slice(0, 200), mime: input.mime || 'application/octet-stream', size: input.data.length }
}

type FileRow = typeof file.$inferSelect
/** Chạy một giao dịch ngắn: withTenant(...) hoặc db.transaction. */
export type TxRunner = <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>

export class FileInputError extends Error {
  constructor(readonly code: 'TOO_LARGE' | 'SIZE_MISMATCH', message: string) { super(message) }
}

async function chunkOf(tx: Tx, key: Buffer, f: FileRow, idx: number): Promise<Buffer> {
  const [c] = await tx.select({ data: fileChunk.data }).from(fileChunk).innerJoin(file, eq(file.id, fileChunk.fileId))
    .where(and(eq(fileChunk.fileId, f.id), eq(fileChunk.idx, idx), liveFile))
  if (!c) throw new Error(`tệp ${f.id} thiếu mảnh ${idx}`)
  return openRaw(key, c.data, chunkAad(f.id, f.spaceId, idx, f.chunkCount!))
}

export async function readFile(tx: Tx, master: Buffer, id: string): Promise<(FileMeta & { botId: string | null; createdBy: string | null; data: Buffer }) | null> {
  const [f] = await tx.select().from(file).where(and(eq(file.id, id), liveFile))
  if (!f) return null
  const key = await keyOf(tx, master, f.spaceId)
  let data: Buffer
  if (f.chunkCount === null) data = openBytes(key, f.data, aad(f.id, f.spaceId))
  else {
    const parts: Buffer[] = []
    for (let i = 0; i < f.chunkCount; i++) parts.push(await chunkOf(tx, key, f, i))
    data = Buffer.concat(parts)
    if (data.length !== f.size) throw new Error(`tệp ${f.id} sai cỡ`)
  }
  return { id: f.id, name: f.name, mime: f.mime, size: f.size, botId: f.botId, createdBy: f.createdBy, data }
}

export interface OpenFile {
  meta: FileMeta & { botId: string | null; createdBy: string | null; folder: string | null }
  /** Đọc [start, end] (end tính cả), mỗi lần một mảnh. */
  read(start?: number, end?: number): AsyncGenerator<Buffer>
}

/** Đọc theo luồng: mỗi mảnh một giao dịch ngắn, không giữ cả tệp trong bộ nhớ. Tệp kiểu cũ giải mã một lần rồi cắt. */
export async function openFile(run: TxRunner, master: Buffer, id: string): Promise<OpenFile | null> {
  const found = await run(async (tx) => {
    const [f] = await tx.select().from(file).where(and(eq(file.id, id), liveFile))
    return f ? { f, key: await keyOf(tx, master, f.spaceId) } : null
  })
  if (!found) return null
  const { f, key } = found
  return {
    meta: { id: f.id, name: f.name, mime: f.mime, size: f.size, botId: f.botId, createdBy: f.createdBy, folder: f.folder },
    async *read(start = 0, end = f.size - 1) {
      if (end < start) return
      if (f.chunkCount === null) { yield openBytes(key, f.data, aad(f.id, f.spaceId)).subarray(start, end + 1); return }
      if (f.chunkCount !== Math.ceil(f.size / FILE_CHUNK_BYTES)) throw new Error(`tệp ${f.id} sai số mảnh`)
      for (let i = Math.floor(start / FILE_CHUNK_BYTES); i <= Math.floor(end / FILE_CHUNK_BYTES); i++) {
        const plain = await run((tx) => chunkOf(tx, key, f, i))
        const base = i * FILE_CHUNK_BYTES
        if (plain.length !== Math.min(FILE_CHUNK_BYTES, f.size - base)) throw new Error(`tệp ${f.id} sai cỡ mảnh ${i}`)
        yield plain.subarray(Math.max(0, start - base), end - base + 1)
      }
    },
  }
}

/**
 * Lưu tệp theo mảnh từ một nguồn: tạo dòng ready=false, mỗi mảnh một giao dịch ngắn, đủ byte mới ready.
 * Không giữ giao dịch trong lúc chờ mạng. Lỗi thì xoá dòng, mảnh mất theo.
 */
export async function saveFile(run: TxRunner, master: Buffer, input: { botId: string; name: string; mime: string; size: number; createdBy: string | null; maxBytes: number; /** Tệp đính kèm chưa gửi (xem cột file.unsent). */ unsent?: boolean }, source: AsyncIterable<Uint8Array>): Promise<FileMeta> {
  const { size } = input
  if (!Number.isSafeInteger(size) || size < 0) throw new FileInputError('SIZE_MISMATCH', 'cỡ tệp không hợp lệ')
  if (size > input.maxBytes) throw new FileInputError('TOO_LARGE', `tệp vượt ${Math.floor(input.maxBytes / 1024 / 1024)} MB`)
  const id = crypto.randomUUID()
  const meta = { id, name: input.name.slice(0, 200), mime: input.mime || 'application/octet-stream', size }
  const total = Math.ceil(size / FILE_CHUNK_BYTES)
  const { orgId, spaceId, key } = await run(async (tx) => {
    const [b] = await tx.select().from(bot).where(eq(bot.id, input.botId))
    if (!b) throw new Error('không tìm thấy bot')
    const key = await keyOf(tx, master, b.spaceId)
    await tx.insert(file).values({ ...meta, orgId: b.orgId, spaceId: b.spaceId, botId: b.id, data: '', chunkCount: total, ready: false, createdBy: input.createdBy, unsent: input.unsent ?? false })
    return { orgId: b.orgId, spaceId: b.spaceId, key }
  })
  try {
    const buf = Buffer.allocUnsafe(Math.min(size, FILE_CHUNK_BYTES))
    let filled = 0, idx = 0, seen = 0
    const flush = async () => {
      const data = sealRaw(key, buf.subarray(0, filled), chunkAad(id, spaceId, idx, total))
      await run((tx) => tx.insert(fileChunk).values({ fileId: id, idx, orgId, spaceId, data }))
      idx++; filled = 0
    }
    const mismatch = () => new FileInputError('SIZE_MISMATCH', 'cỡ tệp không khớp với khai báo')
    for await (const part of source) {
      seen += part.length
      if (seen > size) throw mismatch()
      for (let at = 0; at < part.length;) {
        const n = Math.min(buf.length - filled, part.length - at)
        buf.set(part.subarray(at, at + n), filled)
        filled += n; at += n
        if (filled === buf.length) await flush()
      }
    }
    if (seen !== size) throw mismatch()
    if (filled) await flush()
    const done = await run((tx) => tx.update(file).set({ ready: true }).where(and(eq(file.id, id), eq(file.ready, false))).returning({ id: file.id }))
    if (!done.length) throw new Error('tệp đã bị dọn trước khi lưu xong')
    return meta
  } catch (e) {
    await run((tx) => tx.delete(file).where(eq(file.id, id))).catch(() => console.warn(`[tệp] chưa xoá được tệp dở ${id}`))
    throw e
  }
}

const UNSENT_MS = 24 * 3_600_000

/** Xoá hẳn: tệp trong thùng rác đủ 30 ngày, tệp tải dở quá 2 giờ, tệp đính kèm chưa gửi quá 24 giờ. Theo lô 100, mảnh mất theo cascade. */
export async function purgeFiles(db: Db, now: Date): Promise<number> {
  const older = (ms: number) => lt(file.createdAt, new Date(now.getTime() - ms))
  const due = or(lte(file.deletedAt, new Date(now.getTime() - TRASH_MS)), and(eq(file.ready, false), older(STALE_UPLOAD_MS)), and(eq(file.unsent, true), older(UNSENT_MS)))
  let total = 0
  for (;;) {
    // Điều kiện lặp ở câu DELETE ngoài: khôi phục hay gửi tin vừa commit thì Postgres kiểm lại dòng mới và không xoá.
    const n = (await db.delete(file).where(and(inArray(file.id, db.select({ id: file.id }).from(file).where(due).limit(100)), due))).rowCount ?? 0
    total += n
    if (n < 100) return total
  }
}

/** Ảnh mốc màn hình của máy cũng nằm trong bảng file nhưng không phải tệp bot gửi. */
const FRAME_NAME = '^man-hinh-[0-9]+\\.jpg$'

/** Tệp bot đã gửi (createdBy null), mới trước. Không đọc nội dung tệp. */
export async function listBotFiles(tx: Tx, p: { botId: string; text?: string; from?: Date; cursor?: string; limit: number }): Promise<{ items: BotFileItem[]; total: number; next?: string }> {
  const limit = Math.min(Math.max(p.limit, 1), 100)
  const mine = and(liveFile, eq(file.botId, p.botId), isNull(file.createdBy), isNull(file.folder), sql`${file.name} !~ ${FRAME_NAME}`)
  const q = p.text?.trim()
  const where = and(mine,
    q ? sql`position(lower(${q}) in lower(${file.name})) > 0` : undefined,
    p.from ? gte(file.createdAt, p.from) : undefined)
  const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(file).where(where) as [{ n: number }]
  let cursor: [string, string] | undefined
  if (p.cursor) {
    try {
      const v = JSON.parse(Buffer.from(p.cursor, 'base64url').toString()) as unknown
      if (Array.isArray(v) && typeof v[0] === 'string' && typeof v[1] === 'string' && !Number.isNaN(Date.parse(v[0]))) cursor = [v[0], v[1]]
    } catch { /* báo lỗi chung bên dưới */ }
    if (!cursor) throw new ActivityError('INVALID', 'cursor không hợp lệ')
  }
  const rows = await tx.select({ id: file.id, name: file.name, mime: file.mime, size: file.size, createdAt: file.createdAt, at: sql<string>`${file.createdAt}::text` })
    .from(file).where(and(where, cursor ? sql`(${file.createdAt}, ${file.id}) < (${cursor[0]}::timestamptz, ${cursor[1]})` : undefined))
    .orderBy(desc(file.createdAt), desc(file.id)).limit(limit + 1)
  const page = rows.slice(0, limit)
  const last = page.at(-1)
  return {
    items: page.map(({ at: _at, ...f }) => f), total: n,
    ...(rows.length > limit && last ? { next: Buffer.from(JSON.stringify([last.at, last.id])).toString('base64url') } : {}),
  }
}
export interface BotFileItem extends FileMeta { createdAt: Date }

export async function listFolderFiles(tx: Tx, p: { botId: string; folder: 'guest-docs' }): Promise<BotFileItem[]> {
  return tx.select({ id: file.id, name: file.name, mime: file.mime, size: file.size, createdAt: file.createdAt }).from(file)
    .where(and(liveFile, eq(file.botId, p.botId), eq(file.folder, p.folder))).orderBy(asc(file.name))
}

/** Tệp trong thư mục theo đúng tên (tên trùng thì lấy tệp mới nhất). */
export async function findFolderFile(tx: Tx, p: { botId: string; folder: 'guest-docs'; name: string }): Promise<FileMeta | null> {
  const [f] = await tx.select({ id: file.id, name: file.name, mime: file.mime, size: file.size }).from(file)
    .where(and(liveFile, eq(file.botId, p.botId), eq(file.folder, p.folder), eq(file.name, p.name))).orderBy(desc(file.createdAt)).limit(1)
  return f ?? null
}

/** Quyền với thùng rác. Chỉ tệp chat, tệp bot gửi và tài liệu "Cho khách" mới vào thùng rác được. */
export interface FileRights { folder: string | null; createdBy: string | null; deletedBy?: string | null }
export const trashable = (f: FileRights) => f.folder === null || f.folder === 'guest-docs'
/** Người tải lên, chủ bot, quản trị công ty (`manager`: chủ bot hoặc quản trị). "Cho khách" chỉ manager. */
export const canTrashFile = (f: FileRights, userId: string, manager: boolean) => trashable(f) && (manager || (f.folder === null && f.createdBy === userId))
/** Người đã xoá; manager thêm tệp do bot gửi và "Cho khách". Tệp người khác tự xoá thì manager không thấy. */
export const canRestoreFile = (f: FileRights, userId: string, manager: boolean) =>
  trashable(f) && (f.deletedBy === userId || (manager && (f.folder === 'guest-docs' || f.createdBy === null)))

/** Thùng rác của một bot theo quyền của người xem, mới xoá trước. Cùng điều kiện với canRestoreFile. */
export async function listTrash(tx: Tx, p: { botId: string; userId: string; manager: boolean }): Promise<Array<BotFileItem & { deletedAt: Date }>> {
  const rows = await tx.select({ id: file.id, name: file.name, mime: file.mime, size: file.size, createdAt: file.createdAt, deletedAt: file.deletedAt }).from(file)
    .where(and(eq(file.botId, p.botId), isNotNull(file.deletedAt), or(isNull(file.folder), eq(file.folder, 'guest-docs')),
      or(eq(file.deletedBy, p.userId), p.manager ? or(eq(file.folder, 'guest-docs'), isNull(file.createdBy)) : undefined)))
    .orderBy(desc(file.deletedAt), desc(file.id)).limit(200)
  return rows.map((r) => ({ ...r, deletedAt: r.deletedAt! }))
}
