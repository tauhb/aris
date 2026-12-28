import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test } from 'vitest'
import type { Column, ViewConfig } from '@aris/contracts/tables'
import { TablePage } from '../src/tables/TablePage.tsx'
import { fakeRpc } from './fake-rpc.ts'
import { mountWith } from './render-rpc.tsx'

const COLS: Column[] = [
  { id: 'c_name', name: 'Khách', type: 'text' },
  { id: 'c_qty', name: 'Số lượng', type: 'number', number: { decimals: 1 } },
  { id: 'c_stat', name: 'Trạng thái', type: 'select', select: { multi: false, options: [{ id: 'o_new', label: 'Mới', color: 'blue' }, { id: 'o_done', label: 'Xong', color: 'green' }] } },
  { id: 'c_who', name: 'Phụ trách', type: 'person', person: { multi: false } },
]
const user = { kind: 'user' as const, id: 'u1', name: 'Minh' }
const mkRow = (id: string, name: string, over: Record<string, unknown> = {}) => ({ id, values: { c_name: name, c_stat: 'o_new', ...over }, position: 1, revision: 1, createdBy: user, updatedBy: user, createdAt: new Date(), updatedAt: new Date() })
const conflictErr = (row: unknown) => Object.assign(new Error('Dòng vừa được người khác sửa.'), { code: 'CONFLICT', data: { code: 'CONFLICT', row } })

type Opts = { update?: (i: any) => Promise<unknown>; cfg?: Partial<ViewConfig>; count?: number; rowsAt?: (n: number) => ReturnType<typeof mkRow>[]; save?: (i: any) => Promise<unknown>; viewsUpdate?: (i: any) => Promise<unknown> }
function setup(o: Opts = {}) {
  const f = fakeRpc()
  const calls: Array<[string, any]> = []
  let columns = structuredClone(COLS)
  let rev = 1
  let polls = 0
  const config: ViewConfig = { query: { filters: [], sort: [] }, hidden: [], order: [], ...o.cfg }
  const detail = () => ({
    id: 't1', spaceId: 's1', name: 'Đơn hàng', description: null, rowCount: 2, columnCount: columns.length, updatedAt: new Date(), createdBy: user, archivedAt: null, canDelete: true,
    columns, schemaRev: rev, views: [{ id: 'v1', name: 'Tất cả', kind: 'grid', config, position: 0 }],
  })
  f.rpc.spaces = { list: async () => [{ id: 's1', name: 'Space 1' }] } as never
  f.rpc.tables = {
    list: async () => [detail()],
    get: async () => structuredClone(detail()),
    members: async () => [{ id: 'u1', name: 'Minh', email: 'm@x.vn', image: null }, { id: 'u2', name: 'Lan', email: 'l@x.vn', image: null }],
    update: async () => ({ ok: true }),
    columns: { save: async (i: any) => { calls.push(['columns.save', i]); if (o.save) return o.save(i); columns = i.columns; rev += 1; return { schemaRev: rev, columns } } },
    rows: {
      query: async (i: any) => { calls.push(['rows.query', i]); polls++; const rs = o.rowsAt ? o.rowsAt(polls) : o.count ? Array.from({ length: o.count }, (_, k) => mkRow(`r${k + 1}`, `Khách ${k + 1}`)) : [mkRow('r1', 'An'), mkRow('r2', 'Bình')]; return { rows: rs, nextCursor: null, total: o.count ?? rs.length } },
      create: async (i: any) => { calls.push(['rows.create', i]); return mkRow('r3', '') },
      update: o.update ?? (async (i: any) => { calls.push(['rows.update', i]); return { ...mkRow(i.rowId, 'x'), values: { ...mkRow(i.rowId, 'x').values, ...i.values }, revision: i.expectedRevision + 1 } }),
      delete: async (i: any) => { calls.push(['rows.delete', i]); return { deleted: i.rowIds.length } },
    },
    views: { update: async (i: any) => { calls.push(['views.update', i]); return o.viewsUpdate ? o.viewsUpdate(i) : { ok: true } }, create: async () => ({ id: 'v2' }), delete: async () => ({ ok: true }), reorder: async () => ({ ok: true }) },
  } as never
  mountWith(f, <TablePage tableId="t1" viewId={null} rowId={null} />)
  return { calls }
}
const cell = (rowId: string, col: string) => document.querySelector(`[data-row="${rowId}"] [data-col="${col}"]`) as HTMLElement
afterEach(() => { history.replaceState(null, '', '/') })

