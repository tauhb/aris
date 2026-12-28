import { and, eq, inArray, isNull, ne, or } from 'drizzle-orm'
import { bot, botConnection, connector, installPromotionRequest as req, memberDepartment, pluginInstall, skill, type OrgScopeJson, type PluginManifest } from './schema/app.ts'
import { promoteSkill, type OrgScope } from './org-skills.ts'
import { SKILL_LIMITS } from './skills.ts'
import type { Tx } from './tenant.ts'

/** Lỗi đề xuất/duyệt plugin, nguồn: câu tiếng Việt đưa thẳng cho người dùng; `code` để API chọn mã lỗi (không so chuỗi). */
export type InstallPromotionCode = 'not_found' | 'pending' | 'invalid'
export class InstallPromotionError extends Error {
  constructor(message: string, readonly code: InstallPromotionCode = 'invalid') { super(message) }
}
const PROMOTABLE = new Set(['openapi', 'graphql', 'mcp'])
type Kind = 'plugin' | 'connector'

/** Chủ đồ đề xuất plugin hay nguồn (API, MCP) cá nhân của mình; mỗi đồ tối đa một đề xuất đang chờ. */
export async function requestInstallPromotion(tx: Tx, p: { orgId: string; targetKind: Kind; targetId: string; userId: string }): Promise<{ id: string }> {
  if (p.targetKind === 'plugin') {
    const [i] = await tx.select().from(pluginInstall).where(eq(pluginInstall.id, p.targetId)).for('update')
    if (!i || i.orgId !== p.orgId || i.archivedAt || i.ownerUserId !== p.userId) throw new InstallPromotionError('Không tìm thấy plugin này', 'not_found')
  } else {
    const [c] = await tx.select().from(connector).where(eq(connector.id, p.targetId)).for('update')
    if (!c || c.orgId !== p.orgId || c.archivedAt || c.ownerUserId !== p.userId || !PROMOTABLE.has(c.kind)) throw new InstallPromotionError('Không tìm thấy nguồn này', 'not_found')
    if (c.installId) throw new InstallPromotionError('Nguồn này thuộc plugin; đề xuất cả plugin')
  }
  const [pending] = await tx.select({ id: req.id }).from(req).where(and(eq(req.targetKind, p.targetKind), eq(req.targetId, p.targetId), eq(req.status, 'pending')))
  if (pending) throw new InstallPromotionError('Đồ này đang chờ duyệt', 'pending')
  const [r] = await tx.insert(req).values({ orgId: p.orgId, targetKind: p.targetKind, targetId: p.targetId, requestedBy: p.userId }).returning({ id: req.id })
  return { id: r!.id }
}

export async function withdrawInstallPromotion(tx: Tx, p: { targetKind: Kind; targetId: string; userId: string }): Promise<boolean> {
  const gone = await tx.delete(req).where(and(eq(req.targetKind, p.targetKind), eq(req.targetId, p.targetId), eq(req.requestedBy, p.userId), eq(req.status, 'pending'))).returning({ id: req.id })
  return gone.length > 0
}

/**
 * Gỡ gán dùng chung (bot_connection) của bot ngoài phạm vi khỏi các nguồn công ty, như outOfScopeBots của skill:
 * bot ngoài phạm vi khi space của bot không trong phạm vi và chủ bot không thuộc phòng ban nào của phạm vi. Trả id bot bị gỡ.
 */
