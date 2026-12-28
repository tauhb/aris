import { ORPCError } from '@orpc/server'
import { and, asc, eq, inArray, isNull } from 'drizzle-orm'
import { orgScopeOf, outOfScopeBots, promoteSkill, PromotionError, readSkill, rejectPromotion, saveSkill, schema, setOrgSkillScope, SkillInputError, type OrgScope, type Tx } from '@aris/db'
import { skillMeta } from '../bot-caps.ts'
import { versionedSkill } from '../bot-versions.ts'
import { adminWrite, assertScope, errCode, isUniqueViolation, needAdmin, refreshOrg, scopeOrAll, tidy, type AdminCtx } from './guard.ts'

const NOT_FOUND = 'Không tìm thấy skill'
const NAME_TAKEN = 'Công ty đã có skill tên này'
const DISABLED = 'Skill đang bị tắt, bật lại rồi mới đưa lên công ty được.'
const NOT_PENDING = 'Đề xuất không còn chờ duyệt'
const BUILTIN_TAKEN = 'Tên trùng skill có sẵn, chọn tên khác'

const EMPTY_SCOPE = 'Chọn Toàn công ty hoặc ít nhất một phòng ban hay space'

/** Lỗi ghi skill: lỗi RPC giữ nguyên; lỗi đầu vào/đề xuất là BAD_REQUEST (trùng tên: CONFLICT); lỗi DB chỉ log mã, trả câu chung. */
function skillError(e: unknown): never {
  if (e instanceof ORPCError) throw e
  if (e instanceof PromotionError && e.message.startsWith('Công ty đã có skill tên')) throw new ORPCError('CONFLICT', { message: e.message })
  if (e instanceof SkillInputError) throw new ORPCError('BAD_REQUEST', { message: e.message })
  if (isUniqueViolation(e)) throw new ORPCError('CONFLICT', { message: NAME_TAKEN })
  console.error('[quản trị] ghi skill lỗi:', errCode(e))
  throw new ORPCError('INTERNAL_SERVER_ERROR', { message: 'Không lưu được skill' })
}

const PLUGIN_SKILL = 'Skill của plugin: cập nhật hay gỡ plugin ở mục Plugin và API'

/** Khoá hàng skill chưa lưu trữ của công ty người phiên; kind lọc loại. Khác: NOT_FOUND (không lộ skill công ty khác). */
async function lockSkill(tx: Tx, ctx: AdminCtx, id: string, kind?: 'user' | 'org') {
  const [s] = await tx.select().from(schema.skill).where(eq(schema.skill.id, id)).for('update')
  if (!s || s.orgId !== ctx.orgId || s.archivedAt || (kind && s.ownerKind !== kind)) throw new ORPCError('NOT_FOUND', { message: NOT_FOUND })
  return s
}

/** Đề xuất của công ty người phiên; công ty khác: NOT_FOUND. */
async function requestOf(ctx: AdminCtx, requestId: string) {
  const req = schema.skillPromotionRequest
  const [r] = await ctx.deps.systemDb.select().from(req).where(and(eq(req.id, requestId), eq(req.orgId, ctx.orgId)))
  if (!r) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy đề xuất' })
  return r
}

async function nameOf(ctx: AdminCtx, userId: string | null | undefined): Promise<string> {
  if (!userId) return ''
  const [u] = await ctx.deps.systemDb.select({ name: schema.user.name }).from(schema.user).where(eq(schema.user.id, userId))
  return u?.name ?? ''
}

/** Tên skill có sẵn (Office) lấy từ runtime: skill công ty trùng tên sẽ che skill có sẵn. Runtime lỗi thì không chặn. */
async function assertNotBuiltin(ctx: AdminCtx, name: string): Promise<void> {
  const r = await ctx.deps.runtime.skills<{ skills?: Array<{ name: string }> }>('GET', '/builtin').catch(() => null)
  if (Array.isArray(r?.skills) && r.skills.some((s) => s.name === name)) throw new ORPCError('BAD_REQUEST', { message: BUILTIN_TAKEN })
}

