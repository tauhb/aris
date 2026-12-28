import { screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { expect, test } from 'vitest'
import { Connections } from '../src/settings/Connections.tsx'
import { Plugins } from '../src/settings/PluginBlock.tsx'
import { fakeRpc } from './fake-rpc.ts'
import { mountWith } from './render-rpc.tsx'

const SHA = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678'
const PREVIEW = {
  kind: 'plugin' as const, repoUrl: 'https://github.com/an-phat/ban-hang-b2b', ref: 'main', subdir: '', commitSha: SHA, name: 'ban-hang-b2b', version: '1.2.0', description: '',
  taken: [
    { type: 'skill' as const, name: 'lap-bao-gia-b2b', detail: 'Skill', description: 'Lập báo giá B2B', renamedFrom: null },
    { type: 'skill' as const, name: 'ban-hang-b2b-viet-email-khach', detail: 'Đổi tên vì trùng', description: 'Viết email cho khách', renamedFrom: 'viet-email-khach' },
    { type: 'mcp' as const, name: 'crm-banhang', detail: 'MCP từ xa', description: 'https://crm.anphat.test/mcp', renamedFrom: null },
  ],
  skipped: [{ path: 'excel-local', reason: 'MCP stdio' }, { path: 'hooks', reason: 'Hook' }],
}
const ROW = { id: 'p1', name: 'ban-hang-b2b', version: '1.2.0', commitShort: 'a1b2c3d', skills: 4, sources: 1, company: false, mine: true }
const DETAIL = {
  id: 'p1', name: 'ban-hang-b2b', version: '1.2.0', description: '', repoUrl: 'https://github.com/an-phat/ban-hang-b2b', ref: 'main', subdir: '', commitSha: SHA,
  installerName: 'Lan', createdAt: new Date(2026, 10, 9), company: false, canManage: true, scopeText: '',
  skills: [{ id: 'sk1', name: 'lap-bao-gia-b2b', description: 'Lập báo giá' }], sources: [{ connectorId: 'cn-crm', label: 'crm-banhang', url: 'https://crm.test/mcp', connected: false }],
  skipped: PREVIEW.skipped, promotion: null,
}

test('Plugin đã cài: dòng tên, phiên bản, commit rút gọn, số skill và nguồn; Cài plugin ẩn khi không được tự cài', async () => {
  mountWith(fakeRpc({ conn: { apiSources: [], canInstall: true }, plugins: { list: [ROW] } }), <Plugins />)
  expect(await screen.findByRole('heading', { level: 1, name: 'Plugin đã cài' })).toBeTruthy()
  expect(await screen.findByText('v1.2.0 · a1b2c3d · 4 skill · 1 nguồn')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Cài plugin' })).toBeTruthy()
})

test('Cài plugin: dán đường dẫn → Sẽ lấy / Bỏ qua → Cài đúng commit đã xem', async () => {
  const f = mountWith(fakeRpc({ conn: { apiSources: [], canInstall: true }, plugins: { list: [], preview: PREVIEW } }), <Plugins />)
  await userEvent.click(await screen.findByRole('button', { name: 'Cài plugin' }))
  const dlg = screen.getByRole('dialog', { name: 'Cài plugin' })
  await userEvent.type(within(dlg).getByLabelText('Đường dẫn GitHub'), 'https://github.com/an-phat/ban-hang-b2b')
  await userEvent.click(within(dlg).getByRole('button', { name: 'Đọc' }))
  expect(await within(dlg).findByText('ban-hang-b2b v1.2.0 · ghim a1b2c3d')).toBeTruthy()
  const take = within(dlg).getByRole('region', { name: 'Sẽ lấy' }), skip = within(dlg).getByRole('region', { name: 'Bỏ qua' })
  expect(within(take).getByText('Đổi tên vì trùng')).toBeTruthy()
  expect(within(take).getByText('crm-banhang')).toBeTruthy()
  expect(within(skip).getByText('MCP stdio')).toBeTruthy()
  await userEvent.click(within(dlg).getByRole('button', { name: 'Cài' }))
  await waitFor(() => expect(f.calls.filter(([k]) => k === 'plugins.install')).toEqual([['plugins.install', { url: 'https://github.com/an-phat/ban-hang-b2b', pick: null, commitSha: SHA }]]))
})

test('Marketplace: chọn một plugin rồi xem; mục nguồn ngoài không chọn được', async () => {
  const f = fakeRpc({ conn: { apiSources: [], canInstall: true }, plugins: { list: [] } })
  f.rpc.plugins.preview = async (i: { pick?: string | null }) => (i.pick
    ? PREVIEW
    : { kind: 'marketplace' as const, repoUrl: 'https://github.com/an-phat/kho', commitSha: SHA, plugins: [{ name: 'ban-hang-b2b', description: 'Bán hàng', pick: 'plugins/ban-hang-b2b', reason: null }, { name: 'ngoai', description: '', pick: null, reason: 'Nguồn ngoài repo, chưa hỗ trợ' }] })
  mountWith(f, <Plugins />)
  await userEvent.click(await screen.findByRole('button', { name: 'Cài plugin' }))
  const dlg = screen.getByRole('dialog', { name: 'Cài plugin' })
  await userEvent.type(within(dlg).getByLabelText('Đường dẫn GitHub'), 'https://github.com/an-phat/kho')
  await userEvent.click(within(dlg).getByRole('button', { name: 'Đọc' }))
  expect((await within(dlg).findByRole('radio', { name: /ngoai/ }) as HTMLInputElement).disabled).toBe(true)
  await userEvent.click(within(dlg).getByRole('radio', { name: /ban-hang-b2b/ }))
  await userEvent.click(within(dlg).getByRole('button', { name: 'Xem' }))
  expect(await within(dlg).findByText('ban-hang-b2b v1.2.0 · ghim a1b2c3d')).toBeTruthy()
})

test('Marketplace có plugin ở gốc repo (pick ""): chọn được, xem và cài gửi đúng pick rỗng', async () => {
  const f = fakeRpc({ conn: { apiSources: [], canInstall: true }, plugins: { list: [] } })
  const calls: Array<{ pick?: string | null }> = []
  f.rpc.plugins.preview = async (i: { pick?: string | null }) => { calls.push(i); return i.pick === '' ? PREVIEW : { kind: 'marketplace' as const, repoUrl: 'https://github.com/obra/superpowers', commitSha: SHA, plugins: [{ name: 'superpowers', description: 'Skill', pick: '', reason: null }] } }
  let installed: { pick?: string | null } | null = null
  f.rpc.plugins.install = async (i: { pick?: string | null }) => { installed = i; return { id: 'p1' } }
  mountWith(f, <Plugins />)
  await userEvent.click(await screen.findByRole('button', { name: 'Cài plugin' }))
  const dlg = screen.getByRole('dialog', { name: 'Cài plugin' })
  await userEvent.type(within(dlg).getByLabelText('Đường dẫn GitHub'), 'https://github.com/obra/superpowers')
  await userEvent.click(within(dlg).getByRole('button', { name: 'Đọc' }))
  const radio = await within(dlg).findByRole('radio', { name: /superpowers/ }) as HTMLInputElement
  expect(radio.disabled).toBe(false)
  expect((within(dlg).getByRole('button', { name: 'Xem' }) as HTMLButtonElement).disabled).toBe(true)
  await userEvent.click(radio)
  await userEvent.click(within(dlg).getByRole('button', { name: 'Xem' }))
  await within(dlg).findByText('ban-hang-b2b v1.2.0 · ghim a1b2c3d')
  expect(calls.at(-1)?.pick).toBe('')
  await userEvent.click(within(dlg).getByRole('button', { name: 'Cài' }))
  await waitFor(() => expect(installed?.pick).toBe(''))
})

test('Tab Công ty đếm và liệt kê plugin, nguồn API của công ty mà người xem thấy', async () => {
  const src = { connectorId: 'cn-erp', kind: 'openapi' as const, label: 'ERP An Phát', authType: 'none' as const, keyHint: null, status: null, company: true, mine: false, operations: 12, reloadable: true, promotion: null }
  const own = { ...src, connectorId: 'cn-lan', label: 'Kho của Lan', company: false, mine: true }
  mountWith(fakeRpc({ role: 'member', conn: { apiSources: [src, own], canInstall: true }, plugins: { list: [ROW, { ...ROW, id: 'p2', name: 'frontend-design', company: true, mine: false }] } }), <Connections />)
  await userEvent.click(await screen.findByRole('tab', { name: 'Công ty 2' }))
  expect(screen.queryByText('Chưa có kết nối chung nào mở cho bạn.')).toBeNull()
  expect((await screen.findByText('ERP An Phát')).closest('.kn-row')!.textContent).toContain('OpenAPI · 12 thao tác')
  expect(screen.getByText('frontend-design').closest('.kn-row')!.textContent).toContain('Plugin · v1.2.0 · a1b2c3d · 4 skill · 1 nguồn')
  expect(screen.queryByText('Kho của Lan')).toBeNull()
})

test('Chi tiết: Kiểm bản mới hiện khung khác biệt, Cập nhật đúng commit; Nhân bản để sửa; Gỡ cần bấm hai lần', async () => {
  const f = mountWith(fakeRpc({ conn: { apiSources: [], canInstall: true }, plugins: { list: [ROW], detail: { p1: DETAIL }, diff: { upToDate: false, commitSha: 'b'.repeat(40), version: '1.3.0', added: ['a'], changed: ['b'], removed: ['c'] } } }), <Plugins />)
  await userEvent.click(await screen.findByText('ban-hang-b2b'))
  expect(await screen.findByText('v1.2.0 · a1b2c3d')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Kiểm bản mới' }))
  expect(await screen.findByText('Có bản v1.3.0')).toBeTruthy()
  expect(screen.getByText('thêm 1 · đổi 1 · bỏ 1')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Cập nhật' }))
  await waitFor(() => expect(f.calls).toContainEqual(['plugins.update', { id: 'p1', commitSha: 'b'.repeat(40) }]))
  const row = screen.getByText('lap-bao-gia-b2b').closest('.kn-row') as HTMLElement
  expect(within(row).getByText('Plugin')).toBeTruthy()
  await userEvent.click(within(row).getByRole('button', { name: 'Nhân bản để sửa' }))
  await waitFor(() => expect(f.calls).toContainEqual(['plugins.cloneSkill', { skillId: 'sk1' }]))
  await userEvent.click(screen.getByRole('button', { name: 'Gỡ' }))
  await userEvent.click(screen.getByRole('button', { name: 'Gỡ hẳn' }))
  await waitFor(() => expect(f.calls).toContainEqual(['plugins.uninstall', { id: 'p1' }]))
})

test('Chi tiết plugin cá nhân khi công ty tắt tự cài: không có Kiểm bản mới, vẫn Gỡ được; plugin không có phiên bản thì không hiện "v" rỗng', async () => {
  mountWith(fakeRpc({ conn: { apiSources: [], canInstall: false }, role: 'member', plugins: { list: [{ ...ROW, version: '' }], detail: { p1: { ...DETAIL, version: '' } } } }), <Plugins />)
  expect(await screen.findByText('a1b2c3d · 4 skill · 1 nguồn')).toBeTruthy()
  await userEvent.click(await screen.findByText('ban-hang-b2b'))
  expect(await screen.findByRole('button', { name: 'Gỡ' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Kiểm bản mới' })).toBeNull()
  expect(screen.getAllByText('a1b2c3d').length).toBeGreaterThan(0)
  expect(screen.queryByText('Phiên bản')).toBeNull()
  expect(screen.queryByText(/^v/)).toBeNull()
})
