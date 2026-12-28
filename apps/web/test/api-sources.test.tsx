import { screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { expect, test } from 'vitest'
import { Connections } from '../src/settings/Connections.tsx'
import { fakeRpc } from './fake-rpc.ts'
import { mountWith } from './render-rpc.tsx'

const rows = [
  { connectorId: 'cn-kho', kind: 'openapi' as const, label: 'Kho hàng nội bộ', authType: 'api_key' as const, keyHint: '•••• ab12', status: 'ok' as const, company: false, mine: true, operations: 3, reloadable: true, promotion: null },
  { connectorId: 'cn-tg', kind: 'openapi' as const, label: 'Tỷ giá ngoại tệ', authType: 'none' as const, keyHint: null, status: null, company: true, mine: false, operations: 2, reloadable: true, promotion: null },
  { connectorId: 'cn-erp', kind: 'graphql' as const, label: 'ERP An Phát', authType: 'bearer' as const, keyHint: null, status: null, company: true, mine: false, operations: 5, reloadable: false, promotion: null },
]
const PREVIEW = {
  name: 'Kho hàng nội bộ', baseUrl: 'https://kho.anphat.test/v1', auth: { type: 'api_key' as const, in: 'header' as const, name: 'X-Api-Key' }, skipped: [], tooMany: null, needsKey: false,
  operations: [
    { id: 'get_stock_by_sku', name: 'Tra tồn kho theo mã', description: '', kind: 'read' as const, method: 'GET', path: '/stock/{sku}', enabled: true },
    { id: 'list_warehouses', name: 'Danh sách kho', description: '', kind: 'read' as const, method: 'GET', path: '/warehouses', enabled: true },
    { id: 'create_export', name: 'Tạo phiếu xuất', description: '', kind: 'write' as const, method: 'POST', path: '/exports', enabled: true },
    { id: 'cancel_export', name: 'Huỷ phiếu xuất', description: '', kind: 'write' as const, method: 'DELETE', path: '/exports/{id}', enabled: true },
  ],
}

test('Kết nối: menu Thêm nguồn đủ bốn mục; dòng nguồn API có loại và gợi ý khoá; thiếu khoá thì có Nhập khoá', async () => {
  mountWith(fakeRpc({ conn: { apiSources: rows, canInstall: true } }), <Connections />)
  expect(await screen.findByText('Kho hàng nội bộ')).toBeTruthy()
  expect(screen.getByText('OpenAPI · Khoá •••• ab12')).toBeTruthy()
  expect(screen.getByText('OpenAPI · Không cần đăng nhập · của công ty')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Nhập khoá cho ERP An Phát' })).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Thêm nguồn' }))
  const menu = screen.getByRole('menu')
  expect(within(menu).getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['App Google, Composio', 'Máy chủ MCP', 'API OpenAPI', 'API GraphQL'])
})

test('member_install tắt: menu không có hai mục API', async () => {
  mountWith(fakeRpc({ conn: { apiSources: [], canInstall: false }, role: 'member' }), <Connections />)
  await userEvent.click(await screen.findByRole('button', { name: 'Thêm nguồn' }))
  expect(within(screen.getByRole('menu')).queryByText('API OpenAPI')).toBeNull()
})

