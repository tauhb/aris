// Nhận quyền chủ của bản tự cài (N1): một liên kết dùng một lần, DB chỉ giữ mã băm. Chỉ hệ thống đọc ghi.
import { createHash, randomBytes } from 'node:crypto'
import { and, eq, gt, isNull, sql } from 'drizzle-orm'
import type { Db } from './client.ts'
import { member, ownerClaim } from './schema/auth.ts'
import type { Tx } from './tenant.ts'

const CLAIM_TTL_MS = 24 * 3600_000

export const newSignupToken = (): string => randomBytes(32).toString('base64url')
export const hashSignupToken = (token: string): string => createHash('sha256').update(token).digest('hex')

export class OwnerExistsError extends Error {
  constructor() { super('Đã có chủ: không tạo liên kết nhận quyền chủ nữa.') }
}

/** Mọi đường tạo hay dùng mã xếp hàng ở đây, để "chưa có chủ" còn đúng lúc ghi. */
const lock = (tx: Tx) => tx.execute(sql`select pg_advisory_xact_lock(hashtext('aris_owner_claim'))`)
const hasOwner = async (db: Db | Tx) => (await db.select({ id: member.id }).from(member).where(eq(member.role, 'owner')).limit(1)).length > 0
const usable = (token: string, now: Date) => and(eq(ownerClaim.tokenHash, hashSignupToken(token)), isNull(ownerClaim.usedAt), gt(ownerClaim.expiresAt, now))

/** Trả mã gốc. Mã chưa dùng trước đó bị huỷ. */
export async function createOwnerClaim(db: Db, now = new Date()): Promise<string> {
  return db.transaction(async (tx) => {
    await lock(tx)
    if (await hasOwner(tx)) throw new OwnerExistsError()
    await tx.delete(ownerClaim).where(isNull(ownerClaim.usedAt))
    const token = newSignupToken()
    await tx.insert(ownerClaim).values({ tokenHash: hashSignupToken(token), expiresAt: new Date(now.getTime() + CLAIM_TTL_MS) })
    return token
  })
}

export async function ownerClaimValid(db: Db | Tx, token: string, now = new Date()): Promise<boolean> {
  if (await hasOwner(db)) return false
  return (await db.select({ h: ownerClaim.tokenHash }).from(ownerClaim).where(usable(token, now))).length > 0
}

/** Tiêu thụ mã trong giao dịch dựng công ty. false: sai, hết hạn, đã dùng hay đã có chủ. */
export async function consumeOwnerClaim(tx: Tx, token: string, userId: string, now = new Date()): Promise<boolean> {
  await lock(tx)
  if (await hasOwner(tx)) return false
  return (await tx.update(ownerClaim).set({ usedAt: now, usedBy: userId }).where(usable(token, now)).returning({ h: ownerClaim.tokenHash })).length > 0
}
