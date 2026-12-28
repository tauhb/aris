import { ORPCError } from '@orpc/server'
import { and, asc, count, eq, inArray, isNotNull, isNull } from 'drizzle-orm'
import { normalizeAllowList } from '@aris/contracts/source-egress'
import { approveInstallPromotion, clearBotConnection, dropOutOfScopeBotConnections, InstallPromotionError, isAdminRole, orgPolicyOf, PromotionError, recordAudit, rejectInstallPromotion, schema, setOrgSkillScope, SkillInputError, type Db, type OrgScope, type OrgScopeJson, type Tx } from '@aris/db'
import { lockInstall, pluginsUninstall } from '../plugins/service.ts'
import { lockSource, sourcesRemove } from '../sources/service.ts'
import { ADMIN_ONLY, adminWrite, assertScope, needAdmin, refreshOrg, scopeOrAll, type AdminCtx } from './guard.ts'

const API_KINDS = ['openapi', 'graphql'] as const
const KIND_LABEL: Record<string, string> = { openapi: 'OpenAPI', graphql: 'GraphQL', mcp: 'MCP' }
const ALL: OrgScopeJson = { all: true, spaceIds: [], departmentIds: [] }
const MSG = { plugin: 'Không tìm thấy plugin này', source: 'Không tìm thấy nguồn này' } as const
type Connector = typeof schema.connector.$inferSelect

/** Máy chủ MCP của công ty không thuộc plugin, còn dùng; khoá hàng khi ghi. */
async function lockOrgMcp(tx: Tx, orgId: string, id: string): Promise<Connector | null> {
  const [c] = await tx.select().from(schema.connector).where(and(eq(schema.connector.id, id), eq(schema.connector.orgId, orgId), eq(schema.connector.kind, 'mcp'), isNull(schema.connector.ownerUserId), isNull(schema.connector.installId), isNull(schema.connector.archivedAt))).for('update')
  return c ?? null
}
async function isOrgMcp(db: Db, orgId: string, id: string): Promise<boolean> {
  const [c] = await db.select({ id: schema.connector.id }).from(schema.connector).where(and(eq(schema.connector.id, id), eq(schema.connector.orgId, orgId), eq(schema.connector.kind, 'mcp'), isNull(schema.connector.ownerUserId), isNull(schema.connector.installId), isNull(schema.connector.archivedAt)))
  return !!c
}

/** "Toàn công ty" hoặc "Phòng Kế toán, Bán hàng" (phòng ban trước, rồi space) như chữ phạm vi skill công ty của 5D. */
export async function scopeTextOf(db: Db | Tx, orgId: string, scope: OrgScopeJson | null): Promise<string> {
  if (!scope || scope.all) return 'Toàn công ty'
  const d = scope.departmentIds.length ? await db.select({ name: schema.department.name }).from(schema.department).where(and(eq(schema.department.orgId, orgId), inArray(schema.department.id, scope.departmentIds))).orderBy(asc(schema.department.name)) : []
  const s = scope.spaceIds.length ? await db.select({ name: schema.space.name }).from(schema.space).where(and(eq(schema.space.orgId, orgId), inArray(schema.space.id, scope.spaceIds))).orderBy(asc(schema.space.name)) : []
  return [...d.map((x) => `Phòng ${x.name}`), ...s.map((x) => x.name)].join(', ')
}