test('Thêm nguồn API: Nguồn → Thao tác (Đọc/Ghi, công tắc, kiểu đăng nhập) → Khoá; Lưu gọi save một lần với đúng công tắc, khoá và baseUrl', async () => {
  const f = mountWith(fakeRpc({ conn: { apiSources: [], canInstall: true }, sources: { preview: PREVIEW } }), <Connections />)
  await userEvent.click(await screen.findByRole('button', { name: 'Thêm nguồn' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'API OpenAPI' }))
  const dlg = screen.getByRole('dialog', { name: 'Thêm nguồn API' })
  await userEvent.type(within(dlg).getByLabelText('Đường dẫn tệp mô tả'), 'https://kho.anphat.test/openapi.json')
  await userEvent.click(within(dlg).getByRole('button', { name: 'Tiếp' }))
  expect(await within(dlg).findByText('Đọc')).toBeTruthy()
  expect(within(dlg).getByText('Ghi')).toBeTruthy()
  expect(within(dlg).getByText('/stock/{sku}')).toBeTruthy()
  expect((within(dlg).getByLabelText('Tên nguồn') as HTMLInputElement).value).toBe('Kho hàng nội bộ')
  await userEvent.click(within(dlg).getByRole('switch', { name: 'Bật Huỷ phiếu xuất' }))
  expect(within(dlg).getByRole('switch', { name: 'Bật Huỷ phiếu xuất' }).getAttribute('aria-checked')).toBe('false')
  expect((within(dlg).getByLabelText('Tên header hoặc tham số') as HTMLInputElement).value).toBe('X-Api-Key')
  await userEvent.click(within(dlg).getByRole('button', { name: 'Tiếp' }))
  await userEvent.type(within(dlg).getByLabelText('Khoá'), 'sk-live-ab12')
  await userEvent.click(within(dlg).getByRole('button', { name: 'Lưu' }))
  // fake-rpc che khoá thành '***' trong bản ghi lời gọi.
  await waitFor(() => expect(f.calls.filter(([k]) => k === 'sources.save')).toEqual([['sources.save', {
    kind: 'openapi', url: 'https://kho.anphat.test/openapi.json', label: 'Kho hàng nội bộ', auth: { type: 'api_key', in: 'header', name: 'X-Api-Key' },
    enabled: ['get_stock_by_sku', 'list_warehouses', 'create_export'], key: '***', baseUrl: 'https://kho.anphat.test/v1',
  }]]))
  expect(screen.queryByRole('dialog', { name: 'Thêm nguồn API' })).toBeNull()
})

test('Không đăng nhập: bỏ bước Khoá, nút đặc là Lưu và không gửi khoá', async () => {
  const f = mountWith(fakeRpc({ conn: { apiSources: [], canInstall: true }, sources: { preview: { ...PREVIEW, auth: { type: 'none' as const } } } }), <Connections />)
  await userEvent.click(await screen.findByRole('button', { name: 'Thêm nguồn' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'API OpenAPI' }))
  const dlg = screen.getByRole('dialog', { name: 'Thêm nguồn API' })
  await userEvent.type(within(dlg).getByLabelText('Đường dẫn tệp mô tả'), 'https://tg.test/openapi.json')
  await userEvent.click(within(dlg).getByRole('button', { name: 'Tiếp' }))
  await userEvent.click(await within(dlg).findByRole('button', { name: 'Lưu' }))
  await waitFor(() => expect(f.calls.filter(([k]) => k === 'sources.save')).toHaveLength(1))
  expect(f.calls.find(([k]) => k === 'sources.save')?.[1]).not.toHaveProperty('key')
})

test('Lỗi ở bước Nguồn: ô viền đỏ, câu "Địa chỉ nội bộ bị chặn", Tiếp mờ cho tới khi sửa ô', async () => {
  const f = fakeRpc({ conn: { apiSources: [], canInstall: true } })
  f.rpc.sources.preview = async () => { throw Object.assign(new Error('Địa chỉ nội bộ bị chặn'), { code: 'BAD_REQUEST' }) }
  mountWith(f, <Connections />)
  await userEvent.click(await screen.findByRole('button', { name: 'Thêm nguồn' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'API OpenAPI' }))
  const dlg = screen.getByRole('dialog', { name: 'Thêm nguồn API' })
  const input = within(dlg).getByLabelText('Đường dẫn tệp mô tả')
  await userEvent.type(input, 'https://10.0.3.12/openapi.json')
  await userEvent.click(within(dlg).getByRole('button', { name: 'Tiếp' }))
  expect((await within(dlg).findByRole('alert')).textContent).toBe('Địa chỉ nội bộ bị chặn')
  expect(input.getAttribute('aria-invalid')).toBe('true')
  expect((within(dlg).getByRole('button', { name: 'Tiếp' }) as HTMLButtonElement).disabled).toBe(true)
  await userEvent.type(input, 'x')
  expect((within(dlg).getByRole('button', { name: 'Tiếp' }) as HTMLButtonElement).disabled).toBe(false)
})

