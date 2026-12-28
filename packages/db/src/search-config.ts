import { and, asc, eq, isNull } from 'drizzle-orm'
import type { Db } from './client.ts'
import { open } from './crypto.ts'
import { modelCredential } from './schema/app.ts'
import { organization } from './schema/auth.ts'

/** Nguồn tìm kiếm web của công ty. */
export type SearchSource = 'brave' | 'tavily' | 'deepseek' | 'duckduckgo'
/** Thứ tự mặc định của chuỗi dự phòng. */
export const SEARCH_SOURCES: SearchSource[] = ['brave', 'tavily', 'deepseek', 'duckduckgo']

export type SearchChainEntry = { source: SearchSource; enabled: boolean }
export type SearchErrors = Partial<Record<SearchSource, { at: string; message: string }>>

export interface SearchConfig {
  chain: SearchChainEntry[]
  braveKey: string | null
  tavilyKey: string | null
  deepseek: { apiKey: string } | null
}

/** Giống isDeepseekBaseUrl của contracts (db không phụ thuộc contracts): chỉ api.deepseek.com, host phụ chỉ để test. */
function deepseekUrl(baseUrl: string, extraHosts: string[]): boolean {
  try { const u = new URL(baseUrl); return u.hostname === 'api.deepseek.com' || extraHosts.includes(u.host) } catch { return false }
}

/** Chuỗi hợp lệ (đủ bốn nguồn, không trùng) thì giữ; thiếu hay hỏng thì mặc định. Mặc định DuckDuckGo tắt: trang của họ hay chặn yêu cầu từ máy chủ. */
export function normalizeChain(raw: unknown): SearchChainEntry[] {
  const def = SEARCH_SOURCES.map((source) => ({ source, enabled: source !== 'duckduckgo' }))
  if (!Array.isArray(raw)) return def
  const seen = new Set<string>()
  const out: SearchChainEntry[] = []
  for (const e of raw as Array<{ source?: unknown; enabled?: unknown }>) {
    if (!SEARCH_SOURCES.includes(e?.source as SearchSource) || seen.has(e.source as string)) return def
    seen.add(e.source as string); out.push({ source: e.source as SearchSource, enabled: e.enabled !== false })
  }
  return out.length === SEARCH_SOURCES.length ? out : def
}

/**
 * Đọc cài đặt tìm kiếm của công ty (chỉ gọi bằng systemDb). Khoá Brave, Tavily giải bằng AAD org:<id>:brave, org:<id>:tavily;
 * DeepSeek lấy credential công ty (space null, khoá API) trỏ tới DeepSeek. Khoá hỏng (đổi khoá chủ) coi như chưa có.
 */
export async function readSearchConfig(db: Db, master: Buffer, orgId: string, deepseekExtraHosts: string[] = []): Promise<SearchConfig> {
  const [o] = await db.select({ brave: organization.braveKey, tavily: organization.tavilyKey, chain: organization.searchChain }).from(organization).where(eq(organization.id, orgId))
  const unseal = (sealed: string | null | undefined, aad: string) => { if (!sealed) return null; try { return open(master, sealed, aad) } catch { return null } }
  const creds = await db.select().from(modelCredential)
    .where(and(eq(modelCredential.orgId, orgId), isNull(modelCredential.spaceId), eq(modelCredential.authKind, 'api_key')))
    .orderBy(asc(modelCredential.createdAt), asc(modelCredential.id))
  let deepseek: SearchConfig['deepseek'] = null
  for (const c of creds) {
    if (!deepseekUrl(c.baseUrl, deepseekExtraHosts)) continue
    const apiKey = unseal(c.apiKey, `model_credential:${c.id}`)
    if (apiKey) { deepseek = { apiKey }; break }
  }
  return { chain: normalizeChain(o?.chain), braveKey: unseal(o?.brave, `org:${orgId}:brave`), tavilyKey: unseal(o?.tavily, `org:${orgId}:tavily`), deepseek }
}

/** Ghi lỗi gần nhất của một nguồn (message null: xoá lỗi). Không bao giờ nhận hay lưu khoá. */
export async function recordSearchError(db: Db, orgId: string, source: SearchSource, message: string | null): Promise<void> {
  await db.transaction(async (tx) => {
    const [o] = await tx.select({ errors: organization.searchErrors }).from(organization).where(eq(organization.id, orgId)).for('update')
    if (!o) return
    const next = { ...(o.errors ?? {}) }
    if (message === null) delete next[source]; else next[source] = { at: new Date().toISOString(), message: message.slice(0, 300) }
    await tx.update(organization).set({ searchErrors: next }).where(eq(organization.id, orgId))
  })
}
