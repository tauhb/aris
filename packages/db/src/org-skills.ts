import { and, eq, inArray, isNull } from 'drizzle-orm'
import { open, seal } from './crypto.ts'
import { bot, department, memberDepartment, skill, skillBot, skillDepartment, skillPromotionRequest as req, skillRevision, skillSpace, space } from './schema/app.ts'
import { keyOfSeat, seatOf, type Seat, SkillInputError, skillAad, skillRevAad } from './skills.ts'
import type { Tx } from './tenant.ts'

export interface OrgScope { all: boolean; spaceIds: string[]; departmentIds: string[] }
/** Lỗi đề xuất/duyệt: câu tiếng Việt đưa thẳng cho người dùng. */
export class PromotionError extends SkillInputError {}

/** Ghi phạm vi skill công ty (thay toàn bộ). Space, phòng ban phải thuộc công ty của skill. */
export async function setOrgSkillScope(tx: Tx, p: { id: string; scope: OrgScope }): Promise<void> {
  const [s] = await tx.select({ orgId: skill.orgId, ownerKind: skill.ownerKind }).from(skill).where(eq(skill.id, p.id))
  if (s?.ownerKind !== 'org') throw new Error('không tìm thấy skill công ty')
  const spaceIds = [...new Set(p.scope.spaceIds)], departmentIds = [...new Set(p.scope.departmentIds)]
  if (!p.scope.all && !spaceIds.length && !departmentIds.length) throw new SkillInputError('Chọn Toàn công ty hoặc ít nhất một phòng ban hay space')
  const okS = spaceIds.length ? (await tx.select({ id: space.id }).from(space).where(and(eq(space.orgId, s.orgId), inArray(space.id, spaceIds)))).length : 0
  const okD = departmentIds.length ? (await tx.select({ id: department.id }).from(department).where(and(eq(department.orgId, s.orgId), inArray(department.id, departmentIds)))).length : 0
  if (okS !== spaceIds.length || okD !== departmentIds.length) throw new SkillInputError('Phòng ban hay space không thuộc công ty')
  await tx.update(skill).set({ allSpaces: p.scope.all, updatedAt: new Date() }).where(eq(skill.id, p.id))
  await tx.delete(skillSpace).where(eq(skillSpace.skillId, p.id))
  await tx.delete(skillDepartment).where(eq(skillDepartment.skillId, p.id))
  if (spaceIds.length) await tx.insert(skillSpace).values(spaceIds.map((spaceId) => ({ skillId: p.id, spaceId, orgId: s.orgId })))
  if (departmentIds.length) await tx.insert(skillDepartment).values(departmentIds.map((departmentId) => ({ skillId: p.id, departmentId, orgId: s.orgId })))
}

export async function orgScopeOf(tx: Tx, id: string): Promise<OrgScope> {
  const [s] = await tx.select({ all: skill.allSpaces }).from(skill).where(eq(skill.id, id))
  const spaceIds = (await tx.select({ id: skillSpace.spaceId }).from(skillSpace).where(eq(skillSpace.skillId, id))).map((r) => r.id).sort()
  const departmentIds = (await tx.select({ id: skillDepartment.departmentId }).from(skillDepartment).where(eq(skillDepartment.skillId, id))).map((r) => r.id).sort()
  return { all: !!s?.all, spaceIds, departmentIds }
}

/** Bot đang được gán skill mà nằm ngoài phạm vi (space của bot không được tích, chủ bot không thuộc phòng ban được tích). */
export async function outOfScopeBots(tx: Tx, p: { skillId: string; orgId: string; scope: OrgScope }): Promise<string[]> {
  if (p.scope.all) return []
  const rows = await tx.select({ botId: skillBot.botId, spaceId: bot.spaceId, ownerId: bot.ownerId }).from(skillBot).innerJoin(bot, eq(bot.id, skillBot.botId)).where(eq(skillBot.skillId, p.skillId))
  const inDept = new Set(rows.length && p.scope.departmentIds.length
    ? (await tx.select({ u: memberDepartment.userId }).from(memberDepartment).where(and(eq(memberDepartment.orgId, p.orgId), inArray(memberDepartment.departmentId, p.scope.departmentIds)))).map((r) => r.u)
    : [])
  return rows.filter((r) => !p.scope.spaceIds.includes(r.spaceId) && !inDept.has(r.ownerId)).map((r) => r.botId).sort()
}

/**
 * Đưa skill cá nhân lên công ty trong MỘT giao dịch (người gọi mở giao dịch): đổi owner_kind, mã hoá lại thân và mọi bản cũ
 * bằng khoá công ty, thay phạm vi cá nhân bằng phạm vi công ty, gỡ skill_bot của bot ngoài phạm vi, đóng đề xuất đang chờ.
 * owner_user_id giữ người đề xuất làm tác giả. Từ đây chỉ quản trị sửa (đường cá nhân lọc owner_kind = 'user').
 */
