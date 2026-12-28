import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import type { Column, ViewConfig } from '@aris/contracts/tables'
import { TablePage } from '../src/tables/TablePage.tsx'
import { fakeRpc } from './fake-rpc.ts'
import { mountWith } from './render-rpc.tsx'

const COLS: Column[] = [
  { id: 'c_name', name: 'Khách', type: 'text' },
  { id: 'c_qty', name: 'Số lượng', type: 'number' },
  { id: 'c_stat', name: 'Trạng thái', type: 'select', select: { multi: false, options: [{ id: 'o_new', label: 'Mới', color: 'blue' }, { id: 'o_done', label: 'Đã giao', color: 'green' }] } },
]
const user = { kind: 'user' as const, id: 'u1', name: 'Minh' }
const mkRow = (id: string, name: string, stat: string | null, qty = 1) => ({ id, values: { c_name: name, c_stat: stat, c_qty: qty }, position: 1, revision: 3, createdBy: user, updatedBy: user, createdAt: new Date(), updatedAt: new Date() })
const ROWS = [mkRow('r1', 'An', 'o_new', 5), mkRow('r2', 'Bình', 'o_new'), mkRow('r3', 'Cúc', 'o_done'), mkRow('r4', 'Dũng', null)]

function setup(o: { cfg?: Partial<ViewConfig>; move?: (i: any) => Promise<unknown>; more?: boolean } = {}) {
  const f = fakeRpc()
  const calls: Array<[string, any]> = []
  const config: ViewConfig = { query: { filters: [], sort: [] }, hidden: [], order: [], groupBy: 'c_stat', cardFields: ['c_qty'], ...o.cfg }
  const detail = () => ({
    id: 't1', spaceId: 's1', name: 'Đơn hàng', description: null, rowCount: 4, columnCount: 3, updatedAt: new Date(), createdBy: user, archivedAt: null, canDelete: true,
    columns: COLS, schemaRev: 1, views: [{ id: 'v1', name: 'Kanban', kind: 'kanban', config, position: 0 }],
  })
  f.rpc.spaces = { list: async () => [{ id: 's1', name: 'Space 1' }] } as never
  f.rpc.tables = {
    list: async () => [detail()], get: async () => structuredClone(detail()), members: async () => [], update: async () => ({ ok: true }),
    rows: {
      query: async (i: any) => { calls.push(['rows.query', i]); return { rows: i.query.cursor ? [mkRow('r5', 'Em', 'o_new')] : ROWS, nextCursor: o.more && !i.query.cursor ? 'c2' : null, total: 4 } },
      create: async (i: any) => { calls.push(['rows.create', i]); await new Promise((r) => setTimeout(r, 30)); return mkRow('r9', '', null) },
      move: o.move ?? (async (i: any) => { calls.push(['rows.move', i]); return { ...mkRow(i.rowId, 'x', 'o_done'), revision: 4 } }),
    },
    views: { update: async () => ({ ok: true }), create: async () => ({ id: 'v2' }), delete: async () => ({ ok: true }), reorder: async () => ({ ok: true }) },
  } as never
  mountWith(f, <TablePage tableId="t1" viewId={null} rowId={null} />)
  return { calls }
}
afterEach(() => { history.replaceState(null, '', '/') })
const lane = (name: string) => screen.getByRole('region', { name: `Làn ${name}` })
const dt = () => ({ setData: () => {}, getData: () => '', effectAllowed: '', dropEffect: '' })

test('làn có nhãn và số thẻ, thẻ có tiêu đề và trường, làn "Chưa có" cuối', async () => {
  setup()
  await screen.findByText('An')
  const lanes = screen.getAllByRole('region').map((r) => r.getAttribute('aria-label'))
  expect(lanes).toEqual(['Làn Mới', 'Làn Đã giao', 'Làn Chưa có'])
  expect(within(lane('Mới')).getByText('2')).toBeTruthy()
  expect(within(lane('Mới')).getByRole('link', { name: 'An' })).toBeTruthy()
  expect(within(lane('Mới')).getByText('5')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Sắp xếp · thủ công' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Trường trên thẻ · 1' })).toBeTruthy()
})

test('Chuyển sang… Đã giao gọi rows.move với set và revision hiện tại', async () => {
  const { calls } = setup()
  await screen.findByText('An')
  await userEvent.click(screen.getByRole('button', { name: 'Tuỳ chọn thẻ An' }))
  const menu = screen.getByRole('menu', { name: 'Chuyển sang…' })
  expect(within(menu).getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['Đã giao', 'Chưa có'])
  await userEvent.click(within(menu).getByRole('menuitem', { name: 'Đã giao' }))
  await waitFor(() => expect(calls.find((c) => c[0] === 'rows.move')?.[1]).toEqual({ tableId: 't1', rowId: 'r1', expectedRevision: 3, before: null, after: 'r3', set: { c_stat: 'o_done' } }))
})

test('"+ Thêm" ở làn Mới gọi rows.create với giá trị làn', async () => {
  const { calls } = setup()
  await screen.findByText('An')
  await userEvent.click(within(lane('Mới')).getByRole('button', { name: '+ Thêm' }))
  await waitFor(() => expect(calls.find((c) => c[0] === 'rows.create')?.[1]).toEqual({ tableId: 't1', values: { c_stat: 'o_new' } }))
})