export async function dropOutOfScopeBotConnections(tx: Tx, p: { connectorIds: string[]; orgId: string; scope: OrgScopeJson }): Promise<string[]> {
  if (p.scope.all || !p.connectorIds.length) return []
  const rows = await tx.select({ botId: botConnection.botId, connectorId: botConnection.connectorId, spaceId: bot.spaceId, ownerId: bot.ownerId })
    .from(botConnection).innerJoin(bot, eq(bot.id, botConnection.botId)).where(inArray(botConnection.connectorId, p.connectorIds))
  const inDept = new Set(rows.length && p.scope.departmentIds.length
    ? (await tx.select({ u: memberDepartment.userId }).from(memberDepartment).where(and(eq(memberDepartment.orgId, p.orgId), inArray(memberDepartment.departmentId, p.scope.departmentIds)))).map((r) => r.u)
    : [])
  const out = rows.filter((r) => !p.scope.spaceIds.includes(r.spaceId) && !inDept.has(r.ownerId))
  for (const r of out) await tx.delete(botConnection).where(and(eq(botConnection.botId, r.botId), eq(botConnection.connectorId, r.connectorId)))
  return [...new Set(out.map((r) => r.botId))].sort()
}

/** Đường dẫn tệp mô tả bỏ query và thông tin đăng nhập: duyệt lên công ty thì quản trị không thấy token người đề xuất dán trong URL. */
export function stripSecretUrl(raw: string | null): string | null {
  if (!raw) return raw
  try { const u = new URL(raw); u.username = ''; u.password = ''; u.search = ''; u.hash = ''; return u.toString() } catch { return null }
}

/** `<plugin>-<tên>` (cắt 64), còn trùng thì `-2`, `-3`… (R12). */
function orgName(taken: Set<string>, plugin: string, name: string): string {
  const base = `${plugin}-${name}`.slice(0, SKILL_LIMITS.name).replace(/-+$/, '')
  let out = base
  for (let i = 2; taken.has(out); i++) out = `${base.slice(0, SKILL_LIMITS.name - String(i).length - 1).replace(/-+$/, '')}-${i}`
  return out
}

/**
 * Duyệt trong MỘT giao dịch (người gọi mở): plugin → mọi skill của bản cài thành skill công ty (promoteSkill mã hoá lại thân và bản cũ bằng khoá công ty,
 * đặt phạm vi, gỡ gán bot ngoài phạm vi), trùng tên skill công ty thì đổi tên trước; nguồn của bản cài và bản cài thành của công ty kèm phạm vi.
 * Nguồn (API, MCP) → owner null kèm phạm vi. Kết nối cá nhân của người đề xuất giữ nguyên là của họ.
 */
