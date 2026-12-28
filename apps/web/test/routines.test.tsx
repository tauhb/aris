import { render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { expect, test, vi } from 'vitest'
import { emptyThread } from '../src/chat/reducer.ts'
import { RpcContext } from '../src/lib/rpc.ts'
import { lastLine, runResult } from '../src/routines/format.ts'
import { RoutineEditor } from '../src/routines/RoutineEditor.tsx'
import { RoutineList } from '../src/routines/RoutineList.tsx'
import { RoutineRuns } from '../src/routines/RoutineRuns.tsx'
import { Transcript } from '../src/shell/Transcript.tsx'
import { fakeRpc } from './fake-rpc.ts'

const bot = { id: 'b1', name: 'Aris', mascot: 'aris' }
const base = (over: Record<string, unknown> = {}) => ({
  id: 'r1', botId: 'b1', botName: 'Aris', botMascot: 'aris', spaceId: 's1', name: 'Tóm tắt tin sáng', enabled: true,
  trigger: { kind: 'schedule', every: 'day', at: '07:00' }, describe: 'Mỗi ngày lúc 07:00', notify: 'always', timezone: 'Asia/Ho_Chi_Minh',
  nextRunAt: new Date(Date.now() + 3_600_000), failCount: 0, last: null, canEdit: true, instruction: 'Tóm tắt 3 tin', model: null, hasKey: false, ...over,
})
function wrap(f: ReturnType<typeof fakeRpc>, ui: ReactNode) {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RpcContext.Provider value={f.rpc}>{ui}</RpcContext.Provider></QueryClientProvider>)
  return f
}

test('danh sách: tên, mô tả, trạng thái lần chạy; công tắc gọi setEnabled; hỏng quyền thì không có nút Thêm', async () => {
  const f = wrap(fakeRpc({ routines: [
    base({ last: { status: 'done', trigger: 'schedule', at: new Date(), note: null } }),
    base({ id: 'r2', name: 'Báo cáo tuần', enabled: false, describe: 'Mỗi thứ 2 lúc 08:30', nextRunAt: null, failCount: 5, last: { status: 'failed', trigger: 'schedule', at: new Date(), note: 'hết hạn mức' } }),
  ] as never }), <RoutineList scope={{ botId: 'b1' }} bot={bot} />)
  const card = await screen.findByRole('region', { name: 'Lịch việc tự động' })
  expect(await within(card).findByText('Tóm tắt tin sáng')).toBeTruthy()
  expect(within(card).getByText(/Mỗi ngày lúc 07:00/)).toBeTruthy()
  expect(within(card).getByText(/^Xong lúc/)).toBeTruthy()
  expect(within(card).getByText('Tự tắt sau 5 lần lỗi')).toBeTruthy()
  await userEvent.click(within(card).getByRole('switch', { name: 'Bật Tóm tắt tin sáng' }))
  await waitFor(() => expect(f.calls).toContainEqual(['routines.setEnabled', { id: 'r1', enabled: false }]))
  expect(within(card).getByRole('button', { name: 'Thêm' })).toBeTruthy()
})

test('thành viên chỉ xem: không nút Thêm, công tắc khoá, editor không có nút sửa', async () => {
  wrap(fakeRpc({ routines: [base({ canEdit: false })] as never, routinesCanAdd: false }), <RoutineList scope={{ spaceId: 's1' }} />)
  const card = await screen.findByRole('region', { name: 'Lịch việc tự động' })
  await within(card).findByText('Tóm tắt tin sáng')
  expect(within(card).queryByRole('button', { name: 'Thêm' })).toBeNull()
  expect((within(card).getByRole('switch') as HTMLInputElement).disabled).toBe(true)
  await userEvent.click(within(card).getByRole('button', { name: 'Tóm tắt tin sáng' }))
  const dlg = await screen.findByRole('dialog')
  await waitFor(() => expect((within(dlg).getByLabelText('Tên') as HTMLInputElement).value).toBe('Tóm tắt tin sáng'))
  expect((within(dlg).getByLabelText('Tên') as HTMLInputElement).disabled).toBe(true)
  expect(within(dlg).queryByRole('button', { name: 'Lưu' })).toBeNull()
  expect(within(dlg).queryByRole('button', { name: 'Chạy thử' })).toBeNull()
  expect(within(dlg).queryByRole('button', { name: 'Xoá' })).toBeNull()
})

