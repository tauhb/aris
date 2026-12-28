// NC6c: RPC kb.syncs — đồng bộ định kỳ vào bộ tài liệu (Drive, GitHub, website).
// Token chỉ ghi qua systemDb (aris_app không đọc/ghi được cột secret) và không bao giờ trả về, ghi log hay vào nhật ký.
import { ORPCError } from '@orpc/server'
import { and, asc, desc, eq, isNull } from 'drizzle-orm'
import {
  createSync, deleteSync, describeSchedule, isAdminRole, kbKey, listSyncRuns, listSyncs, open, requestSyncRun, schema, setSyncPaused, setSyncSecret, syncSecretAad,
  updateSync, validateSchedule, collectionSeat, type Tx, type KbSyncConfig, type KbSyncKind, type KbSyncSchedule,
} from '@aris/db'
import { adminWrite, type AdminCtx } from './admin/guard.ts'
import { adminOrgCollection, collectionFor, kbErr, readTx, spaceRole, tenantTx } from './kb.ts'
import { orgGoogleReady } from './connections.ts'

type Ctx = AdminCtx
type Collection = Awaited<ReturnType<typeof collectionFor>>
type Draft = { kind: KbSyncKind; link?: string; config?: Record<string, unknown>; token?: string | null }

const ORG_READONLY = 'Bộ tài liệu của công ty chỉ quản trị sửa được.'
const EDIT_FORBIDDEN = 'Chỉ người tạo đồng bộ hoặc chủ space được sửa, xoá.'
const NEED_DRIVE = 'Nối Google Drive trước.'
const iso = (d: Date | null) => (d ? d.toISOString() : null)

/** Người này ghi được vào bộ (thêm đồng bộ): bộ space thì thành viên (đã qua collectionFor), bộ công ty thì quản trị. */
function assertWritable(context: Ctx, c: Collection): void {
  if (c.scope !== 'space' && !isAdminRole(context.role)) throw new ORPCError('FORBIDDEN', { message: ORG_READONLY })
}
const canRunOf = (context: Ctx, c: Collection) => c.scope === 'space' || isAdminRole(context.role)
async function canEditOf(context: Ctx, c: Collection, createdBy: string): Promise<boolean> {
  if (c.scope === 'space') return createdBy === context.user.id || (c.spaceId ? (await spaceRole(context, c.spaceId)).admin : false)
  return isAdminRole(context.role)
}

/** Ghi: bộ space qua RLS; bộ công ty chỉ quản trị, đi adminWrite và ghi nhật ký org.kb_sync (detail không có token). */
function writeSync<T>(context: Ctx, c: Collection, detail: Record<string, unknown>, fn: (tx: Tx) => Promise<T>): Promise<T> {
  if (c.scope === 'space') return tenantTx(context, fn)
  if (!isAdminRole(context.role)) throw new ORPCError('FORBIDDEN', { message: ORG_READONLY })
  return adminWrite(context, { action: 'org.kb_sync', targetKind: 'kb_collection', targetId: c.id, detail }, fn).catch(kbErr)
}

/** Dòng đồng bộ của công ty người gọi (systemDb, không có secret) cùng bộ chứa nó; bộ không thấy được thì NOT_FOUND. */
async function syncOf(context: Ctx, id: string) {
  const [r] = await context.deps.systemDb.select({ id: schema.kbSync.id, collectionId: schema.kbSync.collectionId, kind: schema.kbSync.kind, createdBy: schema.kbSync.createdBy,
    config: schema.kbSync.config, connectionId: schema.kbSync.connectionId, lastStatus: schema.kbSync.lastStatus }).from(schema.kbSync)
    .where(and(eq(schema.kbSync.id, id), eq(schema.kbSync.orgId, context.orgId)))
  if (!r) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy đồng bộ' })
  return { r, c: await collectionFor(context, r.collectionId) }
}

