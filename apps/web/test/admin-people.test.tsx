import { screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { expect, test } from 'vitest'
import { PeopleStuff } from '../src/admin/PeopleStuff.tsx'
import { fakeRpc } from './fake-rpc.ts'
import { ADMIN_DATA, mountWith } from './admin-helpers.tsx'

const note = 'Công ty đã cấm tự kết nối Slack'
const slack = (id: string, ownerId: string, ownerName: string, extra: Record<string, unknown> = {}) => ({ id, ownerId, ownerName, kind: 'composio_app', label: 'Slack', appKey: 'composio:slack', account: `${ownerName.toLowerCase()}@anphat.vn`, status: 'ok', disabled: false, shared: false, note, ...extra })
const fresh = () => fakeRpc({
  role: 'owner', spaces: [{ id: 's-bh', name: 'Bán hàng', isPersonal: false }],
  admin: structuredClone({
    ...ADMIN_DATA,
    policies: [{ appKey: 'composio:slack', label: 'Slack', kind: 'composio_app', blocked: false, companyOnly: false, noMemberConnect: true }],
    people: {
      skills: [
        { id: 'sk1', name: 'bao-cao-cong-no', ownerId: 'u-lan', ownerName: 'Lan', ownerKind: 'user', source: 'bot', scopeText: 'Kế toán', mandatory: false, disabled: false, pending: false, bots: [{ id: 'b-tin', name: 'Tín', mascot: 'tron' }] },
        { id: 'sk2', name: 'kiem-ke-kho', ownerId: 'u-thao', ownerName: 'Thảo', ownerKind: 'user', source: 'taught', scopeText: 'Kho hàng', mandatory: false, disabled: false, pending: true, bots: [] },
        { id: 'sk3', name: 'gui-bao-gia-nhanh', ownerId: 'u-lan', ownerName: 'Lan', ownerKind: 'user', source: 'manual', scopeText: 'Bán hàng', mandatory: false, disabled: true, pending: false, bots: [] },
      ],
      connections: [slack('cn1', 'u-thao', 'Thảo'), slack('cn2', 'u-lan', 'Lan'), slack('cn3', 'u-1', 'Phong', { disabled: true })],
      bots: [{ id: 'b-mai', name: 'Mai', mascot: 'tron', spaceId: 's-bh', spaceName: 'Bán hàng', ownerId: 'u-lan', ownerName: 'Lan', skills: 2, connections: 1 }],
    },
    transferPreview: { removeConnections: [{ label: 'Gmail', account: 'lan@anphat.vn' }], removeSkills: ['viet-email-khach', 'tom-tat-hop-dong'], joinSpace: true, spaceName: 'Bán hàng', keep: { orgSkills: 1, sharedConnections: 1, routines: 2 } },
  }) as never,
})

test('B5e Skill: Chờ duyệt, Đọc mở nội dung, Tắt/Bật lại, Nâng lên công ty gọi promote với phạm vi', async () => {
  const f = fresh()
  mountWith(f, <PeopleStuff />)
  expect(await screen.findByText('bao-cao-cong-no')).toBeTruthy()
  expect(screen.getByText('Bot tạo · Kế toán')).toBeTruthy()
  expect(screen.getByText('Chờ duyệt công ty')).toBeTruthy()
  expect(screen.getByText('Đã tắt')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Bật lại gui-bao-gia-nhanh' })).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Nâng bao-cao-cong-no lên công ty' }))
  const dlg = await screen.findByRole('dialog', { name: 'Nâng bao-cao-cong-no lên công ty' })
  await userEvent.click(within(dlg).getByRole('radio', { name: 'Chọn phòng ban và space' }))
  await userEvent.click(within(dlg).getByRole('checkbox', { name: 'Kế toán' }))
  await userEvent.click(within(dlg).getByRole('button', { name: 'Nâng lên công ty' }))
  await waitFor(() => expect(f.calls).toContainEqual(['admin.skills.promote', { skillId: 'sk1', scope: { all: false, spaceIds: [], departmentIds: ['d1'] }, mandatory: false }]))
  await userEvent.click(screen.getByRole('button', { name: 'Tắt bao-cao-cong-no' }))
  await waitFor(() => expect(f.calls).toContainEqual(['admin.skills.setDisabled', { id: 'sk1', disabled: true }]))
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Người' }), 'u-thao')
  await waitFor(() => expect(f.calls).toContainEqual(['admin.people.skills', { userId: 'u-thao', q: undefined }]))
})

