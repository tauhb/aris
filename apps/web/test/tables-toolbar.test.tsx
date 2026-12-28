import { act, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Column, ViewConfig } from '@aris/contracts/tables'
import { TablePage } from '../src/tables/TablePage.tsx'
import { fakeRpc } from './fake-rpc.ts'
import { mountWith } from './render-rpc.tsx'

const COLS: Column[] = [
  { id: 'c_name', name: 'Khách', type: 'text' },
  { id: 'c_date', name: 'Ngày đặt', type: 'date', date: { withTime: false } },
  { id: 'c_stat', name: 'Trạng thái', type: 'select', select: { multi: false, options: [{ id: 'o_new', label: 'Mới', color: 'blue' }, { id: 'o_done', label: 'Xong', color: 'green' }] } },
  { id: 'c_file', name: 'Chứng từ', type: 'file' },
]
const cfg = (over: Partial<ViewConfig['query']> = {}): ViewConfig => ({ query: { filters: [], sort: [], ...over }, hidden: [], order: [] })
const user = { kind: 'user' as const, id: 'u1', name: 'Minh' }
const row = (id: string, name: string) => ({ id, values: { c_name: name, c_date: '2026-11-30', c_stat: 'o_new' }, position: 1, revision: 1, createdBy: user, updatedBy: user, createdAt: new Date(), updatedAt: new Date() })

function setup(config: ViewConfig = cfg()) {
  const f = fakeRpc()
  const calls: Array<[string, unknown]> = []
  const detail = {
    id: 't1', spaceId: 's1', name: 'Đơn hàng', description: 'Đơn khách đặt', rowCount: 1284, columnCount: 4, updatedAt: new Date(), createdBy: user, archivedAt: null, canDelete: true,
    columns: COLS, schemaRev: 1, views: [{ id: 'v1', name: 'Tất cả', kind: 'grid', config, position: 0 }],
  }
  f.rpc.spaces = { list: async () => [{ id: 's1', name: 'Space 1' }] } as never
  f.rpc.tables = {
    list: async () => [detail],
    get: async () => { calls.push(['get', null]); return structuredClone(detail) },
    members: async (i: unknown) => { calls.push(['members', i]); return [{ id: 'u1', name: 'Minh', email: 'm@x.vn', image: null }] },
    update: async (i: unknown) => { calls.push(['update', i]); return { ok: true } },
    csv: { export: async (i: unknown) => { calls.push(['csv.export', i]); return { fileName: 'don-hang.csv', csv: 'a\n1' } } },
    rows: { query: async (i: unknown) => { calls.push(['query', i]); return { rows: [row('r1', 'An'), row('r2', 'Bình')], nextCursor: null, total: 1284 } }, create: async (i: unknown) => { calls.push(['rows.create', i]); return row('r3', '') } },
    views: { update: async (i: unknown) => { calls.push(['views.update', i]); return { ok: true } }, create: async (i: unknown) => { calls.push(['views.create', i]); return { id: 'v2' } }, delete: async (i: unknown) => { calls.push(['views.delete', i]); return { ok: true } }, reorder: async () => ({ ok: true }) },
  } as never
  mountWith(f, <TablePage tableId="t1" viewId={null} rowId={null} />)
  return { calls, detail }
}
const updates = (calls: Array<[string, unknown]>) => calls.filter((c) => c[0] === 'views.update').map((c) => c[1] as { viewId: string; config: ViewConfig })

beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }) })
afterEach(() => { vi.useRealTimers() })

test('đầu trang: đường dẫn, tên, mô tả, số dòng; lưới dòng', async () => {
  setup()
  expect(await screen.findByRole('heading', { name: 'Đơn hàng' })).toBeTruthy()
  expect(screen.getByText('Bảng').closest('a')).toBeTruthy()
  expect(await screen.findByText(/1\.284 dòng/)).toBeTruthy()
  expect(screen.getByText('Đơn khách đặt')).toBeTruthy()
  expect(await screen.findByText('Bình')).toBeTruthy()
  expect(screen.getAllByText('30/11/2026', { selector: '[role=gridcell] span' })).toHaveLength(2)
})

test('thanh công cụ hiện "Lọc · 2" và "Sắp xếp · Ngày đặt ↓", bấm mở bảng lọc', async () => {
  setup(cfg({ filters: [{ column: 'c_name', op: 'contains', value: 'An' }, { column: 'c_stat', op: 'is', value: 'o_new' }], sort: [{ column: 'c_date', dir: 'desc' }] }))
  const pill = await screen.findByRole('button', { name: 'Lọc · 2' })
  expect(screen.getByRole('button', { name: 'Sắp xếp · Ngày đặt ↓' })).toBeTruthy()
  await userEvent.click(pill)
  const dlg = await screen.findByRole('dialog', { name: 'Lọc' })
  expect(within(dlg).getAllByRole('combobox', { name: 'Cột' })).toHaveLength(2)
  expect(within(dlg).getByText('Lọc lưu vào dạng xem "Tất cả", mọi thành viên cùng thấy.')).toBeTruthy()
})

