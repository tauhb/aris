import { ORPCError } from '@orpc/server'
import { and, asc, eq, inArray, isNull, ne } from 'drizzle-orm'
import { toolPerm } from '@aris/contracts'
import { appKeyOf, connectionTokens, KB_ONLY_KINDS, schema, type OrgScope, type Perm, type Tx } from '@aris/db'
import { connScopeMeta } from '../bot-caps.ts'
import { COMPOSIO_SLUG } from '../connect.ts'
import { revokeAtProvider } from '../connections.ts'
import { adminWrite, assertScope, errCode, isEmptyScope, needAdmin, refreshOrg, scopeOrAll, tidy, type AdminCtx } from './guard.ts'
import { byName } from './members.ts'

type ConnectorKind = typeof schema.connector.$inferSelect['kind']
type ToolsCache = NonNullable<typeof schema.connection.$inferSelect['toolsCache']>

const NOT_FOUND = 'Không tìm thấy kết nối'
/** Map (không phải object) để app_key như `__proto__`, `constructor` không khớp nhầm. */
const KIND_LABEL = new Map<string, string>([['google_gmail', 'Gmail'], ['google_calendar', 'Lịch Google']])
const PERM_ORDER: Perm[] = ['read', 'write', 'send']
const log = (what: string) => (e: unknown) => console.error(`[quản trị] ${what}:`, (e as Error).message)

/** App có thao tác gửi: Gmail; Composio khi có ít nhất một thao tác tính là gửi. */
export function canSend(kind: ConnectorKind, tools: ToolsCache['tools'] | undefined): boolean {
  return kind === 'google_gmail' || (kind === 'composio_app' && (tools ?? []).some((t) => toolPerm(kind, t) === 'send'))
}

/** Nhãn app theo app_key (nguồn có thì lấy nhãn nguồn). */
export function appLabel(appKey: string, connectors: Array<typeof schema.connector.$inferSelect>): string | null {
  const known = KIND_LABEL.get(appKey)
  if (known) return known
  if (appKey.startsWith('composio:')) {
    const app = appKey.slice('composio:'.length)
    return connectors.find((c) => c.kind === 'composio_app' && c.composioApp === app)?.label ?? app.charAt(0).toUpperCase() + app.slice(1)
  }
  if (appKey.startsWith('mcp:')) return connectors.find((c) => c.id === appKey.slice('mcp:'.length))?.label ?? null
  return null
}

/** Khoá hàng kết nối của công ty người phiên (kèm nguồn); công ty khác: NOT_FOUND. */
async function lockConnection(tx: Tx, ctx: AdminCtx, id: string) {
  const [row] = await tx.select({ conn: schema.connection, cr: schema.connector }).from(schema.connection)
    .innerJoin(schema.connector, eq(schema.connector.id, schema.connection.connectorId))
    .where(and(eq(schema.connection.id, id), eq(schema.connection.orgId, ctx.orgId))).for('update', { of: schema.connection })
  if (!row) throw new ORPCError('NOT_FOUND', { message: NOT_FOUND })
  return row
}

/** Phạm vi đang lưu của kết nối dùng chung. */
async function connScopes(db: AdminCtx['deps']['systemDb'] | Tx, ids: string[]) {
  const sp = ids.length ? await db.select().from(schema.connectionSpace).where(inArray(schema.connectionSpace.connectionId, ids)) : []
  const dp = ids.length ? await db.select().from(schema.connectionDepartment).where(inArray(schema.connectionDepartment.connectionId, ids)) : []
  return (id: string, all: boolean): OrgScope => ({
    all, spaceIds: sp.filter((x) => x.connectionId === id).map((x) => x.spaceId).sort(), departmentIds: dp.filter((x) => x.connectionId === id).map((x) => x.departmentId).sort(),
  })
}

export async function adminSharedConnections(ctx: AdminCtx) {
  needAdmin(ctx)
  const sys = ctx.deps.systemDb
  const rows = await sys.select({
    id: schema.connection.id, kind: schema.connector.kind, label: schema.connector.label, account: schema.connection.accountLabel, status: schema.connection.status,
    permissions: schema.connection.permissions, all: schema.connection.connectionAll, tools: schema.connection.toolsCache, creatorName: schema.user.name,
  }).from(schema.connection).innerJoin(schema.connector, eq(schema.connector.id, schema.connection.connectorId)).innerJoin(schema.user, eq(schema.user.id, schema.connection.userId))
    .where(and(eq(schema.connection.orgId, ctx.orgId), eq(schema.connection.shared, true), isNull(schema.connector.ownerUserId), isNull(schema.connector.archivedAt)))
    .orderBy(asc(schema.connection.createdAt))
  const ids = rows.map((r) => r.id)
  const scopeOf = await connScopes(sys, ids)
  const text = await connScopeMeta(sys, ids)
  return rows.map((r) => ({
    id: r.id, kind: r.kind, label: r.label, account: r.account, creatorName: r.creatorName, status: r.status,
    permissions: PERM_ORDER.filter((p) => r.permissions.includes(p)), canSend: canSend(r.kind, r.tools?.tools),
    scope: scopeOf(r.id, r.all), scopeText: text.get(r.id) ?? '',
  }))
}

