import { render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { expect, test, vi } from 'vitest'
import { RpcContext } from '../src/lib/rpc.ts'
import { waitingText } from '../src/lib/activity.ts'
import { General } from '../src/settings/General.tsx'
import { BotActivity } from '../src/shell/BotActivity.tsx'
import { BotFiles } from '../src/shell/BotFiles.tsx'
import { BotPanel } from '../src/shell/BotPanel.tsx'
import { Sidebar } from '../src/shell/Sidebar.tsx'
import { fakeRpc } from './fake-rpc.ts'

const mount = (f: ReturnType<typeof fakeRpc>, ui: ReactNode) => {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RpcContext.Provider value={f.rpc}>{ui}</RpcContext.Provider></QueryClientProvider>)
  return f
}
const bot = { id: 'b1', name: 'Aris', mascot: 'aris' }
const row = (o: Record<string, unknown>) => ({
  runId: 'r', status: 'completed', source: 'user', routineId: null, title: 'Tóm tắt', toolCount: 0, hadToolError: false, skipped: false, error: null, waiting: null,
  createdAt: new Date(), startedAt: null, endedAt: null, durationMs: null, messageId: 'm1', messageSeq: 1, ...o,
})
const rows = [
  row({ runId: 'r1', status: 'needs_input', title: 'Xem công nợ', waiting: { kind: 'tool-approval', tool: 'write_file' }, messageId: 'm-cho' }),
  row({ runId: 'r2', title: 'Tin sáng', source: 'schedule', durationMs: 72_000, toolCount: 5 }),
  row({ runId: 'r3', title: null, messageId: 'm3' }),
  row({ runId: 'r4', title: 'Ghi log', hadToolError: true, source: 'routine' }),
  row({ runId: 'r5', title: 'Báo cáo', status: 'failed', error: 'model hết hạn mức' }),
  row({ runId: 'r6', title: 'Đơn mới', source: 'webhook', skipped: true }),
]

test('khối Hoạt động: lượt chờ đứng đầu, "1 cần bạn", lượt không có tiêu đề chỉ nói nguồn; hộp có đủ chữ, lọc, bấm mở đúng tin', async () => {
  const f = mount(fakeRpc({ activity: rows }), <BotActivity bot={bot} />)
  const card = await screen.findByRole('region', { name: 'Hoạt động gần đây' })
  expect(await within(card).findByText('1 cần bạn')).toBeTruthy()
  const titles = within(card).getAllByRole('button').map((b) => b.textContent)
  expect(titles[1]).toContain('Xem công nợ')
  expect(f.calls).toContainEqual(['activity.list', { botId: 'b1', limit: 3 }])

  await userEvent.click(within(card).getByRole('button', { name: 'Xem tất cả' }))
  const box = await screen.findByRole('dialog', { name: 'Hoạt động của Aris' })
  await within(box).findByText('Chờ duyệt ghi tệp')
  expect(within(box).getByText('Lượt chat')).toBeTruthy()
  expect(within(box).getByText('1 phút 12 giây · 5 tool')).toBeTruthy()
  expect(within(box).getByText('Xong, có lỗi tool')).toBeTruthy()
  expect(within(box).getByText('Lỗi: model hết hạn mức')).toBeTruthy()
  expect(within(box).getByText('Bỏ qua, không có gì mới')).toBeTruthy()
  expect(within(box).getByRole('button', { name: /Đơn mới/ }).textContent).toContain('Webhook')

  await userEvent.selectOptions(within(box).getByRole('combobox', { name: 'Trạng thái' }), 'failed')
  await waitFor(() => expect(f.calls.filter(([k]) => k === 'activity.list').at(-1)![1]).toMatchObject({ botId: 'b1', status: 'failed' }))
  await userEvent.type(within(box).getByRole('textbox', { name: 'Tìm' }), 'công nợ')
  await waitFor(() => expect(f.calls.filter(([k]) => k === 'activity.list').at(-1)![1]).toMatchObject({ text: 'công nợ' }))

  await userEvent.click(within(box).getByRole('button', { name: /Xem công nợ/ }))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(location.pathname + location.hash).toBe('/app/b1#msg-m-cho')
  history.replaceState(null, '', '/')
})

