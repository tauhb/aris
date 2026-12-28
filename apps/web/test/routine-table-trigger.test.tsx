// NC18: routine "Dòng mới trong bảng": chọn bảng, một điều kiện lọc tuỳ chọn, gửi trigger table_row.
import { render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { expect, test } from 'vitest'
import { RpcContext } from '../src/lib/rpc.ts'
import { RoutineEditor } from '../src/routines/RoutineEditor.tsx'
import { RoutineRuns } from '../src/routines/RoutineRuns.tsx'
import { fakeRpc } from './fake-rpc.ts'

const bot = { id: 'b1', name: 'Aris', mascot: 'aris' }
const actor = { kind: 'user' as const, id: 'u1', name: 'Lan' }
const table = (id: string, name: string, columns: unknown[]) => ({
  id, name, description: null, rowCount: 3, columnCount: columns.length, updatedAt: new Date(), createdBy: actor, archivedAt: null, canDelete: true, columns, schemaRev: 1, views: [],
})
const COLS = [
  { id: 'c_customer', name: 'Khách', type: 'text' },
  { id: 'c_total', name: 'Tổng', type: 'number', number: { decimals: 0 } },
  { id: 'c_tt', name: 'Trạng thái', type: 'select', select: { multi: false, options: [{ id: 'o_moi', label: 'Mới', color: 'blue' }, { id: 'o_xong', label: 'Xong', color: 'green' }] } },
  { id: 'c_pt', name: 'Phụ trách', type: 'person', person: { multi: false } },
  { id: 'c_cu', name: 'Cũ', type: 'text', archived: true },
]
const dataTables = [table('t1', 'Đơn hàng', COLS), table('t2', 'Khách hàng', [{ id: 'c_ten', name: 'Tên', type: 'text' }])] as never

function wrap(f: ReturnType<typeof fakeRpc>, ui: ReactNode) {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RpcContext.Provider value={f.rpc}>{ui}</RpcContext.Provider></QueryClientProvider>)
  return f
}
const fill = async (dlg: HTMLElement) => {
  await userEvent.type(within(dlg).getByLabelText('Tên'), 'Đơn lớn')
  await userEvent.type(within(dlg).getByLabelText('Aris sẽ làm gì'), 'Xử lý đơn')
}

test('chọn "Dòng mới trong bảng" và một bảng: gửi trigger table_row không có bộ lọc', async () => {
  let closed = false
  const f = wrap(fakeRpc({ dataTables }), <RoutineEditor routineId={null} bot={bot} onClose={() => { closed = true }} />)
  const dlg = await screen.findByRole('dialog')
  await userEvent.click(within(dlg).getByRole('button', { name: 'Dòng mới trong bảng' }))
  expect(within(dlg).queryByLabelText('Lặp')).toBeNull()
  const pick = (await within(dlg).findByLabelText('Bảng')) as HTMLSelectElement
  await waitFor(() => expect(within(pick).getByRole('option', { name: 'Đơn hàng' })).toBeTruthy())
  expect(f.calls).toContainEqual(['tables.list', { spaceId: 's1' }])
  await userEvent.selectOptions(pick, 't1')
  await fill(dlg)
  await userEvent.click(within(dlg).getByRole('button', { name: 'Lưu' }))
  await waitFor(() => expect(closed).toBe(true))
  const sent = f.calls.find(([n]) => n === 'routines.create')![1] as { trigger: unknown }
  expect(sent.trigger).toEqual({ kind: 'table_row', tableId: 't1' })
})

test('một điều kiện lọc: cột đã xoá và cột người không có trong danh sách; số gửi dạng số', async () => {
  const f = wrap(fakeRpc({ dataTables }), <RoutineEditor routineId={null} bot={bot} onClose={() => {}} />)
  const dlg = await screen.findByRole('dialog')
  await userEvent.click(within(dlg).getByRole('button', { name: 'Dòng mới trong bảng' }))
  await userEvent.selectOptions(await within(dlg).findByLabelText('Bảng'), 't1')
  const col = (await within(dlg).findByLabelText('Lọc theo cột')) as HTMLSelectElement
  await waitFor(() => expect(within(col).getByRole('option', { name: 'Tổng' })).toBeTruthy())
  expect([...col.options].map((o) => o.textContent)).toEqual(['Không lọc', 'Khách', 'Tổng', 'Trạng thái'])
  await userEvent.selectOptions(col, 'c_total')
  await userEvent.selectOptions(within(dlg).getByLabelText('Điều kiện'), 'gt')
  await userEvent.type(within(dlg).getByLabelText('Giá trị'), '5000000')
  await fill(dlg)
  await userEvent.click(within(dlg).getByRole('button', { name: 'Lưu' }))
  await waitFor(() => expect(f.calls.some(([n]) => n === 'routines.create')).toBe(true))
  expect((f.calls.find(([n]) => n === 'routines.create')![1] as { trigger: unknown }).trigger).toEqual({ kind: 'table_row', tableId: 't1', filters: [{ column: 'c_total', op: 'gt', value: 5_000_000 }] })
})