/** Kết nối của chính quản trị trên nguồn công ty, chưa dùng chung, còn dùng được. */
export async function adminShareableConnections(ctx: AdminCtx) {
  needAdmin(ctx)
  const rows = await ctx.deps.systemDb.select({ id: schema.connection.id, kind: schema.connector.kind, label: schema.connector.label, account: schema.connection.accountLabel, tools: schema.connection.toolsCache })
    .from(schema.connection).innerJoin(schema.connector, eq(schema.connector.id, schema.connection.connectorId))
    .where(and(eq(schema.connection.orgId, ctx.orgId), eq(schema.connection.userId, ctx.user.id), eq(schema.connection.shared, false), ne(schema.connection.status, 'revoked'),
      isNull(schema.connection.disabledAt), isNull(schema.connector.ownerUserId), isNull(schema.connector.archivedAt)))
    .orderBy(asc(schema.connection.createdAt))
  return rows.map((r) => ({ id: r.id, kind: r.kind, label: r.label, account: r.account, canSend: canSend(r.kind, r.tools?.tools) }))
}

async function replaceScope(tx: Tx, ctx: AdminCtx, id: string, scope: OrgScope | null) {
  await tx.delete(schema.connectionSpace).where(eq(schema.connectionSpace.connectionId, id))
  await tx.delete(schema.connectionDepartment).where(eq(schema.connectionDepartment.connectionId, id))
  if (!scope || scope.all) return
  if (scope.spaceIds.length) await tx.insert(schema.connectionSpace).values(scope.spaceIds.map((spaceId) => ({ connectionId: id, spaceId, orgId: ctx.orgId })))
  if (scope.departmentIds.length) await tx.insert(schema.connectionDepartment).values(scope.departmentIds.map((departmentId) => ({ connectionId: id, departmentId, orgId: ctx.orgId })))
}

/**
 * Đặt dùng chung, sửa quyền/phạm vi, hay thôi dùng chung một kết nối trên nguồn công ty.
 * Lần đầu đặt dùng chung chỉ với kết nối của chính người gọi (quản trị không đem kết nối cá nhân của nhân sự ra dùng chung).
 */