test('khối Tệp: số tệp, Xem tất cả; hộp tìm theo tên, xem trước ảnh, có link tải', async () => {
  const files = [
    { id: 'f1', name: 'cong-no.xlsx', mime: 'application/vnd.ms-excel', size: 43_008, createdAt: new Date() },
    { id: 'f2', name: 'man.jpg', mime: 'image/jpeg', size: 118_000, createdAt: new Date() },
  ]
  const f = mount(fakeRpc({ files }), <BotFiles bot={bot} />)
  const card = await screen.findByRole('region', { name: 'Tệp của bot' })
  expect(await within(card).findByText('2')).toBeTruthy()
  await userEvent.click(within(card).getByRole('button', { name: 'Xem tất cả' }))
  const box = await screen.findByRole('dialog', { name: 'Tệp của Aris' })
  expect(within(box).getByRole('link', { name: 'Tải cong-no.xlsx' }).getAttribute('href')).toBe('/api/files/f1')
  await userEvent.click(within(box).getByRole('button', { name: 'man.jpg' }))
  expect(within(box).getByRole('img', { name: 'man.jpg' })).toBeTruthy()
  await userEvent.type(within(box).getByRole('textbox', { name: 'Tìm tệp' }), 'cong')
  await waitFor(() => expect(f.calls.filter(([k]) => k === 'files.list').at(-1)![1]).toMatchObject({ text: 'cong' }))
})

test('ngăn bot: hai tab đúng các khối theo bản vẽ, Báo cho bạn gọi setNotify; thu gọn sẵn Máy tính, Ghi chú của bạn', async () => {
  const f = fakeRpc()
  mount(f, <BotPanel bot={f.data.bots[0]!} spaceName="Phòng Kế toán" onPatch={async () => {}} onDelete={() => {}} onArchive={() => {}} onDuplicate={() => {}} />)
  const heads = (id: string) => [...document.getElementById(id)!.querySelectorAll('h3')].map((x) => x.textContent)
  const settings = await screen.findByRole('tabpanel', { name: 'Cài đặt' })
  expect(await within(settings).findByRole('button', { name: 'Lịch việc tự động' })).toBeTruthy()
  expect(heads(settings.id)).toEqual(['Model', 'Kết nối', 'Skills', 'Kho kiến thức', 'Chỉ dẫn cho Agent', 'Phiên bản', 'Duyệt thao tác', 'Ghi chú của bạn', 'Lịch việc tự động', 'Báo cho bạn'])
  expect(screen.getByRole('button', { name: 'Model' }).getAttribute('aria-expanded')).toBe('true')
  expect(screen.getByRole('button', { name: 'Chỉ dẫn cho Agent' }).getAttribute('aria-expanded')).toBe('true')
  expect(screen.getByRole('button', { name: 'Ghi chú của bạn' }).getAttribute('aria-expanded')).toBe('false')
  expect(screen.queryByRole('button', { name: 'Cài đặt duyệt' })).toBeNull()
  const seg = screen.getByRole('group', { name: 'Báo cho bạn' })
  expect(within(seg).getByRole('button', { name: 'Xong hoặc cần' }).getAttribute('aria-pressed')).toBe('true')
  await userEvent.click(within(seg).getByRole('button', { name: 'Chỉ khi cần' }))
  await waitFor(() => expect(f.calls).toContainEqual(['bots.setNotify', { id: 'b1', notify: 'needs' }]))
  expect(within(seg).getByRole('button', { name: 'Chỉ khi cần' }).getAttribute('aria-pressed')).toBe('true')
  expect(within(settings).queryByRole('button', { name: /^Xoá / })).toBeNull()
  expect(screen.getByRole('button', { name: /^Thêm thao tác với / })).toBeTruthy()

  await userEvent.click(screen.getByRole('tab', { name: 'Hoạt động' }))
  expect(screen.queryByRole('tabpanel', { name: 'Cài đặt' })).toBeNull()
  const activity = screen.getByRole('tabpanel', { name: 'Hoạt động' })
  expect(await within(activity).findByRole('button', { name: 'Máy tính' })).toBeTruthy()
  expect(heads(activity.id)).toEqual(['Máy tính', 'Hoạt động gần đây', 'Tệp của bot', 'Cho khách'])
  expect(screen.getByRole('button', { name: 'Máy tính' }).getAttribute('aria-expanded')).toBe('false')
})

