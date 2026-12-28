import { ORPCError } from '@orpc/server'
import { and, asc, desc, eq, inArray, isNull, ne } from 'drizzle-orm'
import { appKeyOf, KB_ONLY_KINDS, appPolicyOf, clearBotConnection, PromotionError, readSkill, requestPromotion, resolveBotCapabilities, schema, setBotConnection, sharedConnectionMatch, skillChoicesForBot, withdrawPromotion, withTenant, type CapConnection, type CapSkill, type ConnReason, type Db, type Perm, type SkillSource, type Tenant, type Tx } from '@aris/db'
import type { AppDeps } from './app.ts'
import { botOf } from './approvals.ts'
import { versioned } from './bot-versions.ts'

type Ctx = { deps: AppDeps; tenant: Tenant; user: { id: string }; orgId: string; role: 'owner' | 'admin' | 'member' }
type Q = Db | Tx
type Bot = typeof schema.bot.$inferSelect
const log = (what: string) => (e: unknown) => console.error(`[ngăn bot] ${what}:`, (e as Error).message)

// ===== Chữ phạm vi, tên người (chỉ metadata, đọc systemDb) =====

async function namesOf(db: Q, ids: Array<string | null | undefined>): Promise<Map<string, string>> {
  const u = [...new Set(ids.filter((x): x is string => !!x))]
  if (!u.length) return new Map()
  return new Map((await db.select({ id: schema.user.id, name: schema.user.name }).from(schema.user).where(inArray(schema.user.id, u))).map((r) => [r.id, r.name]))
}

/** Chữ phạm vi skill: công ty "Toàn công ty" hoặc "Phòng Kế toán, Bán hàng"; cá nhân "Tất cả space" hoặc tên các space. Kèm tên tác giả. */
export async function skillMeta(db: Q, ids: string[]): Promise<Map<string, { scopeText: string; authorName: string | null; pluginName: string | null }>> {
  if (!ids.length) return new Map()
  const rows = await db.select({ id: schema.skill.id, ownerKind: schema.skill.ownerKind, allSpaces: schema.skill.allSpaces, owner: schema.skill.ownerUserId, installId: schema.skill.installId }).from(schema.skill).where(inArray(schema.skill.id, ids))
  const installIds = [...new Set(rows.flatMap((r) => (r.installId ? [r.installId] : [])))]
  const plugins = new Map(installIds.length ? (await db.select({ id: schema.pluginInstall.id, name: schema.pluginInstall.name }).from(schema.pluginInstall).where(inArray(schema.pluginInstall.id, installIds))).map((p) => [p.id, p.name]) : [])
  const sp = await db.select({ skillId: schema.skillSpace.skillId, name: schema.space.name }).from(schema.skillSpace).innerJoin(schema.space, eq(schema.space.id, schema.skillSpace.spaceId))
    .where(inArray(schema.skillSpace.skillId, ids)).orderBy(asc(schema.space.name))
  const dp = await db.select({ skillId: schema.skillDepartment.skillId, name: schema.department.name }).from(schema.skillDepartment).innerJoin(schema.department, eq(schema.department.id, schema.skillDepartment.departmentId))
    .where(inArray(schema.skillDepartment.skillId, ids)).orderBy(asc(schema.department.name))
  const names = await namesOf(db, rows.map((r) => r.owner))
  return new Map(rows.map((r) => {
    const spaces = sp.filter((x) => x.skillId === r.id).map((x) => x.name)
    const scopeText = r.ownerKind === 'org'
      ? (r.allSpaces ? 'Toàn công ty' : [...dp.filter((x) => x.skillId === r.id).map((x) => `Phòng ${x.name}`), ...spaces].join(', '))
      : (r.allSpaces ? 'Tất cả space' : spaces.join(', '))
    return [r.id, { scopeText, authorName: names.get(r.owner) ?? null, pluginName: r.installId ? plugins.get(r.installId) ?? null : null }]
  }))
}

