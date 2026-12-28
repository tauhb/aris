import { expect, test } from 'vitest'
import { ownerBlockText, spaceRoleLabel } from '../src/spaces.ts'

test('câu chặn gỡ người còn là chủ bot, một và nhiều bot', () => {
  expect(ownerBlockText('Lan', ['Hà'], 'Kế toán')).toBe('Lan còn là chủ của Hà trong Kế toán. Chuyển Hà cho người khác hoặc xoá Hà trước, rồi mới gỡ được Lan.')
  expect(ownerBlockText('Lan', ['Hà', 'Tín'], 'Kế toán')).toBe('Lan còn là chủ của Hà, Tín trong Kế toán. Chuyển Hà, Tín cho người khác hoặc xoá Hà, Tín trước, rồi mới gỡ được Lan.')
})

test('nhãn vai trò: Cá nhân là Của bạn', () => {
  expect(spaceRoleLabel({ role: 'owner', isPersonal: true })).toBe('Của bạn')
  expect(spaceRoleLabel({ role: 'owner', isPersonal: false })).toBe('Chủ space')
  expect(spaceRoleLabel({ role: 'admin', isPersonal: false })).toBe('Quản trị')
  expect(spaceRoleLabel({ role: 'member', isPersonal: false })).toBe('Thành viên')
})