test('kéo thẻ sang làn khác thả gọi rows.move có set', async () => {
  const { calls } = setup()
  await screen.findByText('An')
  const card = document.querySelector('[data-row="r2"]') as HTMLElement
  const dataTransfer = dt()
  fireEvent.dragStart(card, { dataTransfer })
  fireEvent.dragOver(lane('Đã giao'), { dataTransfer })
  fireEvent.drop(lane('Đã giao'), { dataTransfer })
  await waitFor(() => expect(calls.find((c) => c[0] === 'rows.move')?.[1]).toEqual({ tableId: 't1', rowId: 'r2', expectedRevision: 3, before: null, after: 'r3', set: { c_stat: 'o_done' } }))
})

test('kéo trong cùng làn đổi chỗ và không gửi set', async () => {
  const { calls } = setup()
  await screen.findByText('An')
  const dataTransfer = dt()
  fireEvent.dragStart(document.querySelector('[data-row="r1"]') as HTMLElement, { dataTransfer })
  fireEvent.dragOver(document.querySelector('[data-row="r2"]') as HTMLElement, { dataTransfer, clientY: 10 })
  fireEvent.drop(lane('Mới'), { dataTransfer })
  await waitFor(() => expect(calls.find((c) => c[0] === 'rows.move')?.[1]).toEqual({ tableId: 't1', rowId: 'r1', expectedRevision: 3, before: null, after: 'r2' }))
})

test('có sắp xếp: thả cùng làn không làm gì, sang làn khác chỉ đổi làn', async () => {
  const { calls } = setup({ cfg: { query: { filters: [], sort: [{ column: 'c_qty', dir: 'asc' }] } } })
  await screen.findByText('An')
  const dataTransfer = dt()
  fireEvent.dragStart(document.querySelector('[data-row="r1"]') as HTMLElement, { dataTransfer })
  fireEvent.drop(lane('Mới'), { dataTransfer })
  fireEvent.dragStart(document.querySelector('[data-row="r1"]') as HTMLElement, { dataTransfer })
  fireEvent.drop(lane('Đã giao'), { dataTransfer })
  await waitFor(() => expect(calls.filter((c) => c[0] === 'rows.move').map((c) => c[1])).toEqual([{ tableId: 't1', rowId: 'r1', expectedRevision: 3, before: null, after: null, set: { c_stat: 'o_done' } }]))
})

test('CONFLICT: hiện thông báo xung đột với tên người sửa', async () => {
  const latest = { ...mkRow('r1', 'An', 'o_done'), revision: 9, updatedBy: { kind: 'user', id: 'u2', name: 'Lan' } }
  setup({ move: async () => { throw Object.assign(new Error('xung đột'), { code: 'CONFLICT', data: { code: 'CONFLICT', row: latest } }) } })
  await screen.findByText('An')
  await userEvent.click(screen.getByRole('button', { name: 'Tuỳ chọn thẻ An' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Đã giao' }))
  expect((await screen.findByRole('status')).textContent).toContain('Thẻ vừa được Lan sửa')
})

test('"+ Thêm" bấm đúp chỉ tạo một dòng', async () => {
  const { calls } = setup()
  await screen.findByText('An')
  await userEvent.dblClick(within(lane('Mới')).getByRole('button', { name: '+ Thêm' }))
  await waitFor(() => expect(calls.filter((c) => c[0] === 'rows.create')).toHaveLength(1))
})

test('còn trang sau: số thẻ có dấu + và có nút Tải thêm', async () => {
  const f = setup({ more: true })
  await screen.findByText('An')
  expect(within(lane('Mới')).getByText('2+')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Tải thêm' }))
  await waitFor(() => expect(f.calls.filter((c) => c[0] === 'rows.query')).toHaveLength(2))
})

test('tiêu đề thẻ theo cột đầu tiên đang hiện của dạng xem', async () => {
  setup({ cfg: { order: ['c_qty', 'c_name'] } })
  expect(await screen.findByRole('link', { name: '5' })).toBeTruthy()
})

test('menu ⋯ đặt cố định: sát đáy màn thì lật lên, cuộn làn thì bám theo nút', async () => {
  const height = window.innerHeight
  let top = 700
  const rect = (x: number, y: number, width: number, h: number) => ({ x, y, width, height: h, left: x, top: y, right: x + width, bottom: y + h, toJSON: () => ({}) }) as DOMRect
  const spy = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.getAttribute('aria-label') === 'Tuỳ chọn thẻ An') return rect(268, top, 32, 32)
    if (this.getAttribute('role') === 'menu') return rect(0, 0, 220, 160)
    return rect(0, 0, 0, 0)
  })
  window.innerHeight = 768
  try {
    setup()
    await screen.findByText('An')
    await userEvent.click(screen.getByRole('button', { name: 'Tuỳ chọn thẻ An' }))
    const menu = screen.getByRole('menu', { name: 'Chuyển sang…' })
    expect(menu.classList.contains('tb-fixed')).toBe(true)
    // Dưới nút chỉ còn 36px: lật lên (700 - 4 - 160), mép phải menu thẳng mép phải nút.
    expect(menu.style.top).toBe('536px')
    expect(menu.style.left).toBe('80px')
    top = 200
    fireEvent.scroll(document.querySelector('.tb-lanes') as HTMLElement)
    await waitFor(() => expect(menu.style.top).toBe('236px'))
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('menu', { name: 'Chuyển sang…' })).toBeNull()
  } finally { spy.mockRestore(); window.innerHeight = height }
})