/** Chữ phạm vi kết nối dùng chung: "Toàn công ty", "Phòng Kế toán", "space Kế toán". */
export async function connScopeMeta(db: Q, ids: string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map()
  const rows = await db.select({ id: schema.connection.id, all: schema.connection.connectionAll }).from(schema.connection).where(inArray(schema.connection.id, ids))
  const sp = await db.select({ id: schema.connectionSpace.connectionId, name: schema.space.name }).from(schema.connectionSpace).innerJoin(schema.space, eq(schema.space.id, schema.connectionSpace.spaceId))
    .where(inArray(schema.connectionSpace.connectionId, ids)).orderBy(asc(schema.space.name))
  const dp = await db.select({ id: schema.connectionDepartment.connectionId, name: schema.department.name }).from(schema.connectionDepartment).innerJoin(schema.department, eq(schema.department.id, schema.connectionDepartment.departmentId))
    .where(inArray(schema.connectionDepartment.connectionId, ids)).orderBy(asc(schema.department.name))
  return new Map(rows.map((r) => [r.id, r.all ? 'Toàn công ty' : [...dp.filter((x) => x.id === r.id).map((x) => `Phòng ${x.name}`), ...sp.filter((x) => x.id === r.id).map((x) => `space ${x.name}`)].join(', ')]))
}

// ===== Ngăn bot → Skills =====

/** Bộ Office có sẵn lấy từ runtime (danh sách nằm trong mã runtime); lỗi thì coi như không có. */
async function builtins(ctx: Ctx): Promise<Array<{ name: string; description: string }>> {
  const r = await ctx.deps.runtime.skills<{ skills?: Array<{ name: string; description: string }> }>('GET', '/builtin').catch(() => null)
  return Array.isArray(r?.skills) ? r.skills.map((s) => ({ name: s.name, description: s.description })) : []
}

async function decorate(ctx: Ctx, list: CapSkill[]) {
  const sys = ctx.deps.systemDb
  const meta = await skillMeta(sys, list.filter((s) => s.ownerKind !== 'builtin').map((s) => s.id))
  const names = await namesOf(sys, list.map((s) => s.assigned?.by))
  return (s: CapSkill) => ({
    id: s.id, name: s.name, description: s.description, source: s.source, ownerKind: s.ownerKind, reason: s.reason,
    match: !s.match ? null : s.match.kind === 'all' ? { kind: 'all' as const } : { kind: s.match.kind, name: s.match.name },
    assigned: s.assigned ? { byName: s.assigned.by ? names.get(s.assigned.by) ?? null : null, at: s.assigned.at } : null,
    scopeText: meta.get(s.id)?.scopeText ?? '', authorName: meta.get(s.id)?.authorName ?? null, pluginName: meta.get(s.id)?.pluginName ?? null,
  })
}

export async function botSkillsView(ctx: Ctx, botId: string) {
  const a = await botOf(ctx, botId)
  const cap = await resolveBotCapabilities(ctx.deps.systemDb, { botId: a.bot.id, personId: null, builtins: await builtins(ctx) })
  if (!cap) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy bot' })
  const view = await decorate(ctx, [...cap.skills, ...cap.hiddenSkills])
  const effective = cap.skills.map(view)
  const assigned = [...effective.filter((s) => s.reason === 'assigned'), ...effective.filter((s) => s.reason === 'mandatory')]
  const [sp] = await ctx.deps.systemDb.select({ name: schema.space.name }).from(schema.space).where(eq(schema.space.id, a.bot.spaceId))
  return {
    canEdit: a.control, only: cap.skillsOnlyAssigned, spaceName: sp?.name ?? '',
    assigned, effective, hidden: cap.hiddenSkills.map(view),
    sharedCount: effective.filter((s) => s.reason === 'org' || s.reason === 'own').length + cap.hiddenSkills.length,
    builtinCount: effective.filter((s) => s.reason === 'builtin').length,
  }
}