test('Quá 200 thao tác: chọn nhóm rồi xem trước lại với tags; GraphQL đòi khoá thì hỏi khoá ngay ở bước Nguồn', async () => {
  const f = fakeRpc({ conn: { apiSources: [], canInstall: true } })
  const seen: unknown[] = []
  f.rpc.sources.preview = async (i: { tags?: string[]; key?: string; kind: string }) => {
    seen.push(i)
    if (i.kind === 'openapi' && !i.tags) return { ...PREVIEW, operations: [], tooMany: { total: 340, tags: [{ name: 'kho', count: 120 }, { name: 'ban-hang', count: 220 }] } }
    if (i.kind === 'graphql' && !i.key) return { ...PREVIEW, operations: [], needsKey: true }
    return PREVIEW
  }
  mountWith(f, <Connections />)
  await userEvent.click(await screen.findByRole('button', { name: 'Thêm nguồn' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'API OpenAPI' }))
  let dlg = screen.getByRole('dialog', { name: 'Thêm nguồn API' })
  await userEvent.type(within(dlg).getByLabelText('Đường dẫn tệp mô tả'), 'https://lon.test/openapi.json')
  await userEvent.click(within(dlg).getByRole('button', { name: 'Tiếp' }))
  expect(await within(dlg).findByText('Tệp có 340 thao tác, quá 200. Chọn nhóm để lấy bớt.')).toBeTruthy()
  await userEvent.click(within(dlg).getByRole('checkbox', { name: 'kho (120)' }))
  await userEvent.click(within(dlg).getByRole('button', { name: 'Tiếp' }))
  expect(await within(dlg).findByText('Đọc')).toBeTruthy()
  expect(seen.at(-1)).toMatchObject({ tags: ['kho'] })
  await userEvent.click(within(dlg).getByRole('button', { name: 'Đóng' }))
  await userEvent.click(screen.getByRole('button', { name: 'Thêm nguồn' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'API GraphQL' }))
  dlg = screen.getByRole('dialog', { name: 'Thêm nguồn API' })
  await userEvent.type(within(dlg).getByLabelText('Endpoint GraphQL'), 'https://ty-gia.test/graphql')
  await userEvent.click(within(dlg).getByRole('button', { name: 'Tiếp' }))
  expect(await within(dlg).findByText('Endpoint đòi khoá; chọn kiểu đăng nhập và nhập khoá rồi thử lại')).toBeTruthy()
  await userEvent.type(within(dlg).getByLabelText('Khoá'), 'gql-1234')
  await userEvent.click(within(dlg).getByRole('button', { name: 'Tiếp' }))
  await waitFor(() => expect(seen.at(-1)).toMatchObject({ kind: 'graphql', key: 'gql-1234' }))
})

