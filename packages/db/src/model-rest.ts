import { and, eq, gt, lte, sql } from 'drizzle-orm'
import type { Db } from './client.ts'
import { modelRest } from './schema/app.ts'

/** Kết quả thử công cụ sống 7 ngày; quá hạn coi như chưa thử. */
export const TOOLS_TTL_MS = 7 * 24 * 3600_000
export type ToolsResult = { ok: boolean; at: number }
/** Gói đăng nhập trên máy chủ: một chuỗi chỉ dùng một tài khoản mỗi gói. */
export const PLAN_KINDS = ['chatgpt', 'supergrok', 'copilot'] as const
export type RestKind = 'limit' | 'auth'
export type RestRow = { key: string; credentialId: string; until: number; kind: RestKind }
type Q = Pick<Db, 'insert' | 'delete'>

/** Kết quả thử còn hạn, dạng { model: boolean } cho các nơi đọc. */
export function freshTools(toolsOk: Record<string, ToolsResult>, now = Date.now()): Record<string, boolean> {
  return Object.fromEntries(Object.entries(toolsOk).filter(([, r]) => now - r.at < TOOLS_TTL_MS).map(([m, r]) => [m, r.ok]))
}

/** Các khoá đang nghỉ của tổ chức (chưa hết hạn). */
export async function readRests(db: Pick<Db, 'select'>, orgId: string, now = Date.now()): Promise<RestRow[]> {
  const rows = await db.select().from(modelRest).where(and(eq(modelRest.orgId, orgId), gt(modelRest.until, new Date(now))))
  return rows.map((r) => ({ key: r.key, credentialId: r.credentialId, until: r.until.getTime(), kind: r.kind }))
}

export async function putRest(db: Q, r: { orgId: string } & RestRow): Promise<void> {
  const until = new Date(r.until)
  await db.insert(modelRest).values({ orgId: r.orgId, key: r.key, credentialId: r.credentialId, until, kind: r.kind })
    .onConflictDoUpdate({ target: [modelRest.orgId, modelRest.key], set: { until, kind: r.kind, credentialId: r.credentialId, updatedAt: sql`now()` } })
}

export async function dropRest(db: Q, orgId: string, key: string): Promise<void> {
  await db.delete(modelRest).where(and(eq(modelRest.orgId, orgId), eq(modelRest.key, key)))
}

export async function dropCredentialRests(db: Q, credentialId: string): Promise<void> {
  await db.delete(modelRest).where(eq(modelRest.credentialId, credentialId))
}

/** Xoá dòng đã hết hạn. */
export async function sweepRests(db: Q, now = Date.now()): Promise<void> {
  await db.delete(modelRest).where(lte(modelRest.until, new Date(now)))
}
