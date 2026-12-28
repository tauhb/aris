import { screen, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { expect, test } from 'vitest'
import { Spaces } from '../src/settings/Spaces.tsx'
import { NewSpace } from '../src/shell/NewSpace.tsx'
import { fakeRpc } from './fake-rpc.ts'
import { mountWith } from './render-rpc.tsx'

const ketoan = { id: 's3', name: 'Kế toán', isPersonal: false, role: 'admin' as const, people: 3, bots: 2, groups: 1 }
const people = [
  { userId: 'u-minh', name: 'Minh Anh', email: 'may@anphat.vn', role: 'owner' as const, bots: ['Tín'] },
  { userId: 'u-lan', name: 'Lan', email: 'lan@anphat.vn', role: 'member' as const, bots: ['Hà'] },
  { userId: 'u-quan', name: 'Quân', email: 'quan@anphat.vn', role: 'admin' as const, bots: [] },
]
const fake = () => fakeRpc({
  spaces: [{ id: 's1', name: 'Cá nhân', isPersonal: true, role: 'owner', people: 1, bots: 2, groups: 0 }, ketoan, { id: 's4', name: 'Kho', isPersonal: false, role: 'member', people: 5, bots: 4, groups: 0 }],
  spaceMembers: { s3: people },
  orgMembers: [...people.map(({ userId, name, email }) => ({ userId, name, email, role: 'member' as const })), { userId: 'u-hoa', name: 'Hoà', email: 'hoa@anphat.vn', role: 'member' as const }],
})

test('danh sách: vai trò, số người, bot, nhóm; chỉ space mình quản trị mới mở được', async () => {
  mountWith(fake(), <Spaces />)
  expect(await screen.findByText('3 người · 2 bot · 1 nhóm')).toBeTruthy()
  expect(screen.getByText('5 người · 4 bot')).toBeTruthy()
  expect(screen.getByText('Chỉ bạn · 2 bot')).toBeTruthy()
  expect(screen.getByText('Của bạn')).toBeTruthy()
  expect(screen.queryByRole('button', { name: /Kho/ })).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: /Kế toán/ }))
  expect(await screen.findByText('Người trong space · 3')).toBeTruthy()
  expect(screen.getByText('may@anphat.vn · chủ Tín')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Gỡ Minh Anh' })).toBeNull()
})

test('thêm người: chỉ người trong công ty chưa ở space, chọn vai trò', async () => {
  const f = mountWith(fake(), <Spaces />)
  await userEvent.click(await screen.findByRole('button', { name: /Kế toán/ }))
  await userEvent.click(await screen.findByRole('button', { name: 'Thêm người' }))
  const dlg = screen.getByRole('dialog', { name: 'Thêm người vào Kế toán' })
  expect(within(dlg).queryByText('Lan')).toBeNull()
  await userEvent.click(within(dlg).getByRole('checkbox', { name: /Hoà/ }))
  await userEvent.click(within(dlg).getByRole('radio', { name: 'Quản trị' }))
  await userEvent.click(within(dlg).getByRole('button', { name: 'Thêm 1 người' }))
  expect(f.calls).toContainEqual(['spaces.addMembers', { spaceId: 's3', userIds: ['u-hoa'], role: 'admin' }])
})

test('gỡ người còn là chủ bot: hộp báo không gỡ được, chỉ có "Đã hiểu"; người khác: hộp xác nhận', async () => {
  const f = mountWith(fake(), <Spaces />)
  await userEvent.click(await screen.findByRole('button', { name: /Kế toán/ }))
  await userEvent.click(await screen.findByRole('button', { name: 'Gỡ Lan' }))
  const blocked = screen.getByRole('dialog', { name: 'Gỡ Lan khỏi Kế toán?' })
  expect(blocked.textContent).toContain('Lan còn là chủ của Hà trong Kế toán. Chuyển Hà cho người khác hoặc xoá Hà trước, rồi mới gỡ được Lan.')
  expect(within(blocked).queryByRole('button', { name: 'Gỡ Lan' })).toBeNull()
  await userEvent.click(within(blocked).getByRole('button', { name: 'Đã hiểu' }))
  await userEvent.click(screen.getByRole('button', { name: 'Gỡ Quân' }))
  const ok = screen.getByRole('dialog', { name: 'Gỡ Quân khỏi Kế toán?' })
  expect(ok.textContent).toContain('Thread riêng của Quân với các bot được giữ lại')
  await userEvent.click(within(ok).getByRole('button', { name: 'Gỡ Quân' }))
  expect(f.calls).toContainEqual(['spaces.removeMember', { spaceId: 's3', userId: 'u-quan' }])
})

test('Space mới: tên và người (có thể làm sau)', async () => {
  const f = mountWith(fake(), <NewSpace onClose={() => {}} onCreated={() => {}} />)
  await userEvent.type(screen.getByLabelText('Tên space'), 'Kinh doanh')
  await userEvent.click(screen.getByRole('checkbox', { name: /Hoà/ }))
  await userEvent.click(screen.getByRole('button', { name: 'Tạo space' }))
  expect(f.calls).toContainEqual(['spaces.create', { name: 'Kinh doanh', userIds: ['u-hoa'] }])
})