export async function adminSetShared(ctx: AdminCtx, input: { connectionId: string; shared: boolean; permissions: Perm[]; scope: OrgScope }) {
  needAdmin(ctx)
  const permissions = PERM_ORDER.filter((p) => input.permissions.includes(p))
  type R = { action: 'connection.share' | 'connection.update' | 'connection.unshare'; scope: OrgScope | null; botIds: string[] }
  await adminWrite(ctx, (r: R) => ({ action: r.action, targetKind: 'connection', targetId: input.connectionId, detail: r.action === 'connection.unshare' ? { removedBotIds: r.botIds } : { permissions, scope: r.scope } }), async (tx): Promise<R> => {
    const { conn, cr } = await lockConnection(tx, ctx, input.connectionId)
    if (!input.shared) {
      if (!conn.shared) throw new ORPCError('BAD_REQUEST', { message: 'Kết nối này chưa dùng chung.' })
      await tx.update(schema.connection).set({ shared: false, connectionAll: false }).where(eq(schema.connection.id, conn.id))
      await replaceScope(tx, ctx, conn.id, null)
      // Kết nối thành cá nhân lại: bot của người khác thôi trỏ tới nó; bot của chính chủ kết nối giữ (gán kết nối riêng của chủ bot).
      const gone = await tx.select({ botId: schema.botConnection.botId }).from(schema.botConnection).innerJoin(schema.bot, eq(schema.bot.id, schema.botConnection.botId))
        .where(and(eq(schema.botConnection.connectionId, conn.id), ne(schema.bot.ownerId, conn.userId)))
      const botIds = gone.map((g) => g.botId)
      if (botIds.length) await tx.delete(schema.botConnection).where(and(eq(schema.botConnection.connectionId, conn.id), inArray(schema.botConnection.botId, botIds)))
      return { action: 'connection.unshare', scope: null, botIds }
    }
    if (cr.ownerUserId !== null || cr.archivedAt) throw new ORPCError('BAD_REQUEST', { message: 'Chỉ dùng chung được kết nối trên nguồn của công ty.' })
    if (conn.status === 'revoked') throw new ORPCError('BAD_REQUEST', { message: 'Kết nối đã bị thu hồi, nối lại rồi mới dùng chung được.' })
    if (conn.disabledAt) throw new ORPCError('BAD_REQUEST', { message: 'Kết nối đang bị tắt, bật lại rồi mới dùng chung được.' })
    if (!conn.shared && conn.userId !== ctx.user.id) throw new ORPCError('FORBIDDEN', { message: 'Chỉ đặt dùng chung được kết nối của chính bạn.' })
    if (permissions.includes('send') && !canSend(cr.kind, conn.toolsCache?.tools)) throw new ORPCError('BAD_REQUEST', { message: 'App này không có thao tác gửi.' })
    // Đặt lần đầu: không tích gì là Toàn công ty. Sửa: không tự nới phạm vi; làm rỗng phạm vi đang có thì BAD_REQUEST.
    let scope = conn.shared ? tidy(input.scope) : scopeOrAll(input.scope)
    if (isEmptyScope(scope)) {
      const cur = (await connScopes(tx, [conn.id]))(conn.id, conn.connectionAll)
      if (!isEmptyScope(cur)) throw new ORPCError('BAD_REQUEST', { message: 'Chọn Toàn công ty hoặc ít nhất một phòng ban hay space' })
      scope = cur
    }
    await assertScope(tx, ctx.orgId, scope)
    await tx.update(schema.connection).set({ shared: true, permissions, connectionAll: scope.all }).where(eq(schema.connection.id, conn.id))
    await replaceScope(tx, ctx, conn.id, scope)
    return { action: conn.shared ? 'connection.update' : 'connection.share', scope, botIds: [] }
  })
  await refreshOrg(ctx)
  return { ok: true as const }
}

/** Tắt hay bật bất kỳ kết nối nào trong công ty: bot thôi dùng ngay (resolveBotCapabilities bỏ kết nối đã tắt). */
export async function adminSetConnectionDisabled(ctx: AdminCtx, input: { id: string; disabled: boolean }) {
  await adminWrite(ctx, (c: { ownerUserId: string; label: string }) => ({ action: input.disabled ? 'connection.disable' : 'connection.enable', targetKind: 'connection', targetId: input.id, detail: c }), async (tx) => {
    const { conn, cr } = await lockConnection(tx, ctx, input.id)
    await tx.update(schema.connection).set(input.disabled ? { disabledAt: conn.disabledAt ?? new Date(), disabledBy: conn.disabledBy ?? ctx.user.id } : { disabledAt: null, disabledBy: null }).where(eq(schema.connection.id, conn.id))
    return { ownerUserId: conn.userId, label: cr.label }
  })
  await ctx.deps.runtime.connectorsChanged({ orgId: ctx.orgId }).catch(log('làm mới kết nối'))
  return { ok: true as const }
}

/** Thu hồi một kết nối: trạng thái revoked, xoá token, rồi thu hồi phía nhà cung cấp (cố gắng tối đa). Token không bao giờ ra khỏi hàm này. */
export async function adminRevokeConnection(ctx: AdminCtx, input: { id: string }) {
  const r = await adminWrite(ctx, (r: { ownerUserId: string; label: string; cr: typeof schema.connector.$inferSelect; token: string | null }) => ({
    action: 'connection.revoke', targetKind: 'connection', targetId: input.id, detail: { ownerUserId: r.ownerUserId, label: r.label },
  }), async (tx) => {
    const { conn, cr } = await lockConnection(tx, ctx, input.id)
    let token: string | null = null
    // Nguồn API (GĐ 5E): khoá mã hoá bằng khoá công ty (AAD connection:<id>:secret), không có thu hồi phía nhà cung cấp — chỉ xoá khoá, không mở.
    if (cr.kind !== 'openapi' && cr.kind !== 'graphql') try {
      const t = await connectionTokens(tx, ctx.deps.env.masterKey, conn.id)
      token = t.refresh ?? t.access
    } catch (e) { if (conn.accessToken !== null) console.error('[quản trị] không mở được token để thu hồi:', errCode(e)) }
    await tx.update(schema.connection).set({ status: 'revoked', accessToken: null, refreshToken: null, toolsCache: null, toolsFetchedAt: null }).where(eq(schema.connection.id, conn.id))
    return { ownerUserId: conn.userId, label: cr.label, cr, token }
  })
  await revokeAtProvider(ctx, r.cr, r.token, r.ownerUserId)
  await ctx.deps.runtime.connectorsChanged({ orgId: ctx.orgId }).catch(log('làm mới kết nối'))
  return { ok: true as const }
}