test('B5e Kết nối: ba dòng Slack ghi "Công ty đã cấm tự kết nối Slack", Thu hồi hỏi lại rồi gọi revoke; không có chữ token', async () => {
  const f = fresh()
  const { container } = mountWith(f, <PeopleStuff />)
  await userEvent.click(await screen.findByRole('tab', { name: /Kết nối/ }))
  expect(await screen.findAllByText(note)).toHaveLength(3)
  expect(screen.getByText('Bật lại', { selector: 'button' })).toBeTruthy()
  expect(container.querySelector('table')!.textContent).not.toMatch(/token/i)
  await userEvent.click(screen.getByRole('button', { name: 'Thu hồi Slack của Thảo' }))
  const dlg = await screen.findByRole('dialog', { name: 'Thu hồi kết nối' })
  expect(within(dlg).getByText('Thu hồi Slack của Thảo? Kết nối bị huỷ phía nhà cung cấp, Thảo phải nối lại nếu được phép.')).toBeTruthy()
  expect(f.calls.some(([n]) => n === 'admin.connections.revoke')).toBe(false)
  await userEvent.click(within(dlg).getByRole('button', { name: 'Thu hồi' }))
  await waitFor(() => expect(f.calls).toContainEqual(['admin.connections.revoke', { id: 'cn1' }]))
  await userEvent.click(screen.getByRole('button', { name: 'Tắt Slack của Lan' }))
  await waitFor(() => expect(f.calls).toContainEqual(['admin.connections.setDisabled', { id: 'cn2', disabled: true }]))
})

test('B5e Bot: hộp Chuyển chủ bot Mai hiện khối Khi chuyển từ transferPreview, nút "Chuyển cho Thảo" gọi transfer', async () => {
  const f = fresh()
  mountWith(f, <PeopleStuff />)
  await userEvent.click(await screen.findByRole('tab', { name: /Bot/ }))
  await userEvent.click(await screen.findByRole('button', { name: 'Chuyển chủ Mai' }))
  const dlg = await screen.findByRole('dialog', { name: 'Chuyển chủ bot Mai' })
  expect(within(dlg).getByText('Space Bán hàng · chủ hiện tại Lan')).toBeTruthy()
  expect((within(dlg).getByRole('button', { name: 'Chuyển chủ' }) as HTMLButtonElement).disabled).toBe(true)
  const sel = within(dlg).getByRole('combobox', { name: 'Chủ mới' })
  expect(within(sel).queryByRole('option', { name: /^Lan / })).toBeNull() // chủ cũ không nằm trong danh sách
  await userEvent.selectOptions(sel, 'u-thao')
  await waitFor(() => expect(f.calls).toContainEqual(['admin.bots.transferPreview', { botId: 'b-mai', newOwnerId: 'u-thao' }]))
  expect(await within(dlg).findByText('Gỡ Gmail cá nhân của Lan (lan@anphat.vn)')).toBeTruthy()
  expect(within(dlg).getByText(/Gỡ 2 skill cá nhân của Lan/)).toBeTruthy()
  expect(within(dlg).getByText('Thêm Thảo vào space Bán hàng')).toBeTruthy()
  expect(within(dlg).getByText('Giữ skill công ty, kết nối chung, lịch việc')).toBeTruthy()
  await userEvent.click(within(dlg).getByRole('button', { name: 'Chuyển cho Thảo' }))
  await waitFor(() => expect(f.calls).toContainEqual(['admin.bots.transfer', { botId: 'b-mai', newOwnerId: 'u-thao' }]))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  await waitFor(() => expect(within(screen.getByText('Mai').closest('tr')!).getByText('Thảo')).toBeTruthy())
})

test('B5e Bot: bộ lọc Space lấy từ admin.spaces.list (cả space quản trị chưa vào), lọc gọi people.bots với spaceId', async () => {
  const f = fakeRpc({ role: 'owner', spaces: [{ id: 's-me', name: 'Cá nhân', isPersonal: true }, { id: 's-kho', name: 'Kho hàng', isPersonal: false }], admin: structuredClone(ADMIN_DATA) as never })
  f.rpc.spaces.list = async () => []
  mountWith(f, <PeopleStuff />)
  await userEvent.click(await screen.findByRole('tab', { name: /Bot/ }))
  const sel = await screen.findByRole('combobox', { name: 'Space' })
  await waitFor(() => expect(within(sel).getAllByRole('option').map((o) => o.textContent)).toEqual(['Tất cả', 'Kho hàng']))
  await userEvent.selectOptions(sel, 's-kho')
  await waitFor(() => expect(f.calls).toContainEqual(['admin.people.bots', { userId: undefined, spaceId: 's-kho' }]))
})

test('đang tải thì ghi Đang tải…, không hiện câu không có skill', () => {
  mountWith(fresh(), <PeopleStuff />)
  expect(screen.getByText('Đang tải…')).toBeTruthy()
  expect(screen.queryByText('Không có skill nào khớp.')).toBeNull()
})