test('editor: đổi kiểu trigger thì đổi trường; watch tệp, lệnh ghi rõ đánh thức máy, trang web thì không', async () => {
  wrap(fakeRpc(), <RoutineEditor routineId={null} bot={bot} onClose={() => {}} />)
  const dlg = await screen.findByRole('dialog')
  expect(within(dlg).getByLabelText('Lặp')).toBeTruthy()
  expect(within(dlg).getByLabelText('Lúc')).toBeTruthy()
  await userEvent.selectOptions(within(dlg).getByLabelText('Lặp'), 'week')
  expect(within(dlg).getByLabelText('Thứ')).toBeTruthy()
  await userEvent.selectOptions(within(dlg).getByLabelText('Lặp'), 'minutes')
  expect(within(dlg).queryByLabelText('Lúc')).toBeNull()
  expect(within(dlg).getByLabelText('Mỗi (phút)')).toBeTruthy()
  await userEvent.selectOptions(within(dlg).getByLabelText('Lặp'), 'cron')
  expect(within(dlg).getByLabelText('Cron')).toBeTruthy()

  await userEvent.click(within(dlg).getByRole('button', { name: 'Khi có thay đổi' }))
  expect(within(dlg).queryByLabelText('Lặp')).toBeNull()
  expect(within(dlg).getByLabelText('Nguồn')).toBeTruthy()
  expect(within(dlg).getByText(/đánh thức máy/)).toBeTruthy()
  await userEvent.selectOptions(within(dlg).getByLabelText('Nguồn'), 'command')
  expect(within(dlg).getByText(/đánh thức máy/)).toBeTruthy()
  await userEvent.selectOptions(within(dlg).getByLabelText('Nguồn'), 'url')
  expect(within(dlg).queryByText(/đánh thức máy/)).toBeNull()
  expect(within(dlg).getByLabelText('Chỉ lấy đoạn chứa chữ')).toBeTruthy()

  await userEvent.click(within(dlg).getByRole('button', { name: 'GitHub' }))
  expect(within(dlg).getByRole('button', { name: 'push' })).toBeTruthy()
  expect(within(dlg).getByLabelText('Nhánh')).toBeTruthy()

  await userEvent.click(within(dlg).getByRole('button', { name: 'Một lần' }))
  expect(within(dlg).getByLabelText('Lúc').getAttribute('type')).toBe('datetime-local')
})

test('xem trước cập nhật khi đổi giờ; trigger sai thì hiện lời báo', async () => {
  const f = wrap(fakeRpc(), <RoutineEditor routineId={null} bot={bot} onClose={() => {}} />)
  const dlg = await screen.findByRole('dialog')
  expect(await within(dlg).findByText('Mỗi ngày lúc 07:00')).toBeTruthy()
  expect(within(dlg).getAllByRole('listitem')).toHaveLength(5)
  const at = within(dlg).getByLabelText('Lúc')
  await userEvent.clear(at); await userEvent.type(at, '09:15')
  expect(await within(dlg).findByText('Mỗi ngày lúc 09:15')).toBeTruthy()
  expect(f.calls.some(([n, i]) => n === 'routines.preview' && JSON.stringify(i).includes('09:15'))).toBe(true)
  await userEvent.clear(at); await userEvent.type(at, 'sai')
  expect(await within(dlg).findByText(/giờ phải theo dạng HH:MM/)).toBeTruthy()
})

test('lưu routine mới gửi đúng trường; lưu xong thì đóng', async () => {
  let closed = false
  const f = wrap(fakeRpc(), <RoutineEditor routineId={null} bot={bot} onClose={() => { closed = true }} />)
  const dlg = await screen.findByRole('dialog')
  await userEvent.type(within(dlg).getByLabelText('Tên'), 'Tin sáng')
  await userEvent.type(within(dlg).getByLabelText('Aris sẽ làm gì'), 'Tóm tắt')
  await userEvent.click(within(dlg).getByRole('radio', { name: /Chỉ khi có gì mới/ }))
  await userEvent.click(within(dlg).getByRole('button', { name: 'Lưu' }))
  await waitFor(() => expect(closed).toBe(true))
  expect(f.calls.find(([n]) => n === 'routines.create')![1]).toMatchObject({ botId: 'b1', name: 'Tin sáng', instruction: 'Tóm tắt', notify: 'when_new', trigger: { kind: 'schedule', every: 'day', at: '07:00' } })
})

test('sửa routine: chỉ gửi trigger khi đổi; Chạy thử lưu rồi chạy; Xoá hỏi lại', async () => {
  let closed = 0
  const f = wrap(fakeRpc({ routines: [base()] as never }), <RoutineEditor routineId="r1" bot={bot} onClose={() => { closed++ }} />)
  const dlg = await screen.findByRole('dialog')
  const name = await within(dlg).findByDisplayValue('Tóm tắt tin sáng')
  await userEvent.type(name, ' nhé')
  await userEvent.click(within(dlg).getByRole('button', { name: 'Chạy thử' }))
  await waitFor(() => expect(f.calls).toContainEqual(['routines.runNow', { id: 'r1' }]))
  const up = f.calls.find(([n]) => n === 'routines.update')![1] as Record<string, unknown>
  expect(up.name).toBe('Tóm tắt tin sáng nhé')
  expect(up.trigger).toBeUndefined()
  expect(await within(dlg).findByText(/Đã gửi cho Aris/)).toBeTruthy()
  await userEvent.click(within(dlg).getByRole('button', { name: 'Xoá' }))
  expect(f.calls.some(([n]) => n === 'routines.delete')).toBe(false)
  await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Xoá lịch việc' }))
  await waitFor(() => expect(f.calls).toContainEqual(['routines.delete', { id: 'r1' }]))
  expect(closed).toBe(1)
})

