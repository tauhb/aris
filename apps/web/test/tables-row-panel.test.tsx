import { screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import type { Column, TableDetail } from '@aris/contracts/tables'
import { RowPanel } from '../src/tables/RowPanel.tsx'
import { TableHistoryDialog } from '../src/tables/TableHistoryDialog.tsx'
import { fakeRpc } from './fake-rpc.ts'
import { mountWith } from './render-rpc.tsx'

const COLS: Column[] = [
  { id: 'c_name', name: 'Khách', type: 'text' },
  { id: 'c_stat', name: 'Trạng thái', type: 'select', select: { multi: false, options: [{ id: 'o_ship', label: 'Đang giao', color: 'blue' }, { id: 'o_wait', label: 'Chờ đổi hàng', color: 'orange' }] } },
  { id: 'c_total', name: 'Tổng', type: 'number' },
  { id: 'c_inv', name: 'Hoá đơn', type: 'file' },
]
const user = { kind: 'user' as const, id: 'u1', name: 'Lan Nguyễn' }
const bot = { kind: 'bot' as const, id: 'b1', name: 'Bán hàng' }
const at = (s: string) => new Date(s)
const mkRow = (over: Record<string, unknown> = {}, rev = 3) => ({
  id: 'r1', values: { c_name: 'An', c_stat: 'o_wait', c_total: 5, ...over }, position: 1, revision: rev,
  createdBy: user, updatedBy: bot, createdAt: at('2026-11-30T03:00:00Z'), updatedAt: at('2026-12-01T03:42:00Z'),
})
const table = (): TableDetail => ({
  id: 't1', spaceId: 's1', name: 'Đơn hàng', description: null, rowCount: 1, columnCount: COLS.length, updatedAt: new Date(), createdBy: user, archivedAt: null, canDelete: true,
  columns: COLS, schemaRev: 1, views: [{ id: 'v1', name: 'Tất cả', kind: 'grid', config: { query: { filters: [], sort: [] }, hidden: [], order: [] }, position: 0 }],
})
const err = (code: string, message: string, data: Record<string, unknown> = {}) => Object.assign(new Error(message), { code, data: { code, ...data } })

type Opts = { files?: (i: any) => Promise<unknown>; update?: (i: any) => Promise<unknown>; items?: any[]; row?: ReturnType<typeof mkRow> }
function setup(o: Opts = {}, ui: 'panel' | 'dialog' = 'panel') {
  const f = fakeRpc()
  const calls: Array<[string, any]> = []
  const onClose = vi.fn()
  f.rpc.tables = {
    files: o.files ?? (async (i: any) => { calls.push(['files', i]); return i.ids.includes('f1') ? [{ id: 'f1', name: 'hoa-don.pdf', mime: 'application/pdf', size: 1536 }] : [] }),
    members: async () => [{ id: 'u1', name: 'Lan Nguyễn', email: 'l@x.vn', image: null }],
    rows: {
      get: async () => o.row ?? mkRow(),
      update: o.update ?? (async (i: any) => { calls.push(['rows.update', i]); return { ...mkRow(i.values), revision: i.expectedRevision + 1 } }),
      delete: async (i: any) => { calls.push(['rows.delete', i]); return { deleted: 1 } },
      restore: async (i: any) => { calls.push(['rows.restore', i]); return { rowId: 'r9' } },
    },
    history: { list: async (i: any) => { calls.push(['history.list', i]); return { items: o.items ?? [], next: null } } },
  } as never
  mountWith(f, ui === 'panel' ? <RowPanel table={table()} rowId="r1" onClose={onClose} /> : <TableHistoryDialog table={table()} onClose={onClose} />)
  return { calls, onClose }
}
afterEach(() => { vi.unstubAllGlobals() })

test('mở với rowId hiện trường và người sửa cuối là bot', async () => {
  setup()
  expect(await screen.findByRole('heading', { name: 'An · Chờ đổi hàng' })).toBeTruthy()
  expect(screen.getByText(/Bot Bán hàng sửa lúc/)).toBeTruthy()
  expect(screen.getByText(/tạo bởi Lan Nguyễn 30\/11/)).toBeTruthy()
  expect(screen.getByRole('tab', { name: 'Trường', selected: true })).toBeTruthy()
  expect(screen.getByText('Tổng')).toBeTruthy()
})

test('tab Lịch sử hiện ô cũ → mới và Tạo dòng', async () => {
  const items = [
    { id: '2', rowId: 'r1', op: 'update', actor: bot, before: { c_stat: 'o_ship' }, after: { c_stat: 'o_wait' }, at: at('2026-12-01T03:42:00Z'), restorable: false },
    { id: '1', rowId: 'r1', op: 'create', actor: user, before: null, after: { c_name: 'An' }, at: at('2026-11-30T03:00:00Z'), restorable: false },
  ]
  const { calls } = setup({ items })
  await userEvent.click(await screen.findByRole('tab', { name: 'Lịch sử' }))
  const line = await screen.findByText((_, el) => el?.tagName === 'LI' && el.textContent === 'Trạng thái: Đang giao → Chờ đổi hàng')
  expect(within(line).getByText('Đang giao').tagName).toBe('S')
  expect(screen.getByText('Tạo dòng')).toBeTruthy()
  expect(calls.find((c) => c[0] === 'history.list')?.[1]).toEqual({ tableId: 't1', rowId: 'r1' })
})

test('sửa số sai hiện lỗi dưới ô và không gọi rows.update', async () => {
  const { calls } = setup()
  await userEvent.click(await screen.findByRole('button', { name: 'Sửa Tổng' }))
  const box = screen.getByRole('textbox', { name: 'Sửa ô Tổng' })
  await userEvent.clear(box)
  await userEvent.type(box, '12,3 triệu{Enter}')
  expect((await screen.findByRole('alert')).textContent).toBe('Chưa phải số hợp lệ.')
  expect(calls.some((c) => c[0] === 'rows.update')).toBe(false)
})

test('sửa chữ gọi rows.update kèm phiên bản dòng', async () => {
  const { calls } = setup()
  await userEvent.click(await screen.findByRole('button', { name: 'Sửa Khách' }))
  const box = screen.getByRole('textbox', { name: 'Sửa ô Khách' })
  await userEvent.clear(box)
  await userEvent.type(box, 'Bình{Enter}')
  await waitFor(() => expect(calls.find((c) => c[0] === 'rows.update')?.[1]).toEqual({ tableId: 't1', rowId: 'r1', expectedRevision: 3, values: { c_name: 'Bình' } }))
})

test('lỗi INVALID từ máy chủ hiện dưới ô', async () => {
  setup({ update: async () => { throw err('INVALID', 'Cột "Khách" quá dài.') } })
  await userEvent.click(await screen.findByRole('button', { name: 'Sửa Khách' }))
  await userEvent.type(screen.getByRole('textbox', { name: 'Sửa ô Khách' }), 'x{Enter}')
  expect((await screen.findByRole('alert')).textContent).toBe('Cột "Khách" quá dài.')
})

test('CONFLICT cập nhật dòng mới và báo xung đột', async () => {
  const latest = { ...mkRow({ c_name: 'Mới' }, 4), updatedBy: user }
  setup({ update: async () => { throw err('CONFLICT', 'xung đột', { row: latest }) } })
  await userEvent.click(await screen.findByRole('button', { name: 'Sửa Khách' }))
  await userEvent.type(screen.getByRole('textbox', { name: 'Sửa ô Khách' }), 'x{Enter}')
  expect(await screen.findByText(/Dòng vừa được Lan Nguyễn sửa/)).toBeTruthy()
  expect(await screen.findByRole('heading', { name: 'Mới · Chờ đổi hàng' })).toBeTruthy()
})

test('tệp: hiện tên, cỡ, tải lên rồi gắn vào ô, gỡ tệp', async () => {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: 'f2', name: 'anh.png', mime: 'image/png', size: 2048 }), { status: 201 }))
  vi.stubGlobal('fetch', fetchMock)
  const { calls } = setup({ row: mkRow({ c_inv: ['f1'] }) })
  expect(await screen.findByText('hoa-don.pdf')).toBeTruthy()
  expect(calls.find((c) => c[0] === 'files')?.[1]).toEqual({ tableId: 't1', ids: ['f1'] })
  expect(fetchMock).not.toHaveBeenCalled()
  expect(screen.getByText('2 KB')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: /Tải tệp lên/ }))
  const input = document.querySelector('input[type="file"]') as HTMLInputElement
  await userEvent.upload(input, new File(['x'], 'anh.png', { type: 'image/png' }))
  await waitFor(() => expect(calls.find((c) => c[0] === 'rows.update')?.[1].values).toEqual({ c_inv: ['f1', 'f2'] }))
  await userEvent.click(await screen.findByRole('button', { name: 'Gỡ hoa-don.pdf' }))
  await waitFor(() => expect(calls.filter((c) => c[0] === 'rows.update')[1]?.[1].values).toEqual({ c_inv: ['f2'] }))
})