/** Đồ công ty (plugin, nguồn API) kèm phạm vi; và đồ cá nhân của nhân sự (chỉ xem, R17). Đọc bằng systemDb (RLS ẩn đồ cá nhân của người khác kể cả quản trị). */
export async function adminPluginsApiList(ctx: AdminCtx) {
  needAdmin(ctx)
  const sys = ctx.deps.systemDb
  const installs = await sys.select().from(schema.pluginInstall).where(and(eq(schema.pluginInstall.orgId, ctx.orgId), isNull(schema.pluginInstall.archivedAt))).orderBy(asc(schema.pluginInstall.name))
  const sources = await sys.select().from(schema.connector).where(and(eq(schema.connector.orgId, ctx.orgId), isNull(schema.connector.archivedAt), inArray(schema.connector.kind, [...API_KINDS]))).orderBy(asc(schema.connector.label))
  const mcp = await sys.select().from(schema.connector).where(and(eq(schema.connector.orgId, ctx.orgId), isNull(schema.connector.archivedAt), eq(schema.connector.kind, 'mcp'), isNull(schema.connector.ownerUserId), isNull(schema.connector.installId))).orderBy(asc(schema.connector.label))
  const ownerIds = [...new Set([...installs, ...sources].map((x) => x.ownerUserId).filter((x): x is string => x !== null))]
  const owners = new Map(ownerIds.length ? (await sys.select({ id: schema.user.id, name: schema.user.name }).from(schema.user).where(inArray(schema.user.id, ownerIds))).map((u) => [u.id, u.name]) : [])
  const items = []
  for (const i of installs.filter((x) => x.ownerUserId === null)) items.push({ kind: 'plugin' as const, id: i.id, name: i.name, detail: [i.version, i.commitSha.slice(0, 7)].filter(Boolean).join(' · '), scope: i.scope ?? ALL, scopeText: await scopeTextOf(sys, ctx.orgId, i.scope) })
  for (const c of sources.filter((x) => x.ownerUserId === null)) items.push({ kind: c.kind as 'openapi' | 'graphql', id: c.id, name: c.label, detail: KIND_LABEL[c.kind]!, scope: c.scope ?? ALL, scopeText: await scopeTextOf(sys, ctx.orgId, c.scope) })
  for (const c of mcp) items.push({ kind: 'mcp' as const, id: c.id, name: c.label, detail: KIND_LABEL.mcp!, scope: c.scope ?? ALL, scopeText: await scopeTextOf(sys, ctx.orgId, c.scope) })
  const personal = [
    ...installs.filter((x) => x.ownerUserId !== null).map((i) => ({ kind: 'plugin' as const, id: i.id, name: i.name, ownerName: owners.get(i.ownerUserId!) ?? '' })),
    ...sources.filter((x) => x.ownerUserId !== null).map((c) => ({ kind: c.kind as 'openapi' | 'graphql', id: c.id, name: c.label, ownerName: owners.get(c.ownerUserId!) ?? '' })),
  ]
  return { items, personal }
}

/** Sửa phạm vi đồ công ty: nguồn, hoặc bản cài cùng mọi skill và nguồn MCP của nó. Khoá lại hàng và kiểm quyền trong giao dịch ghi nhật ký. */
export async function adminPluginsApiSetScope(ctx: AdminCtx, input: { kind: 'plugin' | 'source'; id: string; scope: OrgScope }) {
  needAdmin(ctx)
  const scope = scopeOrAll(input.scope)
  if (input.kind === 'source') {
    await adminWrite(ctx, (r: { label: string; unbound: string[] }) => ({ action: 'source.scope', targetKind: 'connector', targetId: input.id, detail: { label: r.label, scope, removedBotIds: r.unbound } }), async (tx) => {
      // Nguồn API công ty, hoặc máy chủ MCP công ty không thuộc plugin.
      const c = (await lockOrgMcp(tx, ctx.orgId, input.id)) ?? await lockSource(ctx, input.id, 'manage', tx)
      if (c.ownerUserId !== null) throw new ORPCError('NOT_FOUND', { message: MSG.source })
      await assertScope(tx, ctx.orgId, scope)
      await tx.update(schema.connector).set({ scope }).where(eq(schema.connector.id, c.id))
      // Bot ngoài phạm vi mới không còn dùng chung kết nối với nguồn này.
      return { label: c.label, unbound: await dropOutOfScopeBotConnections(tx, { connectorIds: [c.id], orgId: ctx.orgId, scope }) }
    })
  } else {
    await adminWrite(ctx, (name: string) => ({ action: 'plugin.scope', targetKind: 'plugin', targetId: input.id, detail: { name, scope } }), async (tx) => {
      const [i] = await tx.select().from(schema.pluginInstall).where(and(eq(schema.pluginInstall.id, input.id), eq(schema.pluginInstall.orgId, ctx.orgId), isNull(schema.pluginInstall.archivedAt))).for('update')
      if (!i || i.ownerUserId !== null) throw new ORPCError('NOT_FOUND', { message: MSG.plugin })
      await assertScope(tx, ctx.orgId, scope)
      await tx.update(schema.pluginInstall).set({ scope, updatedAt: new Date() }).where(eq(schema.pluginInstall.id, i.id))
      for (const s of await tx.select({ id: schema.skill.id }).from(schema.skill).where(and(eq(schema.skill.installId, i.id), isNull(schema.skill.archivedAt)))) await setOrgSkillScope(tx, { id: s.id, scope })
      const cs = await tx.update(schema.connector).set({ scope }).where(and(eq(schema.connector.installId, i.id), isNull(schema.connector.archivedAt))).returning({ id: schema.connector.id })
      await dropOutOfScopeBotConnections(tx, { connectorIds: cs.map((c) => c.id), orgId: ctx.orgId, scope })
      return i.name
    })
  }
  await refreshOrg(ctx)
  return { ok: true as const }
}