export async function adminSkillsList(ctx: AdminCtx) {
  needAdmin(ctx)
  const sys = ctx.deps.systemDb
  const sk = schema.skill
  const org = await sys.select().from(sk).where(and(eq(sk.orgId, ctx.orgId), eq(sk.ownerKind, 'org'), isNull(sk.archivedAt))).orderBy(asc(sk.name))
  const orgIds = org.map((s) => s.id)
  const sp = orgIds.length ? await sys.select().from(schema.skillSpace).where(inArray(schema.skillSpace.skillId, orgIds)) : []
  const dp = orgIds.length ? await sys.select().from(schema.skillDepartment).where(inArray(schema.skillDepartment.skillId, orgIds)) : []
  const meta = await skillMeta(sys, orgIds)
  const req = schema.skillPromotionRequest
  const pending = await sys.select({ requestId: req.id, skillId: req.skillId, requesterId: req.requestedBy, createdAt: req.createdAt, name: sk.name, description: sk.description, requesterName: schema.user.name })
    .from(req).innerJoin(sk, eq(sk.id, req.skillId)).innerJoin(schema.user, eq(schema.user.id, req.requestedBy))
    .where(and(eq(req.orgId, ctx.orgId), eq(req.status, 'pending'), eq(sk.ownerKind, 'user'), isNull(sk.archivedAt))).orderBy(asc(req.createdAt))
  const allIds = [...orgIds, ...pending.map((p) => p.skillId)]
  const bots = allIds.length
    ? await sys.select({ skillId: schema.skillBot.skillId, id: schema.bot.id, name: schema.bot.name, mascot: schema.bot.mascot }).from(schema.skillBot)
      .innerJoin(schema.bot, eq(schema.bot.id, schema.skillBot.botId)).where(and(inArray(schema.skillBot.skillId, allIds), isNull(schema.bot.deletedAt))).orderBy(asc(schema.bot.name))
    : []
  return {
    org: org.map((s) => ({
      id: s.id, name: s.name, description: s.description, mandatory: s.mandatory, disabled: !!s.disabledAt, updatedAt: s.updatedAt,
      scope: { all: s.allSpaces, spaceIds: sp.filter((x) => x.skillId === s.id).map((x) => x.spaceId).sort(), departmentIds: dp.filter((x) => x.skillId === s.id).map((x) => x.departmentId).sort() },
      scopeText: meta.get(s.id)?.scopeText ?? '', authorName: meta.get(s.id)?.authorName ?? null,
      bots: bots.filter((b) => b.skillId === s.id).length,
    })),
    pending: pending.map((p) => ({ ...p, bots: bots.filter((b) => b.skillId === p.skillId).map((b) => ({ id: b.id, name: b.name, mascot: b.mascot })) })),
  }
}

/** Đọc nội dung bất kỳ skill nào trong công ty (cá nhân hay công ty): quản trị được xem thân skill, không ghi nhật ký. */
export async function adminReadSkill(ctx: AdminCtx, input: { id: string }) {
  needAdmin(ctx)
  const s = await ctx.deps.systemDb.transaction(async (tx) => {
    const [row] = await tx.select({ orgId: schema.skill.orgId, archivedAt: schema.skill.archivedAt }).from(schema.skill).where(eq(schema.skill.id, input.id))
    if (!row || row.orgId !== ctx.orgId || row.archivedAt) throw new ORPCError('NOT_FOUND', { message: NOT_FOUND })
    return readSkill(tx, ctx.deps.env.masterKey, { id: input.id })
  })
  if (!s) throw new ORPCError('NOT_FOUND', { message: NOT_FOUND })
  return { id: s.id, name: s.name, description: s.description, body: s.body, ownerKind: s.ownerKind, ownerName: await nameOf(ctx, s.ownerUserId) }
}

