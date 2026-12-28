import { and, asc, eq, inArray, isNull } from 'drizzle-orm'
import { MODULE_KEYS, moduleSkills, type ModuleKey } from '@aris/contracts/modules'
import type { Db } from './client.ts'
import { KB_ONLY_KINDS } from './connections.ts'
import { bot, botConnection, connection, connectionDepartment, connectionSpace, connector, type ConnectorKind, department, memberDepartment, orgAppPolicy, type Perm, skill, skillBot, skillDepartment, skillSpace, space, spaceMember } from './schema/app.ts'
import { member } from './schema/auth.ts'
import { botModules } from './modules.ts'
import type { SkillSource } from './skills.ts'
import type { Tx } from './tenant.ts'

type Q = Db | Tx
export type ScopeMatch = { kind: 'all' } | { kind: 'department'; id: string; name: string } | { kind: 'space'; id: string; name: string }
export type SkillReason = 'mandatory' | 'assigned' | 'org' | 'own' | 'builtin'
export interface CapSkill {
  id: string; name: string; description: string
  source: SkillSource | 'builtin'; ownerKind: 'user' | 'org' | 'builtin'; ownerUserId: string | null
  reason: SkillReason
  /** Vì sao skill công ty khớp bot; null với skill cá nhân, có sẵn. */
  match: ScopeMatch | null
  /** Có hàng skill_bot: ai gán (null: bot tự gán hoặc gán trước 5D), lúc nào. */
  assigned: { by: string | null; at: Date } | null
}
export type ConnReason = 'assigned' | 'person' | 'company' | 'open' | 'blocked' | 'none'
export interface CapConnection {
  connectorId: string; appKey: string; kind: ConnectorKind; label: string
  /** Chủ nguồn MCP riêng; null: nguồn của công ty. */
  connectorOwner: string | null
  reason: ConnReason
  connectionId: string | null; connectionOwner: string | null; status: 'ok' | 'needs_reauth' | 'revoked' | null; account: string
  /** Quyền của kết nối dùng chung của công ty (kể cả khi được gán); null: không giới hạn (kết nối riêng của chủ bot được gán, của người đang nhắn). */
  permissions: Perm[] | null
  match: ScopeMatch | null
  /** reason 'none': người đang nhắn tự nối được để bot dùng. */
  connectable: boolean
}
export interface BotCapabilities {
  botId: string; orgId: string; spaceId: string; ownerId: string
  /** Công tắc đang có hiệu lực (skill: chỉ khi đã gán ít nhất một skill). */
  skillsOnlyAssigned: boolean; connectorsOnlyAssigned: boolean
  skills: CapSkill[]
  /** Skill dùng chung đang ẩn vì công tắc bật. */
  hiddenSkills: CapSkill[]
  connections: CapConnection[]
  /** Lớp Module: module bot đang có (công ty bật, bot được gán), theo thứ tự MODULE_KEYS. */
  modules: ModuleKey[]
}

export function appKeyOf(c: { id: string; kind: ConnectorKind; composioApp: string | null }): string {
  if (c.kind === 'composio_app') return `composio:${c.composioApp ?? c.id}`
  if (c.kind === 'mcp') return `mcp:${c.id}`
  // Nguồn API: mỗi nguồn một khoá (org_app_policy chưa áp cho nguồn API, E4).
  if (c.kind === 'openapi' || c.kind === 'graphql') return `api:${c.id}`
  return c.kind
}

export async function appPolicyOf(db: Q, orgId: string, appKey: string): Promise<typeof orgAppPolicy.$inferSelect | null> {
  const [p] = await db.select().from(orgAppPolicy).where(and(eq(orgAppPolicy.orgId, orgId), eq(orgAppPolicy.appKey, appKey)))
  return p ?? null
}

interface BotCtx {
  id: string; orgId: string; spaceId: string; spaceName: string; ownerId: string
  ownerInOrg: boolean; ownerInSpace: boolean; depts: Array<{ id: string; name: string }>
  skillsOnly: boolean; connectorsOnly: boolean
}