/** Kho bảng chọn Gán skill: skill công ty khớp bot; skill cá nhân chỉ khi người xem là chủ bot (người khác không gán được). */
export async function botSkillChoices(ctx: Ctx, botId: string) {
  const a = await botOf(ctx, botId)
  const sys = ctx.deps.systemDb
  const choices = await skillChoicesForBot(sys, a.bot.id)
  if (!choices) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy bot' })
  const own = a.bot.ownerId === ctx.user.id ? choices.own : []
  const assigned = new Set((await sys.select({ id: schema.skillBot.skillId }).from(schema.skillBot).where(eq(schema.skillBot.botId, a.bot.id))).map((r) => r.id))
  const meta = await skillMeta(sys, [...choices.org, ...own].map((s) => s.id))
  const toChoice = (s: CapSkill) => ({
    id: s.id, name: s.name, description: s.description, scopeText: meta.get(s.id)?.scopeText ?? '', authorName: meta.get(s.id)?.authorName ?? null, pluginName: meta.get(s.id)?.pluginName ?? null,
    source: s.source as SkillSource, assigned: assigned.has(s.id),
  })
  return { org: choices.org.map(toChoice), mine: own.map(toChoice) }
}

function needControl(a: { control: boolean }, what: string) {
  if (!a.control) throw new ORPCError('FORBIDDEN', { message: `Chỉ chủ bot hoặc quản trị space mới ${what}.` })
}

async function skillsChanged(ctx: Ctx, bot: Bot) {
  await ctx.deps.runtime.skillsChanged(bot.spaceId).catch(log('làm mới skill'))
  await ctx.deps.runtime.botUpdated(bot.id).catch(log('làm mới bot'))
}

/**
 * Lưu một lần bảng chọn Gán skill. Gán tay skill đầu tiên thì bật công tắc; gỡ hết thì tắt.
 * Gán tự động của save_skill (assigned_by null) không tính là gán tay.
 * Chỉ thêm được skill công ty khớp phạm vi bot, và skill cá nhân của chủ bot khi người gán chính là chủ bot.
 */
export async function setBotSkills(ctx: Ctx, input: { botId: string; skillIds: string[] }) {
  const a = await botOf(ctx, input.botId)
  needControl(a, 'gán skill')
  const sys = ctx.deps.systemDb
  const choices = await skillChoicesForBot(sys, a.bot.id)
  const cap = await resolveBotCapabilities(sys, { botId: a.bot.id, personId: null })
  if (!choices || !cap) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy bot' })
  const allowed = new Set([...choices.org.map((s) => s.id), ...(a.bot.ownerId === ctx.user.id ? choices.own.map((s) => s.id) : [])])
  const mandatory = new Set(cap.skills.filter((s) => s.reason === 'mandatory').map((s) => s.id))
  const want = [...new Set(input.skillIds)].filter((id) => !mandatory.has(id))
  await sys.transaction(async (tx) => {
    const [b] = await tx.select({ only: schema.bot.skillsOnlyAssigned }).from(schema.bot).where(eq(schema.bot.id, a.bot.id)).for('update')
    if (!b) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy bot' })
    const cur = await tx.select().from(schema.skillBot).where(eq(schema.skillBot.botId, a.bot.id))
    const curIds = new Set(cur.map((r) => r.skillId))
    if (want.some((id) => !curIds.has(id) && !allowed.has(id))) throw new ORPCError('BAD_REQUEST', { message: 'Có skill không gán được cho bot này.' })
    const drop = cur.filter((r) => !want.includes(r.skillId)).map((r) => r.skillId)
    const add = want.filter((id) => !curIds.has(id))
    if (drop.length) await tx.delete(schema.skillBot).where(and(eq(schema.skillBot.botId, a.bot.id), inArray(schema.skillBot.skillId, drop)))
    if (add.length) await tx.insert(schema.skillBot).values(add.map((skillId) => ({ skillId, botId: a.bot.id, orgId: a.bot.orgId, assignedBy: ctx.user.id })))
    const manualBefore = cur.some((r) => r.assignedBy !== null && !drop.includes(r.skillId))
    const after = cur.length - drop.length + add.length
    const only = after === 0 ? false : !manualBefore && add.length > 0 ? true : b.only
    if (only !== b.only) await tx.update(schema.bot).set({ skillsOnlyAssigned: only }).where(eq(schema.bot.id, a.bot.id))
  })
  await versioned(ctx, a.bot.id)
  await skillsChanged(ctx, a.bot)
  return botSkillsView(ctx, a.bot.id)
}

