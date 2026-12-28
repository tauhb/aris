import { screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { expect, test } from 'vitest'
import { OrgSkills } from '../src/admin/OrgSkills.tsx'
import { fakeRpc } from './fake-rpc.ts'
import { ADMIN_DATA, mountWith } from './admin-helpers.tsx'

const fresh = (extra: Record<string, unknown> = {}) => {
  const f = fakeRpc({
    role: 'owner', spaces: [{ id: 's-kt', name: 'Kế toán', isPersonal: false }, { id: 's-bh', name: 'Bán hàng', isPersonal: false }],
    admin: structuredClone({ ...ADMIN_DATA, ...extra }) as never,
  })
  return f
}
const SCOPE = { all: false, departmentIds: ['d2'], spaceIds: ['s-bh'] }

test('Duyệt: đổi phạm vi gọi approvePreview, khối Sau khi duyệt nêu Tín bị gỡ gán, Duyệt gọi approve đúng scope', async () => {
  const f = fresh({ approvePreview: { requesterName: 'Lan', unassignBots: [{ id: 'b-tin', name: 'Tín' }] } })
  mountWith(f, <OrgSkills org="An Phát" />)
  await userEvent.click(await screen.findByRole('tab', { name: /Chờ duyệt/ }))
  expect(screen.getByText('Lan đề xuất')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Duyệt' }))
  const dlg = await screen.findByRole('dialog', { name: 'Duyệt viet-email-khach' })
  expect(await within(dlg).findByText('Trả lời khách theo giọng An Phát.')).toBeTruthy()
  await waitFor(() => expect(f.calls).toContainEqual(['admin.skills.approvePreview', { requestId: 'r1', scope: { all: true, spaceIds: [], departmentIds: [] } }]))
  await userEvent.click(within(dlg).getByRole('radio', { name: 'Chọn phòng ban và space' }))
  expect(within(dlg).getByText('Bot dùng được khi chủ bot thuộc một phòng ban được tích hoặc bot ở một space được tích.')).toBeTruthy()
  const approve = within(dlg).getByRole('button', { name: 'Duyệt' }) as HTMLButtonElement
  expect(approve.disabled).toBe(true) // chưa tích gì thì chưa duyệt được
  await userEvent.click(within(dlg).getByRole('checkbox', { name: 'Kinh doanh' }))
  await userEvent.click(within(dlg).getByRole('checkbox', { name: 'Bán hàng' }))
  await waitFor(() => expect(f.calls).toContainEqual(['admin.skills.approvePreview', { requestId: 'r1', scope: SCOPE }]))
  expect(await within(dlg).findByText(/Lan không còn bản cá nhân; skill thành skill công ty, Lan ghi là tác giả\./)).toBeTruthy()
  expect(within(dlg).getByText(/Tín ngoài phạm vi, sẽ bị gỡ gán\./)).toBeTruthy()
  await userEvent.click(within(dlg).getByRole('checkbox', { name: 'Bắt buộc' }))
  await userEvent.click(approve)
  await waitFor(() => expect(f.calls).toContainEqual(['admin.skills.approve', { requestId: 'r1', scope: SCOPE, mandatory: true }]))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})

test('Toàn công ty: gửi scope all, bỏ ô tích đã chọn', async () => {
  const f = fresh()
  mountWith(f, <OrgSkills org="An Phát" />)
  await userEvent.click(await screen.findByRole('tab', { name: /Chờ duyệt/ }))
  await userEvent.click(screen.getByRole('button', { name: 'Duyệt' }))
  const dlg = await screen.findByRole('dialog', { name: 'Duyệt viet-email-khach' })
  await userEvent.click(within(dlg).getByRole('radio', { name: 'Chọn phòng ban và space' }))
  await userEvent.click(within(dlg).getByRole('checkbox', { name: 'Kinh doanh' }))
  await userEvent.click(within(dlg).getByRole('radio', { name: 'Toàn công ty' }))
  await userEvent.click(within(dlg).getByRole('button', { name: 'Duyệt' }))
  await waitFor(() => expect(f.calls).toContainEqual(['admin.skills.approve', { requestId: 'r1', scope: { all: true, spaceIds: [], departmentIds: [] }, mandatory: false }]))
})

test('Từ chối: nút tắt khi chưa có lý do; gửi reason', async () => {
  const f = fresh()
  mountWith(f, <OrgSkills org="An Phát" />)
  await userEvent.click(await screen.findByRole('tab', { name: /Chờ duyệt/ }))
  await userEvent.click(screen.getByRole('button', { name: 'Từ chối' }))
  const dlg = await screen.findByRole('dialog', { name: 'Từ chối viet-email-khach' })
  const reject = within(dlg).getByRole('button', { name: 'Từ chối' }) as HTMLButtonElement
  expect(reject.disabled).toBe(true)
  expect(within(dlg).getByText('Lan thấy lý do này ở Skills và Kết nối → Skills của tôi, sửa skill rồi đề xuất lại được.')).toBeTruthy()
  expect(within(dlg).getByText('Skill vẫn là skill cá nhân của Lan, Tín vẫn dùng như trước.')).toBeTruthy()
  await userEvent.type(within(dlg).getByLabelText(/Lý do/), '   ')
  expect(reject.disabled).toBe(true)
  await userEvent.type(within(dlg).getByLabelText(/Lý do/), 'Trùng với skill công ty')
  expect(reject.disabled).toBe(false)
  await userEvent.click(reject)
  await waitFor(() => expect(f.calls).toContainEqual(['admin.skills.reject', { requestId: 'r1', reason: 'Trùng với skill công ty' }]))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})

test('tab Đang dùng: nguồn, phạm vi, tác giả; trình sửa lưu và lưu trữ', async () => {
  const f = fresh()
  mountWith(f, <OrgSkills org="An Phát" />)
  const row = (await screen.findByText('doi-soat-hoa-don')).closest('tr')!
  expect(within(row).getByText('Bắt buộc')).toBeTruthy()
  expect(within(row).getByText('Toàn công ty')).toBeTruthy()
  expect(within(row).getByText('Hùng')).toBeTruthy()
  await userEvent.click(within(row).getByRole('button'))
  const dlg = await screen.findByRole('dialog', { name: 'Sửa doi-soat-hoa-don' })
  expect(await within(dlg).findByDisplayValue('Đối soát từng dòng.')).toBeTruthy()
  await userEvent.clear(within(dlg).getByLabelText('Mô tả')); await userEvent.type(within(dlg).getByLabelText('Mô tả'), 'Mô tả mới')
  await userEvent.click(within(dlg).getByRole('button', { name: 'Lưu' }))
  await waitFor(() => expect(f.calls).toContainEqual(['admin.skills.save', { id: 'ks1', name: 'doi-soat-hoa-don', description: 'Mô tả mới', body: 'Đối soát từng dòng.', scope: { all: true, spaceIds: [], departmentIds: [] }, mandatory: true }]))
  await userEvent.click(await screen.findByText('doi-soat-hoa-don'))
  const dlg2 = await screen.findByRole('dialog', { name: 'Sửa doi-soat-hoa-don' })
  await userEvent.click(within(dlg2).getByRole('button', { name: 'Lưu trữ' }))
  await waitFor(() => expect(f.calls).toContainEqual(['admin.skills.archive', { id: 'ks1' }]))
})

test('Skill công ty mới: kiểm tra tên rồi gọi save không id', async () => {
  const f = fresh()
  mountWith(f, <OrgSkills org="An Phát" />)
  await userEvent.click(await screen.findByRole('button', { name: 'Skill công ty mới' }))
  const dlg = screen.getByRole('dialog', { name: 'Skill công ty mới' })
  await userEvent.type(within(dlg).getByLabelText('Tên'), 'Sai Tên')
  await userEvent.click(within(dlg).getByRole('button', { name: 'Lưu' }))
  expect((await within(dlg).findByRole('alert')).textContent).toContain('Tên chỉ gồm chữ thường')
  expect(f.calls.some(([n]) => n === 'admin.skills.save')).toBe(false)
  await userEvent.clear(within(dlg).getByLabelText('Tên')); await userEvent.type(within(dlg).getByLabelText('Tên'), 'quy-trinh-moi')
  await userEvent.type(within(dlg).getByLabelText('Mô tả'), 'Mô tả')
  await userEvent.type(within(dlg).getByLabelText('Nội dung'), 'Thân')
  await userEvent.click(within(dlg).getByRole('button', { name: 'Lưu' }))
  await waitFor(() => expect(f.calls).toContainEqual(['admin.skills.save', { id: undefined, name: 'quy-trinh-moi', description: 'Mô tả', body: 'Thân', scope: { all: true, spaceIds: [], departmentIds: [] }, mandatory: false }]))
})

test('ô chọn phạm vi lấy space từ admin.spaces.list: có space quản trị chưa vào, không có space Cá nhân', async () => {
  const f = fakeRpc({
    role: 'owner', spaces: [{ id: 's-me', name: 'Cá nhân', isPersonal: true }, { id: 's-kho', name: 'Kho hàng', isPersonal: false }],
    admin: structuredClone(ADMIN_DATA) as never,
  })
  // Đường cũ (RLS) chỉ trả space của người gọi: quản trị không phải thành viên Kho hàng.
  f.rpc.spaces.list = async () => [{ id: 's-me', name: 'Cá nhân', isPersonal: true, role: 'owner', people: 1, bots: 0, groups: 0 }]
  mountWith(f, <OrgSkills org="An Phát" />)
  await userEvent.click(await screen.findByRole('button', { name: 'Skill công ty mới' }))
  const dlg = screen.getByRole('dialog', { name: 'Skill công ty mới' })
  await userEvent.click(within(dlg).getByRole('radio', { name: 'Chọn phòng ban và space' }))
  expect(await within(dlg).findByRole('checkbox', { name: 'Kho hàng' })).toBeTruthy()
  expect(within(dlg).queryByRole('checkbox', { name: 'Cá nhân' })).toBeNull()
  expect(f.calls.some(([n]) => n === 'admin.spaces.list')).toBe(true)
})

test('đang tải thì ghi Đang tải…, không hiện câu chưa có skill', () => {
  mountWith(fresh(), <OrgSkills org="An Phát" />)
  expect(screen.getByText('Đang tải…')).toBeTruthy()
  expect(screen.queryByText(/Công ty chưa có skill nào/)).toBeNull()
})