/** Gỡ đồ công ty. Chỉ đồ công ty: đồ cá nhân (kể cả của chính quản trị) NOT_FOUND ở trang này. */
export async function adminPluginsApiRemove(ctx: AdminCtx, input: { kind: 'plugin' | 'source'; id: string }) {
  needAdmin(ctx)
  if (input.kind === 'plugin') {
    const i = await lockInstall(ctx, input.id, 'manage')
    if (i.ownerUserId !== null) throw new ORPCError('NOT_FOUND', { message: MSG.plugin })
    return pluginsUninstall(ctx, { id: input.id })
  }
  if (await isOrgMcp(ctx.deps.systemDb, ctx.orgId, input.id)) return removeOrgMcp(ctx, input.id)
  const c = await lockSource(ctx, input.id, 'manage')
  if (c.ownerUserId !== null) throw new ORPCError('NOT_FOUND', { message: MSG.source })
  return sourcesRemove(ctx, { connectorId: input.id })
}

/** Gỡ máy chủ MCP công ty (không thuộc plugin): lưu trữ, bỏ dùng chung qua bot, xoá kết nối (token) của mọi người với nó; nhật ký cùng giao dịch. */
async function removeOrgMcp(ctx: AdminCtx, id: string) {
  const bound = await adminWrite(ctx, (r: { label: string; botIds: string[] }) => ({ action: 'source.archive', targetKind: 'connector', targetId: id, detail: { label: r.label, kind: 'mcp' } }), async (tx) => {
    const c = await lockOrgMcp(tx, ctx.orgId, id)
    if (!c) throw new ORPCError('NOT_FOUND', { message: MSG.source })
    await tx.update(schema.connector).set({ archivedAt: new Date() }).where(eq(schema.connector.id, c.id))
    const botIds = (await tx.select({ botId: schema.botConnection.botId }).from(schema.botConnection).where(eq(schema.botConnection.connectorId, c.id))).map((r) => r.botId)
    for (const botId of botIds) await clearBotConnection(tx, { botId, connectorId: c.id })
    await tx.delete(schema.connection).where(eq(schema.connection.connectorId, c.id))
    return { label: c.label, botIds }
  })
  await ctx.deps.runtime.connectorsChanged({ orgId: ctx.orgId, botIds: bound.botIds }).catch((e) => console.error('[plugin-api] không báo được runtime:', (e as Error).message))
  return { ok: true as const }
}

