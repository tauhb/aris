import { screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test } from 'vitest'
import { newIssueTemplate } from '@aris/contracts/issues'
import type { Column, ViewConfig } from '@aris/contracts/tables'
import { TablePage } from '../src/tables/TablePage.tsx'
import { TablesPage } from '../src/tables/TablesPage.tsx'
import { fmtCell, peopleFor } from '../src/tables/format.ts'
import { fakeRpc } from './fake-rpc.ts'
import { mountWith } from './render-rpc.tsx'

const TPL = newIssueTemplate()
const C = TPL.map.columns, S = TPL.map.statuses
const col = (id: string) => TPL.columns.find((c) => c.id === id)!
const MEMBERS = [
  { id: 'u1', name: 'Minh', email: 'm@x.vn', image: null },
  { id: 'bot:b1', name: 'Aris', email: '', image: null },
  { id: 'bot:b2', name: 'Cũ', email: '', image: null, archived: true },
]
const user = { kind: 'user' as const, id: 'u1', name: 'Minh' }
const mkRow = (id: string, values: Record<string, unknown>) => ({ id, values, position: 1, revision: 1, createdBy: user, updatedBy: user, createdAt: new Date(), updatedAt: new Date() })
const roleErr = (roles: string[]) => Object.assign(new Error('Cột đang giữ vai của mẫu Issues.'), { code: 'BAD_REQUEST', data: { code: 'TEMPLATE_ROLE', roles } })

function setup(o: { view?: 'kanban' | 'grid'; columns?: Column[]; save?: (i: any) => Promise<unknown>; members?: typeof MEMBERS } = {}) {
  const f = fakeRpc()
  const calls: Array<[string, any]> = []
  const kind = o.view ?? 'kanban'
  const columns = o.columns ?? TPL.columns
  const config: ViewConfig = TPL.views.find((v) => v.kind === kind)!.config
  const row = mkRow('r1', { [C.title]: 'Sửa lỗi', [C.status]: S.todo, [C.assignee]: 'bot:b1' })
  const detail = () => ({
    id: 't1', spaceId: 's1', name: 'Issues', description: null, rowCount: 1, columnCount: columns.length, updatedAt: new Date(), createdBy: user, archivedAt: null, canDelete: true,
    columns, schemaRev: 1, issues: TPL.map, views: [{ id: 'v1', name: 'V', kind, config, position: 0 }],
  })
  f.rpc.spaces = { list: async () => [{ id: 's1', name: 'Space 1' }] } as never
  f.rpc.tables = {
    list: async () => [], get: async () => structuredClone(detail()), members: async () => o.members ?? MEMBERS, update: async () => ({ ok: true }),
    create: async (i: any) => { calls.push(['create', i]); return { id: 'new1', viewId: 'nv1' } },
    columns: { save: async (i: any) => { calls.push(['columns.save', i]); if (o.save) return o.save(i); return { schemaRev: 2, columns: i.columns } } },
    rows: {
      query: async (i: any) => { calls.push(['rows.query', i]); return { rows: [row], nextCursor: null, total: 1 } },
      create: async (i: any) => { calls.push(['rows.create', i]); return mkRow('r9', i.values) },
      get: async () => mkRow('r9', {}),
      history: async () => [],
    },
    views: { update: async (i: any) => { calls.push(['views.update', i]); return { ok: true } } },
  } as never
  return { f, calls }
}
const page = (o: Parameters<typeof setup>[0] = {}) => { const s = setup(o); mountWith(s.f, <TablePage tableId="t1" viewId={null} rowId={null} />); return s }
const of = (calls: Array<[string, any]>, k: string) => calls.filter((c) => c[0] === k).map((c) => c[1])
afterEach(() => { history.replaceState(null, '', '/') })