test('ngăn bot: chấm vàng trên tab Hoạt động khi có việc chờ, tới tab đó thì ẩn; mở lịch sử chỉ dẫn thì về Cài đặt', async () => {
  const f = fakeRpc()
  const waiting = { ...f.data.bots[0]!, waiting: { runId: 'r1', messageId: 'm1', kind: 'tool-approval' as const } }
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const ui = (historyTick: number) => <QueryClientProvider client={qc}><RpcContext.Provider value={f.rpc}><BotPanel bot={waiting} spaceName="S" onPatch={async () => {}} historyTick={historyTick} /></RpcContext.Provider></QueryClientProvider>
  const { rerender } = render(ui(0))
  expect(await screen.findByRole('img', { name: 'Có việc cần bạn' })).toBeTruthy()
  const tab = screen.getByRole('tab', { name: /^Hoạt động/ })
  tab.focus()
  await userEvent.keyboard('{ArrowLeft}')
  expect(screen.getByRole('tab', { name: 'Cài đặt' }).getAttribute('aria-selected')).toBe('true')
  await userEvent.click(tab)
  expect(screen.queryByRole('img', { name: 'Có việc cần bạn' })).toBeNull()
  rerender(ui(1))
  expect(await screen.findByRole('tabpanel', { name: 'Cài đặt' })).toBeTruthy()
})

test('ngăn bot: mặc định là màn máy, nút góc đổi sang linh vật và về lại', async () => {
  const f = fakeRpc()
  mount(f, <BotPanel bot={f.data.bots[0]!} spaceName="S" onPatch={async () => {}} />)
  expect(await screen.findByRole('button', { name: /Mở màn hình máy/ })).toBeTruthy()
  expect(screen.queryByRole('heading', { name: 'Aris' })).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Hiện linh vật và tên Aris' }))
  expect(screen.getByRole('heading', { name: 'Aris' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: /Mở màn hình máy/ })).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Hiện màn hình máy của Aris' }))
  expect(screen.getByRole('button', { name: /Mở màn hình máy/ })).toBeTruthy()
})

test('ngăn bot: máy ngoài chưa có ảnh thì hiện linh vật, không có nút đổi', async () => {
  const f = fakeRpc()
  ;(f.rpc.computer as Record<string, unknown>).status = async () => ({ computerId: 'd1', online: true, state: 'running', canControl: true, activity: null, frameFileId: null, lease: null, today: { actions: 0, frames: 0, minutes: 0 }, files: [], external: { name: 'Mac', target: 'device' } })
  mount(f, <BotPanel bot={f.data.bots[0]!} spaceName="S" onPatch={async () => {}} />)
  await screen.findAllByText('Đang nối')
  expect(screen.getByRole('heading', { name: 'Aris' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: /Hiện (linh vật|màn hình)/ })).toBeNull()
})

test('lịch sử Instructions: khôi phục gọi đúng bản, bản gốc dùng before; không có quyền thì không có nút', async () => {
  const revisions = [{ id: 'v2', revision: 2, field: 'instructions', before: 'A', after: 'B', by: { kind: 'bot', name: 'Aris', me: false }, undoOf: null, createdAt: new Date() }]
  const f = fakeRpc({ revisions })
  const b = { ...f.data.bots[0]!, instructions: 'B' }
  mount(f, <BotPanel bot={b} spaceName="S" onPatch={async () => {}} />)
  await within(await screen.findByRole('region', { name: 'Chỉ dẫn cho Agent' })).findByText('2 bản')
  const hist = await screen.findByLabelText('Lịch sử chỉ dẫn')
  expect(within(hist).getByText('Đang dùng')).toBeTruthy()
  await userEvent.click(await within(hist).findByRole('button', { name: 'Khôi phục' }))
  await waitFor(() => expect(f.calls).toContainEqual(['bots.restoreRevision', { botId: 'b1', revisionId: 'v2', side: 'before' }]))
})

