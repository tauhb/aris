import { screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { fmtDuration, runStatusLabel, triggerLabel } from '../src/workflows/format.ts'
import { WorkflowsPage } from '../src/workflows/WorkflowsPage.tsx'
import { fakeRpc } from './fake-rpc.ts'
import { mountWith } from './render-rpc.tsx'

type Sum = { id: string; name: string; description: string | null; status: 'draft' | 'on' | 'off'; triggerKind: string | null; lastRun: { id: string; status: string; at: string } | null; runs7d: number; updatedAt: string; archivedAt: string | null }
const sum = (over: Partial<Sum> = {}): Sum => ({
  id: 'w1', name: 'Duyệt đơn lớn', description: null, status: 'off', triggerKind: 'trigger.table_row',
  lastRun: { id: 'r1', status: 'succeeded', at: new Date(Date.now() - 3 * 3600_000).toISOString() }, runs7d: 1234, updatedAt: new Date().toISOString(), archivedAt: null, ...over,
})

function setup(items: Sum[], over: Record<string, unknown> = {}) {
  const f = fakeRpc()
  const calls: Array<[string, unknown]> = []
  f.rpc.workflows = {
    ...f.rpc.workflows,
    list: async (i: unknown) => { calls.push(['list', i]); return items },
    create: async (i: unknown) => { calls.push(['create', i]); return { id: 'new1' } },
    enable: async (i: unknown) => { calls.push(['enable', i]); return { ok: true as const, webhookKey: null } },
    disable: async (i: unknown) => { calls.push(['disable', i]); return { ok: true as const } },
    ...over,
  } as never
  return { f, calls }
}
afterEach(() => { history.replaceState(null, '', '/'); vi.restoreAllMocks(); vi.unstubAllGlobals() })

test('format: nhãn kích hoạt, trạng thái lần chạy, thời lượng vi-VN', () => {
  expect(triggerLabel('trigger.table_row').label).toBe('Dòng trong bảng')
  expect(triggerLabel('trigger.manual').label).toBe('Chạy tay')
  expect(triggerLabel(null).label).toBe('Chưa có kích hoạt')
  expect(runStatusLabel('succeeded')).toEqual({ label: 'Xong', tone: 'pos' })
  expect(runStatusLabel('failed').tone).toBe('neg')
  expect(runStatusLabel('waiting').tone).toBe('warn')
  expect(fmtDuration(0)).toBe('<1 giây')
  expect(fmtDuration(450)).toBe('<1 giây')
  expect(fmtDuration(12_300)).toBe('12,3 giây')
  expect(fmtDuration(125_000)).toBe('2 phút 5 giây')
  expect(fmtDuration(3_700_000)).toBe('1 giờ 1 phút')
})

test('hiện thẻ: tên, kích hoạt, công tắc, lần chạy gần nhất, số lần chạy 7 ngày', async () => {
  const { f } = setup([sum(), sum({ id: 'w2', name: 'Báo cáo tuần', status: 'on', triggerKind: 'trigger.schedule', lastRun: null, runs7d: 0 })])
  mountWith(f, <WorkflowsPage />)
  const r1 = (await screen.findByText('Duyệt đơn lớn')).closest('[data-wf]') as HTMLElement
  expect(within(r1).getByText('Dòng trong bảng')).toBeTruthy()
  expect(within(r1).getByText('Xong')).toBeTruthy()
  expect(within(r1).getByText('3 giờ trước')).toBeTruthy()
  expect(within(r1).getByText('1.234 lần chạy 7 ngày')).toBeTruthy()
  expect(within(r1).getByRole('switch', { name: 'Bật workflow Duyệt đơn lớn' }).getAttribute('aria-checked')).toBe('false')
  const r2 = screen.getByText('Báo cáo tuần').closest('[data-wf]') as HTMLElement
  expect(within(r2).getByText('Chưa chạy lần nào')).toBeTruthy()
  expect(within(r2).getByRole('switch', { name: 'Bật workflow Báo cáo tuần' }).getAttribute('aria-checked')).toBe('true')
  expect(within(r1).getByRole('link', { name: 'Duyệt đơn lớn' }).getAttribute('href')).toBe('/app/workflow/w1')
})

test('đang tải, lỗi tải, trống', async () => {
  const f = fakeRpc()
  f.rpc.workflows = { ...f.rpc.workflows, list: () => new Promise(() => {}) } as never
  mountWith(f, <WorkflowsPage />)
  expect(await screen.findByText('Đang tải…')).toBeTruthy()
})

test('lỗi tải hiện lời lỗi', async () => {
  const { f } = setup([], { list: async () => { throw new Error('Mất kết nối') } })
  mountWith(f, <WorkflowsPage />)
  expect((await screen.findByRole('alert')).textContent).toContain('Mất kết nối')
})

test('trống: lời giới thiệu và nút tạo', async () => {
  const { f } = setup([])
  mountWith(f, <WorkflowsPage />)
  expect(await screen.findByText(/Workflow nối các bước: khi có dòng mới, giao việc cho bot, chờ người duyệt, ghi bảng/)).toBeTruthy()
  expect(screen.getAllByRole('button', { name: 'Tạo workflow' }).length).toBe(2)
})

test('công tắc bật gọi enable, tắt gọi disable, rồi tải lại danh sách', async () => {
  const { f, calls } = setup([sum(), sum({ id: 'w2', name: 'Báo cáo tuần', status: 'on' })])
  mountWith(f, <WorkflowsPage />)
  await userEvent.click(await screen.findByRole('switch', { name: 'Bật workflow Duyệt đơn lớn' }))
  await waitFor(() => expect(calls).toContainEqual(['enable', { id: 'w1' }]))
  await userEvent.click(screen.getByRole('switch', { name: 'Bật workflow Báo cáo tuần' }))
  await waitFor(() => expect(calls).toContainEqual(['disable', { id: 'w2' }]))
  await waitFor(() => expect(calls.filter((c) => c[0] === 'list').length).toBeGreaterThanOrEqual(3))
})

test('công tắc dùng được bằng bàn phím (Space)', async () => {
  const { f, calls } = setup([sum()])
  mountWith(f, <WorkflowsPage />)
  const sw = await screen.findByRole('switch', { name: 'Bật workflow Duyệt đơn lớn' })
  sw.focus()
  await userEvent.keyboard(' ')
  await waitFor(() => expect(calls).toContainEqual(['enable', { id: 'w1' }]))
})

test('bật lỗi (thiếu Google) hiện lời lỗi trong dòng, công tắc giữ nguyên', async () => {
  const { f } = setup([sum()], { enable: async () => { throw new Error('Người chạy chưa nối Google') } })
  mountWith(f, <WorkflowsPage />)
  await userEvent.click(await screen.findByRole('switch', { name: 'Bật workflow Duyệt đơn lớn' }))
  const row = screen.getByText('Duyệt đơn lớn').closest('[data-wf]') as HTMLElement
  expect((await within(row).findByRole('alert')).textContent).toContain('Người chạy chưa nối Google')
  expect(within(row).getByRole('switch').getAttribute('aria-checked')).toBe('false')
})

test('bật mà có khoá webhook: hiện hộp một lần để sao chép, đóng rồi không còn', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
  const { f } = setup([sum({ triggerKind: 'trigger.webhook' })], { enable: async () => ({ ok: true as const, webhookKey: 'whk_abc123' }) })
  mountWith(f, <WorkflowsPage />)
  await userEvent.click(await screen.findByRole('switch', { name: 'Bật workflow Duyệt đơn lớn' }))
  const dlg = await screen.findByRole('dialog', { name: 'Khoá webhook' })
  expect(within(dlg).getByText('whk_abc123')).toBeTruthy()
  expect(within(dlg).getByText(/chỉ hiện một lần/)).toBeTruthy()
  await userEvent.click(within(dlg).getByRole('button', { name: 'Sao chép' }))
  expect(writeText).toHaveBeenCalledWith('whk_abc123')
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByRole('dialog', { name: 'Khoá webhook' })).toBeNull()
  expect(screen.queryByText('whk_abc123')).toBeNull()
})

