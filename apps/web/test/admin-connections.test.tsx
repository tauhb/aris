import { screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { expect, test } from 'vitest'
import { OrgConnections } from '../src/admin/OrgConnections.tsx'
import { fakeRpc } from './fake-rpc.ts'
import { ADMIN_DATA, mountWith } from './admin-helpers.tsx'

const ALL = { all: true, spaceIds: [], departmentIds: [] }
const fresh = () => fakeRpc({
  role: 'owner', spaces: [{ id: 's-kt', name: 'Kế toán', isPersonal: false }],
  admin: structuredClone({
    ...ADMIN_DATA,
    connections: {
      shared: [
        { id: 'c-gm', kind: 'google_gmail', label: 'Gmail hỗ trợ khách', account: 'hotro@anphat.vn', creatorName: 'Hùng', status: 'ok', permissions: ['read', 'write', 'send'], canSend: true, scope: ALL, scopeText: 'Toàn công ty' },
        { id: 'c-dr', kind: 'composio_app', label: 'Google Drive', account: 'ketoan@anphat.vn', creatorName: 'Minh', status: 'ok', permissions: ['read'], canSend: false, scope: { all: false, spaceIds: [], departmentIds: ['d1'] }, scopeText: 'Phòng Kế toán' },
        { id: 'c-lc', kind: 'google_calendar', label: 'Lịch Google', account: 'lich@anphat.vn', creatorName: 'Hùng', status: 'needs_reauth', permissions: ['read', 'write'], canSend: false, scope: ALL, scopeText: 'Toàn công ty' },
      ],
      shareable: [{ id: 'c-mine', kind: 'google_gmail', label: 'Gmail của Minh', account: 'minh@anphat.vn', canSend: true }, { id: 'c-cal', kind: 'google_calendar', label: 'Lịch của Minh', account: 'minh@anphat.vn', canSend: false }],
    },
    policies: [
      { appKey: 'google_gmail', label: 'Gmail', kind: 'google_gmail', blocked: false, companyOnly: false, noMemberConnect: false },
      { appKey: 'composio:slack', label: 'Slack', kind: 'composio_app', blocked: false, companyOnly: false, noMemberConnect: true },
      { appKey: 'composio:hubspot', label: 'HubSpot', kind: 'composio_app', blocked: true, companyOnly: true, noMemberConnect: true },
    ],
  }) as never,
})

test('B5d: ô Gửi mờ ở Drive, đổi ô Ghi gọi setShared; app Chặn thì hai cột kia là –; câu không xem token', async () => {
  const f = fresh()
  mountWith(f, <OrgConnections />)
  expect(await screen.findByText('hotro@anphat.vn · Hùng tạo')).toBeTruthy()
  expect(screen.getByText('lich@anphat.vn · cần nối lại')).toBeTruthy()
  expect((screen.getByRole('checkbox', { name: 'Gửi Google Drive' }) as HTMLInputElement).disabled).toBe(true)
  expect((screen.getByRole('checkbox', { name: 'Gửi Gmail hỗ trợ khách' }) as HTMLInputElement).disabled).toBe(false)
  await userEvent.click(screen.getByRole('checkbox', { name: 'Ghi Google Drive' }))
  await waitFor(() => expect(f.calls).toContainEqual(['admin.connections.setShared', { connectionId: 'c-dr', shared: true, permissions: ['read', 'write'], scope: { all: false, spaceIds: [], departmentIds: ['d1'] } }]))
  await waitFor(() => expect((screen.getByRole('checkbox', { name: 'Ghi Google Drive' }) as HTMLInputElement).checked).toBe(true))
  // chính sách: HubSpot bị Chặn nên hai cột kia là –
  const hub = screen.getByText('HubSpot').closest('tr')!
  expect(within(hub).getAllByText('–').length).toBe(2)
  expect(within(hub).queryAllByRole('switch').length).toBe(1)
  expect(within(screen.getByText('Slack').closest('tr')!).getByText('Composio')).toBeTruthy()
  await userEvent.click(screen.getByRole('switch', { name: 'Chặn Slack' }))
  await waitFor(() => expect(f.calls).toContainEqual(['admin.policies.set', { appKey: 'composio:slack', label: 'Slack', blocked: true, companyOnly: false, noMemberConnect: true }]))
  expect(screen.getByText('Không cho tự kết nối: kết nối cũ của nhân sự vẫn còn đến khi bạn thu hồi ở Đồ của nhân sự.')).toBeTruthy()
  expect(screen.getByText(/Bạn quản lý kết nối nhưng không xem được token\./)).toBeTruthy()
  // khối nhúng: có Tìm kiếm web và Thiết lập kết nối, không có nút quay lại
  expect(screen.getByText('Thiết lập kết nối')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Về Kết nối' })).toBeNull()
  expect(await screen.findByText('Ứng dụng Google cho Gmail và Lịch')).toBeTruthy()
})

test('Thêm kết nối dùng chung: chọn kết nối của mình, quyền mặc định Đọc, phạm vi, Lưu gọi setShared shared true', async () => {
  const f = fresh()
  mountWith(f, <OrgConnections />)
  await userEvent.click(await screen.findByRole('button', { name: 'Thêm kết nối dùng chung' }))
  const dlg = await screen.findByRole('dialog', { name: 'Thêm kết nối dùng chung' })
  await userEvent.selectOptions(await within(dlg).findByRole('combobox', { name: 'Kết nối của bạn' }), 'c-cal')
  expect((within(dlg).getByRole('checkbox', { name: 'Đọc' }) as HTMLInputElement).checked).toBe(true)
  expect((within(dlg).getByRole('checkbox', { name: 'Ghi' }) as HTMLInputElement).checked).toBe(false)
  expect((within(dlg).getByRole('checkbox', { name: 'Gửi' }) as HTMLInputElement).disabled).toBe(true) // Lịch không có thao tác gửi
  await userEvent.click(within(dlg).getByRole('checkbox', { name: 'Ghi' }))
  await userEvent.click(within(dlg).getByRole('radio', { name: 'Chọn phòng ban và space' }))
  await userEvent.click(within(dlg).getByRole('checkbox', { name: 'Kinh doanh' }))
  await userEvent.click(within(dlg).getByRole('button', { name: 'Lưu' }))
  await waitFor(() => expect(f.calls).toContainEqual(['admin.connections.setShared', { connectionId: 'c-cal', shared: true, permissions: ['read', 'write'], scope: { all: false, spaceIds: [], departmentIds: ['d2'] } }]))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(await screen.findByText('minh@anphat.vn · Minh Anh tạo')).toBeTruthy()
})

test('menu …: Thôi dùng chung gọi setShared shared false; Sửa phạm vi mở hộp phạm vi', async () => {
  const f = fresh()
  mountWith(f, <OrgConnections />)
  await userEvent.click(await screen.findByRole('button', { name: 'Tuỳ chọn Google Drive' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Sửa phạm vi' }))
  const dlg = await screen.findByRole('dialog', { name: 'Sửa phạm vi Google Drive' })
  await userEvent.click(within(dlg).getByRole('radio', { name: 'Toàn công ty' }))
  await userEvent.click(within(dlg).getByRole('button', { name: 'Lưu' }))
  await waitFor(() => expect(f.calls).toContainEqual(['admin.connections.setShared', { connectionId: 'c-dr', shared: true, permissions: ['read'], scope: ALL }]))
  await userEvent.click(await screen.findByRole('button', { name: 'Tuỳ chọn Lịch Google' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Thôi dùng chung' }))
  await waitFor(() => expect(f.calls).toContainEqual(['admin.connections.setShared', { connectionId: 'c-lc', shared: false, permissions: ['read', 'write'], scope: ALL }]))
})

test('đang tải thì ghi Đang tải…, không hiện câu chưa có kết nối', () => {
  mountWith(fresh(), <OrgConnections />)
  expect(screen.getAllByText('Đang tải…').length).toBeGreaterThanOrEqual(2)
  expect(screen.queryByText(/Chưa có kết nối nào dùng chung/)).toBeNull()
})