test('sidebar: chỉ có bot; bot đang chờ có chữ trạng thái, chấm vàng và lên đầu space', () => {
  const base = { spaceId: 's1', mascot: 'tron' as const, modelUsable: true, description: '', instructions: '', modelProvider: 'c', modelId: 'm', thinking: null, engine: 'dsh' as const, agent: null, agentComputerId: null, agentModel: null, needsReview: null, pinned: false, unread: 3, notify: 'all' as const, waiting: null, lastRun: null, last: null, fleetEnabled: false, sectionId: null, parent: null, linked: false, costReport: 'near_limit' as const, approvalMode: 'ask' as const, canManage: true }
  render(<Sidebar spaces={[{ id: 's1', name: 'Phòng Kế toán' }]} activeId={null} runningBotId={null} me={{ name: 'Minh Anh' }} onCreate={() => {}} query="" onQuery={() => {}}
    bots={[
      { ...base, id: 'b1', name: 'Kiểm Kho', lastRun: { id: 'r', status: 'running' } },
      { ...base, id: 'b2', name: 'Aris', waiting: { runId: 'r', messageId: 'm', kind: 'tool-approval', tool: 'write_file' } },
      { ...base, id: 'b3', name: 'Thu Ngân', waiting: { runId: 'r', messageId: 'm', kind: 'need' } },
    ]} />)
  expect([...document.querySelectorAll('.bot-row .name')].map((e) => e.textContent)).toEqual(['Aris', 'Thu Ngân', 'Kiểm Kho'])
  expect(screen.getByText('Chờ duyệt ghi tệp')).toBeTruthy()
  expect(screen.getByText('Chờ bạn cầm máy')).toBeTruthy()
  expect(screen.getByText('Đang làm…')).toBeTruthy()
  expect(document.querySelectorAll('.wait-dot')).toHaveLength(2)
  expect(document.querySelectorAll('.unread')).toHaveLength(1)
  expect(screen.queryByText(/^Hoạt động$/)).toBeNull()
  expect(screen.queryByText(/^Tệp$/)).toBeNull()
  expect([...document.querySelectorAll('.roster a')].every((a) => a.classList.contains('bot-row'))).toBe(true)
})

test('thẻ chờ không lộ nội dung, chỉ loại việc', () => {
  expect(waitingText('ask')).toBe('Chờ bạn trả lời')
  expect(waitingText('secret-request')).toBe('Chờ nhập bí mật')
  expect(waitingText('connect')).toBe('Chờ bạn nối kết nối')
  expect(waitingText('tool-approval', 'use_tool')).toBe('Chờ duyệt thao tác kết nối')
  expect(waitingText('approval')).toBe('Chờ duyệt lệnh')
})

test('nút bật thông báo: chỉ gọi requestPermission khi bấm', async () => {
  const requestPermission = vi.fn(async () => 'granted' as const)
  vi.stubGlobal('Notification', Object.assign(function Notification() {}, { permission: 'default', requestPermission }))
  mount(fakeRpc(), <General />)
  const btn = await screen.findByRole('button', { name: 'Bật thông báo' })
  expect(requestPermission).not.toHaveBeenCalled()
  await userEvent.click(btn)
  expect(requestPermission).toHaveBeenCalledTimes(1)
  expect(await screen.findByText('Đã bật')).toBeTruthy()
  vi.unstubAllGlobals()
})

test('trình duyệt đang chặn thì báo cách bật, không có nút', async () => {
  vi.stubGlobal('Notification', Object.assign(function Notification() {}, { permission: 'denied', requestPermission: vi.fn() }))
  mount(fakeRpc(), <General />)
  expect(await screen.findByText(/đang chặn thông báo/)).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Bật thông báo' })).toBeNull()
  vi.unstubAllGlobals()
})

test('ngăn bot CLI (agent): không có mục Kho kiến thức', async () => {
  const f = fakeRpc()
  const agentBot = { ...f.data.bots[0]!, engine: 'agent' as const }
  mount(f, <BotPanel bot={agentBot} spaceName="Cá nhân" onPatch={async () => {}} onDelete={() => {}} onArchive={() => {}} onDuplicate={() => {}} />)
  const settings = await screen.findByRole('tabpanel', { name: 'Cài đặt' })
  expect(await within(settings).findByRole('button', { name: 'Model' })).toBeTruthy()
  expect(within(settings).queryByRole('button', { name: 'Kho kiến thức' })).toBeNull()
  expect(f.calls.some(([k]) => k === 'bots.kb.get')).toBe(false)
})
