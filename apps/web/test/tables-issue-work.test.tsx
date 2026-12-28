import { cleanup, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test } from 'vitest'
import { newIssueTemplate } from '@aris/contracts/issues'
import type { IssueWorkView } from '@aris/contracts/issues'
import type { TableDetail } from '@aris/contracts/tables'
import { RowPanel } from '../src/tables/RowPanel.tsx'
import { TablePage } from '../src/tables/TablePage.tsx'
import { fakeRpc } from './fake-rpc.ts'
import { mountWith } from './render-rpc.tsx'

const TPL = newIssueTemplate()
const C = TPL.map.columns, S = TPL.map.statuses
const user = { kind: 'user' as const, id: 'u1', name: 'Minh' }
const row = { id: 'r1', values: { [C.title]: 'Sửa máy in', [C.description]: 'kẹt giấy', [C.status]: S.todo, [C.assignee]: 'bot:b1' }, position: 1, revision: 1, createdBy: user, updatedBy: user, createdAt: new Date(), updatedAt: new Date() }
const table = (issues = true): TableDetail => ({
  id: 't1', spaceId: 's1', name: 'Issues', description: null, rowCount: 1, columnCount: TPL.columns.length, updatedAt: new Date(), createdBy: user, archivedAt: null, canDelete: true,
  columns: TPL.columns, schemaRev: 1, ...(issues ? { issues: TPL.map } : {}), views: [{ id: 'v1', name: 'V', kind: 'kanban', config: TPL.views.find((v) => v.kind === 'kanban')!.config, position: 0 }],
})
const work = (o: Partial<IssueWorkView> = {}): IssueWorkView => ({
  id: 'w1', rowId: 'r1', botId: 'b1', botName: 'Aris', requestedBy: 'u1', requestedByName: 'Minh', state: 'running', reason: null,
  resultPrivate: false, published: false, result: null, createdAt: '2026-12-25T01:00:00.000Z', startedAt: null, endedAt: null, ...o,
})

function setup(o: { items?: IssueWorkView[]; issues?: boolean; start?: (i: any) => Promise<unknown>; page?: boolean } = {}) {
  const f = fakeRpc()
  const calls: Array<[string, any]> = []
  const log = (k: string, ret: unknown) => async (i: any) => { calls.push([k, i]); return ret }
  f.rpc.spaces = { list: async () => [{ id: 's1', name: 'Space 1' }] } as never
  const bot = (id: string, name: string, extra: Record<string, unknown> = {}) => ({ id, name, spaceId: 's1', engine: 'native', canManage: false, mascot: 'aris', ...extra })
  f.rpc.bots = { list: async () => [bot('b2', 'Binh'), bot('b1', 'Aris'), bot('b3', 'Máy', { engine: 'agent' }), bot('b4', 'Khác space', { spaceId: 's2' })] } as never
  f.rpc.tables = {
    get: async () => structuredClone(table(o.issues ?? true)), files: async () => [], members: async () => [{ id: 'bot:b1', name: 'Aris', email: '', image: null }],
    rows: { get: async () => structuredClone(row), query: async () => ({ rows: [row], nextCursor: null, total: 1 }), update: log('rows.update', row) },
    views: { update: async () => ({ ok: true }) }, history: { list: async () => ({ items: [], next: null }) },
    work: {
      list: async (i: any) => { calls.push(['work.list', i]); return structuredClone(o.items ?? []) },
      start: async (i: any) => { calls.push(['work.start', i]); if (o.start) return o.start(i); return { id: 'w9', threadId: 'th9' } },
      stop: log('work.stop', { ok: true }), rerun: log('work.rerun', { id: 'w2', threadId: 'th2' }), publish: log('work.publish', { ok: true }),
    },
  } as never
  mountWith(f, o.page ? <TablePage tableId="t1" viewId={null} rowId={null} /> : <RowPanel table={table(o.issues ?? true)} rowId="r1" onClose={() => {}} />)
  return { calls }
}
const panel = async () => within(await screen.findByRole('region', { name: 'Bot làm việc' }))
const of = (calls: Array<[string, any]>, k: string) => calls.filter((c) => c[0] === k).map((c) => c[1])
afterEach(() => { history.replaceState(null, '', '/') })