async function botCtx(db: Q, botId: string): Promise<BotCtx | null> {
  const [b] = await db.select({ id: bot.id, orgId: bot.orgId, spaceId: bot.spaceId, ownerId: bot.ownerId, deletedAt: bot.deletedAt, skillsOnly: bot.skillsOnlyAssigned, connectorsOnly: bot.connectorsOnlyAssigned, spaceName: space.name })
    .from(bot).innerJoin(space, eq(space.id, bot.spaceId)).where(eq(bot.id, botId))
  if (!b || b.deletedAt) return null
  const [inOrg] = await db.select({ u: member.userId }).from(member).where(and(eq(member.organizationId, b.orgId), eq(member.userId, b.ownerId)))
  const [inSpace] = await db.select({ u: spaceMember.userId }).from(spaceMember).where(and(eq(spaceMember.spaceId, b.spaceId), eq(spaceMember.userId, b.ownerId)))
  const depts = await db.select({ id: department.id, name: department.name }).from(memberDepartment).innerJoin(department, eq(department.id, memberDepartment.departmentId))
    .where(and(eq(memberDepartment.orgId, b.orgId), eq(memberDepartment.userId, b.ownerId))).orderBy(asc(department.name))
  return { id: b.id, orgId: b.orgId, spaceId: b.spaceId, spaceName: b.spaceName, ownerId: b.ownerId, ownerInOrg: !!inOrg, ownerInSpace: !!inSpace, depts, skillsOnly: b.skillsOnly, connectorsOnly: b.connectorsOnly }
}

/** Phạm vi công ty khớp bot: toàn công ty, chủ bot thuộc phòng ban được tích, hoặc space của bot được tích. */
function matchScope(b: BotCtx, all: boolean, spaceIds: string[], departmentIds: string[]): ScopeMatch | null {
  if (all) return { kind: 'all' }
  const d = b.depts.find((x) => departmentIds.includes(x.id))
  if (d) return { kind: 'department', id: d.id, name: d.name }
  return spaceIds.includes(b.spaceId) ? { kind: 'space', id: b.spaceId, name: b.spaceName } : null
}

const RANK: Record<SkillReason, number> = { mandatory: 0, assigned: 1, org: 2, own: 3, builtin: 4 }
/** Trùng tên: bắt buộc > gán > công ty > cá nhân > có sẵn. */
function byPrecedence(list: CapSkill[]): CapSkill[] {
  const out = new Map<string, CapSkill>()
  for (const s of [...list].sort((a, b) => RANK[a.reason] - RANK[b.reason])) if (!out.has(s.name)) out.set(s.name, s)
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name))
}

type SkillRow = { id: string; name: string; description: string; source: string; ownerKind: 'user' | 'org'; ownerUserId: string; allSpaces: boolean; mandatory: boolean }
const capOf = (r: SkillRow, reason: SkillReason, match: ScopeMatch | null): CapSkill => ({
  id: r.id, name: r.name, description: r.description || r.name, source: r.source as SkillSource, ownerKind: r.ownerKind, ownerUserId: r.ownerUserId, reason, match, assigned: null,
})

/** Các lớp skill (chưa áp công tắc): công ty khớp (bắt buộc hay không), cá nhân của chủ có hiệu lực ở space, mọi cá nhân của chủ, gán hợp lệ. */
/** Cấu hình thay cho dòng bot khi tính bộ hiệu lực (phiên chạy thử NC16: spec của nháp). Trường nào bỏ trống thì lấy của bot. */
export interface CapOverride { skillsOnly?: boolean; connectorsOnly?: boolean; skillIds?: string[]; connections?: Array<{ connectorId: string; connectionId: string }> }