test('key webhook hiện một lần rồi ẩn: tạo xong thấy key; mở lại không thấy; xoay key thì thấy key mới', async () => {
  const f = fakeRpc({ routineKey: 'khoa-mot-lan' })
  const { unmount } = render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RpcContext.Provider value={f.rpc}><RoutineEditor routineId={null} bot={bot} onClose={() => {}} /></RpcContext.Provider></QueryClientProvider>)
  const dlg = await screen.findByRole('dialog')
  await userEvent.type(within(dlg).getByLabelText('Tên'), 'Đơn mới')
  await userEvent.type(within(dlg).getByLabelText('Aris sẽ làm gì'), 'Xử lý đơn')
  await userEvent.click(within(dlg).getByRole('button', { name: 'Webhook' }))
  expect(within(dlg).getByText(/Lưu để lấy địa chỉ và key/)).toBeTruthy()
  await userEvent.click(within(dlg).getByRole('button', { name: 'Lưu' }))
  expect(await within(dlg).findByText(/khoa-mot-lan/)).toBeTruthy()
  expect(within(dlg).getByText(/Key chỉ hiện lần này/)).toBeTruthy()
  expect(within(dlg).getByText(/\/hooks\/routines\/r1/)).toBeTruthy()
  unmount()

  f.data.routineKey = 'khoa-moi'
  wrap(f, <RoutineEditor routineId="r1" bot={bot} onClose={() => {}} />)
  const again = await screen.findByRole('dialog')
  await within(again).findByText(/\/hooks\/routines\/r1/)
  expect(screen.queryByText(/khoa-mot-lan/)).toBeNull()
  expect(within(again).queryByText(/Key chỉ hiện lần này/)).toBeNull()
  await userEvent.click(within(again).getByRole('button', { name: 'Xoay key' }))
  expect(await within(again).findByText(/khoa-moi/)).toBeTruthy()
  expect(f.calls).toContainEqual(['routines.rotateKey', { id: 'r1' }])
})

test('lịch sử phân trang: trang 1/2, sang trang sau gửi con trỏ, quay lại được; có link tới tin', async () => {
  const t0 = Date.parse('2026-10-20T00:00:00Z')
  const runs = Array.from({ length: 25 }, (_, i) => ({ id: `x${i}`, scheduledFor: new Date(t0 - i * 86_400_000), startedAt: new Date(t0 - i * 86_400_000), status: i === 0 ? 'done' : i === 1 ? 'skipped' : i === 2 ? 'missed' : 'failed', trigger: 'schedule', missedCount: i === 0 ? 1 : 0, note: i === 3 ? 'hết hạn mức' : null, messageId: i === 2 ? null : `m${i}` }))
  const f = wrap(fakeRpc({ routineRuns: runs as never }), <RoutineRuns routine={base() as never} onClose={() => {}} />)
  const dlg = await screen.findByRole('dialog')
  expect(await within(dlg).findByText('Trang 1 / 2')).toBeTruthy()
  expect(within(dlg).getByText('Xong · bù 1 lần lỡ')).toBeTruthy()
  expect(within(dlg).getByText('Bỏ qua: không có gì mới')).toBeTruthy()
  expect(within(dlg).getByText('Lỡ hơn 24 giờ, không bù')).toBeTruthy()
  expect(within(dlg).getByText('Lỗi: hết hạn mức')).toBeTruthy()
  expect(within(dlg).getByRole('link', { name: 'Xem tin' }).getAttribute('href')).toBe('/app/b1#msg-m0')
  expect((within(dlg).getByRole('button', { name: 'Trước' }) as HTMLButtonElement).disabled).toBe(true)
  await userEvent.click(within(dlg).getByRole('button', { name: 'Sau' }))
  expect(await within(dlg).findByText('Trang 2 / 2')).toBeTruthy()
  const last = f.calls.filter(([n]) => n === 'routines.runs').at(-1)![1] as { before: Date }
  expect(new Date(last.before).getTime()).toBe(t0 - 19 * 86_400_000)
  expect((within(dlg).getByRole('button', { name: 'Sau' }) as HTMLButtonElement).disabled).toBe(true)
  await userEvent.click(within(dlg).getByRole('button', { name: 'Trước' }))
  expect(await within(dlg).findByText('Trang 1 / 2')).toBeTruthy()
})