test.each([
  ['queued', 'Đang xếp hàng'], ['running', 'Đang làm'], ['waiting', 'Chờ bạn'], ['done', 'Xong'], ['failed', 'Lỗi'], ['cancelled', 'Đã dừng'],
] as const)('trạng thái %s hiện chữ "%s"', async (state, label) => {
  setup({ items: [work({ state })] })
  const p = await panel()
  expect(await p.findByText(label)).toBeTruthy()
})

test.each([
  ['turn_limit', 'Chưa xong: chạm trần số bước'], ['timeout', 'Chưa xong: quá giờ chạy'], ['denied', 'Thao tác bị từ chối'], ['person_left', 'Người giao đã rời space'],
  ['bot_unavailable', 'Bot không còn làm nền được'], ['stopped', 'Đã bấm dừng'], ['issue_cancelled', 'Issue đã huỷ'], ['issue_deleted', 'Issue đã xoá'],
  ['table_archived', 'Bảng đã lưu trữ'], ['runtime_lost', 'Hệ thống khởi động lại giữa chừng'], ['budget_expired', 'Hết ngân sách'], ['error', 'Bot gặp lỗi'],
] as const)('lý do %s', async (reason, text) => {
  setup({ items: [work({ state: 'failed', reason })] })
  expect(await (await panel()).findByText(text, { exact: false })).toBeTruthy()
})

test('đang chạy: người giao có Dừng và Mở cuộc chat, không có nút giao mới; bấm Dừng gọi đúng việc', async () => {
  const { calls } = setup({ items: [work({ threadId: 'th1' })] })
  const p = await panel()
  expect(await p.findByRole('link', { name: 'Mở cuộc chat' })).toHaveProperty('href', expect.stringContaining('/app/b1?work=th1'))
  expect(p.queryByRole('button', { name: 'Nhờ bot làm' })).toBeNull()
  await userEvent.click(p.getByRole('button', { name: 'Dừng' }))
  await waitFor(() => expect(of(calls, 'work.stop')).toEqual([{ workId: 'w1' }]))
})

test('người khác (không quản bot): không có Dừng, không có cuộc chat; kết quả riêng tư chỉ báo nằm ở chỗ người giao', async () => {
  setup({ items: [work({ requestedBy: 'u2', requestedByName: 'Lan', state: 'done', resultPrivate: true })] })
  const p = await panel()
  expect(await p.findByText('Xong, kết quả ở chỗ Lan')).toBeTruthy()
  for (const name of ['Dừng', 'Chạy lại', 'Đăng kết quả vào issue']) expect(p.queryByRole('button', { name })).toBeNull()
  expect(p.queryByRole('link', { name: 'Mở cuộc chat' })).toBeNull()
})

test('người giao: kết quả riêng tư có nút đăng; xong thì Chạy lại được; lịch sử lần trước', async () => {
  const { calls } = setup({ items: [work({ state: 'done', resultPrivate: true, result: 'Đã thay mực', threadId: 'th1' }), work({ id: 'w0', state: 'failed', reason: 'error' })] })
  const p = await panel()
  expect(await p.findByText('Đã thay mực')).toBeTruthy()
  await userEvent.click(p.getByRole('button', { name: 'Đăng kết quả vào issue' }))
  await userEvent.click(p.getByRole('button', { name: 'Chạy lại' }))
  await waitFor(() => expect(of(calls, 'work.rerun')).toEqual([{ workId: 'w1' }]))
  expect(of(calls, 'work.publish')).toEqual([{ workId: 'w1' }])
  expect(p.getByRole('list', { name: 'Lần chạy trước' }).textContent).toContain('Lỗi')
})

