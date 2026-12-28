import { screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { expect, test } from 'vitest'
import { PluginsApi } from '../src/admin/PluginsApi.tsx'
import { ADMIN_DATA, mountWith } from './admin-helpers.tsx'
import { Connections } from '../src/settings/Connections.tsx'
import { Plugins } from '../src/settings/PluginBlock.tsx'
import { fakeRpc } from './fake-rpc.ts'
import { mountWith as mountPlain } from './render-rpc.tsx'

const ITEMS = {
  items: [
    { kind: 'plugin' as const, id: 'p-hd', name: 'hoa-don-dien-tu', detail: '0.3.0 · d4e5f60', scope: { all: false, spaceIds: [], departmentIds: ['d1'] }, scopeText: 'Phòng Kế toán' },
    { kind: 'openapi' as const, id: 'cn-erp', name: 'ERP An Phát', detail: 'OpenAPI', scope: { all: false, spaceIds: [], departmentIds: ['d1'] }, scopeText: 'Phòng Kế toán' },
  ],
  personal: [{ kind: 'openapi' as const, id: 'cn-lan', name: 'ERP cá nhân', ownerName: 'Lan' }],
}
const REQ = { requestId: 'r1', targetKind: 'plugin' as const, targetId: 'p-lan', name: 'ban-hang-b2b', kindLabel: 'Plugin', requesterId: 'u-lan', requesterName: 'Lan', createdAt: new Date(2026, 10, 9), skills: 4, mcp: 1, operations: 0 }
const fake = (over: Record<string, unknown> = {}) => fakeRpc({ admin: { ...ADMIN_DATA, pluginsApi: ITEMS, installRequests: [REQ], orgPolicy: { memberInstall: true, internalAllow: ['erp.anphat.local', '10.20.0.0/16'] }, ...over } } as never)

test('Đang dùng: bảng plugin và nguồn công ty kèm phạm vi; thẻ Của nhân sự; Chính sách có công tắc, ô địa chỉ và ghi chú aris luôn bị chặn', async () => {
  mountWith(fake(), <PluginsApi />)
  expect(await screen.findByRole('heading', { name: 'Plugin và API' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Cài plugin cho công ty' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Thêm nguồn cho công ty' })).toBeTruthy()
  const row = (await screen.findByText('ERP An Phát')).closest('tr') as HTMLElement
  expect(within(row).getByText('OpenAPI').tagName).toBe('B')
  expect(within(row).getByText('Phòng Kế toán')).toBeTruthy()
  // Plugin: cột Loại ghi "Plugin", phiên bản · commit nằm dưới tên.
  const prow = screen.getByText('hoa-don-dien-tu').closest('tr') as HTMLElement
  const cells = within(prow).getAllByRole('cell')
  expect(cells[1]!.textContent).toBe('Plugin')
  expect(within(cells[0]!).getByText('0.3.0 · d4e5f60')).toBeTruthy()
  expect(screen.getByText('ERP cá nhân')).toBeTruthy()
  expect((await screen.findByRole('switch', { name: 'Nhân sự tự cài plugin và thêm nguồn API' })).getAttribute('aria-checked')).toBe('true')
  await waitFor(() => expect((screen.getByLabelText('Địa chỉ nội bộ được phép') as HTMLTextAreaElement).value).toBe('erp.anphat.local\n10.20.0.0/16'))
  expect(screen.getByText('Địa chỉ của aris luôn bị chặn')).toBeTruthy()
})

test('Chính sách: tắt công tắc và sửa danh sách rồi Lưu gửi một lần; mục sai báo lỗi máy chủ', async () => {
  const f = fake()
  mountWith(f, <PluginsApi />)
  await userEvent.click(await screen.findByRole('switch', { name: 'Nhân sự tự cài plugin và thêm nguồn API' }))
  const box = screen.getByLabelText('Địa chỉ nội bộ được phép')
  await userEvent.clear(box)
  await userEvent.type(box, 'erp.anphat.local{enter}*')
  await userEvent.click(screen.getByRole('button', { name: 'Lưu' }))
  expect((await screen.findByRole('alert')).textContent).toBe('Mục không hợp lệ: *')
  await userEvent.clear(box)
  await userEvent.type(box, 'ERP.anphat.local')
  await userEvent.click(screen.getByRole('button', { name: 'Lưu' }))
  await waitFor(() => expect(f.calls.filter(([k]) => k === 'admin.orgPolicy.set').at(-1)).toEqual(['admin.orgPolicy.set', { memberInstall: false, internalAllow: ['ERP.anphat.local'] }]))
  expect(await screen.findByDisplayValue('erp.anphat.local')).toBeTruthy()
})

test('Chờ duyệt: Duyệt mở hộp có phạm vi và ghi chú sau khi duyệt; Từ chối cần lý do', async () => {
  const f = fake()
  mountWith(f, <PluginsApi />)
  await userEvent.click(await screen.findByRole('tab', { name: /Chờ duyệt/ }))
  expect(await screen.findByText('Plugin · Lan đề xuất 09/11')).toBeTruthy()
  expect(screen.getByText('4 skill · 1 nguồn MCP')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Duyệt' }))
  const dlg = screen.getByRole('dialog', { name: 'Duyệt plugin ban-hang-b2b' })
  expect(within(dlg).getByText('thành đồ của công ty, Lan không còn bản cá nhân')).toBeTruthy()
  await userEvent.click(within(dlg).getByRole('radio', { name: 'Chọn phòng ban và space' }))
  await userEvent.click(within(dlg).getByRole('checkbox', { name: 'Kinh doanh' }))
  await userEvent.click(within(dlg).getByRole('button', { name: 'Duyệt' }))
  await waitFor(() => expect(f.calls).toContainEqual(['admin.installRequests.approve', { requestId: 'r1', scope: { all: false, departmentIds: ['d2'], spaceIds: [] } }]))
})

test('Từ chối: hộp lý do dùng chung với skill; nút Từ chối mờ khi chưa có lý do', async () => {
  const f = fake()
  mountWith(f, <PluginsApi />)
  await userEvent.click(await screen.findByRole('tab', { name: /Chờ duyệt/ }))
  await userEvent.click(await screen.findByRole('button', { name: 'Từ chối' }))
  const dlg = screen.getByRole('dialog')
  expect((within(dlg).getByRole('button', { name: 'Từ chối' }) as HTMLButtonElement).disabled).toBe(true)
  await userEvent.type(within(dlg).getByRole('textbox'), 'Trùng bộ có sẵn')
  await userEvent.click(within(dlg).getByRole('button', { name: 'Từ chối' }))
  await waitFor(() => expect(f.calls).toContainEqual(['admin.installRequests.reject', { requestId: 'r1', reason: 'Trùng bộ có sẵn' }]))
})

test('Sửa phạm vi và Gỡ từ menu ba chấm', async () => {
  const f = fake()
  mountWith(f, <PluginsApi />)
  await userEvent.click(await screen.findByRole('button', { name: 'Thao tác với ERP An Phát' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Sửa phạm vi' }))
  const dlg = screen.getByRole('dialog')
  await userEvent.click(within(dlg).getByRole('radio', { name: 'Toàn công ty' }))
  await userEvent.click(within(dlg).getByRole('button', { name: 'Lưu' }))
  await waitFor(() => expect(f.calls).toContainEqual(['admin.pluginsApi.setScope', { kind: 'source', id: 'cn-erp', scope: { all: true, departmentIds: [], spaceIds: [] } }]))
  await userEvent.click(await screen.findByRole('button', { name: 'Thao tác với hoa-don-dien-tu' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Gỡ' }))
  await userEvent.click(screen.getByRole('button', { name: 'Gỡ hẳn' }))
  await waitFor(() => expect(f.calls).toContainEqual(['admin.pluginsApi.remove', { kind: 'plugin', id: 'p-hd' }]))
})

const SHA = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678'
const ROW = { id: 'p1', name: 'ban-hang-b2b', version: '1.2.0', commitShort: 'a1b2c3d', skills: 4, sources: 0, company: false, mine: true }
const DETAIL = { id: 'p1', name: 'ban-hang-b2b', version: '1.2.0', description: '', repoUrl: 'https://github.com/an-phat/ban-hang-b2b', ref: 'main', subdir: '', commitSha: SHA, installerName: 'Lan', createdAt: new Date(2026, 10, 9), company: false, canManage: true, scopeText: '', skills: [], sources: [], skipped: [], promotion: null }
const PROMO = { decidedByName: null, decidedAt: null, createdAt: new Date(2026, 10, 9) }
const plugin = (promotion: unknown) => fakeRpc({ conn: { apiSources: [], canInstall: true }, plugins: { list: [ROW], detail: { p1: { ...DETAIL, promotion } as never } } })

test('Nhân sự: chi tiết plugin cá nhân có Đề xuất lên công ty; đang chờ thì mờ kèm Rút đề xuất; bị từ chối hiện lý do', async () => {
  const f = plugin(null)
  mountPlain(f, <Plugins />)
  await userEvent.click(await screen.findByText('ban-hang-b2b'))
  await userEvent.click(await screen.findByRole('button', { name: 'Đề xuất lên công ty' }))
  await waitFor(() => expect(f.calls).toContainEqual(['promotions.propose', { targetKind: 'plugin', targetId: 'p1' }]))
})

test('Nhân sự: plugin đang chờ duyệt', async () => {
  const f = plugin({ ...PROMO, status: 'pending', reason: null })
  mountPlain(f, <Plugins />)
  await userEvent.click(await screen.findByText('ban-hang-b2b'))
  expect((await screen.findByRole('button', { name: 'Đang chờ duyệt' }) as HTMLButtonElement).disabled).toBe(true)
  await userEvent.click(screen.getByRole('button', { name: 'Rút đề xuất' }))
  await waitFor(() => expect(f.calls).toContainEqual(['promotions.withdraw', { targetKind: 'plugin', targetId: 'p1' }]))
})

test('Nhân sự: plugin bị từ chối hiện lý do', async () => {
  mountPlain(plugin({ ...PROMO, status: 'rejected', reason: 'Trùng bộ có sẵn' }), <Plugins />)
  await userEvent.click(await screen.findByText('ban-hang-b2b'))
  expect(await screen.findByText('Bị từ chối: Trùng bộ có sẵn')).toBeTruthy()
})

test('Nhân sự: nguồn cá nhân có mục Đề xuất lên công ty và dòng phụ theo trạng thái', async () => {
  const row = { connectorId: 'cn-lan', kind: 'openapi' as const, label: 'ERP cá nhân', authType: 'none' as const, keyHint: null, status: null, company: false, mine: true, operations: 3, reloadable: false }
  const f = fakeRpc({ conn: { apiSources: [{ ...row, promotion: null }, { ...row, connectorId: 'cn-b', label: 'Kho B', promotion: { ...PROMO, status: 'rejected' as const, reason: 'Thiếu mô tả' } }, { ...row, connectorId: 'cn-c', label: 'Kho C', promotion: { ...PROMO, status: 'pending' as const, reason: null } }], canInstall: true } })
  mountPlain(f, <Connections />)
  expect(await screen.findByText('OpenAPI · Không cần đăng nhập · bị từ chối: Thiếu mô tả')).toBeTruthy()
  expect(screen.getByText('OpenAPI · Không cần đăng nhập · đang chờ duyệt')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Thao tác với ERP cá nhân' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Đề xuất lên công ty' }))
  await waitFor(() => expect(f.calls).toContainEqual(['promotions.propose', { targetKind: 'connector', targetId: 'cn-lan' }]))
})

test('Đang dùng: máy chủ MCP công ty (không thuộc plugin) có dòng loại MCP, Sửa phạm vi và Gỡ', async () => {
  const f = fake({ pluginsApi: { items: [...ITEMS.items, { kind: 'mcp' as const, id: 'cn-crm', name: 'crm-cong-ty', detail: 'MCP', scope: { all: true, spaceIds: [], departmentIds: [] }, scopeText: 'Toàn công ty' }], personal: [] } })
  mountWith(f, <PluginsApi />)
  const row = (await screen.findByText('crm-cong-ty')).closest('tr') as HTMLElement
  expect(within(row).getByText('MCP').tagName).toBe('B')
  await userEvent.click(within(row).getByRole('button', { name: 'Thao tác với crm-cong-ty' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Gỡ' }))
  await userEvent.click(within(row).getByRole('button', { name: 'Gỡ hẳn' }))
  await waitFor(() => expect(f.calls).toContainEqual(['admin.pluginsApi.remove', { kind: 'source', id: 'cn-crm' }]))
})

test('Nhân sự: máy chủ MCP cá nhân có Đề xuất lên công ty; đang chờ thì Rút đề xuất; bị từ chối hiện lý do', async () => {
  const mine = { id: 'k1', connectorId: 'cn-m1', kind: 'mcp' as const, label: 'crm-rieng', accountLabel: 'lan@anphat.vn', status: 'ok' as const, operations: 2, createdAt: new Date(), pluginName: null, promotable: true, promotion: null }
  const avail = [
    { id: 'cn-m2', kind: 'mcp' as const, label: 'kho-rieng', url: 'https://kho.test/mcp', company: false, locked: null, pluginName: null, promotable: true, promotion: { ...PROMO, status: 'pending' as const, reason: null } },
    { id: 'cn-m3', kind: 'mcp' as const, label: 'hr-rieng', url: 'https://hr.test/mcp', company: false, locked: null, pluginName: null, promotable: true, promotion: { ...PROMO, status: 'rejected' as const, reason: 'Trùng máy chủ công ty' } },
  ]
  const f = fakeRpc({ conn: { mine: [mine], available: avail, apiSources: [], canInstall: true }, role: 'member' })
  mountPlain(f, <Connections />)
  await userEvent.click(await screen.findByRole('button', { name: 'Đề xuất lên công ty crm-rieng' }))
  await waitFor(() => expect(f.calls).toContainEqual(['promotions.propose', { targetKind: 'connector', targetId: 'cn-m1' }]))
  expect(screen.getByText('Máy chủ MCP bạn thêm · đang chờ duyệt')).toBeTruthy()
  expect(screen.getByText('Máy chủ MCP bạn thêm · bị từ chối: Trùng máy chủ công ty')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Rút đề xuất kho-rieng' }))
  await waitFor(() => expect(f.calls).toContainEqual(['promotions.withdraw', { targetKind: 'connector', targetId: 'cn-m2' }]))
})

test('đang tải thì ghi Đang tải…, không hiện câu công ty chưa có plugin', () => {
  mountWith(fake(), <PluginsApi />)
  expect(screen.getByText('Đang tải…')).toBeTruthy()
  expect(screen.queryByText('Công ty chưa có plugin hay nguồn API nào.')).toBeNull()
})
