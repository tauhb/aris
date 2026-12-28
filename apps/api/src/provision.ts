import { and, eq, gt } from 'drizzle-orm'
import { consumeOwnerClaim, hashSignupToken, newWrappedSpaceKey, schema, type Db } from '@aris/db'
import { inviteError, type SignupEntry } from './signup.ts'

export async function provisionNewUser(db: Db, master: Buffer, u: { id: string; name: string; email: string }, opts: { defaultBudgetUsd?: number | null; /** ARIS_SIGNUP=invite: quyền vào đã kiểm ở signup.ts; tiêu thụ cùng giao dịch dựng công ty. */ entry?: SignupEntry } = {}) {
  return db.transaction(async (tx) => {
    const [existing] = await tx.select().from(schema.member).where(eq(schema.member.userId, u.id))
    if (existing) {
      const [sp] = await tx.select().from(schema.space).where(eq(schema.space.ownerId, u.id))
      const [b] = await tx.select().from(schema.bot).where(eq(schema.bot.ownerId, u.id))
      return { orgId: existing.organizationId, spaceId: sp.id, botId: b.id }
    }
    const { entry } = opts
    // Chế độ `invite`: chỉ đúng lời mời mang mã này; chế độ `open`: khớp theo email như trước.
    const open = and(eq(schema.invitation.email, u.email.toLowerCase()), eq(schema.invitation.status, 'pending'), gt(schema.invitation.expiresAt, new Date()))
    let invite: typeof schema.invitation.$inferSelect | undefined
    if (entry?.kind === 'invite') {
      // UPDATE có điều kiện: hai người cùng mã chỉ một người lấy được.
      ;[invite] = await tx.update(schema.invitation).set({ status: 'accepted' }).where(and(open, eq(schema.invitation.tokenHash, hashSignupToken(entry.token)))).returning()
      if (!invite) throw inviteError('INVITE_INVALID')
    } else if (entry?.kind === 'claim') {
      if (!(await consumeOwnerClaim(tx, entry.token, u.id))) throw inviteError('INVITE_INVALID')
    } else {
      ;[invite] = await tx.select().from(schema.invitation).where(open)
    }
    const orgId = invite?.organizationId ?? crypto.randomUUID()
    const spaceId = crypto.randomUUID()
    const botId = crypto.randomUUID()
    if (invite) {
      await tx.update(schema.invitation).set({ status: 'accepted' }).where(eq(schema.invitation.id, invite.id))
      await tx.insert(schema.member).values({ id: crypto.randomUUID(), organizationId: orgId, userId: u.id, role: invite.role ?? 'member' })
    } else {
      await tx.insert(schema.organization).values({ id: orgId, name: u.name, slug: `org-${orgId.slice(0, 8)}` })
      // NC15b: công ty mới chỉ có trần khi nhà vận hành đặt ARIS_DEFAULT_ORG_BUDGET_USD (mặc định không đặt; đổi theo anh 25/11/2026).
      if (opts.defaultBudgetUsd != null) await tx.insert(schema.budget).values({ orgId, scope: 'org', monthlyUsd: opts.defaultBudgetUsd.toFixed(6), updatedBy: u.id })
      await tx.insert(schema.member).values({ id: crypto.randomUUID(), organizationId: orgId, userId: u.id, role: 'owner' })
    }
    await tx.insert(schema.space).values({ id: spaceId, orgId, name: 'Cá nhân', isPersonal: true, ownerId: u.id })
    await tx.insert(schema.spaceMember).values({ spaceId, userId: u.id, orgId, role: 'owner' })
    await tx.insert(schema.spaceKey).values({ spaceId, orgId, wrappedKey: newWrappedSpaceKey(master, spaceId) })
    await tx.insert(schema.bot).values({ id: botId, orgId, spaceId, ownerId: u.id, name: 'Aris', mascot: 'aris', approvalMode: 'risky' })
    await tx.insert(schema.thread).values({ orgId, spaceId, botId, userId: u.id })
    return { orgId, spaceId, botId }
  })
}