test('Tạo bảng > Issues: tên gợi sẵn, gửi template', async () => {
  const { f, calls } = setup()
  mountWith(f, <TablesPage />)
  await userEvent.click(await screen.findByRole('button', { name: /Tạo bảng/ }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Issues' }))
  const dlg = screen.getByRole('dialog')
  expect((within(dlg).getByLabelText('Tên bảng') as HTMLInputElement).value).toBe('Issues')
  await userEvent.click(within(dlg).getByRole('button', { name: 'Tạo bảng' }))
  await waitFor(() => expect(of(calls, 'create')[0]).toEqual({ spaceId: 's1', name: 'Issues', template: 'issues' }))
})

test('ô người: bot đã xoá hiện đúng chữ; cột thường không gợi bot, cột cho bot bỏ bot đã xoá', () => {
  const members = new Map(MEMBERS.map((m) => [m.id, m]))
  expect(fmtCell(col(C.assignee), 'bot:gone', { members })).toBe('Bot đã xoá')
  expect(fmtCell(col(C.assignee), 'u9', { members })).toBe('Người đã rời')
  expect(peopleFor(col(C.assignee), MEMBERS).map((m) => m.id)).toEqual(['u1', 'bot:b1'])
  expect(peopleFor({ id: 'c_p', name: 'P', type: 'person', person: { multi: false } }, MEMBERS).map((m) => m.id)).toEqual(['u1'])
})

test('kanban: thêm thẻ ở làn thì có tiêu đề mặc định, đúng trạng thái, mở bảng bên', async () => {
  const { calls } = page()
  await screen.findByText('Sửa lỗi')
  await userEvent.click(within(screen.getByRole('region', { name: 'Làn Đang làm' })).getByRole('button', { name: '+ Thêm' }))
  await waitFor(() => expect(of(calls, 'rows.create')[0]).toEqual({ tableId: 't1', values: { [C.title]: 'Issue mới', [C.status]: S.in_progress } }))
  await waitFor(() => expect(location.search).toContain('r9'))
})

test('"Thêm dòng" trên bảng Issues: trạng thái Chưa xếp', async () => {
  const { calls } = page()
  await screen.findByText('Sửa lỗi')
  await userEvent.click(screen.getByRole('button', { name: 'Thêm dòng' }))
  await waitFor(() => expect(of(calls, 'rows.create')[0]).toEqual({ tableId: 't1', values: { [C.title]: 'Issue mới', [C.status]: S.backlog } }))
})

test('lọc nhanh: Của tôi, Của bot, Chờ xem chỉ lọc tạm, không lưu vào dạng xem', async () => {
  const { calls } = page()
  await screen.findByText('Sửa lỗi')
  const lastFilters = () => of(calls, 'rows.query').at(-1).query.filters
  const mine = screen.getByRole('button', { name: 'Của tôi' })
  await userEvent.click(mine)
  await waitFor(() => expect(lastFilters()).toEqual([{ column: C.assignee, op: 'is', value: 'me' }]))
  expect(mine.getAttribute('aria-pressed')).toBe('true')
  await userEvent.click(screen.getByRole('button', { name: 'Của bot' }))
  await waitFor(() => expect(lastFilters()).toEqual([{ column: C.assignee, op: 'any_of', value: ['bot:b1'] }]))
  await userEvent.click(screen.getByRole('button', { name: 'Chờ xem' }))
  await waitFor(() => expect(lastFilters()).toHaveLength(2))
  await userEvent.click(screen.getByRole('button', { name: 'Chờ xem' }))
  await userEvent.click(screen.getByRole('button', { name: 'Của bot' }))
  await waitFor(() => expect(lastFilters()).toEqual([]))
  expect(of(calls, 'views.update')).toEqual([])
})

test('space không có bot thì ẩn "Của bot"', async () => {
  page({ members: [MEMBERS[0]!] })
  await screen.findByText('Sửa lỗi')
  expect(screen.getByRole('button', { name: 'Của tôi' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Của bot' })).toBeNull()
})

test('đổi tên cột người cho bot: giữ cờ bots; xoá cột giữ vai thì mở hộp, "Bỏ mẫu Issues" gửi templateMap null', async () => {
  const { calls } = page({ view: 'grid', save: async (i) => { if (i.templateMap === undefined && i.columns.length < 6) throw roleErr(['due']); return { schemaRev: 2, columns: i.columns } } })
  await screen.findByText('Sửa lỗi')
  await userEvent.click(screen.getByRole('button', { name: 'Menu cột Người nhận' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Đổi kiểu và định dạng…' }))
  let dlg = screen.getByRole('dialog')
  expect((within(dlg).getByLabelText('Cho chọn bot') as HTMLInputElement).checked).toBe(true)
  await userEvent.click(within(dlg).getByRole('button', { name: 'Lưu' }))
  await waitFor(() => expect(of(calls, 'columns.save')[0]?.columns.find((c: Column) => c.id === C.assignee).person).toEqual({ multi: false, bots: true }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  await userEvent.click(screen.getByRole('button', { name: 'Menu cột Hạn' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Xoá cột' }))
  await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Xoá cột' }))
  dlg = await screen.findByRole('dialog', { name: 'Mẫu Issues cần cột thay' })
  expect((within(dlg).getByRole('button', { name: 'Lưu' }) as HTMLButtonElement).disabled).toBe(true)
  await userEvent.click(within(dlg).getByRole('button', { name: 'Bỏ mẫu Issues' }))
  expect(of(calls, 'columns.save').some((c) => c.templateMap === null)).toBe(false) // còn một bước xác nhận
  await userEvent.click(within(dlg).getByRole('button', { name: 'Xác nhận bỏ mẫu' }))
  await waitFor(() => expect(of(calls, 'columns.save').at(-1).templateMap).toBeNull())
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})

test('hộp thay vai: chọn cột khác rồi lưu gửi templateMap mới', async () => {
  const extra: Column = { id: 'c_due2', name: 'Ngày xong', type: 'date', date: { withTime: false } }
  const { calls } = page({ view: 'grid', columns: [...TPL.columns, extra], save: async (i) => { if (!i.templateMap) throw roleErr(['due']); return { schemaRev: 2, columns: i.columns } } })
  await screen.findByText('Sửa lỗi')
  await userEvent.click(screen.getByRole('button', { name: 'Menu cột Hạn' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Xoá cột' }))
  await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Xoá cột' }))
  const dlg = await screen.findByRole('dialog', { name: 'Mẫu Issues cần cột thay' })
  await userEvent.selectOptions(within(dlg).getByLabelText('Hạn'), 'c_due2')
  await userEvent.click(within(dlg).getByRole('button', { name: 'Lưu' }))
  await waitFor(() => expect(of(calls, 'columns.save').at(-1).templateMap).toEqual({ columns: { ...C, due: 'c_due2' }, statuses: S }))
})

const removeColumn = async (name: string) => {
  await userEvent.click(screen.getByRole('button', { name: `Menu cột ${name}` }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Xoá cột' }))
  await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Xoá cột' }))
  return screen.findByRole('dialog', { name: 'Mẫu Issues cần cột thay' })
}
const choices = (box: HTMLElement, label: string) => [...(within(box).getByLabelText(label) as HTMLSelectElement).options].filter((o) => !o.disabled).map((o) => o.textContent)

test('hộp thay vai không gợi cột đang giữ vai khác; hết lựa chọn thì chỉ cách làm', async () => {
  page({ view: 'grid', save: async () => { throw roleErr(['title']) } })
  await screen.findByText('Sửa lỗi')
  const dlg = await removeColumn('Tiêu đề')
  expect(choices(dlg, 'Tiêu đề')).toEqual([])
  expect(within(dlg).getByText('Thêm cột (hoặc trạng thái) mới trước rồi xoá.')).toBeTruthy()
  expect(within(dlg).queryByText(/sẽ thành trống/)).toBeNull()
})

test('thay vai trạng thái: chỉ gợi lựa chọn chưa giữ vai, báo dòng mang trạng thái cũ sẽ thành trống', async () => {
  const columns = TPL.columns.map((c) => (c.id === C.status ? { ...c, select: { multi: false, options: [...c.select!.options.filter((o) => o.id !== S.in_review), { id: 'o_qa', label: 'Kiểm thử', color: 'pink' as const }] } } : c))
  page({ view: 'grid', columns, save: async () => { throw roleErr(['in_review']) } })
  await screen.findByText('Sửa lỗi')
  const dlg = await removeColumn('Mô tả') // lỗi giả lập mang vai in_review
  expect(choices(dlg, 'Chờ xem')).toEqual(['Kiểm thử'])
  expect(within(dlg).getByText(/sẽ thành trống/)).toBeTruthy()
  expect(within(dlg).queryByText(/mới trước rồi xoá/)).toBeNull()
})

test('kanban: "+ Thêm" ở làn "Chưa có" không tự điền trạng thái', async () => {
  const { calls } = page()
  await screen.findByText('Sửa lỗi')
  await userEvent.click(within(screen.getByRole('region', { name: 'Làn Chưa có' })).getByRole('button', { name: '+ Thêm' }))
  await waitFor(() => expect(of(calls, 'rows.create')[0]).toEqual({ tableId: 't1', values: { [C.title]: 'Issue mới' } }))
})
