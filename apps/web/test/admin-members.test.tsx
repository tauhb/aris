import { screen, waitFor, within, fireEvent } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { MembersDepts } from '../src/admin/MembersDepts.tsx'
import { fakeRpc } from './fake-rpc.ts'
import { ADMIN_DATA, mountWith } from './admin-helpers.tsx'

const fresh = () => fakeRpc({ role: 'owner', admin: structuredClone({ ...ADMIN_DATA, members: ADMIN_DATA.members.map((m) => ({ ...m, joinedAt: new Date(m.joinedAt) })) }) as never })

test('bảng thành viên: vai trò chủ khoá, đổi vai trò gọi setRole, ngày dd/mm/yyyy', async () => {
  const f = fresh()
  mountWith(f, <MembersDepts />)
  const row = (await screen.findByText('lan@anphat.vn')).closest('tr')!
  expect(within(row).getByText('10/03/2026')).toBeTruthy()
  const owner = screen.getByRole('combobox', { name: 'Vai trò của Minh' }) as HTMLSelectElement
  expect(owner.disabled).toBe(true)
  await userEvent.selectOptions(within(row).getByRole('combobox', { name: 'Vai trò của Lan' }), 'admin')
  await waitFor(() => expect(f.calls).toContainEqual(['admin.members.setRole', { userId: 'u-lan', role: 'admin' }]))
})

test('Phòng ban: tạo, đổi tên inline (Huỷ, Lưu), gán nhiều phòng ban cho một người', async () => {
  const f = fresh()
  mountWith(f, <MembersDepts />)
  await screen.findByText('lan@anphat.vn')
  // tạo
  await userEvent.click(screen.getByRole('button', { name: 'Phòng ban mới' }))
  await userEvent.type(screen.getByRole('textbox', { name: 'Tên phòng ban mới' }), 'Vận hành')
  await userEvent.click(screen.getByRole('button', { name: 'Lưu' }))
  await waitFor(() => expect(f.calls).toContainEqual(['admin.departments.create', { name: 'Vận hành' }]))
  expect(await screen.findByText('0 người')).toBeTruthy()
  // đổi tên: Huỷ không gọi, Lưu gọi
  await userEvent.click(screen.getByRole('button', { name: 'Đổi tên Kinh doanh' }))
  const input = screen.getByRole('textbox', { name: 'Tên mới của phòng ban' })
  expect(screen.getByText('Đang đổi tên từ Kinh doanh · 1 người')).toBeTruthy()
  await userEvent.clear(input); await userEvent.type(input, 'Kinh doanh và CSKH')
  await userEvent.click(screen.getByRole('button', { name: 'Huỷ' }))
  expect(f.calls.some(([n]) => n === 'admin.departments.rename')).toBe(false)
  await userEvent.click(screen.getByRole('button', { name: 'Đổi tên Kinh doanh' }))
  const input2 = screen.getByRole('textbox', { name: 'Tên mới của phòng ban' })
  await userEvent.clear(input2); await userEvent.type(input2, 'Kinh doanh và CSKH')
  await userEvent.click(screen.getByRole('button', { name: 'Lưu' }))
  await waitFor(() => expect(f.calls).toContainEqual(['admin.departments.rename', { id: 'd2', name: 'Kinh doanh và CSKH' }]))
  // gán nhiều phòng ban cho Thảo
  await userEvent.click(screen.getByRole('button', { name: 'Phòng ban của Thảo' }))
  await userEvent.click(screen.getByRole("checkbox", { name: "Kế toán" }))
  await waitFor(() => expect(f.calls).toContainEqual(['admin.members.setDepartments', { userId: 'u-thao', departmentIds: ['d1'] }]))
  await userEvent.click(await screen.findByRole('checkbox', { name: 'Kinh doanh và CSKH' }))
  await waitFor(() => expect(f.calls).toContainEqual(['admin.members.setDepartments', { userId: 'u-thao', departmentIds: ['d1', 'd2'] }]))
})