function needGithubForToken(kind: KbSyncKind, token?: string): void {
  if (token && kind !== 'github') throw new ORPCError('BAD_REQUEST', { message: 'Chỉ đồng bộ GitHub dùng token.' })
}

async function driveConnector(context: Ctx) {
  const [c] = await context.deps.systemDb.select({ id: schema.connector.id }).from(schema.connector)
    .where(and(eq(schema.connector.orgId, context.orgId), eq(schema.connector.kind, 'google_drive'), isNull(schema.connector.archivedAt))).orderBy(asc(schema.connector.createdAt)).limit(1)
  return c?.id ?? null
}
/** Kết nối Google Drive của người gọi (mới nhất). onlyOk: chỉ lấy kết nối còn dùng được. */
async function driveConnection(context: Ctx, onlyOk: boolean) {
  const [c] = await context.deps.systemDb.select({ id: schema.connection.id, accountLabel: schema.connection.accountLabel, status: schema.connection.status }).from(schema.connection)
    .innerJoin(schema.connector, eq(schema.connector.id, schema.connection.connectorId))
    .where(and(eq(schema.connection.userId, context.user.id), eq(schema.connection.orgId, context.orgId), eq(schema.connector.orgId, context.orgId), eq(schema.connector.kind, 'google_drive'),
      isNull(schema.connector.archivedAt), ...(onlyOk ? [eq(schema.connection.status, 'ok')] : []))).orderBy(desc(schema.connection.createdAt)).limit(1)
  return c ?? null
}
async function needDriveConnection(context: Ctx) {
  const c = await driveConnection(context, true)
  if (!c) throw new ORPCError('PRECONDITION_FAILED', { message: NEED_DRIVE })
  return c
}

/** Token đã lưu của đồng bộ (giải mã bằng systemDb), để dò lại khi sửa mà không đưa token mới. */
async function storedToken(context: Ctx, id: string, collectionId: string): Promise<string | null> {
  const sys = context.deps.systemDb
  const [row] = await sys.select({ secret: schema.kbSync.secret }).from(schema.kbSync).where(eq(schema.kbSync.id, id))
  if (!row?.secret) return null
  const { seat } = await collectionSeat(sys, collectionId)
  return open(await kbKey(sys, context.deps.env.masterKey, seat), row.secret, syncSecretAad(id, seat))
}

/** Link dựng lại từ cấu hình đã chuẩn hoá, khi sửa mà chỉ đổi config. */
function linkOf(kind: KbSyncKind, config: Record<string, unknown>): string {
  if (kind === 'drive') return `https://drive.google.com/${config.isFolder ? 'drive/folders' : 'file/d'}/${String(config.fileId ?? '')}`
  if (kind === 'github') return `https://github.com/${String(config.owner ?? '')}/${String(config.repo ?? '')}`
  return String(config.startUrl ?? '')
}

async function probeOf(context: Ctx, d: Draft, connectionId: string | null) {
  return context.deps.runtime.kbSyncProbe({ orgId: context.orgId, kind: d.kind, link: d.link, config: d.config ?? {}, connectionId, token: d.token ?? null })
}
/** Dò và chuẩn hoá cấu hình; lỗi runtime thành BAD_REQUEST với câu của runtime. */
async function probeOrThrow(context: Ctx, d: Draft, connectionId: string | null) {
  const p = await probeOf(context, d, connectionId)
  if (!p.ok) throw new ORPCError('BAD_REQUEST', { message: p.message })
  return p
}

export async function driveStatus(context: Ctx, _input: Record<string, never>) {
  const [googleReady, connectorId, connection] = await Promise.all([orgGoogleReady(context), driveConnector(context), driveConnection(context, false)])
  return { googleReady, connectorId, connection }
}