/** Tạo (không id) hoặc sửa skill công ty: nội dung, phạm vi, bắt buộc. Tác giả giữ nguyên khi sửa. */
export async function adminSaveSkill(ctx: AdminCtx, input: { id?: string; name: string; description: string; body: string; scope: OrgScope; mandatory: boolean }) {
  needAdmin(ctx)
  // Chỉ khi tạo mới mới mặc định Toàn công ty. Khi sửa không bao giờ tự nới phạm vi: skill đã rỗng phạm vi (vd sau khi xoá phòng ban)
  // gửi lại phạm vi rỗng thì giữ nguyên rỗng; làm rỗng phạm vi đang có thì BAD_REQUEST.
  const scope = input.id ? tidy(input.scope) : scopeOrAll(input.scope)
  const empty = !scope.all && !scope.spaceIds.length && !scope.departmentIds.length
  const master = ctx.deps.env.masterKey
  await assertNotBuiltin(ctx, input.name)
  let id: string
  // Bot đang gán skill trước khi sửa: đổi phạm vi có thể gỡ skill khỏi bot ngoài phạm vi.
  let removedBots: string[] = []
  try {
    id = await adminWrite(ctx, (id: string) => ({ action: 'skill.save', targetKind: 'skill', targetId: id, detail: { name: input.name, created: !input.id, scope, mandatory: input.mandatory } }), async (tx) => {
      let skillId: string
      if (input.id) {
        const s = await lockSkill(tx, ctx, input.id, 'org')
        if (s.installId) throw new ORPCError('FORBIDDEN', { message: PLUGIN_SKILL })
        if (empty) {
          const cur = await orgScopeOf(tx, s.id)
          if (cur.all || cur.spaceIds.length || cur.departmentIds.length) throw new ORPCError('BAD_REQUEST', { message: EMPTY_SCOPE })
        }
        removedBots = (await tx.select({ botId: schema.skillBot.botId }).from(schema.skillBot).where(eq(schema.skillBot.skillId, s.id))).map((r) => r.botId)
        skillId = (await saveSkill(tx, master, { id: s.id, spaceId: null, ownerUserId: s.ownerUserId, name: input.name, description: input.description, body: input.body, source: s.source as 'manual' })).id
      } else {
        skillId = (await saveSkill(tx, master, { ownerKind: 'org', orgId: ctx.orgId, spaceId: null, ownerUserId: ctx.user.id, name: input.name, description: input.description, body: input.body, source: 'manual' })).id
      }
      if (!empty) await setOrgSkillScope(tx, { id: skillId, scope })
      await tx.update(schema.skill).set({ mandatory: input.mandatory }).where(eq(schema.skill.id, skillId))
      return skillId
    })
  } catch (e) { skillError(e) }
  await versionedSkill(ctx, [id], removedBots)
  await refreshOrg(ctx)
  return { id }
}

export async function adminArchiveSkill(ctx: AdminCtx, input: { id: string }) {
  // Skill lưu trữ rồi không còn trong cấu hình bot: lấy danh sách bot trước để ghi bản mới cho từng bot.
  let affected: string[] = []
  await adminWrite(ctx, (name: string) => ({ action: 'skill.archive', targetKind: 'skill', targetId: input.id, detail: { name } }), async (tx) => {
    const s = await lockSkill(tx, ctx, input.id, 'org')
    if (s.installId) throw new ORPCError('FORBIDDEN', { message: PLUGIN_SKILL })
    affected = (await tx.select({ botId: schema.skillBot.botId }).from(schema.skillBot).where(eq(schema.skillBot.skillId, s.id))).map((r) => r.botId)
    await tx.update(schema.skill).set({ archivedAt: new Date() }).where(eq(schema.skill.id, s.id))
    return s.name
  })
  await versionedSkill(ctx, [], affected)
  await refreshOrg(ctx)
  return { ok: true as const }
}

/** Tắt hoặc bật một skill bất kỳ trong công ty (cả skill cá nhân của nhân sự). */
export async function adminSetSkillDisabled(ctx: AdminCtx, input: { id: string; disabled: boolean }) {
  await adminWrite(ctx, (s: { name: string; ownerKind: string; ownerUserId: string }) => ({
    action: input.disabled ? 'skill.disable' : 'skill.enable', targetKind: 'skill', targetId: input.id, detail: { name: s.name, ownerKind: s.ownerKind, ownerUserId: s.ownerUserId },
  }), async (tx) => {
    const s = await lockSkill(tx, ctx, input.id)
    await tx.update(schema.skill).set(input.disabled ? { disabledAt: s.disabledAt ?? new Date(), disabledBy: s.disabledBy ?? ctx.user.id } : { disabledAt: null, disabledBy: null }).where(eq(schema.skill.id, s.id))
    return s
  })
  await refreshOrg(ctx)
  return { ok: true as const }
}