test('Tạo workflow: hộp "Workflow mới", đặt tên, gọi create rồi mở canvas', async () => {
  const { f, calls } = setup([sum()])
  mountWith(f, <WorkflowsPage />)
  await userEvent.click(await screen.findByRole('button', { name: 'Tạo workflow' }))
  const dlg = screen.getByRole('dialog', { name: 'Workflow mới' })
  const submit = within(dlg).getByRole('button', { name: 'Tạo' })
  expect((submit as HTMLButtonElement).disabled).toBe(true)
  await userEvent.type(within(dlg).getByLabelText('Tên workflow'), 'Chào khách mới')
  await userEvent.click(submit)
  await waitFor(() => expect(location.pathname).toBe('/app/workflow/new1'))
  const create = calls.find((c) => c[0] === 'create')![1] as { name: string; spaceId: string }
  expect(create.name).toBe('Chào khách mới')
  expect(create.spaceId).toBeTruthy()
})

test('Esc đóng hộp tạo, lỗi tạo hiện trong hộp', async () => {
  const { f } = setup([sum()], { create: async () => { throw new Error('Đã đủ 100 workflow') } })
  mountWith(f, <WorkflowsPage />)
  await userEvent.click(await screen.findByRole('button', { name: 'Tạo workflow' }))
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByRole('dialog', { name: 'Workflow mới' })).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Tạo workflow' }))
  await userEvent.type(screen.getByLabelText('Tên workflow'), 'X')
  await userEvent.keyboard('{Enter}')
  expect((await screen.findByRole('alert')).textContent).toContain('Đã đủ 100 workflow')
  expect(location.pathname).not.toMatch(/workflow\//)
})