test('cột lựa chọn lọc theo nhãn (gửi mã); đổi bảng thì bỏ điều kiện cũ', async () => {
  const f = wrap(fakeRpc({ dataTables }), <RoutineEditor routineId={null} bot={bot} onClose={() => {}} />)
  const dlg = await screen.findByRole('dialog')
  await userEvent.click(within(dlg).getByRole('button', { name: 'Dòng mới trong bảng' }))
  await userEvent.selectOptions(await within(dlg).findByLabelText('Bảng'), 't1')
  await waitFor(() => expect(within(within(dlg).getByLabelText('Lọc theo cột')).getByRole('option', { name: 'Trạng thái' })).toBeTruthy())
  await userEvent.selectOptions(within(dlg).getByLabelText('Lọc theo cột'), 'c_tt')
  await userEvent.selectOptions(within(dlg).getByLabelText('Điều kiện'), 'is')
  await userEvent.selectOptions(within(dlg).getByLabelText('Giá trị'), 'o_moi')
  await userEvent.selectOptions(within(dlg).getByLabelText('Bảng'), 't2')
  await waitFor(() => expect((within(dlg).getByLabelText('Lọc theo cột') as HTMLSelectElement).value).toBe(''))
  await userEvent.selectOptions(within(dlg).getByLabelText('Bảng'), 't1')
  await waitFor(() => expect(within(within(dlg).getByLabelText('Lọc theo cột')).getByRole('option', { name: 'Trạng thái' })).toBeTruthy())
  await userEvent.selectOptions(within(dlg).getByLabelText('Lọc theo cột'), 'c_tt')
  await userEvent.selectOptions(within(dlg).getByLabelText('Điều kiện'), 'is')
  await userEvent.selectOptions(within(dlg).getByLabelText('Giá trị'), 'o_moi')
  await fill(dlg)
  await userEvent.click(within(dlg).getByRole('button', { name: 'Lưu' }))
  await waitFor(() => expect(f.calls.some(([n]) => n === 'routines.create')).toBe(true))
  expect((f.calls.find(([n]) => n === 'routines.create')![1] as { trigger: unknown }).trigger).toEqual({ kind: 'table_row', tableId: 't1', filters: [{ column: 'c_tt', op: 'is', value: 'o_moi' }] })
})

test('sửa routine table_row: form điền sẵn bảng và điều kiện; không đổi thì không gửi trigger', async () => {
  const routine = {
    id: 'r9', botId: 'b1', botName: 'Aris', botMascot: 'aris', spaceId: 's1', name: 'Đơn lớn', enabled: true,
    trigger: { kind: 'table_row', tableId: 't1', filters: [{ column: 'c_total', op: 'gt', value: 5_000_000 }] }, describe: 'Khi có dòng mới trong bảng Đơn hàng', notify: 'always',
    timezone: 'Asia/Ho_Chi_Minh', nextRunAt: null, failCount: 0, last: null, canEdit: true, createdByName: null, instruction: 'Xử lý', model: null, hasKey: false,
  }
  const f = wrap(fakeRpc({ dataTables, routines: [routine] as never }), <RoutineEditor routineId="r9" bot={bot} onClose={() => {}} />)
  const dlg = await screen.findByRole('dialog')
  await waitFor(() => expect((within(dlg).getByLabelText('Bảng') as HTMLSelectElement).value).toBe('t1'))
  await waitFor(() => expect((within(dlg).getByLabelText('Lọc theo cột') as HTMLSelectElement).value).toBe('c_total'))
  expect((within(dlg).getByLabelText('Giá trị') as HTMLInputElement).value).toBe('5000000')
  await userEvent.type(within(dlg).getByLabelText('Tên'), ' nhé')
  await userEvent.click(within(dlg).getByRole('button', { name: 'Lưu' }))
  await waitFor(() => expect(f.calls.some(([n]) => n === 'routines.update')).toBe(true))
  expect((f.calls.find(([n]) => n === 'routines.update')![1] as Record<string, unknown>).trigger).toBeUndefined()
})