/** Đề xuất đang chờ, kèm số skill, MCP, thao tác. Đồ đã đổi chủ hay đã gỡ thì bỏ qua. */
export async function adminInstallRequestsList(ctx: AdminCtx) {
  needAdmin(ctx)
  const sys = ctx.deps.systemDb
  const req = schema.installPromotionRequest
  const rows = await sys.select({ r: req, requesterName: schema.user.name }).from(req).innerJoin(schema.user, eq(schema.user.id, req.requestedBy))
    .where(and(eq(req.orgId, ctx.orgId), eq(req.status, 'pending'))).orderBy(asc(req.createdAt))
  const out = []
  for (const { r, requesterName } of rows) {
    if (r.targetKind === 'plugin') {
      const [i] = await sys.select().from(schema.pluginInstall).where(and(eq(schema.pluginInstall.id, r.targetId), eq(schema.pluginInstall.orgId, ctx.orgId), isNull(schema.pluginInstall.archivedAt)))
      if (!i || i.ownerUserId !== r.requestedBy) continue
      const [sk] = await sys.select({ n: count() }).from(schema.skill).where(and(eq(schema.skill.installId, i.id), isNull(schema.skill.archivedAt)))
      const [mc] = await sys.select({ n: count() }).from(schema.connector).where(and(eq(schema.connector.installId, i.id), isNull(schema.connector.archivedAt)))
      out.push({ requestId: r.id, targetKind: 'plugin' as const, targetId: i.id, name: i.name, kindLabel: 'Plugin', requesterId: r.requestedBy, requesterName, createdAt: r.createdAt, skills: sk?.n ?? 0, mcp: mc?.n ?? 0, operations: 0 })
    } else {
      const [c] = await sys.select().from(schema.connector).where(and(eq(schema.connector.id, r.targetId), eq(schema.connector.orgId, ctx.orgId), isNull(schema.connector.archivedAt)))
      if (!c || c.ownerUserId !== r.requestedBy) continue
      out.push({ requestId: r.id, targetKind: 'connector' as const, targetId: c.id, name: c.label, kindLabel: KIND_LABEL[c.kind] ?? c.kind, requesterId: r.requestedBy, requesterName, createdAt: r.createdAt, skills: 0, mcp: c.kind === 'mcp' ? 1 : 0, operations: c.spec?.operations.filter((o) => o.enabled).length ?? 0 })
    }
  }
  return out
}

function promotionFailed(e: unknown): never {
  if (e instanceof InstallPromotionError || e instanceof PromotionError || e instanceof SkillInputError) throw new ORPCError('BAD_REQUEST', { message: e.message })
  throw e
}

/** Duyệt: kiểm vai trò (adminWrite), mã hoá lại skill, chuyển chủ và dòng nhật ký trong cùng một giao dịch systemDb. */
export async function adminInstallRequestApprove(ctx: AdminCtx, input: { requestId: string; scope: OrgScope }) {
  needAdmin(ctx)
  const scope = scopeOrAll(input.scope)
  try {
    await adminWrite(ctx, (r: Awaited<ReturnType<typeof approveInstallPromotion>>) => ({
      action: 'install_promotion.approve', targetKind: r.targetKind === 'plugin' ? 'plugin' : 'connector', targetId: r.targetId,
      detail: { requestId: input.requestId, name: r.name, requestedBy: r.requestedBy, scope, skills: r.skillIds.length, connectors: r.connectorIds.length, renamed: r.renamed, removedBotIds: r.botIds, unboundBotIds: r.unboundBotIds },
    }), async (tx) => {
      await assertScope(tx, ctx.orgId, scope)
      return approveInstallPromotion(tx, ctx.deps.env.masterKey, { requestId: input.requestId, orgId: ctx.orgId, scope, decidedBy: ctx.user.id })
    })
  } catch (e) { promotionFailed(e) }
  await refreshOrg(ctx)
  return { ok: true as const }
}

/** Từ chối có lý do (bắt buộc); người đề xuất thấy lý do ở trang chi tiết. Không đổi đồ nào nên không báo runtime. */
export async function adminInstallRequestReject(ctx: AdminCtx, input: { requestId: string; reason: string }) {
  needAdmin(ctx)
  try {
    await adminWrite(ctx, (r: Awaited<ReturnType<typeof rejectInstallPromotion>>) => ({ action: 'install_promotion.reject', targetKind: r.targetKind === 'plugin' ? 'plugin' : 'connector', targetId: r.targetId, detail: { requestId: input.requestId, name: r.name, requestedBy: r.requestedBy } }),
      (tx) => rejectInstallPromotion(tx, { requestId: input.requestId, orgId: ctx.orgId, reason: input.reason, decidedBy: ctx.user.id }))
  } catch (e) { promotionFailed(e) }
  return { ok: true as const }
}

export async function adminOrgPolicyGet(ctx: AdminCtx) {
  needAdmin(ctx)
  return orgPolicyOf(ctx.deps.systemDb, ctx.orgId)
}