test('hộp thoại: mặc định bot là người nhận, ẩn bot CLI và space khác; gửi đúng chữ đã sửa và không đổi dòng', async () => {
  const { calls } = setup()
  await userEvent.click(await (await panel()).findByRole('button', { name: 'Nhờ bot làm' }))
  const dlg = within(await screen.findByRole('dialog', { name: 'Nhờ bot làm' }))
  const bot = await dlg.findByLabelText('Bot') as HTMLSelectElement
  await waitFor(() => expect(bot.value).toBe('b1'))
  expect([...bot.options].map((x) => x.textContent)).toEqual(['Binh', 'Aris'])
  expect(dlg.getByText('Cả space đọc được kết quả.', { exact: false })).toBeTruthy()
  const desc = dlg.getByLabelText('Mô tả')
  await userEvent.clear(desc)
  await userEvent.type(desc, 'thay mực')
  await userEvent.click(dlg.getByRole('button', { name: 'Bắt đầu' }))
  await waitFor(() => expect(of(calls, 'work.start')).toEqual([{ tableId: 't1', rowId: 'r1', botId: 'b1', title: 'Sửa máy in', description: 'thay mực' }]))
  expect(of(calls, 'rows.update')).toEqual([])
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})

test('lỗi đang mở: hộp thoại hiện tên người đang mở', async () => {
  setup({ start: async () => { throw Object.assign(new Error('Đang có việc nền do Lan mở.'), { code: 'CONFLICT' }) } })
  await userEvent.click(await (await panel()).findByRole('button', { name: 'Nhờ bot làm' }))
  const dlg = within(await screen.findByRole('dialog'))
  await waitFor(() => expect((dlg.getByRole('button', { name: 'Bắt đầu' }) as HTMLButtonElement).disabled).toBe(false))
  await userEvent.click(dlg.getByRole('button', { name: 'Bắt đầu' }))
  expect((await dlg.findByRole('alert')).textContent).toBe('Đang có việc nền do Lan mở.')
})

test('bảng thường không có khu này', async () => {
  const { calls } = setup({ issues: false })
  await screen.findByRole('tab', { name: 'Trường' })
  expect(screen.queryByRole('region', { name: 'Bot làm việc' })).toBeNull()
  expect(of(calls, 'work.list')).toEqual([])
})

test('Kanban: thẻ có dấu tình trạng, nạp một lần cho cả bảng; menu thẻ mở hộp thoại', async () => {
  const { calls } = setup({ page: true, items: [work({ state: 'done' })] })
  const card = (await screen.findByRole('link', { name: 'Sửa máy in' })).closest('article')!
  expect(await within(card).findByText('Aris: Xong')).toBeTruthy()
  expect(of(calls, 'work.list')).toEqual([{ tableId: 't1' }])
  await userEvent.click(within(card).getByRole('button', { name: /Tuỳ chọn thẻ/ }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Nhờ bot làm' }))
  expect(await screen.findByRole('dialog', { name: 'Nhờ bot làm' })).toBeTruthy()
})

test('việc đổi trạng thái thì ngăn dòng đọc lại dòng', async () => {
  const items = [work({ state: 'running' })]
  setup({ items })
  expect(await (await panel()).findByText('Đang làm', { selector: '.tb-work-state' })).toBeTruthy()
  row.values[C.status] = S.in_review
  items[0] = work({ state: 'done' })
  try {
    expect(await screen.findByText('Chờ xem', {}, { timeout: 9_000 })).toBeTruthy()
  } finally { row.values[C.status] = S.todo }
}, 15_000)

test('việc chờ duyệt của người khác: ngăn dòng và thẻ Kanban ghi "Chờ <tên>", không ghi "Chờ bạn"', async () => {
  setup({ items: [work({ state: 'waiting', requestedBy: 'u9', requestedByName: 'Lan' })] })
  expect(await (await panel()).findByText('Chờ Lan')).toBeTruthy()
  cleanup()
  setup({ page: true, items: [work({ state: 'waiting', requestedBy: 'u9', requestedByName: 'Lan' })] })
  expect(await screen.findByText('Aris: Chờ Lan')).toBeTruthy()
})