test('tin routine trong chat: tên, giờ hẹn; trễ thì phần giờ chạy thật có màu cảnh báo; có neo để nhảy tới', () => {
  const card = (label: string) => ({ type: 'card' as const, card: { kind: 'routine', name: 'Tóm tắt tin sáng', label } })
  const msg = (id: string, label: string) => ({ id, seq: 1, role: 'system' as const, runId: 'r', blocks: [card(label)], createdAt: new Date(0), replyToId: null, reactions: [] })
  const { container } = render(<Transcript botName="Aris" botMascot="aris" state={{ ...emptyThread, loaded: true, messages: [
    msg('m1', '⏰ Tóm tắt tin sáng · hẹn 07:00'), msg('m2', '⏰ Tóm tắt tin sáng · hẹn 07:00 · chạy 07:41 · bỏ lỡ 1 lần'),
  ] as never }} />)
  const lines = [...container.querySelectorAll('.rt-line')]
  expect(lines).toHaveLength(2)
  expect(lines[0]!.id).toBe('msg-m1')
  expect(lines[0]!.textContent).toBe('Tóm tắt tin sáng· hẹn 07:00')
  expect(lines[0]!.querySelector('.rt-late')).toBeNull()
  expect(lines[1]!.querySelector('.rt-late')?.textContent).toBe('· chạy 07:41 · bỏ lỡ 1 lần')
  expect(container.querySelector('.msg-actions')).toBeNull()
})

test('link Xem tin: cuộn tới thẻ routine theo neo rồi bỏ neo', () => {
  const scroll = vi.fn()
  Element.prototype.scrollIntoView = scroll
  history.pushState(null, '', '/app/b1#msg-m1')
  const msg = { id: 'm1', seq: 1, role: 'system' as const, runId: 'r', blocks: [{ type: 'card' as const, card: { kind: 'routine', name: 'Tin', label: '⏰ Tin · hẹn 07:00' } }], createdAt: new Date(0), replyToId: null, reactions: [] }
  render(<Transcript botName="Aris" botMascot="aris" state={{ ...emptyThread, loaded: true, messages: [msg] as never }} />)
  expect(scroll).toHaveBeenLastCalledWith({ block: 'center' })
  expect((scroll.mock.contexts.at(-1) as Element).id).toBe('msg-m1')
  expect(location.hash).toBe('')
})

test('dòng trạng thái: giờ trước, chữ thường, đọc xuôi sau chữ "lúc"', () => {
  const now = new Date('2026-11-03T05:00:00Z')
  const line = (at: string) => lastLine({ enabled: true, failCount: 0, timezone: 'Asia/Ho_Chi_Minh', last: { at: new Date(at), status: 'done', trigger: 'schedule' } as never }, now).text
  expect(line('2026-11-03T00:00:00Z')).toBe('Xong lúc 07:00 hôm nay')
  expect(line('2026-11-02T16:42:00Z')).toBe('Xong lúc 23:42 hôm qua')
  expect(line('2026-11-01T00:00:00Z')).toBe('Xong lúc 07:00 01/11')
})

test('lượt có lỗi tool: dòng gần nhất và lịch sử không ghi là Xong trơn', () => {
  const tz = 'Asia/Ho_Chi_Minh'
  const last = lastLine({ enabled: true, failCount: 0, timezone: tz, last: { at: new Date('2026-11-03T00:00:00Z'), status: 'tool_error', trigger: 'schedule', note: null } }, new Date('2026-11-03T01:00:00Z'))
  expect(last).toEqual({ dot: 'miss', text: 'Xong, có lỗi tool lúc 07:00 hôm nay' })
  expect(runResult({ status: 'tool_error', missedCount: 0, note: null })).toEqual({ dot: 'miss', text: 'Xong, có lỗi tool' })
  expect(runResult({ status: 'tool_error', missedCount: 2, note: null }).text).toBe('Xong, có lỗi tool · bù 2 lần lỡ')
})

test('lịch sử: query lỗi thì hiện lỗi, không hiện bảng trống "Chưa có lượt chạy nào"', async () => {
  const f = fakeRpc()
  ;(f.rpc as any).routines.runs = () => Promise.reject(new Error('Không tải được lịch sử'))
  wrap(f, <RoutineRuns routine={base() as never} onClose={() => {}} />)
  const dlg = await screen.findByRole('dialog')
  expect((await within(dlg).findByRole('alert')).textContent).toBe('Không tải được lịch sử')
  expect(within(dlg).queryByText('Chưa có lượt chạy nào.')).toBeNull()
})