export async function setBotSkillsOnly(ctx: Ctx, input: { botId: string; on: boolean }) {
  const a = await botOf(ctx, input.botId)
  needControl(a, 'đổi công tắc')
  const sys = ctx.deps.systemDb
  await sys.transaction(async (tx) => {
    await tx.select({ id: schema.bot.id }).from(schema.bot).where(eq(schema.bot.id, a.bot.id)).for('update')
    if (input.on) {
      const [r] = await tx.select({ id: schema.skillBot.skillId }).from(schema.skillBot).where(eq(schema.skillBot.botId, a.bot.id)).limit(1)
      if (!r) throw new ORPCError('PRECONDITION_FAILED', { message: 'Gán skill trước rồi mới bật được.' })
    }
    await tx.update(schema.bot).set({ skillsOnlyAssigned: input.on }).where(eq(schema.bot.id, a.bot.id))
  })
  await versioned(ctx, a.bot.id)
  await skillsChanged(ctx, a.bot)
  return botSkillsView(ctx, a.bot.id)
}

// ===== Ngăn bot → Kết nối =====

const MSG = {
  notOwn: 'Chỉ gán được kết nối của chính bạn hoặc kết nối chung của công ty.',
  privateMcp: 'Chỉ chủ bot gán được nguồn MCP riêng của mình.',
  personalNotOwner: 'Chỉ chủ bot gán được kết nối riêng của mình cho bot.',
  sharedScope: 'Kết nối chung này không mở cho bot này.',
  blocked: 'Công ty đã chặn ứng dụng này.',
  companyOnly: 'Công ty bắt buộc dùng kết nối của công ty cho app này.',
  disabled: 'Kết nối này đã bị tắt hoặc thu hồi.',
  mismatch: 'Kết nối này không thuộc nguồn đã chọn.',
} as const

/**
 * Kiểm một kết nối gán được cho bot (giao dịch systemDb nên tự kiểm hết):
 * kết nối riêng của chính người gán và người gán là chủ bot (nguồn MCP riêng: người gán còn phải là chủ nguồn),
 * hoặc kết nối chung của công ty khớp phạm vi bot. App bị chặn, kết nối tắt hay thu hồi: không gán.
 */
export async function assertAssignable(tx: Tx, ctx: Ctx, bot: { id: string; ownerId: string }, connectorId: string, connectionId: string): Promise<void> {
  const [conn] = await tx.select().from(schema.connection).where(eq(schema.connection.id, connectionId))
  if (!conn || conn.orgId !== ctx.orgId) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy kết nối' })
  // Kết nối riêng của người khác: không nói gì thêm về nó.
  if (!conn.shared && conn.userId !== ctx.user.id) throw new ORPCError('FORBIDDEN', { message: MSG.notOwn })
  if (conn.connectorId !== connectorId) throw new ORPCError('BAD_REQUEST', { message: MSG.mismatch })
  const [cr] = await tx.select().from(schema.connector).where(eq(schema.connector.id, conn.connectorId))
  if (!cr || cr.orgId !== ctx.orgId || cr.archivedAt) throw new ORPCError('FORBIDDEN', { message: 'Nguồn đã lưu trữ không gán cho bot được.' })
  if (KB_ONLY_KINDS.has(cr.kind)) throw new ORPCError('BAD_REQUEST', { message: 'Google Drive chỉ dùng cho Kho kiến thức, không gán cho bot.' })
  const pol = await appPolicyOf(tx, ctx.orgId, appKeyOf(cr))
  if (pol?.blocked) throw new ORPCError('FORBIDDEN', { message: MSG.blocked })
  if (conn.shared) {
    if (cr.ownerUserId !== null) throw new ORPCError('FORBIDDEN', { message: MSG.notOwn })
    if (!(await sharedConnectionMatch(tx, { connectionId: conn.id, botId: bot.id }))) throw new ORPCError('FORBIDDEN', { message: MSG.sharedScope })
  } else {
    // App company_only: bot chỉ dùng kết nối của công ty (resolveBotCapabilities bỏ qua kết nối riêng được gán).
    if (pol?.companyOnly) throw new ORPCError('FORBIDDEN', { message: MSG.companyOnly })
    if (cr.ownerUserId !== null && (cr.ownerUserId !== ctx.user.id || bot.ownerId !== ctx.user.id)) throw new ORPCError('FORBIDDEN', { message: MSG.privateMcp })
    // Bot chỉ dùng kết nối riêng được gán khi nó là của chủ bot (resolveBotCapabilities): người khác gán kết nối của mình là gán chết.
    if (bot.ownerId !== ctx.user.id) throw new ORPCError('FORBIDDEN', { message: MSG.personalNotOwner })
  }
  // Chủ kết nối đã rời công ty: bot không dùng được nữa (resolveBotCapabilities bỏ qua), coi như đã thu hồi.
  const [owner] = await tx.select({ id: schema.member.id }).from(schema.member).where(and(eq(schema.member.organizationId, ctx.orgId), eq(schema.member.userId, conn.userId)))
  if (conn.disabledAt || conn.status === 'revoked' || !owner) throw new ORPCError('BAD_REQUEST', { message: MSG.disabled })
}

