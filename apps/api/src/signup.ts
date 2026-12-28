// N1: ai được tạo tài khoản khi ARIS_SIGNUP=invite. Mã bí mật đi trong header; đường không gửi được header bị từ chối.
import { APIError } from 'better-auth/api'
import { and, eq, gt } from 'drizzle-orm'
import { hashSignupToken, ownerClaimValid, schema, type Db } from '@aris/db'

export const SIGNUP_TOKEN_HEADER = 'x-aris-signup-token'
export type SignupEntry = { kind: 'claim' | 'invite'; token: string }

const MESSAGES = {
  INVITE_REQUIRED: 'Cần liên kết mời từ quản trị công ty.',
  INVITE_INVALID: 'Liên kết không dùng được (sai, hết hạn hoặc đã dùng).',
  INVITE_EMAIL_MISMATCH: 'Liên kết mời này dành cho email khác.',
}
export const inviteError = (code: keyof typeof MESSAGES) => new APIError('FORBIDDEN', { code, message: MESSAGES[code] })

/** Chỉ kiểm, không tiêu thụ: tiêu thụ nằm trong giao dịch dựng công ty (provision.ts). */
export async function signupEntry(db: Db, email: string, headers: Headers | undefined): Promise<SignupEntry> {
  const token = headers?.get(SIGNUP_TOKEN_HEADER)
  if (!token) throw inviteError('INVITE_REQUIRED')
  const [invite] = await db.select().from(schema.invitation).where(eq(schema.invitation.tokenHash, hashSignupToken(token)))
  if (invite) {
    if (invite.status !== 'pending' || invite.expiresAt <= new Date()) throw inviteError('INVITE_INVALID')
    if (invite.email !== email.toLowerCase()) throw inviteError('INVITE_EMAIL_MISMATCH')
    return { kind: 'invite', token }
  }
  if (await ownerClaimValid(db, token)) return { kind: 'claim', token }
  throw inviteError('INVITE_INVALID')
}

/**
 * Người đã bị gỡ khỏi công ty còn tài khoản nên không đăng ký lại được: đăng nhập rồi nhận lời mời mới.
 * Phiên chứng minh danh tính, mã chứng minh lời mời; chỉ có liên kết thì không vào được.
 */
export async function rejoinByInvite(db: Db, user: { id: string; email: string }, token: string | undefined): Promise<'ok' | 'member' | 'invalid'> {
  if (!token) return 'invalid'
  return db.transaction(async (tx) => {
    // Khoá dòng người dùng: hai lượt song song không thêm hai thành viên.
    await tx.select().from(schema.user).where(eq(schema.user.id, user.id)).for('update')
    if ((await tx.select().from(schema.member).where(eq(schema.member.userId, user.id))).length) return 'member'
    const [invite] = await tx.select().from(schema.invitation).where(and(
      eq(schema.invitation.tokenHash, hashSignupToken(token)), eq(schema.invitation.email, user.email.toLowerCase()),
      eq(schema.invitation.status, 'pending'), gt(schema.invitation.expiresAt, new Date())))
    if (!invite) return 'invalid'
    // Chỉ cho vào lại công ty đã có sẵn không gian riêng của người này; không dựng mới ở đây.
    const [space] = await tx.select().from(schema.space).where(and(eq(schema.space.ownerId, user.id), eq(schema.space.orgId, invite.organizationId)))
    if (!space) return 'invalid'
    // Có điều kiện: lời mời vừa bị huỷ hay thay (mời lại) thì không nhận.
    const taken = await tx.update(schema.invitation).set({ status: 'accepted' }).where(and(eq(schema.invitation.id, invite.id), eq(schema.invitation.status, 'pending'))).returning({ id: schema.invitation.id })
    if (!taken.length) return 'invalid'
    await tx.insert(schema.member).values({ id: crypto.randomUUID(), organizationId: invite.organizationId, userId: user.id, role: invite.role ?? 'member' })
    return 'ok'
  })
}
