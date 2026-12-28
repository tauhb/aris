// packages/db/src/kb/sources.ts
import { departedSpaceSql } from '../departed.ts'
import { createHash } from 'node:crypto'
import { foldVi, type KbLoc } from '@aris/contracts'
import { and, asc, desc, eq, inArray, isNotNull, lt, lte, ne, or, sql } from 'drizzle-orm'
import type { Db } from '../client.ts'
import { open, openBytes, seal, sealBytes } from '../crypto.ts'
import { user } from '../schema/auth.ts'
import { kbChunk, kbCollection, kbSource } from '../schema/app.ts'
import type { Tx } from '../tenant.ts'
import { KbError } from './error.ts'
import { chunkAad, kbKey, seatOf, sourceAad, type KbSeat } from './keys.ts'

export type KbSourceKind = 'file' | 'url' | 'note' | 'page'
export type KbStatus = 'pending' | 'processing' | 'ready' | 'ready_lexical' | 'error'
export interface KbSourceView {
  id: string; collectionId: string; kind: KbSourceKind; title: string; url: string | null; mime: string | null; status: KbStatus; error: string | null
  chunkCount: number; charCount: number; addedBy: string; addedByName: string; createdAt: Date; processedAt: Date | null; size: number | null
  /** Chủ đề lỗ hổng mà nguồn này lấp (nguồn tạo từ "Thêm vào bộ"). */
  gapTopicId: string | null
  syncId: string | null; externalUrl: string | null; externalPath: string | null
}
export interface ClaimedSource {
  id: string; orgId: string; collectionId: string; spaceId: string | null; scope: 'space' | 'org'; kind: KbSourceKind; title: string
  url: string | null; mime: string | null; contentHash: string | null; attempts: number; addedBy: string; lockedUntil: Date
}

export const SYNCED_READONLY = 'Nguồn đồng bộ, sửa ở nơi gốc'
const TITLE_MAX = 200, NOTE_MAX = 200_000
const BACKOFF_MS = [60_000, 5 * 60_000, 15 * 60_000]
export const KB_MAX_ATTEMPTS = 3
export const sha256 = (b: Buffer | string) => createHash('sha256').update(b).digest('hex')

export async function collectionSeat(tx: Db | Tx, collectionId: string): Promise<{ seat: KbSeat; orgId: string; spaceId: string | null }> {
  const [c] = await tx.select({ scope: kbCollection.scope, orgId: kbCollection.orgId, spaceId: kbCollection.spaceId }).from(kbCollection)
    .where(and(eq(kbCollection.id, collectionId), sql`${kbCollection.archivedAt} is null`))
  if (!c) throw new KbError('NOT_FOUND', 'Không tìm thấy bộ tài liệu')
  return { seat: seatOf(c), orgId: c.orgId, spaceId: c.spaceId }
}
async function assertNotSynced(tx: Db | Tx, id: string): Promise<void> {
  const [s] = await tx.select({ syncId: kbSource.syncId }).from(kbSource).where(eq(kbSource.id, id))
  if (s?.syncId) throw new KbError('FORBIDDEN', SYNCED_READONLY)
}
async function sourceSeat(tx: Db | Tx, id: string) {
  const [s] = await tx.select({ id: kbSource.id, collectionId: kbSource.collectionId, kind: kbSource.kind, syncId: kbSource.syncId }).from(kbSource).where(eq(kbSource.id, id))
  if (!s) throw new KbError('NOT_FOUND', 'Không tìm thấy nguồn')
  return { ...s, ...(await collectionSeat(tx, s.collectionId)) }
}
export async function touchCollection(db: Db | Tx, collectionId: string): Promise<void> {
  await db.update(kbCollection).set({ sourcesChangedAt: new Date() }).where(eq(kbCollection.id, collectionId))
}
export const cleanTitle = (t: string) => (t.trim() || 'Không tên').slice(0, TITLE_MAX)

