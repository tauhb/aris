// NC11: khoá API cá nhân theo space. Tạo và tra bằng systemDb (owner) sau khi API đã kiểm quyền; aris_app không đọc secret_hash.
import { createHash, randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { API_KEY_RE, type ApiKeyLevel } from '@aris/contracts/public-api'
import type { Db } from './client.ts'
import type { Tx } from './tenant.ts'
import { apiKey, thread } from './schema/app.ts'

export type ApiKeyRow = typeof apiKey.$inferSelect
const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
const TOUCH_EVERY_MS = 60_000

export const hashApiKey = (key: string) => createHash('sha256').update(key).digest('hex')

export function newApiKey(): { key: string; prefix: string; hash: string } {
  const prefix = [...randomBytes(8)].map((x) => ALNUM[x % ALNUM.length]).join('')
  const key = `aris_${prefix}_${randomBytes(32).toString('base64url')}`
  return { key, prefix, hash: hashApiKey(key) }
}

export async function insertApiKey(db: Db | Tx, p: { orgId: string; spaceId: string; userId: string; name: string; level: ApiKeyLevel; expiresAt: Date | null }): Promise<{ row: ApiKeyRow; key: string }> {
  // Prefix trùng (rất hiếm) thì sinh lại; ràng buộc duy nhất là chốt chặn cuối.
  for (let i = 0; i < 3; i++) {
    const k = newApiKey()
    const [row] = await db.insert(apiKey).values({ ...p, prefix: k.prefix, secretHash: k.hash }).onConflictDoNothing().returning()
    if (row) return { row, key: k.key }
  }
  throw new Error('không sinh được prefix khoá API')
}

export async function findApiKey(db: Db, key: string): Promise<ApiKeyRow | null> {
  if (!API_KEY_RE.test(key)) return null
  const [row] = await db.select().from(apiKey).where(eq(apiKey.secretHash, hashApiKey(key)))
  return row ?? null
}

export const apiKeyUsable = (row: ApiKeyRow, now: Date): boolean => !row.revokedAt && (!row.expiresAt || row.expiresAt > now)

export async function touchApiKey(db: Db, row: ApiKeyRow, now: Date): Promise<void> {
  if (row.lastUsedAt && now.getTime() - row.lastUsedAt.getTime() < TOUCH_EVERY_MS) return
  await db.update(apiKey).set({ lastUsedAt: now }).where(eq(apiKey.id, row.id))
}

/** Luôn tạo thread API mới (mỗi lượt gọi một hội thoại riêng của người tạo khoá). */
export async function createApiThread(db: Db | Tx, p: { orgId: string; spaceId: string; botId: string; userId: string }) {
  const [th] = await db.insert(thread).values({ ...p, kind: 'api' }).returning()
  return th!
}