async function skillLayers(db: Q, b: BotCtx, ov?: CapOverride) {
  const cols = { id: skill.id, name: skill.name, description: skill.description, source: skill.source, ownerKind: skill.ownerKind, ownerUserId: skill.ownerUserId, allSpaces: skill.allSpaces, mandatory: skill.mandatory }
  const live = and(eq(skill.orgId, b.orgId), isNull(skill.archivedAt), isNull(skill.disabledAt))
  const orgRows = await db.select(cols).from(skill).where(and(live, eq(skill.ownerKind, 'org')))
  const ids = orgRows.map((r) => r.id)
  const sp = ids.length ? await db.select({ skillId: skillSpace.skillId, spaceId: skillSpace.spaceId }).from(skillSpace).where(inArray(skillSpace.skillId, ids)) : []
  const dp = ids.length ? await db.select({ skillId: skillDepartment.skillId, departmentId: skillDepartment.departmentId }).from(skillDepartment).where(inArray(skillDepartment.skillId, ids)) : []
  const org: CapSkill[] = []
  for (const r of orgRows) {
    const m = matchScope(b, r.allSpaces, sp.filter((x) => x.skillId === r.id).map((x) => x.spaceId), dp.filter((x) => x.skillId === r.id).map((x) => x.departmentId))
    if (m) org.push(capOf(r, r.mandatory ? 'mandatory' : 'org', m))
  }
  // Skill cá nhân chỉ khi chủ bot còn trong công ty và trong space của bot (quy tắc 5C).
  const ownRows = b.ownerInOrg && b.ownerInSpace ? await db.select(cols).from(skill).where(and(live, eq(skill.ownerKind, 'user'), eq(skill.ownerUserId, b.ownerId))) : []
  const here = new Set(ownRows.length ? (await db.select({ id: skillSpace.skillId }).from(skillSpace).where(and(eq(skillSpace.spaceId, b.spaceId), inArray(skillSpace.skillId, ownRows.map((r) => r.id))))).map((r) => r.id) : [])
  const ownAll = ownRows.map((r) => capOf(r, 'own', null))
  const own = ownAll.filter((s, i) => ownRows[i]!.allSpaces || here.has(s.id))
  // Gán hợp lệ: skill công ty khớp phạm vi hoặc skill cá nhân của chủ bot (không cần phạm vi space).
  const pool = new Map([...org, ...ownAll].map((s) => [s.id, s]))
  const rows = ov?.skillIds ? ov.skillIds.map((skillId) => ({ skillId, by: null as string | null, at: new Date() }))
    : await db.select({ skillId: skillBot.skillId, by: skillBot.assignedBy, at: skillBot.createdAt }).from(skillBot).where(eq(skillBot.botId, b.id))
  const assigned = rows.flatMap((r): CapSkill[] => {
    const s = pool.get(r.skillId)
    return s ? [{ ...s, reason: s.reason === 'mandatory' ? 'mandatory' : 'assigned', assigned: { by: r.by, at: r.at } }] : []
  })
  return { org, own, ownAll, assigned }
}

