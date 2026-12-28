// NC21a: trợ lý chủ động ở Tổng quan quản trị: công tắc cả công ty và model kiểm chứng. Chỉ quản trị.
import { ORPCError } from '@orpc/server'
import { count, eq } from 'drizzle-orm'
import { companyModelRefs, memoryPolicyOf, schema, type Db, type Tx } from '@aris/db'
import { adminWrite, needAdmin, type AdminCtx } from './guard.ts'

async function modelsOf(db: Db | Tx, orgId: string) {
  return companyModelRefs(await db.select().from(schema.modelCredential).where(eq(schema.modelCredential.orgId, orgId)))
}

export async function adminProactiveGet(ctx: AdminCtx) {
  needAdmin(ctx)
  const db = ctx.deps.systemDb
  const [pol] = await db.select({ enabled: schema.orgPolicy.proactiveEnabled, verifierModel: schema.orgPolicy.proactiveVerifierModel }).from(schema.orgPolicy).where(eq(schema.orgPolicy.orgId, ctx.orgId))
  const [dig] = await db.select({ hour: schema.orgPolicy.digestHour }).from(schema.orgPolicy).where(eq(schema.orgPolicy.orgId, ctx.orgId))
  const mem = await memoryPolicyOf(db, ctx.orgId)
  const models = await modelsOf(db, ctx.orgId)
  const [n] = await db.select({ n: count() }).from(schema.member).where(eq(schema.member.organizationId, ctx.orgId))
  return {
    enabled: pol?.enabled ?? false, verifierModel: pol?.verifierModel ?? null,
    helperModel: mem.helperModel, helperUsable: mem.helperModel !== null && models.some((m) => m.ref === mem.helperModel), digestHour: dig?.hour ?? 8,
    models: models.map(({ ref, label }) => ({ ref, label })), members: n?.n ?? 0,
  }
}

export async function adminProactiveSet(ctx: AdminCtx, input: { enabled: boolean; verifierModel: string | null }) {
  needAdmin(ctx)
  // Model kiểm chứng chỉ từ khoá của đúng công ty người gọi.
  if (input.verifierModel && !(await modelsOf(ctx.deps.systemDb, ctx.orgId)).some((m) => m.ref === input.verifierModel)) {
    throw new ORPCError('BAD_REQUEST', { message: 'Model này không dùng được' })
  }
  await adminWrite(ctx, { action: 'org.proactive', targetKind: 'org', targetId: ctx.orgId, detail: { enabled: input.enabled, verifierModel: input.verifierModel } }, async (tx) => {
    const set = { proactiveEnabled: input.enabled, proactiveVerifierModel: input.verifierModel, updatedBy: ctx.user.id, updatedAt: new Date() }
    await tx.insert(schema.orgPolicy).values({ orgId: ctx.orgId, ...set }).onConflictDoUpdate({ target: schema.orgPolicy.orgId, set })
  })
  return { ok: true as const }
}