export async function addFileSource(tx: Db | Tx, master: Buffer, input: { collectionId: string; title: string; mime: string; data: Buffer; addedBy: string }): Promise<{ id: string }> {
  const c = await collectionSeat(tx, input.collectionId)
  const id = crypto.randomUUID()
  const key = await kbKey(tx, master, c.seat)
  await tx.insert(kbSource).values({ id, orgId: c.orgId, collectionId: input.collectionId, spaceId: c.spaceId, kind: 'file', title: cleanTitle(input.title),
    mime: input.mime || 'application/octet-stream', data: sealBytes(key, input.data, sourceAad(id, c.seat)), charCount: 0, addedBy: input.addedBy })
  await touchCollection(tx, input.collectionId)
  return { id }
}

export function checkKbUrl(raw: string): string {
  let u: URL
  try { u = new URL(raw.trim()) } catch { throw new KbError('INVALID', 'Đường dẫn không hợp lệ') }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new KbError('INVALID', 'Chỉ nhận đường dẫn http hoặc https')
  if (u.username || u.password) throw new KbError('INVALID', 'Đường dẫn không được chứa tài khoản, mật khẩu')
  u.hash = ''
  return u.toString()
}

export async function addUrlSource(tx: Db | Tx, input: { collectionId: string; url: string; addedBy: string }): Promise<{ id: string }> {
  const url = checkKbUrl(input.url)
  const c = await collectionSeat(tx, input.collectionId)
  const u = new URL(url)
  const [r] = await tx.insert(kbSource).values({ orgId: c.orgId, collectionId: input.collectionId, spaceId: c.spaceId, kind: 'url', title: cleanTitle(`${u.host}${u.pathname === '/' ? '' : u.pathname}`), url, addedBy: input.addedBy }).returning({ id: kbSource.id })
  await touchCollection(tx, input.collectionId)
  return r!
}

export async function addNoteSource(tx: Db | Tx, master: Buffer, input: { collectionId: string; title: string; body: string; addedBy: string; gapTopicId?: string | null }): Promise<{ id: string }> {
  if (!input.body.trim()) throw new KbError('INVALID', 'Nội dung không được trống')
  if (input.body.length > NOTE_MAX) throw new KbError('INVALID', 'Nội dung quá dài (tối đa 200.000 ký tự)')
  const c = await collectionSeat(tx, input.collectionId)
  const id = crypto.randomUUID()
  const key = await kbKey(tx, master, c.seat)
  await tx.insert(kbSource).values({ id, orgId: c.orgId, collectionId: input.collectionId, spaceId: c.spaceId, kind: 'note', title: cleanTitle(input.title), mime: 'text/markdown',
    body: seal(key, input.body, sourceAad(id, c.seat)), addedBy: input.addedBy, gapTopicId: input.gapTopicId ?? null })
  await touchCollection(tx, input.collectionId)
  return { id }
}

const requeue = { status: 'pending' as const, attempts: 0, error: null, lockedUntil: null, nextTryAt: null }

export async function updateNoteSource(tx: Db | Tx, master: Buffer, input: { id: string; title?: string; body?: string }): Promise<void> {
  const s = await sourceSeat(tx, input.id)
  if (s.syncId) throw new KbError('FORBIDDEN', SYNCED_READONLY)
  if (s.kind !== 'note') throw new KbError('INVALID', 'Chỉ sửa được mục soạn tay')
  const set: Partial<typeof kbSource.$inferInsert> = { ...requeue }
  if (input.title !== undefined) set.title = cleanTitle(input.title)
  if (input.body !== undefined) {
    if (!input.body.trim()) throw new KbError('INVALID', 'Nội dung không được trống')
    if (input.body.length > NOTE_MAX) throw new KbError('INVALID', 'Nội dung quá dài (tối đa 200.000 ký tự)')
    set.body = seal(await kbKey(tx, master, s.seat), input.body, sourceAad(s.id, s.seat))
  }
  await tx.update(kbSource).set(set).where(eq(kbSource.id, s.id))
  if (input.body !== undefined) await touchCollection(tx, s.collectionId)
}

