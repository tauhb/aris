import { screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test } from 'vitest'
import { TablesPage } from '../src/tables/TablesPage.tsx'
import { fakeRpc } from './fake-rpc.ts'
import { mountWith } from './render-rpc.tsx'

type Sum = { id: string; spaceId: string; name: string; description: string | null; rowCount: number; columnCount: number; updatedAt: Date; createdBy: { kind: 'user' | 'bot' | 'csv' | 'system'; id: string | null; name: string }; archivedAt: Date | null; canDelete: boolean }
const sum = (over: Partial<Sum> = {}): Sum => ({
  id: 't1', spaceId: 's1', name: 'Đơn hàng', description: 'Đơn khách đặt', rowCount: 1234, columnCount: 5, updatedAt: new Date(Date.now() - 3 * 3600_000),
  createdBy: { kind: 'user', id: 'u1', name: 'Minh' }, archivedAt: null, canDelete: true, ...over,
})

function setup(items: Sum[]) {
  const f = fakeRpc()
  const calls: Array<[string, unknown]> = []
  f.rpc.tables = {
    list: async (i: { spaceId: string; archived?: boolean }) => { calls.push(['list', i]); return items.filter((t) => !!t.archivedAt === !!i.archived) },
    create: async (i: unknown) => { calls.push(['create', i]); return { id: 'new1', viewId: 'nv1' } },
    update: async (i: unknown) => { calls.push(['update', i]); return { ok: true } },
    archive: async (i: unknown) => { calls.push(['archive', i]); return { ok: true } },
    restore: async (i: unknown) => { calls.push(['restore', i]); return { ok: true } },
    delete: async (i: unknown) => { calls.push(['delete', i]); return { ok: true } },
  } as never
  return { f, calls }
}
afterEach(() => { history.replaceState(null, '', '/') })

test('hiện danh sách bảng: tên, mô tả, dòng, người tạo, bot có chấm', async () => {
  const { f } = setup([sum(), sum({ id: 't2', name: 'Việc', description: null, rowCount: 0, createdBy: { kind: 'bot', id: 'b1', name: 'Aris' } })])
  mountWith(f, <TablesPage />)
  const r1 = (await screen.findByText('Đơn hàng')).closest('[role=row]') as HTMLElement
  expect(within(r1).getByText('Đơn khách đặt')).toBeTruthy()
  expect(within(r1).getByText('1.234')).toBeTruthy()
  expect(within(r1).getByText('Minh')).toBeTruthy()
  const r2 = (await screen.findByText('Việc')).closest('[role=row]') as HTMLElement
  expect(within(r2).getByText('Aris')).toBeTruthy()
  expect(r2.querySelector('.tb-dot')).toBeTruthy()
  expect(r1.querySelector('.tb-dot')).toBeNull()
})

test('trống: câu hướng dẫn của spec', async () => {
  const { f } = setup([])
  mountWith(f, <TablesPage />)
  expect(await screen.findByText(/Tạo bảng để lưu danh sách khách, đơn hàng hay việc theo dõi/)).toBeTruthy()
  expect(screen.getByText(/Ghi đơn này vào bảng Đơn hàng/)).toBeTruthy()
})

test('ô tìm lọc theo tên', async () => {
  const { f } = setup([sum(), sum({ id: 't2', name: 'Khách hàng', description: null })])
  mountWith(f, <TablesPage />)
  await screen.findByText('Đơn hàng')
  await userEvent.type(screen.getByRole('searchbox', { name: 'Tìm bảng' }), 'khách')
  expect(screen.queryByText('Đơn hàng')).toBeNull()
  expect(screen.getByText('Khách hàng')).toBeTruthy()
})

