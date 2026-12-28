import { and, eq, isNull } from 'drizzle-orm'
import { isAdminRole, schema } from '@aris/db'
import type { Deps } from './deps.ts'

/**
 * Kiểm lại lúc nối (API đã kiểm lúc bắt đầu, nhưng giữa chừng có thể đổi): người nối vẫn ở công ty, vẫn ở space (quản trị thì thôi);
 * có botId (nối mới) thì bot vẫn dùng được và người nối vẫn có quyền đặt bot đó trả lời khách. Trả câu lỗi hoặc null.
 * Dùng chung cho quét mã Zalo cá nhân và nối bằng đăng nhập (Meta, Zalo OA).
 */
export async function connectRefused(d: Pick<Deps, 'sys'>, p: { orgId: string; spaceId: string; userId: string; botId?: string | null }): Promise<string | null> {
  const [mem] = await d.sys.select({ role: schema.member.role }).from(schema.member)
    .where(and(eq(schema.member.organizationId, p.orgId), eq(schema.member.userId, p.userId)))
  if (p.botId) {
    const b = schema.bot
    const [bot] = await d.sys.select({ orgId: b.orgId, spaceId: b.spaceId, ownerId: b.ownerId, engine: b.engine }).from(b)
      .where(and(eq(b.id, p.botId), isNull(b.archivedAt), isNull(b.deletedAt)))
    if (!bot || bot.orgId !== p.orgId || bot.spaceId !== p.spaceId) return 'Bot không còn dùng được'
    if (bot.engine === 'agent') return 'Bot chạy bằng CLI không trả lời khách được'
    if (!mem) return 'Bạn không còn ở công ty này'
    if (bot.ownerId !== p.userId && !isAdminRole(mem.role as 'owner' | 'admin' | 'member')) return 'Chỉ chủ bot hoặc quản trị mới đặt bot này trả lời khách'
  }
  if (!mem) return 'Bạn không còn ở công ty này'
  if (!isAdminRole(mem.role as 'owner' | 'admin' | 'member')) {
    const [sp] = await d.sys.select({ ownerId: schema.space.ownerId, orgId: schema.space.orgId }).from(schema.space).where(eq(schema.space.id, p.spaceId))
    const [sm] = await d.sys.select({ u: schema.spaceMember.userId }).from(schema.spaceMember)
      .where(and(eq(schema.spaceMember.spaceId, p.spaceId), eq(schema.spaceMember.userId, p.userId)))
    if (!sp || sp.orgId !== p.orgId || (sp.ownerId !== p.userId && !sm)) return 'Bạn không còn ở space này'
  }
  return null
}