/**
 * Công tắc tự cài và danh sách địa chỉ nội bộ được phép (chỉ quản trị). Mỗi thay đổi một dòng nhật ký, cùng giao dịch; detail chỉ ghi cờ và số mục.
 * Đọc lại chính sách trong giao dịch (khoá dòng) để hai quản trị sửa cùng lúc không ghi đè trường của nhau.
 */
export async function adminOrgPolicySet(ctx: AdminCtx, input: { memberInstall?: boolean; chatShare?: boolean; internalAllow?: string[] }) {
  needAdmin(ctx)
  let allow: string[] | undefined
  if (input.internalAllow !== undefined) {
    const n = normalizeAllowList(input.internalAllow)
    if (n.bad.length) throw new ORPCError('BAD_REQUEST', { message: `Mục không hợp lệ: ${n.bad.join(', ')}` })
    allow = n.ok
  }
  type Change = { action: 'policy.member_install' | 'policy.internal_allow' | 'policy.chat_share'; detail: Record<string, unknown> }
  const out = await ctx.deps.systemDb.transaction(async (tx) => {
    const [m] = await tx.select({ role: schema.member.role }).from(schema.member).where(and(eq(schema.member.organizationId, ctx.orgId), eq(schema.member.userId, ctx.user.id))).for('share')
    if (!m || !isAdminRole(m.role as AdminCtx['role'])) throw new ORPCError('FORBIDDEN', { message: ADMIN_ONLY })
    await tx.insert(schema.orgPolicy).values({ orgId: ctx.orgId }).onConflictDoNothing()
    const [row] = await tx.select().from(schema.orgPolicy).where(eq(schema.orgPolicy.orgId, ctx.orgId)).for('update')
    const cur = { memberInstall: row!.memberInstall, chatShare: row!.chatShare, internalAllow: [...row!.internalAllow] }
    const memberInstall = input.memberInstall ?? cur.memberInstall
    const chatShare = input.chatShare ?? cur.chatShare
    const internalAllow = allow ?? cur.internalAllow
    const changes: Change[] = []
    if (memberInstall !== cur.memberInstall) changes.push({ action: 'policy.member_install', detail: { memberInstall } })
    if (chatShare !== cur.chatShare) changes.push({ action: 'policy.chat_share', detail: { chatShare } })
    if (JSON.stringify(internalAllow) !== JSON.stringify(cur.internalAllow)) changes.push({ action: 'policy.internal_allow', detail: { entries: internalAllow.length } })
    if (!changes.length) return cur
    await tx.update(schema.orgPolicy).set({ memberInstall, chatShare, internalAllow, updatedBy: ctx.user.id, updatedAt: new Date() }).where(eq(schema.orgPolicy.orgId, ctx.orgId))
    for (const c of changes) await recordAudit(tx, { orgId: ctx.orgId, actorUserId: ctx.user.id, action: c.action, targetKind: 'org', targetId: ctx.orgId, detail: c.detail })
    return { memberInstall, chatShare, internalAllow }
  })
  return out
}

/** Cho Tổng quan: đề xuất plugin/nguồn đang chờ; đồ cá nhân còn chạy khi công tắc tự cài tắt (R17). */
export async function installTodo(ctx: AdminCtx): Promise<{ pendingInstalls: number; personalInstalls: number }> {
  const sys = ctx.deps.systemDb
  const pending = (await adminInstallRequestsList(ctx)).length
  if ((await orgPolicyOf(sys, ctx.orgId)).memberInstall) return { pendingInstalls: pending, personalInstalls: 0 }
  const [i] = await sys.select({ n: count() }).from(schema.pluginInstall).where(and(eq(schema.pluginInstall.orgId, ctx.orgId), isNull(schema.pluginInstall.archivedAt), isNotNull(schema.pluginInstall.ownerUserId)))
  const [c] = await sys.select({ n: count() }).from(schema.connector).where(and(eq(schema.connector.orgId, ctx.orgId), isNull(schema.connector.archivedAt), isNotNull(schema.connector.ownerUserId), inArray(schema.connector.kind, [...API_KINDS])))
  return { pendingInstalls: pending, personalInstalls: (i?.n ?? 0) + (c?.n ?? 0) }
}