test('Enter, gõ, Enter gọi rows.update đúng tham số', async () => {
  const { calls } = setup()
  await screen.findByText('An')
  await userEvent.click(cell('r1', 'c_name'))
  await userEvent.keyboard('{Enter}')
  const box = screen.getByRole('textbox', { name: 'Sửa ô Khách' })
  await userEvent.clear(box)
  await userEvent.type(box, 'Lan{Enter}')
  await waitFor(() => expect(calls.find((c) => c[0] === 'rows.update')?.[1]).toEqual({ tableId: 't1', rowId: 'r1', expectedRevision: 1, values: { c_name: 'Lan' } }))
  await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Sửa ô Khách' })).toBeNull())
})

test('mũi tên phải chuyển ô đang chọn, Esc huỷ sửa không gọi API', async () => {
  const { calls } = setup()
  await screen.findByText('An')
  await userEvent.click(cell('r1', 'c_name'))
  expect(cell('r1', 'c_name').getAttribute('aria-selected')).toBe('true')
  await userEvent.keyboard('{ArrowRight}')
  expect(cell('r1', 'c_name').getAttribute('aria-selected')).toBe('false')
  expect(cell('r1', 'c_qty').getAttribute('aria-selected')).toBe('true')
  await userEvent.keyboard('{ArrowDown}')
  expect(cell('r2', 'c_qty').getAttribute('aria-selected')).toBe('true')
  await userEvent.keyboard('{Enter}')
  await userEvent.keyboard('12{Escape}')
  expect(screen.queryByRole('textbox', { name: 'Sửa ô Số lượng' })).toBeNull()
  expect(calls.some((c) => c[0] === 'rows.update')).toBe(false)
})

test('ô số chấp nhận dấu phẩy thập phân', async () => {
  const { calls } = setup()
  await screen.findByText('An')
  await userEvent.click(cell('r1', 'c_qty'))
  await userEvent.keyboard('{Enter}')
  await userEvent.keyboard('2,5{Enter}')
  await waitFor(() => expect(calls.find((c) => c[0] === 'rows.update')?.[1].values).toEqual({ c_qty: 2.5 }))
})

test('CONFLICT: báo tên người sửa, tải bản mới, giữ giá trị vừa gõ', async () => {
  const latest = { ...mkRow('r1', 'An sửa bởi người khác'), revision: 5, updatedBy: { kind: 'user' as const, id: 'u2', name: 'Lan' } }
  let n = 0
  const { calls } = setup({ update: async (i: any) => { calls.push(['rows.update', i]); if (n++ === 0) throw conflictErr(latest); return { ...latest, values: { ...latest.values, ...i.values }, revision: 6 } } })
  await screen.findByText('An')
  await userEvent.click(cell('r1', 'c_name'))
  await userEvent.keyboard('{Enter}')
  const box = screen.getByRole('textbox', { name: 'Sửa ô Khách' })
  await userEvent.clear(box)
  await userEvent.type(box, 'Tôi gõ{Enter}')
  expect(await screen.findByText('Dòng vừa được Lan sửa. Đã tải bản mới. Giá trị anh vừa gõ vẫn còn trong ô để lưu lại.')).toBeTruthy()
  expect((screen.getByRole('textbox', { name: 'Sửa ô Khách' }) as HTMLTextAreaElement).value).toBe('Tôi gõ')
  // lưu lại: dùng revision mới
  await userEvent.type(screen.getByRole('textbox', { name: 'Sửa ô Khách' }), '{Enter}')
  await waitFor(() => expect(calls.filter((c) => c[0] === 'rows.update')).toHaveLength(2))
  expect(calls.filter((c) => c[0] === 'rows.update')[1]![1]).toMatchObject({ expectedRevision: 5, values: { c_name: 'Tôi gõ' } })
})

test('INVALID hiện câu dưới ô và giữ ô đang sửa', async () => {
  setup({ update: async () => { throw Object.assign(new Error('Giá trị không hợp lệ cho cột Số lượng.'), { code: 'BAD_REQUEST', data: { code: 'INVALID', field: 'c_qty' } }) } })
  await screen.findByText('An')
  await userEvent.click(cell('r1', 'c_qty'))
  await userEvent.keyboard('{Enter}')
  await userEvent.keyboard('5{Enter}')
  expect((await screen.findByRole('alert')).textContent).toContain('Giá trị không hợp lệ cho cột Số lượng.')
  expect(screen.getByRole('textbox', { name: 'Sửa ô Số lượng' })).toBeTruthy()
})