export async function list(context: Ctx, input: { collectionId: string }) {
  const c = await collectionFor(context, input.collectionId)
  const rows = await readTx(context, await adminOrgCollection(context, input.collectionId), (tx) => listSyncs(tx, input.collectionId))
  const run = canRunOf(context, c)
  const admin = c.scope === 'space' && c.spaceId ? (await spaceRole(context, c.spaceId)).admin : isAdminRole(context.role)
  const now = new Date()
  return rows.map(({ connectionId: _c, createdBy, nextRunAt, lastRunAt, runRequestedAt, ...s }) => {
    // Đã xếp chạy (hoặc tới giờ) mà runtime chưa nhận: web cần hỏi lại để thấy khi nó bắt đầu.
    const queued = !s.paused && !s.running && (runRequestedAt !== null || nextRunAt === null || nextRunAt <= now)
    const canEdit = c.scope === 'space' ? createdBy === context.user.id || admin : admin
    return { ...s, config: s.config as unknown as Record<string, unknown>, scheduleText: describeSchedule(s.schedule, ''), queued, nextRunAt: iso(nextRunAt), lastRunAt: iso(lastRunAt),
      canEdit, canRun: run, canTakeOver: s.kind === 'drive' && s.lastStatus === 'needs_reauth' && run }
  })
}

export async function probe(context: Ctx, input: { collectionId: string; kind: KbSyncKind; link: string; config?: Record<string, unknown>; token?: string }) {
  assertWritable(context, await collectionFor(context, input.collectionId))
  const connectionId = input.kind === 'drive' ? (await needDriveConnection(context)).id : null
  const p = await probeOf(context, input, connectionId)
  return p.ok ? { ok: true as const, title: p.title, count: p.count, skipped: p.skipped, failed: p.failed, ...(p.note ? { note: p.note } : {}) } : { ok: false as const, message: p.message }
}

export async function create(context: Ctx, input: { collectionId: string; kind: KbSyncKind; link: string; config?: Record<string, unknown>; token?: string; schedule: KbSyncSchedule; title?: string }) {
  const c = await collectionFor(context, input.collectionId)
  assertWritable(context, c)
  let schedule: KbSyncSchedule
  try { schedule = validateSchedule(input.schedule) } catch (e) { return kbErr(e) }
  needGithubForToken(input.kind, input.token)
  const connectionId = input.kind === 'drive' ? (await needDriveConnection(context)).id : null
  const p = await probeOrThrow(context, input, connectionId)
  const { id } = await writeSync(context, c, { kind: input.kind }, (tx) => createSync(tx, { collectionId: c.id, kind: input.kind, title: input.title?.trim() || p.title,
    config: p.config as unknown as KbSyncConfig, schedule, connectionId, createdBy: context.user.id }))
  if (input.token) {
    try { await setSyncSecret(context.deps.systemDb, context.deps.env.masterKey, id, input.token) } catch (e) {
      await writeSync(context, c, { kind: input.kind }, (tx) => deleteSync(tx, id, { keepSources: false })).catch(() => {})
      return kbErr(e)
    }
  }
  return { id }
}