test('lịch sử chạy gọi nguồn table_row là "Dòng mới"', async () => {
  const f = fakeRpc({ routineRuns: [{ id: 'rr1', scheduledFor: new Date('2026-12-01T03:00:00Z'), startedAt: new Date('2026-12-01T03:00:00Z'), status: 'done', trigger: 'table_row', missedCount: 0, note: null, messageId: null }] as never })
  wrap(f, <RoutineRuns routine={{ id: 'r9', name: 'Đơn lớn', botId: 'b1', botMascot: 'aris', timezone: 'Asia/Ho_Chi_Minh' }} onClose={() => {}} />)
  expect(await screen.findByText('Dòng mới')).toBeTruthy()
})

test('routine có 2 điều kiện lọc: sửa điều kiện đầu vẫn giữ điều kiện còn lại, có ghi chú', async () => {
  const extra = { column: 'c_tt', op: 'is', value: 'o_moi' }
  const routine = {
    id: 'r8', botId: 'b1', botName: 'Aris', botMascot: 'aris', spaceId: 's1', name: 'Đơn lớn', enabled: true,
    trigger: { kind: 'table_row', tableId: 't1', filters: [{ column: 'c_total', op: 'gt', value: 5_000_000 }, extra] }, describe: 'x', notify: 'always',
    timezone: 'Asia/Ho_Chi_Minh', nextRunAt: null, failCount: 0, last: null, canEdit: true, createdByName: null, instruction: 'Xử lý', model: null, hasKey: false,
  }
  const f = wrap(fakeRpc({ dataTables, routines: [routine] as never }), <RoutineEditor routineId="r8" bot={bot} onClose={() => {}} />)
  const dlg = await screen.findByRole('dialog')
  await waitFor(() => expect((within(dlg).getByLabelText('Lọc theo cột') as HTMLSelectElement).value).toBe('c_total'))
  expect(within(dlg).getByText(/Còn 1 điều kiện lọc khác/)).toBeTruthy()
  const val = within(dlg).getByLabelText('Giá trị')
  await userEvent.clear(val); await userEvent.type(val, '8000000')
  await userEvent.click(within(dlg).getByRole('button', { name: 'Lưu' }))
  await waitFor(() => expect(f.calls.some(([n]) => n === 'routines.update')).toBe(true))
  expect((f.calls.find(([n]) => n === 'routines.update')![1] as { trigger: unknown }).trigger)
    .toEqual({ kind: 'table_row', tableId: 't1', filters: [{ column: 'c_total', op: 'gt', value: 8_000_000 }, extra] })
})

test('chọn "Không lọc" cho điều kiện đầu: chỉ bỏ điều kiện đầu, giữ điều kiện còn lại', async () => {
  const extra = { column: 'c_tt', op: 'is', value: 'o_moi' }
  const routine = {
    id: 'r7', botId: 'b1', botName: 'Aris', botMascot: 'aris', spaceId: 's1', name: 'Đơn lớn', enabled: true,
    trigger: { kind: 'table_row', tableId: 't1', filters: [{ column: 'c_total', op: 'gt', value: 5_000_000 }, extra] }, describe: 'x', notify: 'always',
    timezone: 'Asia/Ho_Chi_Minh', nextRunAt: null, failCount: 0, last: null, canEdit: true, createdByName: null, instruction: 'Xử lý', model: null, hasKey: false,
  }
  const f = wrap(fakeRpc({ dataTables, routines: [routine] as never }), <RoutineEditor routineId="r7" bot={bot} onClose={() => {}} />)
  const dlg = await screen.findByRole('dialog')
  await waitFor(() => expect((within(dlg).getByLabelText('Lọc theo cột') as HTMLSelectElement).value).toBe('c_total'))
  await userEvent.selectOptions(within(dlg).getByLabelText('Lọc theo cột'), '')
  expect(within(dlg).getByText(/Còn 1 điều kiện lọc khác/)).toBeTruthy()
  await userEvent.click(within(dlg).getByRole('button', { name: 'Lưu' }))
  await waitFor(() => expect(f.calls.some(([n]) => n === 'routines.update')).toBe(true))
  expect((f.calls.find(([n]) => n === 'routines.update')![1] as { trigger: unknown }).trigger).toEqual({ kind: 'table_row', tableId: 't1', filters: [extra] })
})