export async function replaceFileSource(tx: Db | Tx, master: Buffer, input: { id: string; mime: string; data: Buffer; title?: string }): Promise<void> {
  const s = await sourceSeat(tx, input.id)
  if (s.syncId) throw new KbError('FORBIDDEN', SYNCED_READONLY)
  if (s.kind !== 'file') throw new KbError('INVALID', 'Chỉ thay được nguồn là tệp')
  await tx.update(kbSource).set({ ...requeue, mime: input.mime || 'application/octet-stream', data: sealBytes(await kbKey(tx, master, s.seat), input.data, sourceAad(s.id, s.seat)),
    ...(input.title ? { title: cleanTitle(input.title) } : {}) }).where(eq(kbSource.id, s.id))
  await touchCollection(tx, s.collectionId)
}

export async function listSources(tx: Db | Tx, collectionId: string): Promise<KbSourceView[]> {
  const rows = await tx.select({ s: kbSource, name: user.name, size: sql<number | null>`case when ${kbSource.data} is null then null else (length(${kbSource.data}) * 3 / 4)::int end` })
    .from(kbSource).leftJoin(user, eq(user.id, kbSource.addedBy)).where(and(eq(kbSource.collectionId, collectionId), ne(kbSource.kind, 'page'))).orderBy(asc(kbSource.createdAt), asc(kbSource.id))
  return rows.map(({ s, name, size }) => ({ id: s.id, collectionId: s.collectionId, kind: s.kind, title: s.title, url: s.url, mime: s.mime, status: s.status, error: s.error,
    chunkCount: s.chunkCount, charCount: s.charCount, addedBy: s.addedBy, addedByName: name ?? '', createdAt: s.createdAt, processedAt: s.processedAt, size, gapTopicId: s.gapTopicId,
    syncId: s.syncId, externalUrl: s.externalUrl, externalPath: s.externalPath }))
}

export async function renameSource(tx: Db | Tx, id: string, title: string): Promise<void> {
  await assertNotSynced(tx, id)
  const r = await tx.update(kbSource).set({ title: cleanTitle(title) }).where(eq(kbSource.id, id)).returning({ id: kbSource.id })
  if (!r.length) throw new KbError('NOT_FOUND', 'Không tìm thấy nguồn')
}
export async function deleteSource(tx: Db | Tx, id: string): Promise<void> {
  await assertNotSynced(tx, id)
  const r = await tx.delete(kbSource).where(eq(kbSource.id, id)).returning({ id: kbSource.id, collectionId: kbSource.collectionId })
  if (!r.length) throw new KbError('NOT_FOUND', 'Không tìm thấy nguồn')
  await touchCollection(tx, r[0]!.collectionId)
}
export async function retrySource(tx: Db | Tx, id: string): Promise<void> {
  const r = await tx.update(kbSource).set({ ...requeue, contentHash: null }).where(eq(kbSource.id, id)).returning({ id: kbSource.id, collectionId: kbSource.collectionId })
  if (!r.length) throw new KbError('NOT_FOUND', 'Không tìm thấy nguồn')
  await touchCollection(tx, r[0]!.collectionId)
}

export async function readSourceOriginal(tx: Db | Tx, master: Buffer, id: string): Promise<{ title: string; mime: string; data: Buffer } | null> {
  const [s] = await tx.select({ id: kbSource.id, title: kbSource.title, mime: kbSource.mime, data: kbSource.data, collectionId: kbSource.collectionId }).from(kbSource).where(eq(kbSource.id, id))
  if (!s?.data) return null
  const c = await collectionSeat(tx, s.collectionId)
  return { title: s.title, mime: s.mime ?? 'application/octet-stream', data: openBytes(await kbKey(tx, master, c.seat), s.data, sourceAad(s.id, c.seat)) }
}
export async function readNoteBody(tx: Db | Tx, master: Buffer, id: string): Promise<string | null> {
  const [s] = await tx.select({ id: kbSource.id, body: kbSource.body, collectionId: kbSource.collectionId }).from(kbSource).where(eq(kbSource.id, id))
  if (!s?.body) return null
  const c = await collectionSeat(tx, s.collectionId)
  return open(await kbKey(tx, master, c.seat), s.body, sourceAad(s.id, c.seat))
}