// ===== Chính sách app =====

export async function adminPoliciesList(ctx: AdminCtx) {
  needAdmin(ctx)
  const sys = ctx.deps.systemDb
  const connectors = await sys.select().from(schema.connector).where(eq(schema.connector.orgId, ctx.orgId)).orderBy(asc(schema.connector.createdAt))
  const policies = new Map((await sys.select().from(schema.orgAppPolicy).where(eq(schema.orgAppPolicy.orgId, ctx.orgId))).map((p) => [p.appKey, p]))
  const out = new Map<string, { appKey: string; label: string; kind: ConnectorKind; blocked: boolean; companyOnly: boolean; noMemberConnect: boolean }>()
  const add = (appKey: string, kind: ConnectorKind, label: string) => {
    if (out.has(appKey)) return
    const p = policies.get(appKey)
    out.set(appKey, { appKey, label, kind, blocked: !!p?.blocked, companyOnly: !!p?.companyOnly, noMemberConnect: !!p?.noMemberConnect })
  }
  // Nguồn của công ty còn dùng (nguồn MCP riêng của nhân sự không có chính sách công ty).
  // Nguồn API (openapi, graphql) không theo chính sách app (E4, R18): không có dòng ở đây.
  for (const c of connectors) if (!c.archivedAt && c.ownerUserId === null && c.kind !== 'openapi' && c.kind !== 'graphql' && !KB_ONLY_KINDS.has(c.kind)) add(appKeyOf(c), c.kind, c.label)
  // App đã có chính sách mà nguồn đã lưu trữ hay chưa có (Composio chưa ai nối).
  for (const k of policies.keys()) {
    const kind: ConnectorKind | null = KIND_LABEL.has(k) ? k as ConnectorKind : k.startsWith('composio:') ? 'composio_app' : k.startsWith('mcp:') ? 'mcp' : null
    const label = appLabel(k, connectors)
    if (kind && label) add(k, kind, label)
  }
  return [...out.values()].sort((a, b) => byName({ name: a.label }, { name: b.label }))
}

/** Ghi chính sách một app. Chặn thì hai cờ kia lưu nguyên trạng nhưng không có hiệu lực. */
export async function adminSetPolicy(ctx: AdminCtx, input: { appKey: string; label: string; blocked: boolean; companyOnly: boolean; noMemberConnect: boolean }) {
  needAdmin(ctx)
  const k = input.appKey
  let label: string | null
  if (KIND_LABEL.has(k)) label = KIND_LABEL.get(k)!
  else if (k.startsWith('composio:') && COMPOSIO_SLUG.test(k.slice('composio:'.length)) && k === k.toLowerCase()) {
    const [c] = await ctx.deps.systemDb.select({ label: schema.connector.label }).from(schema.connector)
      .where(and(eq(schema.connector.orgId, ctx.orgId), eq(schema.connector.kind, 'composio_app'), eq(schema.connector.composioApp, k.slice('composio:'.length))))
    label = c?.label ?? (input.label.trim() || k.slice('composio:'.length))
  } else if (k.startsWith('mcp:')) {
    const [c] = await ctx.deps.systemDb.select({ label: schema.connector.label }).from(schema.connector)
      .where(and(eq(schema.connector.orgId, ctx.orgId), eq(schema.connector.id, k.slice('mcp:'.length)), eq(schema.connector.kind, 'mcp'), isNull(schema.connector.ownerUserId)))
    label = c?.label ?? null
  } else label = null
  if (!label) throw new ORPCError('BAD_REQUEST', { message: 'Không có app này trong công ty.' })
  const flags = { blocked: input.blocked, companyOnly: input.companyOnly, noMemberConnect: input.noMemberConnect }
  await adminWrite(ctx, { action: 'policy.set', targetKind: 'app', targetId: k, detail: { appKey: k, label, ...flags } }, async (tx) => {
    await tx.insert(schema.orgAppPolicy).values({ orgId: ctx.orgId, appKey: k, ...flags, updatedBy: ctx.user.id })
      .onConflictDoUpdate({ target: [schema.orgAppPolicy.orgId, schema.orgAppPolicy.appKey], set: { ...flags, updatedBy: ctx.user.id, updatedAt: new Date() } })
  })
  await refreshOrg(ctx)
  return { ok: true as const }
}
