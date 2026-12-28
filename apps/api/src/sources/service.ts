import { createHash, randomUUID } from 'node:crypto'
import { ORPCError } from '@orpc/server'
import { and, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm'
import { applyApiAuth, checkSourceUrl, SOURCE_MSG, SourceEgressError, sourceFetch } from '@aris/contracts/source-egress'
import { apiSecretOf, ApiSourceNotFound, clearBotConnection, isAdminRole, putApiKey, schema, type ApiAuth, type ApiSpec, type OrgScope, type Tenant, type Tx } from '@aris/db'
import type { AppDeps } from '../app.ts'
import { adminWrite, assertScope, scopeOrAll } from '../admin/guard.ts'
import { assertMemberInstall, canInstall, egressFailed, inScopeForUser, MEMBER_INSTALL_OFF, sourceNetOf } from '../install-policy.ts'
import { INTROSPECTION_QUERY, parseIntrospection } from './graphql.ts'
import { parseOpenApi } from './openapi.ts'
import { SPEC_MAX_BYTES, type ParseResult } from './ops.ts'

type Ctx = { deps: AppDeps; tenant: Tenant; user: { id: string }; orgId: string; role: 'owner' | 'admin' | 'member' }
type Connector = typeof schema.connector.$inferSelect
export interface SourceInput { kind: 'openapi' | 'graphql'; url?: string; text?: string; tags?: string[]; auth?: ApiAuth; key?: string }

const API_KINDS = ['openapi', 'graphql'] as const
const MSG = {
  needInput: 'Dán đường dẫn hoặc nội dung tệp mô tả', tooBig: 'Tệp mô tả quá 2 MB', notFound: 'Không tìm thấy nguồn này',
  graphqlUrl: 'Nhập endpoint GraphQL', needsKey: 'Endpoint đòi khoá; chọn kiểu đăng nhập và nhập khoá rồi thử lại',
  tooMany: (n: number) => `Tệp có ${n} thao tác, quá 200. Chọn nhóm (tags) để lấy bớt.`, noOps: 'Không thấy thao tác nào gọi được trong tệp mô tả',
  keyName: 'Nhập tên header hoặc tham số chứa khoá', noKey: 'Nguồn này không cần khoá', manage: 'Chỉ chủ nguồn (hay quản trị với nguồn công ty) mới sửa được',
  noReload: 'Nguồn dán nội dung không nạp lại được; thêm lại bằng đường dẫn', fetch: (s: number) => `Tải tệp mô tả lỗi HTTP ${s}`,
  graphqlFetch: (s: number) => `Máy chủ GraphQL từ chối câu đọc schema (HTTP ${s}). Có thể máy chủ giới hạn độ sâu hoặc tắt introspection.`,
  badUrl: 'Chỉ nhận địa chỉ http hoặc https', notJson: 'Endpoint không trả JSON',
  baseUrlMoved: (from: string, to: string) => `Địa chỉ gốc trong tệp mô tả vừa đổi từ ${from} sang ${to}. Xem trước lại rồi lưu.`,
  busy: 'Nguồn vừa được sửa ở nơi khác. Tải lại trang rồi thử lại.', tooFast: 'Bạn xem trước nguồn API nhiều quá. Đợi một phút rồi thử lại.',
} as const
const bad = (message: string) => new ORPCError('BAD_REQUEST', { message })
const notFound = () => new ORPCError('NOT_FOUND', { message: MSG.notFound })
const log = (e: unknown) => console.error('[nguồn API] không báo được runtime:', (e as Error).message)

/** putApiKey tự kiểm nguồn (đúng công ty, kind, chưa lưu trữ, chủ); không qua thì NOT_FOUND như lockSource. */
async function putKey(tx: Tx, ctx: Ctx, connectorId: string, value: string) {
  try { return await putApiKey(tx, ctx.deps.env.masterKey, { orgId: ctx.orgId, connectorId, userId: ctx.user.id, value }) } catch (e) {
    if (e instanceof ApiSourceNotFound) throw notFound()
    throw e
  }
}

type Loaded = { r: ParseResult; sourceUrl: string | null; hash: string } | { needsKey: true }

/** Tải (qua bộ chặn địa chỉ) hoặc nhận nội dung dán, rồi đọc thành thao tác. Khoá chỉ dùng cho introspection, không lưu ở đây. */
async function load(ctx: Ctx, input: SourceInput): Promise<Loaded> {
  const net = await sourceNetOf(ctx.deps, ctx.orgId)
  if (input.kind === 'graphql') {
    if (!input.url) throw bad(MSG.graphqlUrl)
    const headers: Record<string, string> = { 'content-type': 'application/json', accept: 'application/json' }
    let target: URL
    try { target = new URL(input.url) } catch { throw bad(MSG.badUrl) }
    const auth = input.auth ?? { type: 'none' as const }
    const secretHeaders = applyApiAuth(headers, target, auth, input.key ?? null)
    // Khoá api_key ở query: che trong URL trả về (applyApiAuth không trả tên tham số cho kiểu này).
    const secretQuery = auth.type === 'api_key' && auth.in === 'query' && input.key ? [auth.name ?? 'X-Api-Key'] : []
    let r: Awaited<ReturnType<typeof sourceFetch>>
    try { r = await sourceFetch(target.toString(), { method: 'POST', headers, body: JSON.stringify({ query: INTROSPECTION_QUERY }), maxBytes: SPEC_MAX_BYTES + 1, secretHeaders, secretQuery }, net) } catch (e) { egressFailed(e) }
    if (r.status === 401 || r.status === 403) return { needsKey: true }
    if (r.truncated) throw bad(MSG.tooBig)
    if (r.status !== 200) throw bad(MSG.graphqlFetch(r.status))
    let body: unknown
    try { body = JSON.parse(r.body.toString('utf8')) } catch { throw bad(MSG.notJson) }
    return { r: parseIntrospection(body, { endpoint: input.url, auth }), sourceUrl: input.url, hash: createHash('sha256').update(r.body).digest('hex') }
  }
  let text: string, sourceUrl: string | null = null
  if (input.text?.trim()) {
    if (Buffer.byteLength(input.text, 'utf8') > SPEC_MAX_BYTES) throw bad(MSG.tooBig)
    text = input.text
  } else if (input.url) {
    let r: Awaited<ReturnType<typeof sourceFetch>>
    try { r = await sourceFetch(input.url, { maxBytes: SPEC_MAX_BYTES + 1, headers: { accept: 'application/json, application/yaml, text/yaml, */*' } }, net) } catch (e) { egressFailed(e) }
    if (r.truncated) throw bad(MSG.tooBig)
    if (r.status !== 200) throw bad(MSG.fetch(r.status))
    text = r.body.toString('utf8'); sourceUrl = r.url
  } else throw bad(MSG.needInput)
  return { r: parseOpenApi(text, { sourceUrl, tags: input.tags }), sourceUrl, hash: createHash('sha256').update(text).digest('hex') }
}

/**
 * Địa chỉ gốc trong tệp mô tả qua bộ chặn của source-egress ngay lúc xem trước và lưu (bot gọi tới đây kèm khoá): trỏ vào địa chỉ nội bộ chưa mở thì báo ngay.
 * Chỉ chặn vì địa chỉ nội bộ; tên miền chưa phân giải được thì để lần gọi kiểm lại (mỗi lần gọi đều qua bộ chặn).
 */
async function assertBaseUrl(ctx: Ctx, baseUrl: string): Promise<void> {
  if (!baseUrl) return
  try { await checkSourceUrl(baseUrl, await sourceNetOf(ctx.deps, ctx.orgId)) } catch (e) {
    if (e instanceof SourceEgressError && (e.code === 'DENIED_INTERNAL' || e.code === 'DENIED_ALWAYS')) throw bad(SOURCE_MSG.internal)
  }
}

/** Kết quả đọc phải dùng được để lưu: lỗi thì BAD_REQUEST với vài lỗi đầu, quá 200 thì gợi ý chọn nhóm. */
function okOf(r: ParseResult) {
  if (r.kind === 'error') throw bad(r.errors.slice(0, 3).join('; '))
  if (r.kind === 'too_many') throw bad(MSG.tooMany(r.total))
  if (!r.spec.operations.length) throw bad(MSG.noOps)
  return r
}
const opView = (o: ApiSpec['operations'][number]) => ({ id: o.id, name: o.name, description: o.description, kind: o.kind, method: o.method ?? null, path: o.path ?? null, enabled: o.enabled })

/** Số lần tải tệp mô tả (xem trước, lưu) của mỗi người trong một phút: xem trước không thành công cụ dò mạng. Đếm trong bộ nhớ của tiến trình (như probeBudget của MCP). */
const loadHits = new Map<string, number[]>()
function loadBudget(ctx: Ctx): void {
  const now = Date.now(), hits = (loadHits.get(ctx.user.id) ?? []).filter((t) => now - t < 60_000)
  if (hits.length >= ctx.deps.env.sourcePreviewPerMinute) {
    loadHits.set(ctx.user.id, hits)
    throw new ORPCError('TOO_MANY_REQUESTS', { message: MSG.tooFast })
  }
  hits.push(now)
  loadHits.set(ctx.user.id, hits)
  if (loadHits.size > 10_000) for (const [k, v] of loadHits) if (!v.some((t) => now - t < 60_000)) loadHits.delete(k)
}

export async function sourcesPreview(ctx: Ctx, input: SourceInput) {
  await assertMemberInstall(ctx)
  loadBudget(ctx)
  const l = await load(ctx, input)
  const empty = { name: '', baseUrl: input.url ?? '', auth: input.auth ?? { type: 'none' as const }, operations: [], skipped: [], tooMany: null }
  if ('needsKey' in l) return { ...empty, needsKey: true }
  if (l.r.kind === 'error') throw bad(l.r.errors.slice(0, 3).join('; '))
  if (l.r.kind === 'too_many') return { ...empty, tooMany: { total: l.r.total, tags: l.r.tags }, needsKey: false }
  await assertBaseUrl(ctx, l.r.spec.baseUrl)
  return { name: l.r.title, baseUrl: l.r.spec.baseUrl, auth: input.kind === 'graphql' ? input.auth ?? { type: 'none' as const } : l.r.spec.auth, operations: l.r.spec.operations.map(opView), skipped: l.r.skipped, tooMany: null, needsKey: false }
}

/**
 * Lưu nguồn: cá nhân (chủ là người gọi) hoặc công ty (company: chỉ quản trị, có phạm vi và dòng nhật ký cùng giao dịch). Tải lại tệp ở server, không tin thao tác client gửi.
 * baseUrl (của bản xem trước người dùng đã thấy): tệp tải lại ra địa chỉ gốc khác thì báo lỗi, không lặng lẽ lưu địa chỉ mới.
 */
export async function sourcesSave(ctx: Ctx, input: SourceInput & { label: string; auth: ApiAuth; enabled: string[]; baseUrl?: string }, company: { scope: OrgScope } | null = null) {
  if (!company) await assertMemberInstall(ctx)
  if (input.auth.type === 'api_key' && !input.auth.name) throw bad(MSG.keyName)
  loadBudget(ctx)
  const l = await load(ctx, input)
  if ('needsKey' in l) throw bad(MSG.needsKey)
  const r = okOf(l.r)
  if (input.baseUrl !== undefined && input.baseUrl !== r.spec.baseUrl) throw bad(MSG.baseUrlMoved(input.baseUrl, r.spec.baseUrl))
  await assertBaseUrl(ctx, r.spec.baseUrl)
  const on = new Set(input.enabled)
  const spec: ApiSpec = { ...r.spec, auth: input.auth, operations: r.spec.operations.map((o) => ({ ...o, enabled: on.has(o.id) })) }
  const id = randomUUID()
  const insert = async (tx: Tx) => {
    const scope = company ? scopeOrAll(company.scope) : null
    if (scope) await assertScope(tx, ctx.orgId, scope)
    await tx.insert(schema.connector).values({
      id, orgId: ctx.orgId, kind: input.kind, label: input.label, createdBy: ctx.user.id, ownerUserId: company ? null : ctx.user.id,
      spec, specSourceUrl: l.sourceUrl, specHash: l.hash, specFetchedAt: new Date(), scope,
    })
    if (input.key && input.auth.type !== 'none') await putKey(tx, ctx, id, input.key)
  }
  if (company) await adminWrite(ctx, { action: 'source.add', targetKind: 'connector', targetId: id, detail: { label: input.label, kind: input.kind, operations: spec.operations.filter((o) => o.enabled).length } }, insert)
  else await ctx.deps.systemDb.transaction(insert)
  await ctx.deps.runtime.connectorsChanged(company ? { orgId: ctx.orgId } : { orgId: ctx.orgId, userId: ctx.user.id }).catch(log)
  return { connectorId: id }
}

/**
 * Nguồn API còn dùng của công ty người gọi. view: nguồn của mình, nguồn công ty khớp phạm vi (quản trị thấy mọi nguồn công ty).
 * manage: nguồn của mình, hoặc nguồn công ty khi là quản trị. Không thấy thì NOT_FOUND (không lộ nguồn cá nhân của người khác).
 * tx: đọc trong giao dịch ghi với SELECT … FOR UPDATE (khoá hàng tới hết giao dịch).
 */
export async function lockSource(ctx: Ctx, connectorId: string, need: 'view' | 'manage', tx?: Tx): Promise<Connector> {
  const db = tx ?? ctx.deps.systemDb
  const q = db.select().from(schema.connector)
    .where(and(eq(schema.connector.id, connectorId), eq(schema.connector.orgId, ctx.orgId), isNull(schema.connector.archivedAt), inArray(schema.connector.kind, [...API_KINDS])))
  const [c] = tx ? await q.for('update') : await q
  const admin = isAdminRole(ctx.role)
  if (!c?.spec || (c.ownerUserId !== null && c.ownerUserId !== ctx.user.id)) throw notFound()
  if (c.ownerUserId === null && !admin && !(await inScopeForUser(db, { orgId: ctx.orgId, userId: ctx.user.id, scope: c.scope }))) throw notFound()
  if (need === 'manage' && c.ownerUserId === null && !admin) throw new ORPCError('FORBIDDEN', { message: MSG.manage })
  return c
}

type WriteAction = 'source.reload' | 'source.archive' | 'source.operations'
/**
 * Ghi thay đổi nguồn: nguồn công ty kèm dòng nhật ký cùng giao dịch; nguồn cá nhân không ghi nhật ký (R10).
 * Trong giao dịch khoá lại hàng nguồn (FOR UPDATE) và kiểm lại quyền; nguồn đổi chủ giữa chừng (vd. vừa được duyệt lên công ty) thì CONFLICT.
 */
async function write<T>(ctx: Ctx, c: Connector, action: WriteAction, detail: Record<string, unknown> | ((r: T) => Record<string, unknown>), fn: (tx: Tx, locked: Connector) => Promise<T>): Promise<T> {
  const run = async (tx: Tx) => {
    const locked = await lockSource(ctx, c.id, 'manage', tx)
    if (locked.ownerUserId !== c.ownerUserId) throw new ORPCError('CONFLICT', { message: MSG.busy })
    return fn(tx, locked)
  }
  const body = (r: T) => ({ action, targetKind: 'connector' as const, targetId: c.id, detail: { label: c.label, ...(typeof detail === 'function' ? detail(r) : detail) } })
  return c.ownerUserId === null ? adminWrite(ctx, body, run) : ctx.deps.systemDb.transaction(run)
}
const changedFor = (ctx: Ctx, c: Connector, botIds: string[] = []) =>
  ctx.deps.runtime.connectorsChanged(c.ownerUserId === null ? { orgId: ctx.orgId, botIds } : { orgId: ctx.orgId, userId: ctx.user.id, botIds }).catch(log)

/** member_install tắt: nhân sự không nạp lại hay bật thêm thao tác cho nguồn cá nhân (tắt thao tác, khoá, gỡ vẫn được). */
async function assertGrow(ctx: Ctx, c: Connector): Promise<void> {
  if (c.ownerUserId !== null && !(await canInstall(ctx))) throw new ORPCError('FORBIDDEN', { message: MEMBER_INSTALL_OFF })
}

/** Che giá trị tham số query và thông tin đăng nhập trong URL (đường dẫn tệp mô tả có thể mang khoá). */
function maskQuery(raw: string | null): string | null {
  if (!raw) return raw
  try {
    const u = new URL(raw)
    u.username = ''; u.password = ''
    for (const k of [...new Set(u.searchParams.keys())]) u.searchParams.set(k, '***')
    return u.toString()
  } catch { return null }
}

export async function sourcesGet(ctx: Ctx, input: { connectorId: string }) {
  const c = await lockSource(ctx, input.connectorId, 'view')
  const spec = c.spec!
  const canManage = c.ownerUserId === ctx.user.id || (c.ownerUserId === null && isAdminRole(ctx.role))
  return {
    connectorId: c.id, kind: c.kind as 'openapi' | 'graphql', label: c.label, baseUrl: spec.baseUrl, auth: spec.auth, operations: spec.operations.map(opView),
    specSourceUrl: canManage ? c.specSourceUrl : maskQuery(c.specSourceUrl), specFetchedAt: c.specFetchedAt, company: c.ownerUserId === null, canManage,
  }
}

/** Khoá của chính người gọi cho một nguồn họ thấy; chỉ ghi, trả gợi ý. Báo runtime để giải thẻ "Nối…" đang chờ (R9). */
export async function sourcesSetKey(ctx: Ctx, input: { connectorId: string; key: string }) {
  const c = await lockSource(ctx, input.connectorId, 'view')
  if (c.spec!.auth.type === 'none') throw bad(MSG.noKey)
  const r = await ctx.deps.systemDb.transaction(async (tx) => {
    await lockSource(ctx, c.id, 'view', tx)
    return putKey(tx, ctx, c.id, input.key)
  })
  await ctx.deps.runtime.connectorsConnected(r.id).catch(log)
  return { keyHint: r.accountLabel }
}

/**
 * Xoá khoá của chính người gọi với một nguồn: xoá kết nối (cả ciphertext) và gỡ khỏi bot đang dùng nó làm kết nối dùng chung.
 * Có kết nối của chính mình với nguồn cùng công ty thì xoá được kể cả khi nguồn công ty đã ra ngoài phạm vi của người đó; không có thì kiểm như xem nguồn.
 */
export async function sourcesClearKey(ctx: Ctx, input: { connectorId: string }) {
  const sys = ctx.deps.systemDb
  const ownOf = (db: typeof sys | Tx) => db.select({ id: schema.connection.id }).from(schema.connection).innerJoin(schema.connector, eq(schema.connector.id, schema.connection.connectorId))
    .where(and(eq(schema.connection.connectorId, input.connectorId), eq(schema.connection.userId, ctx.user.id), eq(schema.connector.orgId, ctx.orgId), inArray(schema.connector.kind, [...API_KINDS])))
  if (!(await ownOf(sys)).length) { await lockSource(ctx, input.connectorId, 'view'); return { ok: true as const } }
  const botIds = await sys.transaction(async (tx) => {
    const [own] = await ownOf(tx).for('update', { of: schema.connection })
    if (!own) return []
    const bound = await tx.delete(schema.botConnection).where(eq(schema.botConnection.connectionId, own.id)).returning({ botId: schema.botConnection.botId })
    await tx.delete(schema.connection).where(eq(schema.connection.id, own.id))
    return bound.map((b) => b.botId)
  })
  await ctx.deps.runtime.connectorsChanged({ orgId: ctx.orgId, userId: ctx.user.id, botIds }).catch(log)
  return { ok: true as const }
}

export async function sourcesSetOperations(ctx: Ctx, input: { connectorId: string; enabled: string[] }) {
  const c = await lockSource(ctx, input.connectorId, 'manage')
  const on = new Set(input.enabled)
  const grows = (x: Connector) => x.spec!.operations.some((o) => !o.enabled && on.has(o.id))
  if (grows(c)) await assertGrow(ctx, c)
  await write(ctx, c, 'source.operations', (n: number) => ({ enabled: n }), async (tx, locked) => {
    if (grows(locked)) await assertGrow(ctx, locked)
    const spec: ApiSpec = { ...locked.spec!, operations: locked.spec!.operations.map((o) => ({ ...o, enabled: on.has(o.id) })) }
    await tx.update(schema.connector).set({ spec }).where(eq(schema.connector.id, c.id))
    return spec.operations.filter((o) => o.enabled).length
  })
  await changedFor(ctx, c)
  return { ok: true as const }
}

/**
 * Nạp lại tệp mô tả: so spec_hash; giữ công tắc thao tác cũ theo id, thao tác mới bật; giữ kiểu đăng nhập người dùng đã sửa.
 * Địa chỉ gốc đổi (khoá sẽ gửi tới chỗ khác): không tự nhận — trả baseUrlChanged, không ghi gì; chủ (hay quản trị) gọi lại với acceptBaseUrl để nhận.
 */
export async function sourcesReload(ctx: Ctx, input: { connectorId: string; acceptBaseUrl?: boolean }) {
  const c = await lockSource(ctx, input.connectorId, 'manage')
  await assertGrow(ctx, c)
  if (!c.specSourceUrl) throw bad(MSG.noReload)
  const own = (await ctx.deps.systemDb.select({ id: schema.connection.id }).from(schema.connection).where(and(eq(schema.connection.connectorId, c.id), eq(schema.connection.userId, ctx.user.id))))[0]
  const key = c.kind === 'graphql' && own ? await apiSecretOf(ctx.deps.systemDb, ctx.deps.env.masterKey, own.id) : null
  const l = await load(ctx, { kind: c.kind as 'openapi' | 'graphql', url: c.specSourceUrl, tags: c.spec!.tagFilter, auth: c.spec!.auth, ...(key ? { key } : {}) })
  if ('needsKey' in l) throw bad(MSG.needsKey)
  if (l.hash === c.specHash) return { changed: false, added: 0, removed: 0, baseUrlChanged: null }
  const r = okOf(l.r)
  const old = new Map(c.spec!.operations.map((o) => [o.id, o.enabled]))
  const operations = r.spec.operations.map((o) => ({ ...o, enabled: old.has(o.id) ? old.get(o.id)! : true }))
  const added = operations.filter((o) => !old.has(o.id)).length
  const removed = [...old.keys()].filter((id) => !operations.some((o) => o.id === id)).length
  const from = c.spec!.baseUrl, to = r.spec.baseUrl
  const moved = from !== to
  if (moved && !input.acceptBaseUrl) return { changed: false, added, removed, baseUrlChanged: { from, to } }
  if (moved) await assertBaseUrl(ctx, to)
  const spec: ApiSpec = { ...r.spec, auth: c.spec!.auth, operations }
  await write(ctx, c, 'source.reload', { added, removed, ...(moved ? { baseUrlFrom: from, baseUrlTo: to } : {}) }, async (tx, locked) => {
    // Có người nạp lại hay sửa trong lúc tải tệp: không đè.
    if (locked.specHash !== c.specHash || JSON.stringify(locked.spec) !== JSON.stringify(c.spec)) throw new ORPCError('CONFLICT', { message: MSG.busy })
    await assertGrow(ctx, locked)
    await tx.update(schema.connector).set({ spec, specHash: l.hash, specFetchedAt: new Date() }).where(eq(schema.connector.id, c.id))
  })
  await changedFor(ctx, c)
  return { changed: true, added, removed, baseUrlChanged: moved ? { from, to } : null }
}

/** Gỡ: lưu trữ nguồn, bỏ gán khỏi bot, xoá kết nối (khoá) của mọi người với nguồn này — không để lại ciphertext. */
export async function sourcesRemove(ctx: Ctx, input: { connectorId: string }) {
  const c = await lockSource(ctx, input.connectorId, 'manage')
  const botIds = await write(ctx, c, 'source.archive', {}, async (tx) => {
    await tx.update(schema.connector).set({ archivedAt: new Date() }).where(eq(schema.connector.id, c.id))
    const bound = (await tx.select({ botId: schema.botConnection.botId }).from(schema.botConnection).where(eq(schema.botConnection.connectorId, c.id))).map((r) => r.botId)
    for (const botId of bound) await clearBotConnection(tx, { botId, connectorId: c.id })
    await tx.delete(schema.connection).where(eq(schema.connection.connectorId, c.id))
    return bound
  })
  await changedFor(ctx, c, botIds)
  return { ok: true as const }
}

/** Dòng nguồn API ở Cài đặt → Kết nối: nguồn của mình và nguồn công ty khớp phạm vi; khoá chỉ hiện gợi ý. */
export async function apiSourceRows(ctx: Ctx) {
  const sys = ctx.deps.systemDb
  const rows = await sys.select().from(schema.connector).where(and(eq(schema.connector.orgId, ctx.orgId), isNull(schema.connector.archivedAt), inArray(schema.connector.kind, [...API_KINDS]),
    or(isNull(schema.connector.ownerUserId), eq(schema.connector.ownerUserId, ctx.user.id)))).orderBy(schema.connector.createdAt)
  // connector_read (RLS) không xét phạm vi: tự lọc nguồn công ty theo phạm vi của người xem.
  const visible: Connector[] = []
  for (const c of rows) if (c.spec && (c.ownerUserId !== null || await inScopeForUser(sys, { orgId: ctx.orgId, userId: ctx.user.id, scope: c.scope }))) visible.push(c)
  const ids = visible.map((c) => c.id)
  // Chỉ hỏi có khoá hay không: không đọc ciphertext ra khỏi truy vấn.
  const conns = ids.length
    ? await sys.select({ connectorId: schema.connection.connectorId, accountLabel: schema.connection.accountLabel, status: schema.connection.status, hasKey: sql<boolean>`${schema.connection.accessToken} is not null` })
      .from(schema.connection).where(and(eq(schema.connection.userId, ctx.user.id), inArray(schema.connection.connectorId, ids)))
    : []
  const req = schema.installPromotionRequest
  const proms = ids.length ? await sys.select().from(req).where(and(eq(req.orgId, ctx.orgId), eq(req.targetKind, 'connector'), inArray(req.targetId, ids), eq(req.requestedBy, ctx.user.id))).orderBy(desc(req.createdAt)) : []
  return visible.map((c) => {
    const spec = c.spec!
    const k = conns.find((x) => x.connectorId === c.id)
    const p = proms.find((x) => x.targetId === c.id)
    return {
      connectorId: c.id, kind: c.kind as 'openapi' | 'graphql', label: c.label, authType: spec.auth.type,
      keyHint: k?.hasKey ? k.accountLabel : null, status: k?.status ?? null, company: c.ownerUserId === null, mine: c.ownerUserId === ctx.user.id,
      operations: spec.operations.filter((o) => o.enabled).length, reloadable: !!c.specSourceUrl,
      promotion: p && p.status !== 'approved' ? { status: p.status as 'pending' | 'rejected', reason: p.reason, decidedByName: null, decidedAt: p.decidedAt, createdAt: p.createdAt } : null,
    }
  })
}