test('ô chọn: tạo nhãn mới gọi columns.save rồi rows.update', async () => {
  const { calls } = setup()
  await screen.findByText('An')
  await userEvent.click(cell('r1', 'c_stat'))
  await userEvent.keyboard('{Enter}')
  await userEvent.type(screen.getByRole('searchbox', { name: 'Tìm lựa chọn' }), 'Gấp')
  expect(screen.getByText('↑↓ chọn · Enter lưu · Esc huỷ')).toBeTruthy()
  await userEvent.click(screen.getByRole('option', { name: 'Tạo nhãn "Gấp"' }))
  await waitFor(() => expect(calls.map((c) => c[0]).filter((k) => k !== 'rows.query')).toEqual(['columns.save', 'rows.update']))
  const save = calls.find((c) => c[0] === 'columns.save')![1]
  expect(save.expectedRev).toBe(1)
  const stat = save.columns.find((c: Column) => c.id === 'c_stat')
  const created = stat.select.options.find((o: { label: string }) => o.label === 'Gấp')
  expect(created.id).toMatch(/^o_/)
  expect(stat.select.options).toHaveLength(3)
  expect(calls.find((c) => c[0] === 'rows.update')![1]).toMatchObject({ rowId: 'r1', values: { c_stat: created.id } })
})

test('ô chọn: chọn nhãn có sẵn bằng bàn phím', async () => {
  const { calls } = setup()
  await screen.findByText('An')
  await userEvent.click(cell('r1', 'c_stat'))
  await userEvent.keyboard('{Enter}')
  await userEvent.keyboard('{ArrowDown}{Enter}')
  await waitFor(() => expect(calls.find((c) => c[0] === 'rows.update')?.[1].values).toEqual({ c_stat: 'o_done' }))
})

test('ô người chọn thành viên trong danh sách có tìm', async () => {
  const { calls } = setup()
  await screen.findByText('An')
  await userEvent.click(cell('r1', 'c_who'))
  await userEvent.keyboard('{Enter}')
  await userEvent.type(await screen.findByRole('searchbox', { name: 'Tìm người' }), 'la')
  expect(screen.queryByRole('option', { name: 'Minh' })).toBeNull()
  await userEvent.click(screen.getByRole('option', { name: 'Lan' }))
  await waitFor(() => expect(calls.find((c) => c[0] === 'rows.update')?.[1].values).toEqual({ c_who: 'u2' }))
})

test('đầu cột có ký hiệu kiểu, cột "+" và dòng "+ Thêm dòng" cuối lưới', async () => {
  const { calls } = setup()
  await screen.findByText('An')
  const head = screen.getByRole('columnheader', { name: /Khách/ })
  expect(head.textContent).toContain('Aa')
  expect(screen.getByRole('columnheader', { name: /Số lượng/ }).textContent).toContain('#')
  expect(screen.getByRole('button', { name: 'Thêm cột' })).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: '+ Thêm dòng' }))
  await waitFor(() => expect(calls.find((c) => c[0] === 'rows.create')?.[1]).toEqual({ tableId: 't1', values: {} }))
})

test('chọn nhiều dòng hiện thanh "Xoá n dòng", xác nhận rồi gọi rows.delete', async () => {
  const { calls } = setup()
  await screen.findByText('An')
  await userEvent.click(screen.getByRole('checkbox', { name: 'Chọn dòng An' }))
  await userEvent.click(screen.getByRole('checkbox', { name: 'Chọn dòng Bình' }))
  await userEvent.click(screen.getByRole('button', { name: 'Xoá 2 dòng' }))
  const dlg = screen.getByRole('dialog')
  expect(calls.some((c) => c[0] === 'rows.delete')).toBe(false)
  await userEvent.click(within(dlg).getByRole('button', { name: 'Xoá 2 dòng' }))
  await waitFor(() => expect(calls.find((c) => c[0] === 'rows.delete')?.[1]).toEqual({ tableId: 't1', rowIds: ['r1', 'r2'] }))
})