const fullWf = (over: Record<string, unknown> = {}) => ({
  ...sum({ name: 'Duyệt đơn lớn' }), spaceId: 's1', draft: { steps: [{ id: 's_trigger1', kind: 'trigger.manual', name: 'Chạy tay', config: { fields: [] }, pos: { x: 0, y: 0 } }], edges: [] },
  draftRevision: 1, pins: {}, currentVersion: null, runAs: null, createdBy: 'u1', canDelete: true, trigger: { webhookUrl: null, formUrl: null, routineId: null }, ...over,
})

test('WorkflowPage: thanh trên có tab, canvas nạp lười có tên sửa được, vùng canvas có nhãn', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('DOMMatrixReadOnly', class { m22 = 1 })
  const { WorkflowPage } = await import('../src/workflows/WorkflowPage.tsx')
  const { f } = setup([], { get: async () => fullWf() })
  mountWith(f, <WorkflowPage id="w1" tab="canvas" runId={null} />)
  expect(screen.getByRole('status').textContent).toBe('Đang tải…')
  expect(await screen.findByRole('textbox', { name: 'Tên workflow' }, { timeout: 5000 })).toHaveProperty('value', 'Duyệt đơn lớn')
  expect(screen.getByRole('link', { name: 'Canvas' }).getAttribute('aria-current')).toBe('page')
  expect(screen.getByRole('link', { name: 'Lịch sử chạy' }).getAttribute('href')).toBe('/app/workflow/w1/runs')
  expect(screen.getByRole('region', { name: 'Canvas Duyệt đơn lớn' })).toBeTruthy()
})

test('WorkflowPage: tab lịch sử vẫn có tiêu đề tên workflow', async () => {
  const { WorkflowPage } = await import('../src/workflows/WorkflowPage.tsx')
  const { f } = setup([], { get: async () => fullWf() })
  mountWith(f, <WorkflowPage id="w1" tab="runs" runId={null} />)
  expect(await screen.findByRole('heading', { name: 'Duyệt đơn lớn' })).toBeTruthy()
})

test('CanvasBoundary: con ném lỗi (chunk tải hỏng) thì chỉ vùng canvas báo lỗi và có nút Tải lại', async () => {
  const { CanvasBoundary } = await import('../src/workflows/WorkflowPage.tsx')
  const { render } = await import('@testing-library/react')
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const reload = vi.fn()
  const Boom = (): never => { throw new Error('Failed to fetch dynamically imported module') }
  render(<div><p>Ngoài canvas</p><CanvasBoundary onReload={reload}><Boom /></CanvasBoundary></div>)
  expect(screen.getByText('Ngoài canvas')).toBeTruthy()
  expect(screen.getByRole('alert').textContent).toContain('Không mở được canvas')
  await userEvent.click(screen.getByRole('button', { name: 'Tải lại' }))
  expect(reload).toHaveBeenCalledTimes(1)
})