/** Xem trước khi duyệt: tên người đề xuất và các bot đang gán skill sẽ bị gỡ vì nằm ngoài phạm vi. */
export async function adminApprovePreview(ctx: AdminCtx, input: { requestId: string; scope: OrgScope }) {
  needAdmin(ctx)
  const r = await requestOf(ctx, input.requestId)
  if (r.status !== 'pending') throw new ORPCError('BAD_REQUEST', { message: NOT_PENDING })
  const scope = scopeOrAll(input.scope)
  const ids = await ctx.deps.systemDb.transaction(async (tx) => {
    await assertScope(tx, ctx.orgId, scope)
    return outOfScopeBots(tx, { skillId: r.skillId, orgId: ctx.orgId, scope })
  })
  const bots = ids.length ? await ctx.deps.systemDb.select({ id: schema.bot.id, name: schema.bot.name }).from(schema.bot).where(inArray(schema.bot.id, ids)).orderBy(asc(schema.bot.name)) : []
  return { requesterName: await nameOf(ctx, r.requestedBy), unassignBots: bots }
}

/** Khoá skill cá nhân sẽ đưa lên công ty: phải thuộc công ty, chưa lưu trữ, không bị tắt. */
async function lockPromotable(tx: Tx, ctx: AdminCtx, skillId: string) {
  const s = await lockSkill(tx, ctx, skillId, 'user')
  if (s.disabledAt) throw new ORPCError('BAD_REQUEST', { message: DISABLED })
  return s
}

export async function adminApprove(ctx: AdminCtx, input: { requestId: string; scope: OrgScope; mandatory: boolean }) {
  needAdmin(ctx)
  const r = await requestOf(ctx, input.requestId)
  if (r.status !== 'pending') throw new ORPCError('BAD_REQUEST', { message: NOT_PENDING })
  const scope = scopeOrAll(input.scope)
  try {
    await adminWrite(ctx, (res: { removedBotIds: string[] }) => ({
      action: 'skill.approve', targetKind: 'skill', targetId: r.skillId,
      detail: { requestId: r.id, requestedBy: r.requestedBy, scope, mandatory: input.mandatory, removedBotIds: res.removedBotIds },
    }), async (tx) => {
      await lockPromotable(tx, ctx, r.skillId)
      return promoteSkill(tx, ctx.deps.env.masterKey, { skillId: r.skillId, orgId: ctx.orgId, scope, mandatory: input.mandatory, decidedBy: ctx.user.id, requestId: r.id })
    })
  } catch (e) { skillError(e) }
  await refreshOrg(ctx)
  return { ok: true as const }
}

export async function adminReject(ctx: AdminCtx, input: { requestId: string; reason: string }) {
  needAdmin(ctx)
  const r = await requestOf(ctx, input.requestId)
  try {
    await adminWrite(ctx, { action: 'skill.reject', targetKind: 'skill', targetId: r.skillId, detail: { requestId: r.id, requestedBy: r.requestedBy } },
      (tx) => rejectPromotion(tx, { requestId: r.id, orgId: ctx.orgId, reason: input.reason, decidedBy: ctx.user.id }))
  } catch (e) { skillError(e) }
  // Từ chối không đổi skill nào của bot: không cần báo runtime.
  return { ok: true as const }
}

/** Nâng thẳng skill cá nhân của nhân sự lên công ty (Đồ của nhân sự), không cần đề xuất. */
export async function adminPromote(ctx: AdminCtx, input: { skillId: string; scope: OrgScope; mandatory: boolean }) {
  needAdmin(ctx)
  const scope = scopeOrAll(input.scope)
  let owner = ''
  try {
    await adminWrite(ctx, (res: { removedBotIds: string[] }) => ({
      action: 'skill.promote', targetKind: 'skill', targetId: input.skillId, detail: { ownerUserId: owner, scope, mandatory: input.mandatory, removedBotIds: res.removedBotIds },
    }), async (tx) => {
      owner = (await lockPromotable(tx, ctx, input.skillId)).ownerUserId
      return promoteSkill(tx, ctx.deps.env.masterKey, { skillId: input.skillId, orgId: ctx.orgId, scope, mandatory: input.mandatory, decidedBy: ctx.user.id })
    })
  } catch (e) { skillError(e) }
  await refreshOrg(ctx)
  return { ok: true as const }
}