export async function promoteSkill(tx: Tx, master: Buffer, p: { skillId: string; orgId: string; scope: OrgScope; mandatory: boolean; decidedBy: string; requestId?: string | null }): Promise<{ removedBotIds: string[]; requestedBy: string | null }> {
  const [s] = await tx.select().from(skill).where(eq(skill.id, p.skillId)).for('update')
  if (!s || s.orgId !== p.orgId || s.archivedAt || s.ownerKind !== 'user') throw new PromotionError('Không tìm thấy skill cá nhân này')
  let requestedBy: string | null = null
  if (p.requestId) {
    const [r] = await tx.select().from(req).where(eq(req.id, p.requestId)).for('update')
    if (!r || r.skillId !== s.id || r.orgId !== p.orgId || r.status !== 'pending') throw new PromotionError('Đề xuất không còn chờ duyệt')
    requestedBy = r.requestedBy
  }
  const [clash] = await tx.select({ id: skill.id }).from(skill).where(and(eq(skill.orgId, s.orgId), eq(skill.ownerKind, 'org'), eq(skill.name, s.name), isNull(skill.archivedAt)))
  if (clash) throw new PromotionError(`Công ty đã có skill tên "${s.name}"`)
  const from = seatOf(s), to: Seat = { kind: 'org', orgId: s.orgId }
  const oldKey = await keyOfSeat(tx, master, from), newKey = await keyOfSeat(tx, master, to)
  const body = open(oldKey, s.body, skillAad(s.id, from))
  const revs = await tx.select().from(skillRevision).where(eq(skillRevision.skillId, s.id))
  await tx.update(skill).set({ ownerKind: 'org', spaceId: null, body: seal(newKey, body, skillAad(s.id, to)), mandatory: p.mandatory, updatedAt: new Date() }).where(eq(skill.id, s.id))
  for (const r of revs) {
    const plain = open(oldKey, r.body, skillRevAad(s.id, r.revision, from))
    await tx.update(skillRevision).set({ body: seal(newKey, plain, skillRevAad(s.id, r.revision, to)) }).where(and(eq(skillRevision.skillId, s.id), eq(skillRevision.revision, r.revision)))
  }
  await setOrgSkillScope(tx, { id: s.id, scope: p.scope })
  const removedBotIds = await outOfScopeBots(tx, { skillId: s.id, orgId: s.orgId, scope: p.scope })
  if (removedBotIds.length) await tx.delete(skillBot).where(and(eq(skillBot.skillId, s.id), inArray(skillBot.botId, removedBotIds)))
  await tx.update(req).set({ status: 'approved', decidedBy: p.decidedBy, decidedAt: new Date() }).where(and(eq(req.skillId, s.id), eq(req.status, 'pending')))
  return { removedBotIds, requestedBy }
}

/** Nhân sự đề xuất skill cá nhân của mình (không phải skill bị tắt). */
export async function requestPromotion(tx: Tx, p: { skillId: string; userId: string }): Promise<{ id: string }> {
  const [s] = await tx.select().from(skill).where(eq(skill.id, p.skillId)).for('update')
  if (!s || s.archivedAt || s.ownerKind !== 'user' || s.ownerUserId !== p.userId) throw new PromotionError('Không tìm thấy skill')
  if (s.disabledAt) throw new PromotionError('Skill đang bị quản trị tắt, không đề xuất được')
  const [pending] = await tx.select({ id: req.id }).from(req).where(and(eq(req.skillId, s.id), eq(req.status, 'pending')))
  if (pending) throw new PromotionError('Skill này đang chờ duyệt')
  const [r] = await tx.insert(req).values({ orgId: s.orgId, skillId: s.id, requestedBy: p.userId }).returning({ id: req.id })
  return { id: r!.id }
}

export async function withdrawPromotion(tx: Tx, p: { skillId: string; userId: string }): Promise<boolean> {
  const gone = await tx.delete(req).where(and(eq(req.skillId, p.skillId), eq(req.requestedBy, p.userId), eq(req.status, 'pending'))).returning({ id: req.id })
  return gone.length > 0
}

export async function rejectPromotion(tx: Tx, p: { requestId: string; orgId: string; reason: string; decidedBy: string }): Promise<{ skillId: string; requestedBy: string }> {
  const reason = p.reason.trim()
  if (!reason) throw new PromotionError('Cần lý do từ chối')
  const [r] = await tx.update(req).set({ status: 'rejected', reason, decidedBy: p.decidedBy, decidedAt: new Date() })
    .where(and(eq(req.id, p.requestId), eq(req.orgId, p.orgId), eq(req.status, 'pending'))).returning({ skillId: req.skillId, requestedBy: req.requestedBy })
  if (!r) throw new PromotionError('Đề xuất không còn chờ duyệt')
  return r
}