export async function claimSources(sys: Db, o: { limit: number; leaseMs: number; now?: Date }): Promise<ClaimedSource[]> {
  const now = o.now ?? new Date()
  const nowIso = now.toISOString()
  const until = new Date(now.getTime() + o.leaseMs)
  // Nguồn đã bị nhận đủ số lần mà vẫn treo quá hạn giữ chỗ (worker sập): đánh lỗi, không để lặp mãi.
  await sys.execute(sql`update kb_source set status = 'error', error = 'Xử lý quá lâu, đã thử 3 lần.', locked_until = null, next_try_at = null
    where status = 'processing' and locked_until < ${nowIso}::timestamptz and attempts >= ${KB_MAX_ATTEMPTS}`)
  const r = await sys.execute(sql`
    update kb_source s set status = 'processing', locked_until = ${until.toISOString()}::timestamptz, attempts = s.attempts + 1
    from kb_collection k
    where s.id in (
      select s2.id from kb_source s2 join kb_collection k2 on k2.id = s2.collection_id
      where k2.archived_at is null and not ${departedSpaceSql(sql`s2.space_id`)}
        and ((s2.status = 'pending' and (s2.next_try_at is null or s2.next_try_at <= ${nowIso}::timestamptz))
          or (s2.status = 'processing' and s2.locked_until < ${nowIso}::timestamptz))
      order by (s2.sync_id is not null), s2.created_at limit ${o.limit} for update of s2 skip locked)
      and k.id = s.collection_id
    returning s.id, s.org_id, s.collection_id, s.space_id, k.scope, s.kind, s.title, s.url, s.mime, s.content_hash, s.attempts, s.added_by`)
  return (r.rows as Array<Record<string, unknown>>).map((x) => ({ id: String(x.id), orgId: String(x.org_id), collectionId: String(x.collection_id), spaceId: (x.space_id as string | null) ?? null,
    scope: x.scope as 'space' | 'org', kind: x.kind as ClaimedSource['kind'], title: String(x.title), url: (x.url as string | null) ?? null, mime: (x.mime as string | null) ?? null,
    contentHash: (x.content_hash as string | null) ?? null, attempts: Number(x.attempts), addedBy: String(x.added_by), lockedUntil: until }))
}

const seatOfClaim = (s: ClaimedSource): KbSeat => seatOf({ scope: s.scope, orgId: s.orgId, spaceId: s.spaceId })

export async function sourceInput(sys: Db, master: Buffer, s: ClaimedSource): Promise<{ data?: Buffer; body?: string }> {
  const [row] = await sys.select({ data: kbSource.data, body: kbSource.body }).from(kbSource).where(eq(kbSource.id, s.id))
  if (!row) return {}
  const key = await kbKey(sys, master, seatOfClaim(s))
  if (s.kind === 'file' && row.data) return { data: openBytes(key, row.data, sourceAad(s.id, seatOfClaim(s))) }
  if ((s.kind === 'note' || s.kind === 'page') && row.body) return { body: open(key, row.body, sourceAad(s.id, seatOfClaim(s))) }
  return {}
}

export async function finishSource(sys: Db, master: Buffer, input: { source: ClaimedSource; contentHash: string; chunks: Array<{ text: string; indexText: string; loc: KbLoc; embedding: number[] | null }>; embedModel: string | null; title?: string }): Promise<boolean> {
  const s = input.source
  const seat = seatOfClaim(s)
  const key = await kbKey(sys, master, seat)
  const allVec = input.chunks.length > 0 && input.chunks.every((c) => c.embedding)
  return sys.transaction(async (tx) => {
    // Chỉ làm khi giữ chỗ còn nguyên: nguồn đã sửa, thay hoặc bị worker khác nhận lại thì bỏ qua.
    const held = await tx.execute(sql`select 1 from kb_source where id = ${s.id} and status = 'processing' and locked_until = ${s.lockedUntil.toISOString()}::timestamptz for update`)
    if (!held.rows.length) return false
    await tx.delete(kbChunk).where(eq(kbChunk.sourceId, s.id))
    for (let i = 0; i < input.chunks.length; i += 200) {
      const part = input.chunks.slice(i, i + 200).map((c, j) => {
        const id = crypto.randomUUID()
        return { id, orgId: s.orgId, collectionId: s.collectionId, sourceId: s.id, spaceId: s.spaceId, ord: i + j, body: seal(key, c.text, chunkAad(id, seat)), loc: c.loc,
          tsv: sql`to_tsvector('simple', ${foldVi(c.indexText)})`, embedding: c.embedding, embedModel: c.embedding ? input.embedModel : null }
      })
      await tx.insert(kbChunk).values(part as never)
    }
    await tx.update(kbSource).set({ status: allVec ? 'ready' : 'ready_lexical', error: null, lockedUntil: null, nextTryAt: null, contentHash: input.contentHash,
      chunkCount: input.chunks.length, charCount: input.chunks.reduce((n, c) => n + c.text.length, 0), processedAt: new Date(), contentUpdatedAt: new Date(), ...(input.title ? { title: cleanTitle(input.title) } : {}) })
      .where(eq(kbSource.id, s.id))
    await tx.update(kbCollection).set({ updatedAt: new Date() }).where(eq(kbCollection.id, s.collectionId))
    return true
  })
}