test('toán tử đổi theo kiểu cột: cột tệp chỉ có trống và không trống', async () => {
  setup(cfg({ filters: [{ column: 'c_name', op: 'contains', value: 'x' }] }))
  await userEvent.click(await screen.findByRole('button', { name: 'Lọc · 1' }))
  const dlg = await screen.findByRole('dialog', { name: 'Lọc' })
  const ops = () => within(dlg).getByRole('combobox', { name: 'Toán tử' })
  expect(within(ops()).getAllByRole('option').map((o) => o.textContent)).toEqual(['chứa', 'không chứa', 'là', 'không phải', 'bắt đầu bằng', 'trống', 'không trống'])
  await userEvent.selectOptions(within(dlg).getByRole('combobox', { name: 'Cột' }), 'Chứng từ')
  expect(within(ops()).getAllByRole('option').map((o) => o.textContent)).toEqual(['trống', 'không trống'])
  expect(within(dlg).queryByRole('textbox')).toBeNull()
  await userEvent.selectOptions(within(dlg).getByRole('combobox', { name: 'Cột' }), 'Trạng thái')
  expect(within(ops()).getAllByRole('option').map((o) => o.textContent)).toContain('có một trong')
  expect(within(dlg).getByRole('button', { name: 'Mới' })).toBeTruthy()
})

test('thêm điều kiện gọi views.update một lần sau gỡ dội 600 ms', async () => {
  const { calls } = setup()
  await userEvent.click(await screen.findByRole('button', { name: 'Lọc' }))
  const dlg = await screen.findByRole('dialog', { name: 'Lọc' })
  await userEvent.click(within(dlg).getByRole('button', { name: '+ Thêm điều kiện' }))
  await userEvent.type(within(dlg).getByRole('textbox', { name: 'Giá trị' }), 'An')
  expect(updates(calls)).toHaveLength(0)
  await act(async () => { await vi.advanceTimersByTimeAsync(650) })
  await waitFor(() => expect(updates(calls)).toHaveLength(1))
  expect(updates(calls)[0]).toEqual({ viewId: 'v1', config: cfg({ filters: [{ column: 'c_name', op: 'contains', value: 'An' }] }) })
  expect(await screen.findByRole('button', { name: 'Lọc · 1' })).toBeTruthy()
})

test('"Khác bản đã lưu · Đặt lại" hiện khi đổi và trả về cấu hình lúc mở trang', async () => {
  const { calls } = setup(cfg({ filters: [{ column: 'c_name', op: 'contains', value: 'An' }] }))
  await userEvent.click(await screen.findByRole('button', { name: 'Lọc · 1' }))
  const dlg = await screen.findByRole('dialog', { name: 'Lọc' })
  expect(screen.queryByRole('button', { name: 'Khác bản đã lưu · Đặt lại' })).toBeNull()
  await userEvent.click(within(dlg).getByRole('button', { name: 'Xoá điều kiện' }))
  const reset = await screen.findByRole('button', { name: 'Khác bản đã lưu · Đặt lại' })
  await userEvent.click(reset)
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Khác bản đã lưu · Đặt lại' })).toBeNull())
  expect(screen.getByRole('button', { name: 'Lọc · 1' })).toBeTruthy()
  await act(async () => { await vi.advanceTimersByTimeAsync(650) })
  await waitFor(() => expect(updates(calls).at(-1)!.config.query.filters).toHaveLength(1))
})

test('tìm gửi search vào truy vấn dòng; menu ⋯: CSV và Lịch sử bảng bật', async () => {
  const { calls } = setup()
  await screen.findByText('An')
  await userEvent.type(screen.getByRole('searchbox', { name: 'Tìm trong bảng' }), 'bình')
  await act(async () => { await vi.advanceTimersByTimeAsync(400) })
  await waitFor(() => expect(calls.some((c) => c[0] === 'query' && (c[1] as { query: { search?: string } }).query.search === 'bình')).toBe(true))
  await userEvent.click(screen.getByRole('button', { name: 'Tác vụ khác' }))
  const menu = await screen.findByRole('menu')
  expect((within(menu).getByRole('menuitem', { name: 'Lịch sử bảng' }) as HTMLButtonElement).disabled).toBe(false)
  for (const n of ['Nhập CSV', 'Xuất CSV']) {
    const it = within(menu).getByRole('menuitem', { name: n })
    expect((it as HTMLButtonElement).disabled).toBe(false)
  }
})

