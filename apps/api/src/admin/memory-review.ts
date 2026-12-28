// Bot tự nhớ và Model phụ ở Tổng quan (GĐ 5F, NC2): công tắc cả công ty và Model phụ. Chỉ quản trị; ghi bằng systemDb, nhật ký cùng giao dịch.
import { ORPCError } from '@orpc/server'
import { and, eq } from 'drizzle-orm'
import { companyModelRefs, isAdminRole, memoryPolicyOf, recordAudit, schema, type Db, type Tx } from '@aris/db'
import { ADMIN_ONLY, needAdmin, type AdminCtx } from './guard.ts'

async function modelsOf(db: Db | Tx, orgId: string) {
  return companyModelRefs(await db.select().from(schema.modelCredential).where(eq(schema.modelCredential.orgId, orgId)))
}

async function view(db: Db, orgId: string) {
  const p = await memoryPolicyOf(db, orgId)
  const models = await modelsOf(db, orgId)
  return {
    on: p.memoryReview, chatSuggest: p.chatSuggest, helperModel: p.helperModel,
    helperUsable: p.helperModel === null || models.some((m) => m.ref === p.helperModel),
    models: models.map(({ ref, label }) => ({ ref, label })),
  }
}

export async function adminMemoryReviewGet(ctx: AdminCtx) {
  needAdmin(ctx)
  return view(ctx.deps.systemDb, ctx.orgId)
}

/** Đổi công tắc hay model phụ; mỗi trường đổi một dòng nhật ký có trước/sau. Đọc lại dòng trong giao dịch (khoá) để hai quản trị không đè nhau. */
export async function adminMemoryReviewSet(ctx: AdminCtx, input: { on?: boolean; chatSuggest?: boolean; helperModel?: string | null }) {
  needAdmin(ctx)
  const sys = ctx.deps.systemDb
  let helperChanged = false
  await sys.transaction(async (tx) => {
    const [m] = await tx.select({ role: schema.member.role }).from(schema.member).where(and(eq(schema.member.organizationId, ctx.orgId), eq(schema.member.userId, ctx.user.id))).for('share')
    if (!m || !isAdminRole(m.role as AdminCtx['role'])) throw new ORPCError('FORBIDDEN', { message: ADMIN_ONLY })
    // Model phụ chỉ từ khoá của đúng công ty người gọi.
    if (input.helperModel && !(await modelsOf(tx, ctx.orgId)).some((x) => x.ref === input.helperModel)) {
      throw new ORPCError('BAD_REQUEST', { message: 'Model này không dùng được' })
    }
    await tx.insert(schema.orgPolicy).values({ orgId: ctx.orgId }).onConflictDoNothing()
    const [row] = await tx.select().from(schema.orgPolicy).where(eq(schema.orgPolicy.orgId, ctx.orgId)).for('update')
    const cur = { on: row!.memoryReview, chatSuggest: row!.chatSuggest, helperModel: row!.helperModel }
    const on = input.on ?? cur.on
    const chatSuggest = input.chatSuggest ?? cur.chatSuggest
    const helperModel = input.helperModel === undefined ? cur.helperModel : input.helperModel
    if (on === cur.on && chatSuggest === cur.chatSuggest && helperModel === cur.helperModel) return
    helperChanged = helperModel !== cur.helperModel
    await tx.update(schema.orgPolicy).set({ memoryReview: on, chatSuggest, helperModel, updatedBy: ctx.user.id, updatedAt: new Date() }).where(eq(schema.orgPolicy.orgId, ctx.orgId))
    const audit = (action: 'org.memory_review' | 'org.helper_model' | 'policy.chat_suggest', detail: Record<string, unknown>) =>
      recordAudit(tx, { orgId: ctx.orgId, actorUserId: ctx.user.id, action, targetKind: 'org', targetId: ctx.orgId, detail })
    if (on !== cur.on) await audit('org.memory_review', { before: cur.on, after: on })
    if (chatSuggest !== cur.chatSuggest) await audit('policy.chat_suggest', { before: cur.chatSuggest, after: chatSuggest })
    if (helperModel !== cur.helperModel) await audit('org.helper_model', { before: cur.helperModel, after: helperModel })
  })
  // Model phụ nằm trong tin gửi runner: đổi thì runtime đẩy cho các phiên đang mở (không tắt runner, lượt đang chạy không đứt).
  if (helperChanged) await ctx.deps.runtime.helperChanged(ctx.orgId).catch((e) => console.error('[admin] helperChanged:', (e as Error).message))
  return view(sys, ctx.orgId)
}