// ---- Vòng sửa 1 ----
const twoSpaces = (f: ReturnType<typeof fakeRpc>, got: string[]) => {
  f.rpc.spaces = { ...f.rpc.spaces, list: async () => [{ id: 's1', name: 'Công ty' }, { id: 's2', name: 'Cửa hàng' }] } as never
  const base = f.rpc.workflows.list
  f.rpc.workflows = { ...f.rpc.workflows, list: async (i: { spaceId: string }) => { got.push(i.spaceId); return i.spaceId === 's2' ? [sum({ id: 'x2', name: 'Việc của cửa hàng' })] : base(i) } } as never
}

test('ô chọn space: đổi space thì tải danh sách của space đó', async () => {
  const { f } = setup([sum()])
  const got: string[] = []
  twoSpaces(f, got)
  mountWith(f, <WorkflowsPage />)
  await screen.findByText('Duyệt đơn lớn')
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Space' }), 's2')
  expect(await screen.findByText('Việc của cửa hàng')).toBeTruthy()
  expect(got).toContain('s2')
})

test('danh sách space đang tải và lỗi tải đều có trạng thái', async () => {
  const f = fakeRpc()
  f.rpc.spaces = { ...f.rpc.spaces, list: () => new Promise(() => {}) } as never
  mountWith(f, <WorkflowsPage />)
  expect((await screen.findByRole('status')).textContent).toBe('Đang tải…')
})

test('lỗi tải space hiện lời lỗi, không để trang trắng', async () => {
  const f = fakeRpc()
  f.rpc.spaces = { ...f.rpc.spaces, list: async () => { throw new Error('Không có mạng') } } as never
  mountWith(f, <WorkflowsPage />)
  expect((await screen.findByRole('alert')).textContent).toContain('Không có mạng')
})

test('chưa có space nào: có lời báo, không có nút tạo', async () => {
  const f = fakeRpc()
  f.rpc.spaces = { ...f.rpc.spaces, list: async () => [] } as never
  mountWith(f, <WorkflowsPage />)
  expect(await screen.findByText('Bạn chưa thuộc space nào.')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Tạo workflow' })).toBeNull()
})

test('trạng thái lỗi tải: có nút Thử lại gọi lại list', async () => {
  let n = 0
  const { f } = setup([sum()], { list: async () => { n += 1; if (n === 1) throw new Error('Mất kết nối'); return [sum()] } })
  mountWith(f, <WorkflowsPage />)
  await screen.findByRole('alert')
  expect(screen.queryByText(/lần chạy 7 ngày/)).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Thử lại' }))
  expect(await screen.findByText('Duyệt đơn lớn')).toBeTruthy()
})

test('sao chép khoá bị từ chối: báo lỗi, không hiện "Đã sao chép", khoá vẫn còn', async () => {
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) }, configurable: true })
  const { f } = setup([sum({ triggerKind: 'trigger.webhook' })], { enable: async () => ({ ok: true as const, webhookKey: 'whk_zzz' }) })
  mountWith(f, <WorkflowsPage />)
  await userEvent.click(await screen.findByRole('switch', { name: 'Bật workflow Duyệt đơn lớn' }))
  const dlg = await screen.findByRole('dialog', { name: 'Khoá webhook' })
  await userEvent.click(within(dlg).getByRole('button', { name: 'Sao chép' }))
  expect((await within(dlg).findByRole('alert')).textContent).toContain('Không sao chép được')
  expect(within(dlg).queryByText('Đã sao chép')).toBeNull()
  expect(within(dlg).getByText('whk_zzz')).toBeTruthy()
})

test('công tắc đang xử lý dùng aria-disabled (giữ focus) và không gửi lần hai', async () => {
  let release!: () => void
  const hits: unknown[] = []
  const { f } = setup([sum()], { enable: (i: unknown) => { hits.push(i); return new Promise((r) => { release = () => r({ ok: true as const, webhookKey: null }) }) } })
  mountWith(f, <WorkflowsPage />)
  const sw = await screen.findByRole('switch', { name: 'Bật workflow Duyệt đơn lớn' })
  sw.focus()
  await userEvent.keyboard(' ')
  await waitFor(() => expect(sw.getAttribute('aria-disabled')).toBe('true'))
  expect((sw as HTMLInputElement).disabled).toBe(false)
  expect(document.activeElement).toBe(sw)
  await userEvent.keyboard(' ')
  expect(hits.length).toBe(1)
  release()
  await waitFor(() => expect(sw.getAttribute('aria-disabled')).toBeNull())
})

