import { createHash, randomInt } from 'node:crypto'
import { and, eq, gt, isNull, ne, sql } from 'drizzle-orm'
import type { Db } from './client.ts'
import { channelLinkCode, channelLinkFail } from './schema/app.ts'

/** NC21b: mã 6 số nối tài khoản Aris với người dùng kênh chat (Telegram, Zalo). Chỉ lưu băm. */
export const LINK_CODE_TTL_MS = 600_000
export const LINK_FAIL_MAX = 5
export const LINK_FAIL_WINDOW_MS = 3_600_000

const hashOf = (channelId: string, code: string) => createHash('sha256').update(`${channelId}:${code}`).digest('hex')
const newCode = () => String(randomInt(0, 1_000_000)).padStart(6, '0')

/** Phát mã mới cho (kênh, người); mã cũ của họ vô hiệu. Owner DB ghi. */
export async function issueLinkCode(db: Db, p: { orgId: string; channelId: string; userId: string; now?: Date }): Promise<{ code: string; expiresAt: Date }> {
  const now = p.now ?? new Date()
  const expiresAt = new Date(now.getTime() + LINK_CODE_TTL_MS)
  return db.transaction(async (tx) => {
    let code = newCode()
    // Tránh trùng mã còn hạn của người khác trong cùng kênh (hiếm, 1 phần triệu).
    for (let i = 0; i < 5; i++) {
      const [dup] = await tx.select({ id: channelLinkCode.id }).from(channelLinkCode).where(and(
        eq(channelLinkCode.channelId, p.channelId), eq(channelLinkCode.codeHash, hashOf(p.channelId, code)),
        ne(channelLinkCode.userId, p.userId), isNull(channelLinkCode.usedAt), gt(channelLinkCode.expiresAt, now)))
      if (!dup) break
      code = newCode()
    }
    const codeHash = hashOf(p.channelId, code)
    await tx.insert(channelLinkCode).values({ orgId: p.orgId, channelId: p.channelId, userId: p.userId, codeHash, expiresAt, createdAt: now })
      .onConflictDoUpdate({ target: [channelLinkCode.channelId, channelLinkCode.userId], set: { codeHash, expiresAt, usedAt: null, createdAt: now } })
    return { code, expiresAt }
  })
}

export type RedeemResult = { ok: true; userId: string } | { ok: false; reason: 'blocked' | 'invalid' }

/** Đổi mã người ngoài kênh nhắn lấy userId. Nhắn sai quá LINK_FAIL_MAX lần trong 1 giờ thì chặn (chống dò mã). */
export async function redeemLinkCode(db: Db, p: { channelId: string; externalUserId: string; text: string; now?: Date }): Promise<RedeemResult> {
  const now = p.now ?? new Date()
  const code = p.text.trim()
  // Tin thường không phải mã: không đếm là dò.
  if (!/^\d{6}$/.test(code)) return { ok: false, reason: 'invalid' }
  return db.transaction(async (tx) => {
    const [f] = await tx.select().from(channelLinkFail)
      .where(and(eq(channelLinkFail.channelId, p.channelId), eq(channelLinkFail.externalUserId, p.externalUserId)))
    if (f && now.getTime() - f.windowStart.getTime() < LINK_FAIL_WINDOW_MS && f.count >= LINK_FAIL_MAX) return { ok: false, reason: 'blocked' } as const
    const [hit] = await tx.select().from(channelLinkCode).where(and(
      eq(channelLinkCode.channelId, p.channelId), eq(channelLinkCode.codeHash, hashOf(p.channelId, code)),
      isNull(channelLinkCode.usedAt), gt(channelLinkCode.expiresAt, now))).for('update')
    if (!hit) {
      const stale = new Date(now.getTime() - LINK_FAIL_WINDOW_MS)
      await tx.insert(channelLinkFail).values({ channelId: p.channelId, externalUserId: p.externalUserId, windowStart: now, count: 1 })
        .onConflictDoUpdate({
          target: [channelLinkFail.channelId, channelLinkFail.externalUserId],
          set: {
            count: sql`CASE WHEN ${channelLinkFail.windowStart} <= ${stale.toISOString()}::timestamptz THEN 1 ELSE ${channelLinkFail.count} + 1 END`,
            windowStart: sql`CASE WHEN ${channelLinkFail.windowStart} <= ${stale.toISOString()}::timestamptz THEN ${now.toISOString()}::timestamptz ELSE ${channelLinkFail.windowStart} END`,
          },
        })
      return { ok: false, reason: 'invalid' } as const
    }
    await tx.update(channelLinkCode).set({ usedAt: now }).where(eq(channelLinkCode.id, hit.id))
    return { ok: true, userId: hit.userId } as const
  })
}