export async function skipUnchanged(sys: Db, input: { id: string; lockedUntil: Date }): Promise<boolean> {
  const r = await sys.execute(sql`update kb_source set status = case when chunk_count > 0 and not exists (select 1 from kb_chunk where source_id = ${input.id} and embedding is null) then 'ready' else 'ready_lexical' end,
    locked_until = null, next_try_at = null, error = null, processed_at = now()
    where id = ${input.id} and status = 'processing' and locked_until = ${input.lockedUntil.toISOString()}::timestamptz returning id`)
  return r.rows.length > 0
}

export async function failSource(sys: Db, input: { id: string; lockedUntil: Date; error: string; retry: boolean; attempts: number; now?: Date }): Promise<boolean> {
  const now = input.now ?? new Date()
  const held = and(eq(kbSource.id, input.id), eq(kbSource.status, 'processing'), sql`${kbSource.lockedUntil} = ${input.lockedUntil.toISOString()}::timestamptz`)
  // Ô 15 phút chỉ dùng khi nâng KB_MAX_ATTEMPTS; hiện chỉ có lần thử 1 và 2 sẽ giãn lại.
  const wait = BACKOFF_MS[Math.max(1, Math.min(input.attempts, BACKOFF_MS.length)) - 1]!
  const r = input.retry && input.attempts < KB_MAX_ATTEMPTS
    ? await updateWhere(sys, held, { status: 'pending', attempts: input.attempts, lockedUntil: null, error: input.error.slice(0, 500), nextTryAt: new Date(now.getTime() + wait) })
    : await updateWhere(sys, held, { status: 'error', attempts: input.attempts, lockedUntil: null, nextTryAt: null, error: input.error.slice(0, 500) })
  return r > 0
}
async function updateWhere(sys: Db, where: ReturnType<typeof and>, set: Partial<typeof kbSource.$inferInsert>): Promise<number> {
  return (await sys.update(kbSource).set(set).where(where).returning({ id: kbSource.id })).length
}

export async function sourceChunks(tx: Db | Tx, master: Buffer, input: { sourceId: string; offset?: number; limit?: number }): Promise<{ total: number; items: Array<{ id: string; ord: number; loc: KbLoc; text: string }> }> {
  const s = await sourceSeat(tx, input.sourceId)
  const key = await kbKey(tx, master, s.seat)
  const [n] = await tx.select({ n: sql<number>`count(*)::int` }).from(kbChunk).where(eq(kbChunk.sourceId, s.id))
  const rows = await tx.select({ id: kbChunk.id, ord: kbChunk.ord, loc: kbChunk.loc, body: kbChunk.body }).from(kbChunk).where(eq(kbChunk.sourceId, s.id))
    .orderBy(asc(kbChunk.ord)).offset(input.offset ?? 0).limit(Math.min(input.limit ?? 100, 100))
  return { total: n?.n ?? 0, items: rows.map((r) => ({ id: r.id, ord: r.ord, loc: r.loc, text: open(key, r.body, chunkAad(r.id, s.seat)) })) }
}

export async function purgeArchived(sys: Db, before: Date): Promise<number> {
  const r = await sys.delete(kbCollection).where(and(isNotNull(kbCollection.archivedAt), lt(kbCollection.archivedAt, before))).returning({ id: kbCollection.id })
  return r.length
}