test('hai dòng bật cùng lúc: lỗi dòng này không xoá lỗi dòng kia, công tắc dòng kia không bị khoá', async () => {
  const { f } = setup([sum(), sum({ id: 'w2', name: 'Báo cáo tuần' })], {
    enable: async (i: { id: string }) => { throw new Error(i.id === 'w1' ? 'Lỗi một' : 'Lỗi hai') },
  })
  mountWith(f, <WorkflowsPage />)
  await userEvent.click(await screen.findByRole('switch', { name: 'Bật workflow Duyệt đơn lớn' }))
  await userEvent.click(screen.getByRole('switch', { name: 'Bật workflow Báo cáo tuần' }))
  const r1 = screen.getByText('Duyệt đơn lớn').closest('[data-wf]') as HTMLElement
  const r2 = screen.getByText('Báo cáo tuần').closest('[data-wf]') as HTMLElement
  expect((await within(r1).findByRole('alert')).textContent).toContain('Lỗi một')
  expect((await within(r2).findByRole('alert')).textContent).toContain('Lỗi hai')
})

test('hai khoá webhook về gần nhau: hiện lần lượt, không ghi đè', async () => {
  const { f } = setup([sum({ triggerKind: 'trigger.webhook' }), sum({ id: 'w2', name: 'Báo cáo tuần', triggerKind: 'trigger.webhook' })], {
    enable: async (i: { id: string }) => ({ ok: true as const, webhookKey: i.id === 'w1' ? 'whk_one' : 'whk_two' }),
  })
  mountWith(f, <WorkflowsPage />)
  await userEvent.click(await screen.findByRole('switch', { name: 'Bật workflow Duyệt đơn lớn' }))
  await userEvent.click(screen.getByRole('switch', { name: 'Bật workflow Báo cáo tuần' }))
  expect(await screen.findByText('whk_one')).toBeTruthy()
  expect(screen.queryByText('whk_two')).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Đóng' }))
  expect(await screen.findByText('whk_two')).toBeTruthy()
})

test('tên dài có title đầy đủ; ô tên giới hạn theo WORKFLOW_LIMITS.name', async () => {
  const long = 'Quy trình chăm sóc khách hàng rất dài '.repeat(3).trim()
  const { f } = setup([sum({ name: long })])
  mountWith(f, <WorkflowsPage />)
  expect((await screen.findByRole('link', { name: long })).getAttribute('title')).toBe(long)
  await userEvent.click(screen.getByRole('button', { name: 'Tạo workflow' }))
  expect(screen.getByLabelText('Tên workflow').getAttribute('maxlength')).toBe('80')
})

test('WorkflowPage: lỗi tải workflow hiện lời lỗi, không dựng canvas', async () => {
  const { WorkflowPage } = await import('../src/workflows/WorkflowPage.tsx')
  const { f } = setup([], { get: async () => { throw new Error('Không tìm thấy workflow') } })
  mountWith(f, <WorkflowPage id="w9" tab="canvas" runId={null} />)
  expect((await screen.findByRole('alert')).textContent).toContain('Không tìm thấy workflow')
  expect(screen.queryByRole('region', { name: /Canvas/ })).toBeNull()
})

test('W2: menu ⋯ ở thẻ: Lưu trữ có xác nhận rồi gọi archive; không có "Xoá hẳn" ở danh sách', async () => {
  const { f, calls } = setup([sum()], { archive: async (i: unknown) => { calls.push(['archive', i]); return { ok: true as const } } })
  mountWith(f, <WorkflowsPage />)
  await userEvent.click(await screen.findByRole('button', { name: 'Thêm thao tác cho workflow Duyệt đơn lớn' }))
  expect(screen.queryByRole('menuitem', { name: /Xoá hẳn/ })).toBeNull()
  await userEvent.click(screen.getByRole('menuitem', { name: 'Lưu trữ' }))
  const dlg = await screen.findByRole('dialog', { name: 'Lưu trữ workflow' })
  expect(dlg.textContent).toMatch(/huỷ/)
  expect(calls.filter((c) => c[0] === 'archive')).toHaveLength(0)
  await userEvent.click(within(dlg).getByRole('button', { name: 'Lưu trữ' }))
  await waitFor(() => expect(calls.find((c) => c[0] === 'archive')?.[1]).toEqual({ id: 'w1' }))
})