test('Xoá dòng trong menu ⋯ gọi rows.delete rồi đóng bảng', async () => {
  const { calls, onClose } = setup()
  await userEvent.click(await screen.findByRole('button', { name: 'Tác vụ của dòng' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Xoá dòng' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Xoá' }))
  await waitFor(() => expect(calls.find((c) => c[0] === 'rows.delete')?.[1]).toEqual({ tableId: 't1', rowIds: ['r1'] }))
  await waitFor(() => expect(onClose).toHaveBeenCalled())
})

test('Esc và nút ✕ đóng bảng', async () => {
  const { onClose } = setup()
  await screen.findByRole('heading', { name: 'An · Chờ đổi hàng' })
  await userEvent.keyboard('{Escape}')
  expect(onClose).toHaveBeenCalledTimes(1)
  await userEvent.click(screen.getByRole('button', { name: 'Đóng' }))
  expect(onClose).toHaveBeenCalledTimes(2)
})

test('lịch sử bảng: mục xoá có nút Khôi phục dòng gọi rows.restore', async () => {
  const items = [
    { id: '9', rowId: 'r9', op: 'delete', actor: user, before: { c_name: 'Chi', c_stat: 'o_ship' }, after: null, at: at('2026-12-01T02:00:00Z'), restorable: true },
    { id: '8', rowId: null, op: 'schema', actor: user, before: null, after: { added: ['Tổng'], removed: [], renamed: [['A', 'B']], retyped: [], optionsChanged: ['Trạng thái'] }, at: at('2026-12-01T01:00:00Z'), restorable: false },
    { id: '7', rowId: null, op: 'import', actor: { kind: 'csv', id: 'u1', name: 'Lan Nguyễn' }, before: null, after: { file: 'don.csv', rows: 40 }, at: at('2026-11-30T01:00:00Z'), restorable: false },
  ]
  const { calls } = setup({ items }, 'dialog')
  expect(await screen.findByText('Lịch sử giữ 180 ngày.')).toBeTruthy()
  expect(await screen.findByText(/Thêm cột "Tổng"/)).toBeTruthy()
  expect(screen.getByText(/don\.csv/)).toBeTruthy()
  await userEvent.click(await screen.findByRole('button', { name: 'Khôi phục dòng' }))
  await waitFor(() => expect(calls.find((c) => c[0] === 'rows.restore')?.[1]).toEqual({ tableId: 't1', historyId: '9' }))
})