test('menu đầu cột: Sắp xếp giảm dần và Ẩn trong dạng xem này lưu vào dạng xem', async () => {
  const { calls } = setup()
  await screen.findByText('An')
  await userEvent.click(screen.getByRole('button', { name: 'Menu cột Khách' }))
  expect(screen.getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['Đổi tên', 'Đổi kiểu và định dạng…', 'Sắp xếp tăng dần', 'Sắp xếp giảm dần', 'Lọc theo cột này', 'Ẩn trong dạng xem này', 'Xoá cột'])
  await userEvent.click(screen.getByRole('menuitem', { name: 'Sắp xếp giảm dần' }))
  await waitFor(() => expect(screen.getByRole('button', { name: 'Sắp xếp · Khách ↓' })).toBeTruthy())
  await userEvent.click(screen.getByRole('button', { name: 'Menu cột Số lượng' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Ẩn trong dạng xem này' }))
  expect(screen.queryByRole('button', { name: 'Menu cột Số lượng' })).toBeNull()
  await waitFor(() => expect(calls.filter((c) => c[0] === 'views.update').at(-1)?.[1].config).toMatchObject({ hidden: ['c_qty'], query: { sort: [{ column: 'c_name', dir: 'desc' }] } }), { timeout: 2000 })
})

test('Xoá cột: hộp xác nhận rồi lưu danh sách cột không còn cột đó', async () => {
  const { calls } = setup()
  await screen.findByText('An')
  await userEvent.click(screen.getByRole('button', { name: 'Menu cột Số lượng' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Xoá cột' }))
  const dlg = screen.getByRole('dialog', { name: 'Xoá cột "Số lượng"?' })
  expect(calls.some((c) => c[0] === 'columns.save')).toBe(false)
  await userEvent.click(within(dlg).getByRole('button', { name: 'Xoá cột' }))
  await waitFor(() => expect(calls.find((c) => c[0] === 'columns.save')?.[1].columns.map((c: Column) => c.id)).toEqual(['c_name', 'c_stat', 'c_who']))
})

test('Xoá cột bị IN_USE: hộp liệt kê nơi dùng', async () => {
  setup({ save: async () => { throw Object.assign(new Error('Không xoá được cột.'), { code: 'BAD_REQUEST', data: { code: 'IN_USE', uses: ['Dạng xem kanban "Theo trạng thái" đang nhóm theo cột "Trạng thái".'] } }) } })
  await screen.findByText('An')
  await userEvent.click(screen.getByRole('button', { name: 'Menu cột Trạng thái' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Xoá cột' }))
  await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Xoá cột' }))
  const d = await screen.findByRole('alertdialog', { name: 'Cột "Trạng thái" đang được dùng' })
  expect(within(d).getByText(/đang nhóm theo cột "Trạng thái"/)).toBeTruthy()
})

test('đổi độ rộng cột bằng bàn phím lưu widths vào dạng xem', async () => {
  const { calls } = setup()
  await screen.findByText('An')
  const handle = screen.getByRole('separator', { name: 'Đổi độ rộng cột Số lượng' })
  fireEvent.keyDown(handle, { key: 'ArrowRight' })
  await waitFor(() => expect(calls.find((c) => c[0] === 'views.update')?.[1].config.widths).toEqual({ c_qty: 170 }), { timeout: 2000 })
})

test('trên 200 dòng chỉ dựng dòng đang thấy (cuộn ảo)', async () => {
  setup({ count: 500 })
  await screen.findByText('Khách 1')
  const n = document.querySelectorAll('[data-row]').length
  expect(n).toBeGreaterThan(0)
  expect(n).toBeLessThan(100)
  expect(screen.queryByText('Khách 400')).toBeNull()
})

test('menu đầu cột: Đổi kiểu và định dạng… mở hộp Sửa cột', async () => {
  setup()
  await screen.findByText('An')
  await userEvent.click(screen.getByRole('button', { name: 'Menu cột Khách' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Đổi kiểu và định dạng…' }))
  expect(screen.getByRole('dialog', { name: 'Sửa cột "Khách"' })).toBeTruthy()
})

test('nút ⤢ ở cột đầu mở dòng', async () => {
  setup()
  await screen.findByText('An')
  await userEvent.click(screen.getByRole('button', { name: 'Mở dòng An' }))
  expect(location.search).toContain('row=r1')
})

test('poll giữa chừng mang bản mới hơn: lưu đi theo CONFLICT, không ghi đè lặng lẽ', async () => {
  const newer = { ...mkRow('r1', 'An bản mới'), revision: 2, updatedBy: { kind: 'user' as const, id: 'u2', name: 'Lan' } }
  const { calls } = setup({
    rowsAt: (n) => (n === 1 ? [mkRow('r1', 'An'), mkRow('r2', 'Bình')] : [newer, mkRow('r2', 'Bình')]),
    update: async (i: any) => { calls.push(['rows.update', i]); if (i.expectedRevision !== 2) throw conflictErr(newer); return { ...newer, revision: 3 } },
  })
  await screen.findByText('An')
  await userEvent.click(cell('r1', 'c_name'))
  await userEvent.keyboard('{Enter}')
  window.dispatchEvent(new Event('visibilitychange'))
  await waitFor(() => expect(calls.filter((c) => c[0] === 'rows.query').length).toBeGreaterThan(1))
  await userEvent.keyboard('Tôi{Enter}')
  expect(await screen.findByText(/Dòng vừa được Lan sửa/)).toBeTruthy()
  expect(calls.find((c) => c[0] === 'rows.update')?.[1].expectedRevision).toBe(1)
  await userEvent.type(screen.getByRole('textbox', { name: 'Sửa ô Khách' }), '{Enter}')
  await waitFor(() => expect(calls.filter((c) => c[0] === 'rows.update')[1]?.[1].expectedRevision).toBe(2))
})

test('sau CONFLICT, rời ô không tự lưu', async () => {
  const latest = { ...mkRow('r1', 'An mới'), revision: 5, updatedBy: { kind: 'user' as const, id: 'u2', name: 'Lan' } }
  const { calls } = setup({ update: async (i: any) => { calls.push(['rows.update', i]); throw conflictErr(latest) } })
  await screen.findByText('An')
  await userEvent.click(cell('r1', 'c_name'))
  await userEvent.keyboard('{Enter}Tôi{Enter}')
  await screen.findByText(/Dòng vừa được Lan sửa/)
  await userEvent.click(cell('r2', 'c_name'))
  expect(calls.filter((c) => c[0] === 'rows.update')).toHaveLength(1)
})

test('tạo nhãn gặp CONFLICT: tải lại bảng và báo, dùng danh sách nhãn mới nhất khi thử lại', async () => {
  let n = 0
  const { calls } = setup({ save: async (i: any) => { if (n++ === 0) throw Object.assign(new Error('x'), { code: 'CONFLICT', data: { code: 'CONFLICT', schemaRev: 2 } }); return { schemaRev: 3, columns: i.columns } } })
  await screen.findByText('An')
  await userEvent.click(cell('r1', 'c_stat'))
  await userEvent.keyboard('{Enter}')
  await userEvent.type(screen.getByRole('searchbox', { name: 'Tìm lựa chọn' }), 'Gấp')
  await userEvent.click(screen.getByRole('option', { name: 'Tạo nhãn "Gấp"' }))
  expect(await screen.findByText('Cột vừa được người khác đổi.')).toBeTruthy()
  expect(calls.some((c) => c[0] === 'rows.update')).toBe(false)
})

test('hỗ trợ truy cập: ô có id, lưới trỏ aria-activedescendant, chỉ hàng và ô nằm trong lưới', async () => {
  setup()
  await screen.findByText('An')
  await userEvent.click(cell('r1', 'c_name'))
  const grid = screen.getByRole('grid')
  expect(grid.getAttribute('aria-activedescendant')).toBe(cell('r1', 'c_name').id)
  expect(Array.from(grid.children).every((el) => el.getAttribute('role') === 'row' || el.getAttribute('aria-hidden') === 'true')).toBe(true)
  const add = within(grid).getByRole('button', { name: '+ Thêm dòng' })
  expect(add.parentElement?.getAttribute('role')).toBe('gridcell')
  expect(grid.getAttribute('aria-rowcount')).toBe('4')
})

test('"Lọc n dòng này" là lọc tạm: chip trong thanh công cụ, vào truy vấn, không lưu vào dạng xem', async () => {
  const { calls } = setup({ save: async () => { throw Object.assign(new Error('x'), { code: 'BAD_REQUEST', data: { code: 'CONVERT', column: 'Khách', count: 2, examples: [{ rowId: 'r1', label: 'An', value: 'abc' }] } }) } })
  await screen.findByText('An')
  await userEvent.click(screen.getByRole('button', { name: 'Menu cột Khách' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Đổi kiểu và định dạng…' }))
  await userEvent.click(screen.getByRole('button', { name: 'Số' }))
  await userEvent.click(screen.getByRole('button', { name: 'Lưu' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Lọc 2 dòng này' }))
  const chip = await screen.findByRole('button', { name: /Lọc tạm: Khách không trống/ })
  await waitFor(() => expect(calls.filter((c) => c[0] === 'rows.query').at(-1)?.[1].query.filters).toEqual([{ column: 'c_name', op: 'not_empty' }]))
  await new Promise((r) => setTimeout(r, 900))
  expect(calls.some((c) => c[0] === 'views.update')).toBe(false)
  expect(screen.queryByText(/Khác bản đã lưu/)).toBeNull()
  await userEvent.click(chip)
  expect(screen.queryByRole('button', { name: /Lọc tạm/ })).toBeNull()
})

test('"Lọc n dòng này" khi đã đủ 20 điều kiện lọc: không thêm lọc tạm, báo bằng chữ', async () => {
  const filters = Array.from({ length: 20 }, () => ({ column: 'c_name', op: 'not_empty' as const }))
  const { calls } = setup({ cfg: { query: { filters, sort: [] } }, save: async () => { throw Object.assign(new Error('x'), { code: 'BAD_REQUEST', data: { code: 'CONVERT', column: 'Khách', count: 2, examples: [{ rowId: 'r1', label: 'An', value: 'abc' }] } }) } })
  await screen.findByText('An')
  await userEvent.click(screen.getByRole('button', { name: 'Menu cột Khách' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Đổi kiểu và định dạng…' }))
  await userEvent.click(screen.getByRole('button', { name: 'Số' }))
  await userEvent.click(screen.getByRole('button', { name: 'Lưu' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Lọc 2 dòng này' }))
  expect(await screen.findByText(/Đã đủ 20 điều kiện lọc/)).toBeTruthy()
  expect(screen.queryByRole('button', { name: /Lọc tạm/ })).toBeNull()
  expect(calls.filter((c) => c[0] === 'rows.query').every((c) => c[1].query.filters.length <= 20)).toBe(true)
})

test('sau CONFLICT, mở sửa ô khác không làm mất giá trị đang xung đột', async () => {
  const latest = { ...mkRow('r1', 'An mới'), revision: 5, updatedBy: { kind: 'user' as const, id: 'u2', name: 'Lan' } }
  setup({ update: async () => { throw conflictErr(latest) } })
  await screen.findByText('An')
  await userEvent.click(cell('r1', 'c_name'))
  await userEvent.keyboard('{Enter}')
  const box = screen.getByRole('textbox', { name: 'Sửa ô Khách' })
  await userEvent.clear(box)
  await userEvent.type(box, 'Tôi gõ{Enter}')
  await screen.findByText(/Dòng vừa được Lan sửa/)
  await userEvent.dblClick(cell('r2', 'c_name'))
  expect((screen.getByRole('textbox', { name: 'Sửa ô Khách' }) as HTMLTextAreaElement).value).toBe('Tôi gõ')
  expect(screen.getAllByRole('textbox', { name: 'Sửa ô Khách' })).toHaveLength(1)
  expect(screen.getByText(/Dòng vừa được Lan sửa/)).toBeTruthy()
})

test('lưu dạng xem xong chậm: bản cục bộ mới hơn không bị bỏ khi lần lưu cũ về', async () => {
  const gates: Array<() => void> = []
  const { calls } = setup({ viewsUpdate: (i) => new Promise((r) => { gates.push(() => r({ ok: true, i })) }) })
  await screen.findByText('An')
  const hide = async (name: string) => {
    await userEvent.click(screen.getByRole('button', { name: `Menu cột ${name}` }))
    await userEvent.click(screen.getByRole('menuitem', { name: 'Ẩn trong dạng xem này' }))
  }
  await hide('Số lượng')
  await waitFor(() => expect(calls.filter((c) => c[0] === 'views.update')).toHaveLength(1), { timeout: 2000 })
  await hide('Trạng thái')
  await waitFor(() => expect(calls.filter((c) => c[0] === 'views.update')).toHaveLength(2), { timeout: 2000 })
  gates[0]!() // lần lưu đầu về trước khi lần hai xong
  await new Promise((r) => setTimeout(r, 50))
  expect(screen.queryByRole('button', { name: 'Menu cột Trạng thái' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Menu cột Số lượng' })).toBeNull()
  gates[1]!()
})