export async function update(context: Ctx, input: { id: string; title?: string; schedule?: KbSyncSchedule; link?: string; config?: Record<string, unknown>; token?: string; clearToken?: boolean }) {
  const { r, c } = await syncOf(context, input.id)
  if (!(await canEditOf(context, c, r.createdBy))) throw new ORPCError('FORBIDDEN', { message: EDIT_FORBIDDEN })
  // Nơi lấy của Drive/GitHub dùng quyền (kết nối, token) của người tạo: người khác không đổi được, kẻo mượn quyền đó đọc nơi khác.
  if ((r.kind === 'drive' || r.kind === 'github') && (input.link !== undefined || input.config !== undefined) && r.createdBy !== context.user.id) {
    throw new ORPCError('FORBIDDEN', { message: 'Chỉ người tạo đổi được nơi lấy của đồng bộ này. Muốn đổi, hãy tạo đồng bộ mới.' })
  }
  needGithubForToken(r.kind, input.token)
  let schedule: KbSyncSchedule | undefined
  if (input.schedule) { try { schedule = validateSchedule(input.schedule) } catch (e) { return kbErr(e) } }
  let config: KbSyncConfig | undefined
  if (input.link !== undefined || input.config !== undefined) {
    const old = r.config as unknown as Record<string, unknown>
    const token = input.token ?? (r.kind === 'github' && !input.clearToken ? await storedToken(context, r.id, r.collectionId) : null)
    // Drive: tới đây người gọi chính là người tạo (đã chặn ở trên); dò bằng kết nối đã lưu của đồng bộ. Đổi chủ là việc của takeOver.
    const connectionId = r.kind === 'drive' ? (r.connectionId ?? (await needDriveConnection(context)).id) : null
    const p = await probeOrThrow(context, { kind: r.kind, link: input.link ?? linkOf(r.kind, old), config: input.config ?? (input.link !== undefined ? {} : old), token }, connectionId)
    config = p.config as unknown as KbSyncConfig
  }
  await writeSync(context, c, { kind: r.kind, syncId: r.id }, (tx) => updateSync(tx, r.id, { ...(input.title !== undefined ? { title: input.title } : {}), ...(schedule ? { schedule } : {}), ...(config ? { config } : {}) }))
  if (input.token) await setSyncSecret(context.deps.systemDb, context.deps.env.masterKey, r.id, input.token).catch(kbErr)
  else if (input.clearToken) await setSyncSecret(context.deps.systemDb, context.deps.env.masterKey, r.id, null).catch(kbErr)
  return { ok: true as const }
}

export async function pause(context: Ctx, input: { id: string; paused: boolean }) {
  const { r, c } = await syncOf(context, input.id)
  await writeSync(context, c, { syncId: r.id, paused: input.paused }, (tx) => setSyncPaused(tx, r.id, input.paused))
  return { ok: true as const }
}

export async function runNow(context: Ctx, input: { id: string }) {
  const { r, c } = await syncOf(context, input.id)
  await writeSync(context, c, { syncId: r.id }, (tx) => requestSyncRun(tx, r.id))
  return { ok: true as const }
}

export async function takeOver(context: Ctx, input: { id: string }) {
  const { r, c } = await syncOf(context, input.id)
  if (r.kind !== 'drive' || r.lastStatus !== 'needs_reauth') throw new ORPCError('CONFLICT', { message: 'Đồng bộ này không cần nhận lại.' })
  const conn = await needDriveConnection(context)
  await writeSync(context, c, { syncId: r.id }, (tx) => updateSync(tx, r.id, { connectionId: conn.id, createdBy: context.user.id }))
  // Đang chạy, đã có yêu cầu chạy, hoặc vừa chạy dưới 5 phút: bỏ qua, lần chạy theo lịch hay đang chờ sẽ dùng kết nối mới.
  await writeSync(context, c, { syncId: r.id }, (tx) => requestSyncRun(tx, r.id)).catch((e) => { if (!(e instanceof ORPCError && e.code === 'CONFLICT')) throw e })
  return { ok: true as const }
}

export async function remove(context: Ctx, input: { id: string; keepSources: boolean }) {
  const { r, c } = await syncOf(context, input.id)
  if (!(await canEditOf(context, c, r.createdBy))) throw new ORPCError('FORBIDDEN', { message: EDIT_FORBIDDEN })
  await writeSync(context, c, { syncId: r.id, keepSources: input.keepSources }, (tx) => deleteSync(tx, r.id, { keepSources: input.keepSources }))
  return { ok: true as const }
}

export async function runs(context: Ctx, input: { id: string }) {
  const { r } = await syncOf(context, input.id)
  const rows = await readTx(context, await adminOrgCollection(context, r.collectionId), (tx) => listSyncRuns(tx, r.id))
  return rows.map((x) => ({ ...x, startedAt: x.startedAt.toISOString(), finishedAt: x.finishedAt.toISOString() }))
}