async function connectionLayer(db: Q, b: BotCtx, rawPersonId: string | null, ov?: CapOverride): Promise<CapConnection[]> {
  const connectors = await db.select().from(connector).where(and(eq(connector.orgId, b.orgId), isNull(connector.archivedAt))).orderBy(asc(connector.createdAt), asc(connector.id))
  const policies = new Map((await db.select().from(orgAppPolicy).where(eq(orgAppPolicy.orgId, b.orgId))).map((r) => [r.appKey, r]))
  const roles = new Map((await db.select({ u: member.userId, role: member.role }).from(member).where(eq(member.organizationId, b.orgId))).map((r) => [r.u, r.role]))
  // Người đang nhắn không còn trong công ty thì coi như không lần ra người (không dùng kết nối riêng, không tự nối).
  const personId = rawPersonId && roles.has(rawPersonId) ? rawPersonId : null
  type Conn = typeof connection.$inferSelect
  // Dùng được: chưa bị quản trị tắt, chưa thu hồi, chủ kết nối còn trong công ty.
  const usable = (c: Conn | undefined): c is Conn => !!c && !c.disabledAt && c.status !== 'revoked' && roles.has(c.userId)
  const bound = ov?.connections
    ? (ov.connections.length ? await db.select().from(connection).where(and(eq(connection.orgId, b.orgId), inArray(connection.id, ov.connections.map((c) => c.connectionId)))) : [])
      .flatMap((conn) => ov.connections!.filter((c) => c.connectionId === conn.id).map((c) => ({ connectorId: c.connectorId, conn })))
    : await db.select({ connectorId: botConnection.connectorId, conn: connection }).from(botConnection).innerJoin(connection, eq(connection.id, botConnection.connectionId)).where(eq(botConnection.botId, b.id))
  const personConns = personId ? await db.select().from(connection).where(and(eq(connection.orgId, b.orgId), eq(connection.userId, personId))) : []
  const personAdmin = !!personId && ['owner', 'admin'].includes(roles.get(personId) ?? '')
  const shared = await db.select().from(connection).where(and(eq(connection.orgId, b.orgId), eq(connection.shared, true))).orderBy(asc(connection.createdAt), asc(connection.id))
  const sIds = shared.map((s) => s.id)
  const cs = sIds.length ? await db.select().from(connectionSpace).where(inArray(connectionSpace.connectionId, sIds)) : []
  const cd = sIds.length ? await db.select().from(connectionDepartment).where(inArray(connectionDepartment.connectionId, sIds)) : []
  const matchOf = (s: Conn) => matchScope(b, s.connectionAll, cs.filter((x) => x.connectionId === s.id).map((x) => x.spaceId), cd.filter((x) => x.connectionId === s.id).map((x) => x.departmentId))
  const out: CapConnection[] = []
  for (const c of connectors) {
    // Loại chỉ Kho dùng (Drive): bot không có, kể cả qua kết nối của người nhắn hay kết nối chung.
    if (KB_ONLY_KINDS.has(c.kind)) continue
    // Nguồn MCP riêng của thành viên khác: bot không với tới, không liệt kê.
    if (c.ownerUserId && c.ownerUserId !== b.ownerId && c.ownerUserId !== personId) continue
    // Nguồn của công ty có phạm vi (5E: nguồn API, MCP từ plugin của công ty): ngoài phạm vi thì bot không có nguồn này.
    if (!c.ownerUserId && c.scope && !matchScope(b, c.scope.all, c.scope.spaceIds, c.scope.departmentIds)) continue
    const appKey = appKeyOf(c), pol = policies.get(appKey)
    const base = { connectorId: c.id, appKey, kind: c.kind, label: c.label, connectorOwner: c.ownerUserId }
    const empty = { connectionId: null, connectionOwner: null, status: null, account: '', permissions: null, match: null, connectable: false }
    const take = (reason: ConnReason, k: Conn, permissions: Perm[] | null = null, match: ScopeMatch | null = null): CapConnection =>
      ({ ...base, reason, connectionId: k.id, connectionOwner: k.userId, status: k.status, account: k.accountLabel, permissions, match, connectable: false })
    // 1. App bị chặn: bot không có app.
    if (pol?.blocked) { out.push({ ...base, ...empty, reason: 'blocked' }); continue }
    // Nguồn API không cần đăng nhập (E1): dùng ngay, không có kết nối. Không gán được (bot_connection cần kết nối),
    // nên khi bật "Chỉ dùng kết nối được gán" thì bot không có nguồn này.
    if ((c.kind === 'openapi' || c.kind === 'graphql') && c.spec?.auth?.type === 'none') {
      if (!b.connectorsOnly) out.push({ ...base, ...empty, reason: 'open', status: 'ok' })
      continue
    }
    // 2. Kết nối được gán còn dùng được: kết nối dùng chung của công ty còn khớp phạm vi (giữ quyền của nó),
    //    hoặc kết nối riêng của chủ bot (không giới hạn quyền; không áp cho app company_only). Gán khác thì bỏ qua.
    const asg = bound.find((x) => x.connectorId === c.id)?.conn
    if (usable(asg) && asg.connectorId === c.id && asg.orgId === b.orgId) {
      if (asg.shared) {
        const m = c.ownerUserId ? null : matchOf(asg)
        if (m) { out.push(take('assigned', asg, [...asg.permissions], m)); continue }
      } else if (asg.userId === b.ownerId && !pol?.companyOnly && (!c.ownerUserId || c.ownerUserId === b.ownerId)) {
        out.push(take('assigned', asg)); continue
      }
    }
    if (!b.connectorsOnly) {
      // 3. Kết nối của người đang nhắn (không áp cho chat nhóm, app company_only; nguồn MCP riêng chỉ chủ nguồn).
      // Kết nối đã thu hồi vẫn chọn để runtime mời nối lại, trừ khi chính sách không cho thành viên tự kết nối.
      const reconnectOk = !pol?.noMemberConnect || personAdmin
      const mine = personId && !pol?.companyOnly && (!c.ownerUserId || c.ownerUserId === personId) ? personConns.find((x) => x.connectorId === c.id) : undefined
      if (mine && !mine.disabledAt && (mine.status !== 'revoked' || reconnectOk)) { out.push(take('person', mine)); continue }
      // 4. Kết nối dùng chung của công ty khớp phạm vi; nhiều cái khớp lấy cái tạo sớm nhất.
      if (!c.ownerUserId) {
        const hit = shared.filter((s) => s.connectorId === c.id && usable(s)).map((s) => ({ s, m: matchOf(s) })).find((x) => x.m)
        if (hit) { out.push(take('company', hit.s, [...hit.s.permissions], hit.m)); continue }
      }
    }
    // 5. Không có gì. Nối được khi công tắc tắt, app không company_only, có người, đúng chủ nguồn riêng, chính sách cho tự kết nối.
    const connectable = !b.connectorsOnly && !pol?.companyOnly && !!personId && (!c.ownerUserId || c.ownerUserId === personId) && (!pol?.noMemberConnect || personAdmin)
    out.push({ ...base, ...empty, reason: 'none', connectable })
  }
  return out
}