test('thành viên lấy theo spaceId của bảng', async () => {
  const { calls } = setup()
  await screen.findByText('Bình')
  await waitFor(() => expect(calls).toContainEqual(['members', { spaceId: 's1' }]))
})

test('sau khi lưu xong, bản tải lại của người khác hiện ra và lần sửa kế dựa trên nó', async () => {
  const { calls, detail } = setup()
  await userEvent.click(await screen.findByRole('button', { name: 'Lọc' }))
  const dlg = await screen.findByRole('dialog', { name: 'Lọc' })
  await userEvent.click(within(dlg).getByRole('button', { name: '+ Thêm điều kiện' }))
  await act(async () => { await vi.advanceTimersByTimeAsync(650) })
  await waitFor(() => expect(updates(calls)).toHaveLength(1))
  // Người khác đổi sắp xếp rồi trang tải lại.
  detail.views[0]!.config = cfg({ filters: [{ column: 'c_name', op: 'contains' }], sort: [{ column: 'c_date', dir: 'desc' }] })
  await act(async () => { window.dispatchEvent(new Event('visibilitychange')) })
  expect(await screen.findByRole('button', { name: 'Sắp xếp · Ngày đặt ↓' })).toBeTruthy()
  await userEvent.type(within(dlg).getByRole('textbox', { name: 'Giá trị' }), 'x')
  await act(async () => { await vi.advanceTimersByTimeAsync(650) })
  await waitFor(() => expect(updates(calls)).toHaveLength(2))
  expect(updates(calls)[1]!.config.query.sort).toEqual([{ column: 'c_date', dir: 'desc' }])
})

test('sắp xếp: cột đã dùng ở dòng khác không có trong danh sách của dòng này', async () => {
  setup(cfg({ sort: [{ column: 'c_date', dir: 'asc' }, { column: 'c_name', dir: 'asc' }] }))
  await userEvent.click(await screen.findByRole('button', { name: 'Sắp xếp · 2' }))
  const dlg = await screen.findByRole('dialog', { name: 'Sắp xếp' })
  const first = within(dlg).getAllByRole('combobox', { name: 'Cột sắp xếp' })[0]!
  const names = within(first).getAllByRole('option').map((o) => o.textContent)
  expect(names).toContain('Ngày đặt')
  expect(names).not.toContain('Khách')
})

test('Xuất CSV gọi csv.export với dạng xem hiện tại rồi tải tệp', async () => {
  const create = vi.fn(() => 'blob:x'); (URL as unknown as { createObjectURL: unknown }).createObjectURL = create; (URL as unknown as { revokeObjectURL: unknown }).revokeObjectURL = vi.fn()
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  const { calls } = setup()
  await screen.findByText('An')
  await userEvent.click(screen.getByRole('button', { name: 'Tác vụ khác' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Xuất CSV' }))
  await waitFor(() => expect(click).toHaveBeenCalled())
  expect(calls).toContainEqual(['csv.export', { tableId: 't1', viewId: 'v1' }])
  click.mockRestore()
})

test('Nhập CSV mở hộp nhập vào bảng hiện tại', async () => {
  setup()
  await screen.findByText('An')
  await userEvent.click(screen.getByRole('button', { name: 'Tác vụ khác' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Nhập CSV' }))
  expect(await screen.findByRole('dialog', { name: /Nhập CSV vào Đơn hàng/ })).toBeTruthy()
})

test('Xuất CSV đẩy nốt bản lưu dạng xem đang chờ trước khi gọi csv.export', async () => {
  (URL as unknown as { createObjectURL: unknown }).createObjectURL = () => 'blob:x'; (URL as unknown as { revokeObjectURL: unknown }).revokeObjectURL = vi.fn()
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  const { calls } = setup()
  await userEvent.click(await screen.findByRole('button', { name: 'Lọc' }))
  const dlg = await screen.findByRole('dialog', { name: 'Lọc' })
  await userEvent.click(within(dlg).getByRole('button', { name: '+ Thêm điều kiện' }))
  await userEvent.type(within(dlg).getByRole('textbox', { name: 'Giá trị' }), 'An')
  expect(updates(calls)).toHaveLength(0)
  await userEvent.click(screen.getByRole('button', { name: 'Tác vụ khác' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Xuất CSV' }))
  await waitFor(() => expect(click).toHaveBeenCalled())
  const names = calls.map((c) => c[0]).filter((k) => k === 'views.update' || k === 'csv.export')
  expect(names).toEqual(['views.update', 'csv.export'])
  click.mockRestore()
})
