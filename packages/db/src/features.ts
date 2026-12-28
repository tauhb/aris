import { eq } from 'drizzle-orm'
import { resolveModules, type ModuleKey } from '@aris/contracts/modules'
import type { Db } from './client.ts'
import { orgFeature } from './schema/app.ts'
import type { Tx } from './tenant.ts'

type Q = Db | Tx

export async function featureRows(q: Q, orgId: string): Promise<Array<{ key: string; enabled: boolean }>> {
  return q.select({ key: orgFeature.key, enabled: orgFeature.enabled }).from(orgFeature).where(eq(orgFeature.orgId, orgId))
}

/** Không có dòng thì theo defaultEnabled; tính năng cần khoá khác tắt thì cũng tắt. */
export async function featureOn(q: Q, orgId: string, key: ModuleKey): Promise<boolean> {
  return resolveModules(await featureRows(q, orgId))[key]
}

/** Chỉ systemDb gọi (admin RPC đã kiểm quyền). Ghi đè nếu đã có dòng. */
export async function setFeature(tx: Tx, p: { orgId: string; key: ModuleKey; enabled: boolean; userId: string }): Promise<void> {
  await tx.insert(orgFeature).values({ orgId: p.orgId, key: p.key, enabled: p.enabled, updatedBy: p.userId })
    .onConflictDoUpdate({ target: [orgFeature.orgId, orgFeature.key], set: { enabled: p.enabled, updatedBy: p.userId, updatedAt: new Date() } })
}