/** Bộ hiệu lực của bot, đọc thẳng DB mỗi lần gọi (không lưu sẵn). personId null: chat nhóm hoặc không lần ra người. */
export async function resolveBotCapabilities(db: Q, p: { botId: string; personId: string | null; builtins?: ReadonlyArray<{ name: string; description: string }>; /** NC16: phiên chạy thử dùng spec của nháp thay cho cấu hình của bot. */ override?: CapOverride }): Promise<BotCapabilities | null> {
  const b = await botCtx(db, p.botId)
  if (!b) return null
  if (p.override) { b.skillsOnly = p.override.skillsOnly ?? b.skillsOnly; b.connectorsOnly = p.override.connectorsOnly ?? b.connectorsOnly }
  const { org, own, assigned } = await skillLayers(db, b, p.override)
  const mandatory = org.filter((s) => s.reason === 'mandatory')
  const chung = [...org.filter((s) => s.reason === 'org'), ...own]
  const only = assigned.length > 0 && b.skillsOnly
  const mods = await botModules(db, b.id)
  const owner = moduleSkills()
  const builtins: CapSkill[] = (p.builtins ?? []).filter((x) => { const m = owner.get(x.name); return !m || mods.has(m) }).map((x) => ({ id: `builtin:${x.name}`, name: x.name, description: x.description, source: 'builtin', ownerKind: 'builtin', ownerUserId: null, reason: 'builtin', match: null, assigned: null }))
  const asg = new Map(assigned.map((s) => [s.id, s.assigned]))
  const skills = byPrecedence([...mandatory, ...assigned, ...(only ? [] : chung), ...builtins]).map((s) => (asg.has(s.id) ? { ...s, assigned: asg.get(s.id)! } : s))
  const taken = new Set(skills.map((s) => s.name))
  const hiddenSkills = only ? byPrecedence(chung).filter((s) => !taken.has(s.name)) : []
  return {
    botId: b.id, orgId: b.orgId, spaceId: b.spaceId, ownerId: b.ownerId,
    skillsOnlyAssigned: only, connectorsOnlyAssigned: b.connectorsOnly,
    skills, hiddenSkills, connections: await connectionLayer(db, b, p.personId, p.override),
    modules: MODULE_KEYS.filter((k) => mods.has(k)),
  }
}

/**
 * NC24: nguồn và kết nối một người dùng được trong một space, không gắn bot (bước Gọi kết nối của workflow). Cùng quy tắc với bot
 * (connectionLayer), người chạy đóng vai chủ: phòng ban của họ, không công tắc "chỉ kết nối được gán".
 * `via` shared: chỉ xét đúng kết nối đó (reason 'assigned' khi dùng chung còn khớp phạm vi space). Không có `via`: kết nối riêng của người ('person').
 * null: người đó không còn trong công ty hay space.
 */
export async function resolveSpaceConnections(db: Q, p: { orgId: string; spaceId: string; userId: string; shared?: { connectorId: string; connectionId: string } }): Promise<CapConnection[] | null> {
  const [sp] = await db.select({ name: space.name, orgId: space.orgId }).from(space).where(eq(space.id, p.spaceId))
  if (!sp || sp.orgId !== p.orgId) return null
  const [inOrg] = await db.select({ u: member.userId }).from(member).where(and(eq(member.organizationId, p.orgId), eq(member.userId, p.userId)))
  const [inSpace] = await db.select({ u: spaceMember.userId }).from(spaceMember).where(and(eq(spaceMember.spaceId, p.spaceId), eq(spaceMember.userId, p.userId)))
  if (!inOrg || !inSpace) return null
  const depts = await db.select({ id: department.id, name: department.name }).from(memberDepartment).innerJoin(department, eq(department.id, memberDepartment.departmentId))
    .where(and(eq(memberDepartment.orgId, p.orgId), eq(memberDepartment.userId, p.userId))).orderBy(asc(department.name))
  const b: BotCtx = { id: '', orgId: p.orgId, spaceId: p.spaceId, spaceName: sp.name, ownerId: p.userId, ownerInOrg: true, ownerInSpace: true, depts, skillsOnly: false, connectorsOnly: false }
  return connectionLayer(db, b, p.userId, { connections: p.shared ? [p.shared] : [] })
}