export async function botConnsView(ctx: Ctx, botId: string) {
  const a = await botOf(ctx, botId)
  const cap = await resolveBotCapabilities(ctx.deps.systemDb, { botId: a.bot.id, personId: ctx.user.id })
  if (!cap) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy bot' })
  const names = await namesOf(ctx.deps.systemDb, cap.connections.map((c) => c.connectionOwner))
  // Tài khoản: của chính người xem, kết nối chung của công ty (permissions khác null), hoặc người điều khiển bot xem kết nối được gán của người khác.
  const accountOf = (c: CapConnection) => (c.connectionId && (c.connectionOwner === ctx.user.id || c.permissions !== null || a.control) ? c.account : null)
  return {
    canEdit: a.control, only: cap.connectorsOnlyAssigned,
    items: cap.connections.map((c) => ({
      connectorId: c.connectorId, kind: c.kind, label: c.label, reason: c.reason,
      account: accountOf(c), ownerName: c.connectionOwner ? names.get(c.connectionOwner) ?? null : null,
      permissions: c.permissions, status: c.status, connectable: c.connectable,
    })),
  }
}

const REASON_TEXT: Record<ConnReason, string> = {
  assigned: 'Đang dùng kết nối được gán', person: 'Đang dùng kết nối của người đang nhắn', company: 'Đang dùng kết nối chung của công ty', open: 'Không cần đăng nhập', blocked: 'Admin chặn', none: 'Chưa có kết nối',
}