test('tải tệp gặp CONFLICT: thử lại một lần với tệp mới nhất cộng tệp vừa tải', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ id: 'f3', name: 'moi.png', mime: 'image/png', size: 10 }), { status: 201 })))
  const latest = mkRow({ c_inv: ['f1', 'fx'] }, 4)
  const seen: any[] = []
  setup({
    row: mkRow({ c_inv: ['f1'] }),
    update: async (i: any) => { seen.push(i); if (seen.length === 1) throw err('CONFLICT', 'xung đột', { row: latest }); return { ...latest, values: { ...latest.values, ...i.values }, revision: 5 } },
  })
  await screen.findByText('hoa-don.pdf')
  await userEvent.click(screen.getByRole('button', { name: /Tải tệp lên/ }))
  await userEvent.upload(document.querySelector('input[type="file"]') as HTMLInputElement, new File(['x'], 'moi.png', { type: 'image/png' }))
  await waitFor(() => expect(seen.length).toBe(2))
  expect(seen[0]).toMatchObject({ expectedRevision: 3, values: { c_inv: ['f1', 'f3'] } })
  expect(seen[1]).toMatchObject({ expectedRevision: 4, values: { c_inv: ['f1', 'fx', 'f3'] } })
})

test('lịch sử: mục của bot có chấm bot; lựa chọn đã xoá ghi "Lựa chọn đã xoá"', async () => {
  const items = [{ id: '2', rowId: 'r1', op: 'update', actor: bot, before: { c_stat: 'o_gone' }, after: { c_stat: 'o_wait' }, at: at('2026-12-01T03:42:00Z'), restorable: false }]
  setup({ items })
  await userEvent.click(await screen.findByRole('tab', { name: 'Lịch sử' }))
  const line = await screen.findByText((_, el) => el?.tagName === 'LI' && el.textContent === 'Trạng thái: Lựa chọn đã xoá → Chờ đổi hàng')
  const head = line.closest('li.tb-hitem')!.querySelector('.tb-hhead')!
  expect(head.querySelector('.tb-bot-dot')).toBeTruthy()
})