export type SpaceVia = { kind: 'mine' } | { kind: 'shared'; connectionId: string }
export type PickResult = { ok: true; cap: CapConnection } | { ok: false; code: 'CONNECTOR_MISSING' | 'CONNECTOR_DENIED'; message: string }

/**
 * Kết nối mà người dùng được dùng cho một nguồn trong space (NC24, không gắn bot). `mine`: kết nối riêng của chính họ. `shared`: kết nối dùng chung đúng id,
 * còn khớp phạm vi space; id của người khác hay ngoài phạm vi bị từ chối. Nguồn API không cần đăng nhập trả cap reason 'open' (connectionId null).
 */
export async function pickSpaceConnection(db: Q, p: { orgId: string; spaceId: string; userId: string; connectorId: string; via: SpaceVia }): Promise<PickResult> {
  const no = (code: 'CONNECTOR_MISSING' | 'CONNECTOR_DENIED', message: string): PickResult => ({ ok: false, code, message })
  const caps = await resolveSpaceConnections(db, { orgId: p.orgId, spaceId: p.spaceId, userId: p.userId, ...(p.via.kind === 'shared' ? { shared: { connectorId: p.connectorId, connectionId: p.via.connectionId } } : {}) })
  if (!caps) return no('CONNECTOR_DENIED', 'Người chạy không còn trong space này')
  const c = caps.find((x) => x.connectorId === p.connectorId)
  if (!c) return no('CONNECTOR_MISSING', 'Nguồn không còn hoặc không dùng được trong space này')
  if (c.reason === 'blocked') return no('CONNECTOR_DENIED', `Công ty đã chặn ${c.label}`)
  if (c.reason === 'open') return { ok: true, cap: c }
  if (p.via.kind === 'mine') {
    if (c.reason !== 'person') return no('CONNECTOR_MISSING', `Anh/chị chưa nối ${c.label}`)
    if (c.status !== 'ok') return no('CONNECTOR_MISSING', `Cần nối lại ${c.label}`)
    return { ok: true, cap: c }
  }
  if (c.reason === 'assigned' && c.connectionId === p.via.connectionId && c.permissions !== null) {
    if (c.status !== 'ok') return no('CONNECTOR_MISSING', `Kết nối dùng chung ${c.label} cần nối lại`)
    return { ok: true, cap: c }
  }
  // Không dùng được: kết nối tắt hay thu hồi là thiếu; không thuộc về người này hay ngoài phạm vi là từ chối.
  const [row] = await db.select({ shared: connection.shared, disabledAt: connection.disabledAt, status: connection.status }).from(connection)
    .where(and(eq(connection.id, p.via.connectionId), eq(connection.orgId, p.orgId), eq(connection.connectorId, p.connectorId)))
  if (row?.shared && (row.disabledAt || row.status === 'revoked')) return no('CONNECTOR_MISSING', `Kết nối dùng chung ${c.label} đã tắt hoặc bị thu hồi`)
  return no('CONNECTOR_DENIED', 'Kết nối này không mở cho space hiện tại')
}

/** Kho để chọn ở bảng Gán skill: skill công ty khớp bot (không gồm bắt buộc) và mọi skill cá nhân của chủ bot. */
export async function skillChoicesForBot(db: Q, botId: string): Promise<{ org: CapSkill[]; own: CapSkill[] } | null> {
  const b = await botCtx(db, botId)
  if (!b) return null
  const { org, ownAll } = await skillLayers(db, b)
  return { org: org.filter((s) => s.reason === 'org'), own: ownAll }
}

/** Kết nối dùng chung có mở cho bot không (để gán). */
export async function sharedConnectionMatch(db: Q, p: { connectionId: string; botId: string }): Promise<ScopeMatch | null> {
  const b = await botCtx(db, p.botId)
  const [c] = await db.select().from(connection).where(eq(connection.id, p.connectionId))
  if (!b || !c?.shared || c.orgId !== b.orgId) return null
  const sp = (await db.select({ id: connectionSpace.spaceId }).from(connectionSpace).where(eq(connectionSpace.connectionId, c.id))).map((r) => r.id)
  const dp = (await db.select({ id: connectionDepartment.departmentId }).from(connectionDepartment).where(eq(connectionDepartment.connectionId, c.id))).map((r) => r.id)
  return matchScope(b, c.connectionAll, sp, dp)
}
