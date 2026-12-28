import { eq } from 'drizzle-orm'
import type { Db } from './client.ts'
import { orgPolicy } from './schema/app.ts'
import type { Tx } from './tenant.ts'

export interface OrgPolicy { memberInstall: boolean; internalAllow: string[]; chatShare: boolean }

/** Chính sách cài đặt của công ty; chưa có dòng thì mặc định (nhân sự tự cài được, không mở địa chỉ nội bộ nào). */
export async function orgPolicyOf(db: Db | Tx, orgId: string): Promise<OrgPolicy> {
  const [p] = await db.select().from(orgPolicy).where(eq(orgPolicy.orgId, orgId))
  return { memberInstall: p?.memberInstall ?? true, internalAllow: [...(p?.internalAllow ?? [])], chatShare: p?.chatShare ?? true }
}

export interface MemoryPolicy { memoryReview: boolean; chatSuggest: boolean; helperModel: string | null }

/** Bot tự nhớ của công ty (GĐ 5F); chưa có dòng thì bật, theo model của bot. Server đọc bằng systemDb. */
export async function memoryPolicyOf(db: Db | Tx, orgId: string): Promise<MemoryPolicy> {
  const [p] = await db.select({ memoryReview: orgPolicy.memoryReview, chatSuggest: orgPolicy.chatSuggest, helperModel: orgPolicy.helperModel }).from(orgPolicy).where(eq(orgPolicy.orgId, orgId))
  return { memoryReview: p?.memoryReview ?? true, chatSuggest: p?.chatSuggest ?? true, helperModel: p?.helperModel ?? null }
}

export interface ModelRefOption { ref: string; model: string; label: string }

/**
 * Model làm được model phụ: khoá của công ty (không phải khoá riêng của space), gọi thẳng bằng API key, lần kiểm gần nhất không hỏng.
 * Nhãn là tên model; hai khoá có cùng tên model thì kèm tên khoá.
 */
export function companyModelRefs(creds: Array<{ id: string; label: string; spaceId: string | null; authKind: string; models: string[]; lastCheckOk: boolean | null }>): ModelRefOption[] {
  const all = creds.filter((c) => c.spaceId === null && c.authKind === 'api_key' && c.lastCheckOk !== false)
    .flatMap((c) => c.models.map((m) => ({ ref: `${c.id}/${m}`, model: m, cred: c.label })))
  return all.map((x) => ({ ref: x.ref, model: x.model, label: all.filter((y) => y.model === x.model).length > 1 ? `${x.model} · ${x.cred}` : x.model }))
}