/** Bảng chọn Gán kết nối: mỗi app không bị chặn một nhóm; kết nối riêng của người xem (chỉ khi là chủ bot) và kết nối chung khớp phạm vi bot. */
export async function botConnChoices(ctx: Ctx, botId: string) {
  const a = await botOf(ctx, botId)
  const sys = ctx.deps.systemDb
  const cap = await resolveBotCapabilities(sys, { botId: a.bot.id, personId: ctx.user.id })
  if (!cap) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy bot' })
  const isOwner = a.bot.ownerId === ctx.user.id
  const live = and(eq(schema.connection.orgId, ctx.orgId), isNull(schema.connection.disabledAt), ne(schema.connection.status, 'revoked'))
  const mine = isOwner ? await sys.select().from(schema.connection).where(and(live, eq(schema.connection.userId, ctx.user.id), eq(schema.connection.shared, false))) : []
  const shared = await sys.select().from(schema.connection).where(and(live, eq(schema.connection.shared, true))).orderBy(asc(schema.connection.createdAt))
  const members = new Set((await sys.select({ u: schema.member.userId }).from(schema.member).where(eq(schema.member.organizationId, ctx.orgId))).map((r) => r.u))
  const open: typeof shared = []
  for (const s of shared) if (members.has(s.userId) && await sharedConnectionMatch(sys, { connectionId: s.id, botId: a.bot.id })) open.push(s)
  const scope = await connScopeMeta(sys, open.map((s) => s.id))
  const companyOnly = new Set((await sys.select({ k: schema.orgAppPolicy.appKey }).from(schema.orgAppPolicy).where(and(eq(schema.orgAppPolicy.orgId, ctx.orgId), eq(schema.orgAppPolicy.companyOnly, true)))).map((r) => r.k))
  const bound = new Map((await sys.select({ connectorId: schema.botConnection.connectorId, connectionId: schema.botConnection.connectionId }).from(schema.botConnection).where(eq(schema.botConnection.botId, a.bot.id))).map((r) => [r.connectorId, r.connectionId]))
  return cap.connections.filter((c) => c.reason !== 'blocked').map((c) => ({
    connectorId: c.connectorId, kind: c.kind, label: c.label, current: bound.get(c.connectorId) ?? null, effectiveText: REASON_TEXT[c.reason],
    options: [
      ...((c.connectorOwner === null || c.connectorOwner === ctx.user.id) && !companyOnly.has(c.appKey) ? mine.filter((m) => m.connectorId === c.connectorId) : [])
        .map((m) => ({ connectionId: m.id, kind: 'mine' as const, account: m.accountLabel, permissions: null, scopeText: null })),
      ...(c.connectorOwner === null ? open.filter((s) => s.connectorId === c.connectorId) : [])
        .map((s) => ({ connectionId: s.id, kind: 'company' as const, account: s.accountLabel, permissions: [...s.permissions] as Perm[], scopeText: scope.get(s.id) ?? '' })),
    ],
  }))
}

export async function setBotConns(ctx: Ctx, input: { botId: string; picks: Array<{ connectorId: string; connectionId: string | null }> }) {
  const a = await botOf(ctx, input.botId)
  needControl(a, 'gán kết nối')
  await ctx.deps.systemDb.transaction(async (tx) => {
    for (const p of input.picks) {
      if (p.connectionId === null) await clearBotConnection(tx, { botId: a.bot.id, connectorId: p.connectorId })
      else {
        await assertAssignable(tx, ctx, a.bot, p.connectorId, p.connectionId)
        await setBotConnection(tx, { botId: a.bot.id, connectorId: p.connectorId, connectionId: p.connectionId, setBy: ctx.user.id })
      }
    }
  })
  await versioned(ctx, a.bot.id)
  await ctx.deps.runtime.connectorsChanged({ orgId: ctx.orgId, botIds: [a.bot.id], only: true }).catch(log('làm mới kết nối'))
  return botConnsView(ctx, a.bot.id)
}

export async function setBotConnsOnly(ctx: Ctx, input: { botId: string; on: boolean }) {
  const a = await botOf(ctx, input.botId)
  needControl(a, 'đổi công tắc')
  await ctx.deps.systemDb.update(schema.bot).set({ connectorsOnlyAssigned: input.on }).where(eq(schema.bot.id, a.bot.id))
  await versioned(ctx, a.bot.id)
  await ctx.deps.runtime.connectorsChanged({ orgId: ctx.orgId, botIds: [a.bot.id], only: true }).catch(log('làm mới kết nối'))
  return botConnsView(ctx, a.bot.id)
}

// ===== Cài đặt → Skills: đề xuất lên công ty, skill công ty =====

/** Skill cá nhân của chính người gọi trong công ty đang dùng (chưa lưu trữ); khác thì NOT_FOUND (không lộ skill người khác). */
async function ownPersonalSkill(ctx: Ctx, id: string) {
  const [s] = await ctx.deps.systemDb.select().from(schema.skill).where(eq(schema.skill.id, id))
  if (!s || s.orgId !== ctx.orgId || s.archivedAt || s.ownerKind !== 'user' || s.ownerUserId !== ctx.user.id) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy skill' })
  return s
}

