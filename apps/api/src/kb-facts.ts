// NC6d: RPC dữ kiện bắt buộc của bộ (kb.facts.*) và phần quản trị công ty (admin.kb.facts*).
import { ORPCError } from '@orpc/server'
import { eq } from 'drizzle-orm'
import { addFacts, deleteFact, isAdminRole, listFacts, queueFacts, schema, updateFact } from '@aris/db'
import { adminOrgCollection, collectionFor, readTx, tenantTx, writeSource } from './kb.ts'
import type { AdminCtx } from './admin/guard.ts'

type Ctx = AdminCtx
type Item = { question: string; expected: string; keywords: string[] }

/** Bộ chứa dữ kiện (đọc bằng systemDb chỉ để tìm id bộ; quyền xem do collectionFor quyết, không thấy thì NOT_FOUND). */
async function collectionOfFact(context: Ctx, id: string): Promise<string> {
  const [f] = await context.deps.systemDb.select({ c: schema.kbFact.collectionId }).from(schema.kbFact).where(eq(schema.kbFact.id, id))
  if (!f) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy dữ kiện' })
  const c = await collectionFor(context, f.c).catch(() => null)
  if (!c || c.orgId !== context.orgId) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy dữ kiện' })
  return f.c
}

export async function kbFactsList(context: Ctx, input: { collectionId: string }) {
  const c = await collectionFor(context, input.collectionId)
  return readTx(context, c.scope === 'org' && isAdminRole(context.role) ? c : null, (tx) => listFacts(tx, context.deps.env.masterKey, input.collectionId))
}

export async function kbFactsAdd(context: Ctx, input: { collectionId: string; items: Item[] }) {
  return { ids: await writeSource(context, input.collectionId, (tx) => addFacts(tx, context.deps.env.masterKey, { collectionId: input.collectionId, items: input.items, by: context.user.id })) }
}

export async function kbFactsUpdate(context: Ctx, input: { id: string; question?: string; expected?: string; keywords?: string[] }) {
  const collectionId = await collectionOfFact(context, input.id)
  await writeSource(context, collectionId, (tx) => updateFact(tx, context.deps.env.masterKey, input))
  return { ok: true as const }
}

export async function kbFactsDelete(context: Ctx, input: { id: string }) {
  const collectionId = await collectionOfFact(context, input.id)
  await writeSource(context, collectionId, (tx) => deleteFact(tx, input.id))
  return { ok: true as const }
}

export async function kbFactsCheck(context: Ctx, input: { collectionId: string; ids?: string[] }) {
  return { queued: await writeSource(context, input.collectionId, (tx) => queueFacts(tx, { collectionId: input.collectionId, ids: input.ids, by: context.user.id })) }
}

// Đường quản trị: chỉ bộ công ty của chính công ty (như adminKbGaps); bộ khác NOT_FOUND.
async function needOrgCollection(context: Ctx, collectionId: string) {
  if (!(await adminOrgCollection(context, collectionId))) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy bộ tài liệu' })
}
async function needOrgFact(context: Ctx, id: string) {
  await needOrgCollection(context, await collectionOfFact(context, id))
}
export async function adminKbFactsList(context: Ctx, input: { collectionId: string }) { await needOrgCollection(context, input.collectionId); return kbFactsList(context, input) }
export async function adminKbFactsAdd(context: Ctx, input: { collectionId: string; items: Item[] }) { await needOrgCollection(context, input.collectionId); return kbFactsAdd(context, input) }
export async function adminKbFactsUpdate(context: Ctx, input: { id: string; question?: string; expected?: string; keywords?: string[] }) { await needOrgFact(context, input.id); return kbFactsUpdate(context, input) }
export async function adminKbFactsDelete(context: Ctx, input: { id: string }) { await needOrgFact(context, input.id); return kbFactsDelete(context, input) }
export async function adminKbFactsCheck(context: Ctx, input: { collectionId: string; ids?: string[] }) { await needOrgCollection(context, input.collectionId); return kbFactsCheck(context, input) }