test('Nhập khoá: setKey không ghi khoá vào bản ghi lời gọi; Nạp lại báo thêm/bỏ', async () => {
  const f = mountWith(fakeRpc({ conn: { apiSources: rows, canInstall: true } }), <Connections />)
  await userEvent.click(await screen.findByRole('button', { name: 'Nhập khoá cho ERP An Phát' }))
  const dlg = screen.getByRole('dialog', { name: 'Khoá cho ERP An Phát' })
  await userEvent.type(within(dlg).getByLabelText('Khoá'), 'tok-erp-9999')
  await userEvent.click(within(dlg).getByRole('button', { name: 'Lưu' }))
  await waitFor(() => expect(f.calls).toContainEqual(['sources.setKey', { connectorId: 'cn-erp', key: '***' }]))
  expect(JSON.stringify(f.calls)).not.toContain('tok-erp-9999')
  await userEvent.click(screen.getByRole('button', { name: 'Thao tác với Kho hàng nội bộ' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Nạp lại tệp mô tả' }))
  expect(await screen.findByText('Đã nạp lại: thêm 1, bỏ 0.')).toBeTruthy()
})

test('Nạp lại đổi địa chỉ gốc: hỏi xác nhận rồi gọi lại với acceptBaseUrl; lỗi API hiện câu của máy chủ', async () => {
  const f = fakeRpc({ conn: { apiSources: rows, canInstall: true } })
  let n = 0
  f.rpc.sources.reload = async (i: { acceptBaseUrl?: boolean }) => {
    f.calls.push(['sources.reload', i]); n++
    return i.acceptBaseUrl ? { changed: true, added: 0, removed: 2, baseUrlChanged: null } : { changed: false, added: 0, removed: 0, baseUrlChanged: { from: 'https://a.test', to: 'https://b.test' } }
  }
  mountWith(f, <Connections />)
  await userEvent.click(await screen.findByRole('button', { name: 'Thao tác với Kho hàng nội bộ' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Nạp lại tệp mô tả' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Nhận địa chỉ mới' }))
  expect(await screen.findByText('Đã nạp lại: thêm 0, bỏ 2.')).toBeTruthy()
  expect(f.calls.filter(([k]) => k === 'sources.reload')).toEqual([['sources.reload', { connectorId: 'cn-kho' }], ['sources.reload', { connectorId: 'cn-kho', acceptBaseUrl: true }]])
  expect(n).toBe(2)
})

test('Sửa thao tác: mở thẳng bước Thao tác từ sources.get, Lưu gọi setOperations', async () => {
  const f = mountWith(fakeRpc({ conn: { apiSources: rows, canInstall: true }, sources: { detail: { 'cn-kho': { connectorId: 'cn-kho', kind: 'openapi', label: 'Kho hàng nội bộ', baseUrl: 'https://kho.anphat.test/v1', auth: PREVIEW.auth, operations: PREVIEW.operations, specSourceUrl: null, specFetchedAt: null, company: false, canManage: true } } } }), <Connections />)
  await userEvent.click(await screen.findByRole('button', { name: 'Thao tác với Kho hàng nội bộ' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Sửa thao tác' }))
  const dlg = await screen.findByRole('dialog', { name: 'Sửa thao tác' })
  await userEvent.click(await within(dlg).findByRole('switch', { name: 'Bật Tạo phiếu xuất' }))
  await userEvent.click(within(dlg).getByRole('button', { name: 'Lưu' }))
  await waitFor(() => expect(f.calls).toContainEqual(['sources.setOperations', { connectorId: 'cn-kho', enabled: ['get_stock_by_sku', 'list_warehouses', 'cancel_export'] }]))
})

test('Nguồn công ty đã có khoá của mình: menu chỉ Đổi khoá, Xoá khoá (không Nạp lại, Sửa thao tác, Gỡ); Xoá khoá gọi clearKey', async () => {
  const company = { connectorId: 'cn-cty', kind: 'openapi' as const, label: 'Kho công ty', authType: 'bearer' as const, keyHint: '•••• 8899', status: 'ok' as const, company: true, mine: false, operations: 2, reloadable: true, promotion: null }
  const f = mountWith(fakeRpc({ conn: { apiSources: [company], canInstall: true }, role: 'member' }), <Connections />)
  await userEvent.click(await screen.findByRole('button', { name: 'Thao tác với Kho công ty' }))
  expect(within(screen.getByRole('menu')).getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['Đổi khoá', 'Xoá khoá'])
  await userEvent.click(screen.getByRole('menuitem', { name: 'Xoá khoá' }))
  await waitFor(() => expect(f.calls).toContainEqual(['sources.clearKey', { connectorId: 'cn-cty' }]))
})

test('Lưu bị chặn vì địa chỉ gốc nội bộ: quay về bước Nguồn kèm câu lỗi', async () => {
  const f = fakeRpc({ conn: { apiSources: [], canInstall: true }, sources: { preview: { ...PREVIEW, auth: { type: 'none' as const } } } })
  f.rpc.sources.save = async () => { throw Object.assign(new Error('Địa chỉ nội bộ bị chặn'), { code: 'BAD_REQUEST' }) }
  mountWith(f, <Connections />)
  await userEvent.click(await screen.findByRole('button', { name: 'Thêm nguồn' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'API OpenAPI' }))
  const dlg = screen.getByRole('dialog', { name: 'Thêm nguồn API' })
  await userEvent.type(within(dlg).getByLabelText('Đường dẫn tệp mô tả'), 'https://tg.test/openapi.json')
  await userEvent.click(within(dlg).getByRole('button', { name: 'Tiếp' }))
  await userEvent.click(await within(dlg).findByRole('button', { name: 'Lưu' }))
  expect((await within(dlg).findByRole('alert')).textContent).toBe('Địa chỉ nội bộ bị chặn')
  expect(within(dlg).getByLabelText('Đường dẫn tệp mô tả')).toBeTruthy()
})