/** Người gọi còn là thành viên công ty (authed đã đọc member, đọc lại để chắc khi ghi bằng systemDb). */
async function stillMember(ctx: Ctx) {
  const [m] = await ctx.deps.systemDb.select({ id: schema.member.id }).from(schema.member).where(and(eq(schema.member.organizationId, ctx.orgId), eq(schema.member.userId, ctx.user.id)))
  if (!m) throw new ORPCError('FORBIDDEN', { message: 'Tài khoản không còn thuộc công ty này' })
}

export async function proposeSkill(ctx: Ctx, input: { id: string }) {
  await stillMember(ctx)
  const s = await ownPersonalSkill(ctx, input.id)
  try {
    await ctx.deps.systemDb.transaction((tx) => requestPromotion(tx, { skillId: s.id, userId: ctx.user.id }))
  } catch (e) {
    if (e instanceof PromotionError) throw new ORPCError(e.message === 'Skill này đang chờ duyệt' ? 'CONFLICT' : 'BAD_REQUEST', { message: e.message })
    throw e
  }
  return { ok: true as const }
}

export async function withdrawSkill(ctx: Ctx, input: { id: string }) {
  const s = await ownPersonalSkill(ctx, input.id)
  await ctx.deps.systemDb.transaction((tx) => withdrawPromotion(tx, { skillId: s.id, userId: ctx.user.id }))
  return { ok: true as const }
}

/** Đề xuất mới nhất của người gọi cho từng skill (chờ hay bị từ chối; đã duyệt thì null) và cờ bị tắt. */
export async function skillListExtras(ctx: Ctx, ids: string[]) {
  const sys = ctx.deps.systemDb
  const req = schema.skillPromotionRequest
  const rows = ids.length ? await sys.select().from(req).where(and(eq(req.orgId, ctx.orgId), eq(req.requestedBy, ctx.user.id), inArray(req.skillId, ids))).orderBy(desc(req.createdAt)) : []
  const latest = new Map<string, (typeof rows)[number]>()
  for (const r of rows) if (!latest.has(r.skillId)) latest.set(r.skillId, r)
  const names = await namesOf(sys, [...latest.values()].map((r) => r.decidedBy))
  const disabled = new Set(ids.length ? (await sys.select({ id: schema.skill.id, at: schema.skill.disabledAt }).from(schema.skill).where(inArray(schema.skill.id, ids))).filter((r) => r.at).map((r) => r.id) : [])
  const pluginNames = (await skillMeta(sys, ids))
  return (id: string) => {
    const r = latest.get(id)
    const promotion = r && r.status !== 'approved'
      ? { status: r.status, reason: r.reason, decidedByName: r.decidedBy ? names.get(r.decidedBy) ?? null : null, decidedAt: r.decidedAt, createdAt: r.createdAt }
      : null
    return { promotion, disabled: disabled.has(id), pluginName: pluginNames.get(id)?.pluginName ?? null }
  }
}

/** Skill công ty có hiệu lực với người gọi: đọc qua tenant (RLS lọc phạm vi), chữ phạm vi và tác giả đọc systemDb. */
export async function orgSkillList(ctx: Ctx) {
  const rows = await withTenant(ctx.deps.appDb, ctx.tenant, (tx) => tx.select({ id: schema.skill.id, name: schema.skill.name, description: schema.skill.description, mandatory: schema.skill.mandatory, updatedAt: schema.skill.updatedAt })
    .from(schema.skill).where(and(eq(schema.skill.ownerKind, 'org'), isNull(schema.skill.archivedAt))).orderBy(asc(schema.skill.name)))
  const meta = await skillMeta(ctx.deps.systemDb, rows.map((r) => r.id))
  return rows.map((r) => ({ ...r, scopeText: meta.get(r.id)?.scopeText ?? '', authorName: meta.get(r.id)?.authorName ?? null }))
}

export async function orgSkillGet(ctx: Ctx, input: { id: string }) {
  const s = await withTenant(ctx.deps.appDb, ctx.tenant, (tx) => readSkill(tx, ctx.deps.env.masterKey, { id: input.id }))
  if (s?.ownerKind !== 'org' || s.archivedAt) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy skill' })
  return { id: s.id, name: s.name, description: s.description, body: s.body }
}