test('Mời thành viên: email và vai trò gọi members.invite', async () => {
  const f = fresh()
  mountWith(f, <MembersDepts />)
  await userEvent.click(await screen.findByRole('button', { name: 'Mời thành viên' }))
  const dlg = screen.getByRole('dialog', { name: 'Mời thành viên' })
  const send = within(dlg).getByRole('button', { name: 'Mời' }) as HTMLButtonElement
  expect(send.disabled).toBe(true)
  await userEvent.type(within(dlg).getByLabelText('Email'), 'vy@anphat.vn')
  await userEvent.selectOptions(within(dlg).getByLabelText('Vai trò'), 'admin')
  await userEvent.click(send)
  await waitFor(() => expect(f.calls).toContainEqual(['members.invite', { email: 'vy@anphat.vn', role: 'admin' }]))
  expect((await within(dlg).findByLabelText('Liên kết mời') as HTMLInputElement).value).toBe('https://aris.test/sign-up#invite=abc')
  expect(within(dlg).getByRole('status').textContent).toContain('chỉ hiện một lần')
  const write = vi.fn(async () => {})
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: write }, configurable: true })
  fireEvent.click(within(dlg).getByRole('button', { name: 'Chép liên kết' }))
  expect(write).toHaveBeenCalledWith('https://aris.test/sign-up#invite=abc')
  expect(await within(dlg).findByRole('button', { name: 'Đã chép' })).toBeTruthy()
})

test('đang tải thì ghi Đang tải…, chưa đếm 0 thành viên', () => {
  mountWith(fresh(), <MembersDepts />)
  expect(screen.getByText('Đang tải…')).toBeTruthy()
  expect(screen.queryByText(/0 thành viên/)).toBeNull()
})

test('Gỡ: chủ sở hữu và chính mình không có nút; hộp thoại nói rõ, bắt chọn người nhận khi còn bot', async () => {
  const f = fresh()
  mountWith(f, <MembersDepts />)
  await userEvent.click(await screen.findByRole('button', { name: 'Gỡ Lan' }))
  expect(screen.queryByRole('button', { name: 'Gỡ Minh' })).toBeNull()
  const dlg = screen.getByRole('dialog', { name: 'Gỡ Lan khỏi công ty' })
  expect(await within(dlg).findByText(/Chuyển 1 bot cho người nhận/)).toBeTruthy()
  expect(within(dlg).getByText(/Mất quyền vào công ty ngay/)).toBeTruthy()
  expect(within(dlg).getByText('Tắt 1 kết nối dùng chung của họ')).toBeTruthy()
  const go = within(dlg).getByRole('button', { name: 'Gỡ Lan' }) as HTMLButtonElement
  expect(go.disabled).toBe(true)
  const pick = within(dlg).getByLabelText('Người nhận') as HTMLSelectElement
  expect([...pick.options].map((o) => o.value)).toEqual(['', 'u1', 'u-thao'])
  await userEvent.selectOptions(pick, 'u-thao')
  await userEvent.click(go)
  await waitFor(() => expect(f.calls).toContainEqual(['admin.members.remove', { userId: 'u-lan', receiverId: 'u-thao' }]))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  await waitFor(() => expect(screen.queryByText('lan@anphat.vn')).toBeNull())
})

test('Gỡ: nêu Zalo cá nhân bị ngắt, máy tạm dừng, webhook và khoá model còn chạy; số 0 thì không hiện dòng', async () => {
  const f = fresh()
  const preview = f.rpc.admin.members.removePreview
  f.rpc.admin.members.removePreview = async (i) => ({ ...(await preview(i)), closedChannels: [{ id: 'z', name: 'Zalo Lan' }], pausedMachines: 2, webhooks: [{ id: 'r', name: 'Đơn hàng mới' }], companyModelKeys: 1 })
  mountWith(f, <MembersDepts />)
  await userEvent.click(await screen.findByRole('button', { name: 'Gỡ Lan' }))
  const dlg = screen.getByRole('dialog')
  expect(await within(dlg).findByText('Zalo cá nhân Zalo Lan bị ngắt, hội thoại được giữ nhưng không ai trong công ty xem được')).toBeTruthy()
  expect(within(dlg).getByText('Tạm dừng 2 máy dùng chung')).toBeTruthy()
  expect(within(dlg).getByText('1 webhook vẫn bật, nên đổi khoá')).toBeTruthy()
  expect(within(dlg).getByText(': Đơn hàng mới')).toBeTruthy()
  expect(within(dlg).getByText('1 khoá model họ thêm cho công ty vẫn chạy')).toBeTruthy()
  expect(within(dlg).getByText(/mời lại thì phải bật lại lịch, workflow, kết nối và kênh/)).toBeTruthy()
  await userEvent.click(within(dlg).getByRole('button', { name: 'Huỷ' }))
  f.rpc.admin.members.removePreview = preview
  await userEvent.click(screen.getByRole('button', { name: 'Gỡ Thảo' }))
  const other = screen.getByRole('dialog')
  await within(other).findByText(/Mất quyền vào công ty ngay/)
  for (const x of [/máy dùng chung/, /webhook/, /khoá model/, /Zalo/]) expect(within(other).queryByText(x)).toBeNull()
})
