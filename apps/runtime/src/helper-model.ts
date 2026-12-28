// Model phụ dùng chung (NC6d): dựng ứng viên từ org_policy.helper_model, bot giả để ghi sổ usage theo mã hệ thống (kb:gap, kb:fact).
import { companyModelRefs, credentialsForSpace, directlyCallable, schema, type Db } from '@aris/db'
import { eq } from 'drizzle-orm'
import type { Candidate } from './memory-review/review.ts'

export type HelperDeps = { db: Db; master: Buffer; fetch?: typeof fetch; deepseekHosts?: string[]; signal?: AbortSignal }

export function parseWith<T>(schema: { safeParse(v: unknown): { success: true; data: T } | { success: false } }): (t: string) => T | null {
  return (t) => { try { const r = schema.safeParse(JSON.parse(t)); return r.success ? r.data : null } catch { return null } }
}

/** Dựng ứng viên model `<credId>/<model>` theo khuôn memory-sweep; null khi không dùng được. */
export async function candidateOf(d: Pick<HelperDeps, 'db'>, orgId: string, spaceId: string, ref: string | null): Promise<Candidate | null> {
  if (!ref) return null
  const creds = (await credentialsForSpace(d.db, orgId, spaceId)).filter(directlyCallable)
  if (!companyModelRefs(creds).some((m) => m.ref === ref)) return null
  const at = ref.indexOf('/')
  const cred = creds.find((c) => c.id === ref.slice(0, at))
  if (!cred) return null
  return { ref, cred, model: ref.slice(at + 1) } as Candidate
}

/** Candidate từ org_policy.helper_model; null khi chưa khai hoặc khoá không còn. */
export async function helperFor(d: Pick<HelperDeps, 'db'>, orgId: string, spaceId: string): Promise<Candidate | null> {
  const [p] = await d.db.select({ h: schema.orgPolicy.helperModel }).from(schema.orgPolicy).where(eq(schema.orgPolicy.orgId, orgId))
  return candidateOf(d, orgId, spaceId, p?.h ?? null)
}

/**
 * Bot giả để askModel ghi sổ usage. askModel chỉ đọc bot.id, bot.orgId, bot.spaceId (budgetBlocks và recordUsage);
 * usage_record.bot_id là text không khoá ngoại, nên mã hệ thống ghi được. Trường khác để giá trị an toàn.
 */
export function systemBot(p: { id: 'kb:gap' | 'kb:fact' | string; orgId: string; spaceId: string }): typeof schema.bot.$inferSelect {
  return { id: p.id, orgId: p.orgId, spaceId: p.spaceId, ownerId: '' } as typeof schema.bot.$inferSelect
}