export async function approveInstallPromotion(tx: Tx, master: Buffer, p: { requestId: string; orgId: string; scope: OrgScope; decidedBy: string }) {
  const [r] = await tx.select().from(req).where(eq(req.id, p.requestId)).for('update')
  if (!r || r.orgId !== p.orgId || r.status !== 'pending') throw new InstallPromotionError('Đề xuất không còn chờ duyệt')
  const scope: OrgScopeJson = { all: p.scope.all, spaceIds: [...p.scope.spaceIds], departmentIds: [...p.scope.departmentIds] }
  const skillIds: string[] = [], connectorIds: string[] = [], renamed: Array<{ from: string; to: string }> = []
  const botIds = new Set<string>()
  let targetName = ''
  if (r.targetKind === 'plugin') {
    const [i] = await tx.select().from(pluginInstall).where(eq(pluginInstall.id, r.targetId)).for('update')
    if (!i || i.orgId !== p.orgId || i.archivedAt || i.ownerUserId !== r.requestedBy) throw new InstallPromotionError('Plugin không còn là đồ cá nhân của người đề xuất')
    targetName = i.name
    // Tên mới phải tránh cả skill công ty lẫn skill cá nhân khác của người đề xuất (lúc đổi tên skill vẫn còn là cá nhân).
    const live = await tx.select({ name: skill.name }).from(skill).where(and(eq(skill.orgId, p.orgId), isNull(skill.archivedAt),
      or(eq(skill.ownerKind, 'org'), and(eq(skill.ownerKind, 'user'), eq(skill.ownerUserId, r.requestedBy), or(isNull(skill.installId), ne(skill.installId, i.id))))))
    const orgTaken = new Set((await tx.select({ name: skill.name }).from(skill).where(and(eq(skill.orgId, p.orgId), eq(skill.ownerKind, 'org'), isNull(skill.archivedAt)))).map((x) => x.name))
    const avoid = new Set(live.map((x) => x.name))
    const rows = await tx.select().from(skill).where(and(eq(skill.installId, i.id), isNull(skill.archivedAt))).orderBy(skill.name).for('update')
    for (const s of rows) avoid.add(s.name)
    const names = new Map<string, string>()
    for (const s of rows) {
      let name = s.name
      if (orgTaken.has(name)) {
        name = orgName(new Set([...avoid, ...orgTaken]), i.name, s.name)
        await tx.update(skill).set({ name }).where(eq(skill.id, s.id))
        renamed.push({ from: s.name, to: name }); names.set(s.name, name)
      }
      orgTaken.add(name)
      const out = await promoteSkill(tx, master, { skillId: s.id, orgId: p.orgId, scope: p.scope, mandatory: false, decidedBy: p.decidedBy })
      for (const b of out.removedBotIds) botIds.add(b)
      skillIds.push(s.id)
    }
    const manifest: PluginManifest = { ...i.manifest, taken: i.manifest.taken.map((t) => (t.type === 'skill' && names.has(t.name) ? { ...t, renamedFrom: t.renamedFrom ?? t.name, name: names.get(t.name)! } : t)) }
    await tx.update(pluginInstall).set({ ownerUserId: null, scope, manifest, updatedAt: new Date() }).where(eq(pluginInstall.id, i.id))
    connectorIds.push(...(await tx.update(connector).set({ ownerUserId: null, scope }).where(and(eq(connector.installId, i.id), isNull(connector.archivedAt))).returning({ id: connector.id })).map((x) => x.id))
  } else {
    const [c] = await tx.select().from(connector).where(eq(connector.id, r.targetId)).for('update')
    if (!c || c.orgId !== p.orgId || c.archivedAt || c.ownerUserId !== r.requestedBy || c.installId || !PROMOTABLE.has(c.kind)) throw new InstallPromotionError('Nguồn không còn là đồ cá nhân của người đề xuất')
    targetName = c.label
    await tx.update(connector).set({ ownerUserId: null, scope, specSourceUrl: stripSecretUrl(c.specSourceUrl) }).where(eq(connector.id, c.id))
    connectorIds.push(c.id)
  }
  // Nguồn thành của công ty kèm phạm vi: bot ngoài phạm vi không còn dùng chung kết nối với nó.
  const unbound = await dropOutOfScopeBotConnections(tx, { connectorIds, orgId: p.orgId, scope })
  await tx.update(req).set({ status: 'approved', decidedBy: p.decidedBy, decidedAt: new Date() }).where(eq(req.id, r.id))
  return { targetKind: r.targetKind, targetId: r.targetId, requestedBy: r.requestedBy, name: targetName, skillIds, connectorIds, renamed, botIds: [...botIds].sort(), unboundBotIds: unbound }
}

export async function rejectInstallPromotion(tx: Tx, p: { requestId: string; orgId: string; reason: string; decidedBy: string }): Promise<{ targetKind: Kind; targetId: string; requestedBy: string; name: string }> {
  const reason = p.reason.trim()
  if (!reason) throw new InstallPromotionError('Cần lý do từ chối')
  const [r] = await tx.update(req).set({ status: 'rejected', reason, decidedBy: p.decidedBy, decidedAt: new Date() })
    .where(and(eq(req.id, p.requestId), eq(req.orgId, p.orgId), eq(req.status, 'pending'))).returning({ targetKind: req.targetKind, targetId: req.targetId, requestedBy: req.requestedBy })
  if (!r) throw new InstallPromotionError('Đề xuất không còn chờ duyệt')
  const [n] = r.targetKind === 'plugin'
    ? await tx.select({ name: pluginInstall.name }).from(pluginInstall).where(eq(pluginInstall.id, r.targetId))
    : await tx.select({ name: connector.label }).from(connector).where(eq(connector.id, r.targetId))
  return { ...r, name: n?.name ?? '' }
}
