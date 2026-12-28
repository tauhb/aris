import { screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { Column } from '@aris/contracts/tables'
import { ColumnDialog } from '../src/tables/ColumnDialog.tsx'
import { fakeRpc } from './fake-rpc.ts'
import { mountWith } from './render-rpc.tsx'

const COLS: Column[] = [
  { id: 'c_name', name: 'Khách', type: 'text' },
  { id: 'c_val', name: 'Giá trị', type: 'text' },
  { id: 'c_stat', name: 'Trạng thái', type: 'select', select: { multi: false, options: [{ id: 'o_a', label: 'Mới', color: 'blue' }, { id: 'o_b', label: 'Xong', color: 'green' }] } },
]
const bad = (code: string, message: string, data: Record<string, unknown>) => Object.assign(new Error(message), { code: code === 'CONFLICT' ? 'CONFLICT' : 'BAD_REQUEST', data: { code, ...data } })

function setup(column: Column | null, save: (i: any) => Promise<unknown>) {
  const f = fakeRpc()
  const calls: any[] = []
  f.rpc.tables = { columns: { save: async (i: unknown) => { calls.push(i); return save(i) } } } as never
  const h = { onClose: vi.fn(), onSaved: vi.fn(), onConflict: vi.fn(), onFilterRows: vi.fn() }
  mountWith(f, <ColumnDialog tableId="t1" schemaRev={3} columns={COLS} column={column} {...h} />)
  return { calls, h }
}

test('đổi kiểu sang Số bị CONVERT: hộp đỏ có số dòng, 3 ví dụ, nút "Lọc 7 dòng này" thêm lọc rồi đóng', async () => {
  const examples = [
    { rowId: 'r1', label: 'DH-1201', value: 'khoảng 2 triệu' },
    { rowId: 'r2', label: 'DH-1202', value: 'chưa rõ' },
    { rowId: 'r3', label: 'DH-1203', value: '2tr' },
  ]
  const { calls, h } = setup(COLS[1]!, async () => { throw bad('CONVERT', 'Không đổi được kiểu cột "Giá trị".', { column: 'Giá trị', count: 7, examples }) })
  const dlg = screen.getByRole('dialog', { name: 'Sửa cột "Giá trị"' })
  expect(within(dlg).getAllByRole('button', { name: /^(Chữ|Số|Ngày|Chọn|Người|Tệp)$/ })).toHaveLength(6)
  await userEvent.click(within(dlg).getByRole('button', { name: 'Số' }))
  await userEvent.click(within(dlg).getByRole('button', { name: 'Lưu' }))
  const blocked = await screen.findByRole('alertdialog', { name: 'Không đổi "Giá trị" sang Số được' })
  expect(calls[0]).toMatchObject({ tableId: 't1', expectedRev: 3 })
  expect(calls[0].columns.find((c: Column) => c.id === 'c_val')).toMatchObject({ type: 'number' })
  expect(within(blocked).getByText(/7 dòng có giá trị không phải số/)).toBeTruthy()
  expect(within(blocked).getByText('DH-1201: "khoảng 2 triệu"')).toBeTruthy()
  expect(within(blocked).getByText('DH-1202: "chưa rõ"')).toBeTruthy()
  expect(within(blocked).getByText('DH-1203: "2tr"')).toBeTruthy()
  await userEvent.click(within(blocked).getByRole('button', { name: 'Lọc 7 dòng này' }))
  expect(h.onFilterRows).toHaveBeenCalledWith('c_val')
  expect(h.onClose).toHaveBeenCalled()
})

test('IN_USE liệt kê chỗ đang dùng', async () => {
  setup(COLS[2]!, async () => { throw bad('IN_USE', 'Không xoá được cột.', { uses: ['Dạng xem kanban "Theo trạng thái" đang nhóm theo cột "Trạng thái".'] }) })
  await userEvent.click(screen.getByRole('button', { name: 'Chữ' }))
  await userEvent.click(screen.getByRole('button', { name: 'Lưu' }))
  const d = await screen.findByRole('alertdialog', { name: 'Cột "Trạng thái" đang được dùng' })
  expect(within(d).getByText('Dạng xem kanban "Theo trạng thái" đang nhóm theo cột "Trạng thái".')).toBeTruthy()
})

test('CONFLICT: gọi onConflict', async () => {
  const { h } = setup(COLS[0]!, async () => { throw bad('CONFLICT', 'Cấu trúc bảng vừa được người khác sửa.', { schemaRev: 9 }) })
  await userEvent.clear(screen.getByLabelText('Tên cột'))
  await userEvent.type(screen.getByLabelText('Tên cột'), 'Tên khách')
  await userEvent.click(screen.getByRole('button', { name: 'Lưu' }))
  await waitFor(() => expect(h.onConflict).toHaveBeenCalled())
})

test('cột Chọn: thêm lựa chọn, đổi màu, sắp xếp bằng nút, xoá; lưu đúng danh sách', async () => {
  const { calls, h } = setup(COLS[2]!, async (i) => ({ schemaRev: 4, columns: i.columns }))
  await userEvent.click(screen.getByRole('button', { name: '+ Thêm lựa chọn' }))
  const inputs = () => screen.getAllByRole('textbox', { name: 'Nhãn lựa chọn' }) as HTMLInputElement[]
  await userEvent.type(inputs()[2]!, 'Huỷ')
  await userEvent.click(screen.getAllByRole('button', { name: 'Chuyển lên' })[2]!)
  expect(inputs().map((i) => i.value)).toEqual(['Mới', 'Huỷ', 'Xong'])
  await userEvent.click(screen.getAllByRole('button', { name: 'Xoá lựa chọn' })[0]!)
  await userEvent.click(screen.getByRole('checkbox', { name: 'Cho chọn nhiều' }))
  await userEvent.click(screen.getByRole('button', { name: 'Lưu' }))
  await waitFor(() => expect(h.onSaved).toHaveBeenCalled())
  const saved = calls[0].columns.find((c: Column) => c.id === 'c_stat')
  expect(saved.select.multi).toBe(true)
  expect(saved.select.options.map((o: { label: string }) => o.label)).toEqual(['Huỷ', 'Xong'])
})

test('tạo cột mới: tên và kiểu Số với số thập phân', async () => {
  const { calls } = setup(null, async (i) => ({ schemaRev: 4, columns: i.columns }))
  expect(screen.getByRole('dialog', { name: 'Thêm cột' })).toBeTruthy()
  await userEvent.type(screen.getByLabelText('Tên cột'), 'Số lượng')
  await userEvent.click(screen.getByRole('button', { name: 'Số' }))
  await userEvent.selectOptions(screen.getByLabelText('Số chữ số thập phân'), '2')
  await userEvent.click(screen.getByRole('button', { name: 'Lưu' }))
  await waitFor(() => expect(calls).toHaveLength(1))
  const added = calls[0].columns.at(-1)
  expect(added).toMatchObject({ name: 'Số lượng', type: 'number', number: { decimals: 2 } })
  expect(added.id).toMatch(/^c_/)
  expect(calls[0].columns).toHaveLength(4)
})
