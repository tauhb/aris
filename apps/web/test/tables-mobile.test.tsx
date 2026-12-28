import { screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Column, ViewConfig } from '@aris/contracts/tables'
import { TablePage } from '../src/tables/TablePage.tsx'
import { fakeRpc } from './fake-rpc.ts'
import { mountWith } from './render-rpc.tsx'

const COLS: Column[] = [
  { id: 'c_name', name: 'Khách', type: 'text' },
  { id: 'c_city', name: 'Thành phố', type: 'text' },
  { id: 'c_stat', name: 'Trạng thái', type: 'select', select: { multi: false, options: [{ id: 'o_new', label: 'Mới', color: 'blue' }, { id: 'o_done', label: 'Đã giao', color: 'green' }] } },
  { id: 'c_qty', name: 'Số lượng', type: 'number' },
]
const user = { kind: 'user' as const, id: 'u1', name: 'Minh' }
const mkRow = (id: string, name: string, stat: string | null) => ({ id, values: { c_name: name, c_city: 'Huế', c_stat: stat, c_qty: 7 }, position: 1, revision: 3, createdBy: user, updatedBy: user, createdAt: new Date(), updatedAt: new Date() })
const ROWS = [mkRow('r1', 'An', 'o_new'), mkRow('r2', 'Bình', 'o_done')]

const moves: any[] = []
function setup(kind: 'grid' | 'kanban', cols: Column[] = COLS) {
  const f = fakeRpc()
  const config: ViewConfig = { query: { filters: [], sort: [] }, hidden: [], order: [], groupBy: 'c_stat' }
  const detail = () => ({
    id: 't1', spaceId: 's1', name: 'Đơn hàng', description: null, rowCount: 2, columnCount: 4, updatedAt: new Date(), createdBy: user, archivedAt: null, canDelete: true,
    columns: cols, schemaRev: 1, views: [{ id: 'v1', name: 'Xem', kind, config, position: 0 }],
  })
  f.rpc.spaces = { list: async () => [{ id: 's1', name: 'Space 1' }] } as never
  f.rpc.tables = {
    list: async () => [detail()], get: async () => structuredClone(detail()), members: async () => [], update: async () => ({ ok: true }),
    rows: { query: async () => ({ rows: ROWS, nextCursor: null, total: 2 }), create: async () => mkRow('r9', '', null), move: async (i: any) => { moves.push(i); return mkRow('r1', 'An', 'o_done') } },
    views: { update: async () => ({ ok: true }), create: async () => ({ id: 'v2' }), delete: async () => ({ ok: true }), reorder: async () => ({ ok: true }) },
  } as never
  mountWith(f, <TablePage tableId="t1" viewId={null} rowId={null} />)
}
beforeEach(() => {
  moves.length = 0
  vi.stubGlobal('innerWidth', 390)
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('max-width: 767px'), media: q, addEventListener() {}, removeEventListener() {} }))
})
afterEach(() => { vi.unstubAllGlobals(); history.replaceState(null, '', '/') })

test('điện thoại: lưới hiện thẻ thay vì table, dòng 1 là cột đầu · cột 2 kèm nhãn chọn', async () => {
  setup('grid')
  const list = await screen.findByRole('list', { name: 'Danh sách dòng' })
  expect(screen.queryByRole('grid')).toBeNull()
  expect(screen.queryByRole('table')).toBeNull()
  const first = within(list).getAllByRole('listitem')[0]!
  expect(within(first).getByText('An · Huế')).toBeTruthy()
  expect(within(first).getByText('Mới')).toBeTruthy()
  expect(within(first).getByText('Số lượng: 7')).toBeTruthy()
})

test('điện thoại: Lọc mở tấm dưới (BottomSheet) có tiêu đề Lọc', async () => {
  setup('grid')
  await screen.findByRole('list', { name: 'Danh sách dòng' })
  await userEvent.click(screen.getByRole('button', { name: 'Lọc' }))
  const sheet = screen.getByRole('dialog', { name: 'Lọc' })
  expect(sheet.closest('.tb-sheet')).toBeTruthy()
  await userEvent.click(within(sheet).getByRole('button', { name: '+ Thêm điều kiện' }))
  expect(within(sheet).getByRole('combobox', { name: 'Cột' })).toBeTruthy()
})

test('điện thoại: kanban bấm ⋯ trên thẻ mở tấm "Chuyển An sang"', async () => {
  setup('kanban')
  await screen.findByText('An')
  await userEvent.click(screen.getByRole('button', { name: 'Tuỳ chọn thẻ An' }))
  const sheet = screen.getByRole('dialog', { name: 'Chuyển An sang' })
  expect(within(sheet).getAllByRole('button').map((b) => b.textContent)).toContain('Đã giao')
  await userEvent.click(within(sheet).getByRole('button', { name: 'Đã giao' }))
  await waitFor(() => expect(moves[0]?.set).toEqual({ c_stat: 'o_done' }))
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Chuyển An sang' })).toBeNull())
})

test('điện thoại: cột chọn nằm sau 4 cột đầu thì thẻ không có nhãn chọn', async () => {
  const cols: Column[] = [
    { id: 'c_name', name: 'Khách', type: 'text' }, { id: 'c_city', name: 'Thành phố', type: 'text' },
    { id: 'c_qty', name: 'Số lượng', type: 'number' }, { id: 'c_a', name: 'A', type: 'text' }, { id: 'c_b', name: 'B', type: 'text' },
    COLS[2]!,
  ]
  setup('grid', cols)
  const list = await screen.findByRole('list', { name: 'Danh sách dòng' })
  const first = within(list).getAllByRole('listitem')[0]!
  expect(within(first).getByText('An · Huế')).toBeTruthy()
  expect(within(first).queryByText('Mới')).toBeNull()
})

test('điện thoại: tấm dưới nhận focus, Esc đóng và trả focus về nút ⋯', async () => {
  setup('kanban')
  await screen.findByText('An')
  const trigger = screen.getByRole('button', { name: 'Tuỳ chọn thẻ An' })
  await userEvent.click(trigger)
  const sheet = screen.getByRole('dialog', { name: 'Chuyển An sang' })
  expect(sheet.contains(document.activeElement)).toBe(true)
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByRole('dialog', { name: 'Chuyển An sang' })).toBeNull()
  expect(document.activeElement).toBe(trigger)
})

test('điện thoại: bấm nền mờ đóng tấm dưới', async () => {
  setup('kanban')
  await screen.findByText('An')
  await userEvent.click(screen.getByRole('button', { name: 'Tuỳ chọn thẻ An' }))
  await userEvent.click(document.querySelector('.tb-sheet-back')!)
  expect(screen.queryByRole('dialog', { name: 'Chuyển An sang' })).toBeNull()
})

test('điện thoại: tấm Lọc cũng nhận focus và Esc trả focus về nút Lọc', async () => {
  setup('grid')
  await screen.findByRole('list', { name: 'Danh sách dòng' })
  const btn = screen.getByRole('button', { name: 'Lọc' })
  await userEvent.click(btn)
  const sheet = screen.getByRole('dialog', { name: 'Lọc' })
  expect(sheet.contains(document.activeElement)).toBe(true)
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByRole('dialog', { name: 'Lọc' })).toBeNull()
  expect(document.activeElement).toBe(btn)
})
