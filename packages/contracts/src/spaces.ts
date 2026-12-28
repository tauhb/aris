import { z } from 'zod'
import { Space } from './models.ts'

export const SpaceRole = z.enum(['owner', 'admin', 'member'])
export type SpaceRole = z.infer<typeof SpaceRole>
export const SpaceListItem = Space.extend({ role: SpaceRole, people: z.number().int(), bots: z.number().int(), groups: z.number().int() })
export type SpaceListItem = z.infer<typeof SpaceListItem>
export const SpaceMember = z.object({
  userId: z.string(), name: z.string(), email: z.string(), role: SpaceRole,
  /** Tên bot người này là chủ trong space, chưa xoá hẳn (bot lưu trữ vẫn tính). */
  bots: z.array(z.string()),
})
export type SpaceMember = z.infer<typeof SpaceMember>

/** Câu chặn gỡ người còn là chủ bot (bản vẽ màn 4). API và web dùng chung. */
export function ownerBlockText(name: string, bots: string[], space: string): string {
  const list = bots.join(', ')
  return `${name} còn là chủ của ${list} trong ${space}. Chuyển ${list} cho người khác hoặc xoá ${list} trước, rồi mới gỡ được ${name}.`
}

/** Nhãn vai trò ở danh sách space. */
export function spaceRoleLabel(s: { role: SpaceRole; isPersonal: boolean }): string {
  if (s.isPersonal) return 'Của bạn'
  return { owner: 'Chủ space', admin: 'Quản trị', member: 'Thành viên' }[s.role]
}