test('Tạo bảng > Bảng trống: đặt tên rồi mở bảng mới; CSV bật', async () => {
  const { f, calls } = setup([])
  mountWith(f, <TablesPage />)
  await userEvent.click(await screen.findByRole('button', { name: /Tạo bảng/ }))
  expect((screen.getByRole('menuitem', { name: /Từ tệp CSV/ }) as HTMLButtonElement).disabled).toBe(false)
  await userEvent.click(screen.getByRole('menuitem', { name: 'Bảng trống' }))
  const dlg = screen.getByRole('dialog')
  const ok = within(dlg).getByRole('button', { name: 'Tạo bảng' }) as HTMLButtonElement
  expect(ok.disabled).toBe(true)
  await userEvent.type(within(dlg).getByLabelText('Tên bảng'), 'Khách hàng')
  await userEvent.click(ok)
  await waitFor(() => expect(location.pathname).toBe('/app/tables/new1'))
  expect(calls.find(([k]) => k === 'create')?.[1]).toMatchObject({ name: 'Khách hàng' })
})

test('menu ⋯: Đổi tên và Lưu trữ', async () => {
  const { f, calls } = setup([sum()])
  mountWith(f, <TablesPage />)
  await userEvent.click(await screen.findByRole('button', { name: 'Thao tác bảng Đơn hàng' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Đổi tên' }))
  const dlg = screen.getByRole('dialog')
  const input = within(dlg).getByLabelText('Tên bảng')
  await userEvent.clear(input)
  await userEvent.type(input, 'Đơn mới')
  await userEvent.click(within(dlg).getByRole('button', { name: 'Lưu' }))
  await waitFor(() => expect(calls.find(([k]) => k === 'update')?.[1]).toMatchObject({ tableId: 't1', name: 'Đơn mới' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Thao tác bảng Đơn hàng' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Lưu trữ' }))
  await waitFor(() => expect(calls.find(([k]) => k === 'archive')?.[1]).toEqual({ tableId: 't1' }))
})

test('Đã lưu trữ: Khôi phục; Xoá hẳn… bật nút khi gõ đúng tên', async () => {
  const { f, calls } = setup([sum({ id: 'a1', name: 'Bảng cũ', archivedAt: new Date() })])
  mountWith(f, <TablesPage />)
  await userEvent.click(await screen.findByRole('button', { name: /Đã lưu trữ \(1\)/ }))
  await userEvent.click(await screen.findByRole('button', { name: 'Khôi phục' }))
  await waitFor(() => expect(calls.find(([k]) => k === 'restore')?.[1]).toEqual({ tableId: 'a1' }))
  await userEvent.click(screen.getByRole('button', { name: 'Xoá hẳn…' }))
  const dlg = screen.getByRole('dialog')
  const del = within(dlg).getByRole('button', { name: 'Xoá hẳn' }) as HTMLButtonElement
  expect(del.disabled).toBe(true)
  await userEvent.type(within(dlg).getByLabelText('Gõ tên bảng để xác nhận'), 'Bảng c')
  expect(del.disabled).toBe(true)
  await userEvent.type(within(dlg).getByLabelText('Gõ tên bảng để xác nhận'), 'ũ')
  expect(del.disabled).toBe(false)
  await userEvent.click(del)
  await waitFor(() => expect(calls.find(([k]) => k === 'delete')?.[1]).toEqual({ tableId: 'a1', confirmName: 'Bảng cũ' }))
})

test('hai space: ô chọn Space đổi danh sách và tạo bảng ở space đó', async () => {
  const f = fakeRpc()
  const calls: Array<[string, unknown]> = []
  f.rpc.tables = {
    list: async (i: { spaceId: string; archived?: boolean }) => { calls.push(['list', i]); return i.archived ? [] : i.spaceId === 's2' ? [sum({ id: 'x', name: 'Bảng CSKH' })] : [sum()] },
    create: async (i: unknown) => { calls.push(['create', i]); return { id: 'n2', viewId: 'v' } },
  } as never
  mountWith(f, <TablesPage />)
  await screen.findByText('Đơn hàng')
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Space' }), 's2')
  expect(await screen.findByText('Bảng CSKH')).toBeTruthy()
  expect(screen.queryByText('Đơn hàng')).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: /Tạo bảng/ }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Bảng trống' }))
  await userEvent.type(screen.getByLabelText('Tên bảng'), 'Mới')
  await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Tạo bảng' }))
  await waitFor(() => expect(calls.find(([k]) => k === 'create')?.[1]).toMatchObject({ spaceId: 's2', name: 'Mới' }))
})
